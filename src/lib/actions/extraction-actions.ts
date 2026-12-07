'use server'

import type { ServiceGroup } from '@prisma/client'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { recordAudit } from '@/lib/audit'
import { requirePermission } from '@/lib/auth-guards'
import {
  EXTRACTION_PROMPT,
  parseAmount,
  SERVICE_GROUPS,
  extractionSchema,
  toProposal,
  type ExtractionProposal,
} from '@/lib/ai/document-extraction'
import { db } from '@/lib/db'
import { env, isAiConfigured } from '@/lib/env'
import { getStorageProvider } from '@/lib/storage'

/**
 * Reading an attached supplier document into a reviewable proposal.
 *
 * Nothing here writes to the pricing draft. The result is shown beside the
 * document it came from and a person decides, line by line, what to accept.
 * That is not caution for its own sake: the desk's whole job is to be the
 * check between a supplier's paperwork and a price a client is held to.
 *
 * The PDF itself goes to the model rather than text pulled out of it first.
 * Supplier documents embed subset fonts with private encodings - a content
 * stream parser returns confident nonsense on perhaps half of them - and the
 * figures in a rate sheet mean nothing without the table they sit in.
 */

/** Big enough for any quotation; small enough that a mis-drop is refused. */
const MAX_EXTRACTION_BYTES = 12 * 1024 * 1024

const inputSchema = z.object({
  reference: z.string().trim().min(3).max(40),
  attachmentId: z.string().uuid(),
})

export type { ExtractionProposal }

export type ExtractionResult =
  | { ok: true; proposal: ExtractionProposal }
  | {
      ok: false
      error:
        | 'validation'
        | 'not_found'
        | 'not_configured'
        | 'too_large'
        /** The document was read, and it is not a quotation. */
        | 'not_a_quotation'
        /** The document could not be read. */
        | 'unreadable'
        | 'server'
    }

export async function extractRfqDocument(input: unknown): Promise<ExtractionResult> {
  const user = await requirePermission('rfq:quote')

  const parsedInput = inputSchema.safeParse(input)
  if (!parsedInput.success) return { ok: false, error: 'validation' }
  const { reference, attachmentId } = parsedInput.data

  if (!isAiConfigured()) return { ok: false, error: 'not_configured' }

  try {
    // Scoped by reference as well as id, so an attachment id alone cannot be
    // used to read a document belonging to another request.
    const attachment = await db.rFQAttachment.findFirst({
      where: { id: attachmentId, rfq: { reference, deletedAt: null } },
      select: {
        id: true,
        rfqId: true,
        file: { select: { id: true, key: true, mimeType: true, size: true, originalName: true } },
      },
    })
    if (!attachment) return { ok: false, error: 'not_found' }
    if (attachment.file.size > MAX_EXTRACTION_BYTES) return { ok: false, error: 'too_large' }

    const bytes = await getStorageProvider().get(attachment.file.key)
    if (!bytes) return { ok: false, error: 'not_found' }

    const { anthropic } = await import('@ai-sdk/anthropic')
    const { generateObject } = await import('ai')

    const result = await generateObject({
      model: anthropic(env().ANTHROPIC_EXTRACTION_MODEL),
      schema: extractionSchema,
      system: EXTRACTION_PROMPT,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'Transcribe this supplier or freight quotation. Copy every figure exactly as printed. Leave null anything the document does not state.',
            },
            {
              type: 'file',
              data: new Uint8Array(bytes),
              mediaType: attachment.file.mimeType,
            },
          ],
        },
      ],
    })

    const proposal = toProposal(result.object)

    /**
     * Two different outcomes, which used to share one message.
     *
     * The AWB customs invoice and the shipping bundle in our own test set were
     * both read correctly and both classified as not-a-quotation - and the
     * desk was told the document could not be read. That sends someone to
     * re-scan a file that was never the problem. Only an illegible document
     * gets that message now; a legible one that is not an offer says so.
     *
     * The emptiness test stays: a document the model labelled but still took
     * lines from is worth showing, and the desk can discard it in one click.
     */
    const empty = proposal.goods.length === 0 && proposal.services.length === 0
    if (proposal.documentKind === 'ILLEGIBLE' && empty) {
      return { ok: false, error: 'unreadable' }
    }
    if (proposal.documentKind === 'OTHER' && empty) {
      return { ok: false, error: 'not_a_quotation' }
    }

    /**
     * Logged because this sends a supplier's commercial document to an
     * external API. Who did it, to which document, and what came back in
     * outline - never the figures themselves, which belong in the draft and
     * not in an audit trail.
     */
    await recordAudit({
      actorId: user.id,
      action: 'rfq.document_extracted',
      entityType: 'RFQ',
      entityId: attachment.rfqId,
      after: {
        reference,
        file: attachment.file.originalName,
        kind: proposal.documentKind,
        goodsLines: proposal.goods.length,
        serviceLines: proposal.services.length,
        unreadable: proposal.unreadable,
      },
    })

    return { ok: true, proposal }
  } catch (error) {
    console.error('[extraction] extractRfqDocument failed:', error)
    return { ok: false, error: 'server' }
  }
}

// --- Applying a reviewed proposal to the draft ------------------------------

const applySchema = z.object({
  reference: z.string().trim().min(3).max(40),
  /** The currency the desk is pricing in, as the panel shows it. */
  currency: z.string().trim().length(3),
  goods: z
    .array(
      z.object({
        itemId: z.string().uuid(),
        unitPrice: z.string().trim().min(1).max(32),
        currency: z.string().trim().length(3),
      })
    )
    .max(200),
  services: z
    .array(
      z.object({
        group: z.enum(SERVICE_GROUPS),
        name: z.string().trim().min(1).max(160),
        rateBasis: z.string().trim().max(60).nullable(),
        amount: z.string().trim().min(1).max(32),
        currency: z.string().trim().length(3),
      })
    )
    .max(100),
})

export type ApplyResult =
  | { ok: true; pricedLines: number; addedServices: number }
  | {
      ok: false
      error: 'validation' | 'not_found' | 'currency_mismatch' | 'unreadable_amount' | 'server'
    }

/**
 * Writes reviewed figures into the pricing draft.
 *
 * The desk has already accepted these line by line against the document. This
 * re-checks them anyway: a server action is reachable directly, so every rule
 * the screen enforces has to hold here too or it is decoration.
 *
 * The currency rule is the one that matters. Each line carries the currency it
 * was quoted in, and a line that does not match the offer is refused outright -
 * the whole call, not just that line, because a partial apply would leave the
 * desk unsure which figures landed.
 *
 * Goods fill prices into lines the client already asked for; they never create
 * rows. Services are appended, since a forwarder's charges have no counterpart
 * in the request.
 */
export async function applyExtraction(input: unknown): Promise<ApplyResult> {
  const user = await requirePermission('rfq:quote')

  const parsed = applySchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: 'validation' }

  const { reference, currency, goods, services } = parsed.data
  const offerCurrency = currency.toUpperCase()

  // Re-run the refusal. The screen already did; this is the one that counts.
  for (const line of [...goods, ...services]) {
    if (line.currency.toUpperCase() !== offerCurrency) {
      return { ok: false, error: 'currency_mismatch' }
    }
  }

  // Re-parse every figure rather than trusting the string that arrived.
  const pricedGoods: { itemId: string; unitPrice: string }[] = []
  for (const line of goods) {
    const amount = parseAmount(line.unitPrice)
    if (amount.value === null) return { ok: false, error: 'unreadable_amount' }
    pricedGoods.push({ itemId: line.itemId, unitPrice: amount.value })
  }

  const newServices: {
    group: ServiceGroup
    name: string
    rateBasis: string | null
    amount: string
  }[] = []
  for (const line of services) {
    const amount = parseAmount(line.amount)
    if (amount.value === null) return { ok: false, error: 'unreadable_amount' }
    newServices.push({
      group: line.group as ServiceGroup,
      name: line.name,
      rateBasis: line.rateBasis,
      amount: amount.value,
    })
  }

  try {
    const rfq = await db.rFQ.findFirst({
      where: { reference, deletedAt: null },
      select: { id: true, items: { select: { id: true } } },
    })
    if (!rfq) return { ok: false, error: 'not_found' }

    // Every priced line must belong to THIS request. An item id alone must not
    // be enough to write a price onto somebody else's quotation.
    const own = new Set(rfq.items.map((item) => item.id))
    if (pricedGoods.some((line) => !own.has(line.itemId))) {
      return { ok: false, error: 'not_found' }
    }

    await db.$transaction(async (tx) => {
      const pricing = await tx.rfqPricing.upsert({
        where: { rfqId: rfq.id },
        create: { rfqId: rfq.id, currency: offerCurrency },
        update: {},
        select: { id: true, services: { select: { sortOrder: true } } },
      })

      for (const line of pricedGoods) {
        await tx.rFQItem.update({
          where: { id: line.itemId },
          data: { unitPrice: line.unitPrice },
        })
      }

      let sortOrder = pricing.services.reduce((max, s) => Math.max(max, s.sortOrder + 1), 0)
      for (const line of newServices) {
        await tx.rfqServiceLine.create({
          data: {
            pricingId: pricing.id,
            group: line.group,
            name: line.name,
            rateBasis: line.rateBasis,
            amount: line.amount,
            sortOrder: sortOrder++,
          },
        })
      }

      await recordAudit(
        {
          actorId: user.id,
          action: 'rfq.extraction_applied',
          entityType: 'RFQ',
          entityId: rfq.id,
          after: {
            reference,
            currency: offerCurrency,
            pricedLines: pricedGoods.length,
            addedServices: newServices.length,
          },
        },
        tx
      )
    })

    revalidatePath(`/admin/pricing/${reference}`)
    return { ok: true, pricedLines: pricedGoods.length, addedServices: newServices.length }
  } catch (error) {
    console.error('[extraction] applyExtraction failed:', error)
    return { ok: false, error: 'server' }
  }
}
