'use server'

import { UnitOfMeasure, type ServiceGroup } from '@prisma/client'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { recordAudit } from '@/lib/audit'
import { requirePermission } from '@/lib/auth-guards'
import {
  CHARGE_DESTINATIONS,
  convertToOffer,
  convertUnitPrice,
  EXTRACTION_PROMPT,
  filedAsNote,
  parseAmount,
  SERVICE_GROUPS,
  extractionSchema,
  sumToTwoDecimals,
  toProposal,
  type ChargeDestination,
  type ExchangeRate,
  type ExtractionProposal,
} from '@/lib/ai/document-extraction'
import { db } from '@/lib/db'
import { env, isAiConfigured } from '@/lib/env'
import { ATTACHMENT_KINDS, DEFAULT_ATTACHMENT_KIND } from '@/lib/rfq-attachment-kinds'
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
  /** Which box it is being read from; see `filedAsNote`. */
  kind: z.enum(ATTACHMENT_KINDS).default(DEFAULT_ATTACHMENT_KIND),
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
  const { reference, attachmentId, kind } = parsedInput.data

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
              text:
                'Transcribe this supplier or freight quotation. Copy every figure exactly as printed. Leave null anything the document does not state.\n\n' +
                filedAsNote(kind),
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
  /**
   * Lines the request does not have yet, taken from the document.
   *
   * A supplier answers "MEP" with twenty pipe sizes, and until now those had
   * nowhere to go: the matcher correctly refused to attach them to a line
   * that means something else, and nothing could create the lines they
   * needed. These are those lines, as the document printed them.
   */
  newItems: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(200),
        quantity: z.string().trim().max(32),
        unit: z.nativeEnum(UnitOfMeasure),
        itemCode: z.string().trim().max(60).nullable(),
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
        /** Which field this charge joins on a full offer; ignored otherwise. */
        destination: z.enum(CHARGE_DESTINATIONS),
      })
    )
    .max(100),
})

export type ApplyResult =
  | {
      ok: true
      pricedLines: number
      addedLines: number
      addedServices: number
      chargeFields: number
    }
  | {
      ok: false
      error:
        | 'validation'
        | 'not_found'
        | 'currency_mismatch'
        | 'unreadable_amount'
        /** Figures that would land in the record and show nowhere on screen. */
        | 'not_applicable'
        | 'server'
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
 * Goods fill prices into lines the request already has. Where the request has
 * no such line - a client who wrote "MEP" against a supplier who answered with
 * twenty pipe sizes - the desk can have the line created from the document
 * instead, which is the only way that offer ever gets itemised. Services are
 * appended, since a forwarder's charges have no counterpart in the request.
 */
export async function applyExtraction(input: unknown): Promise<ApplyResult> {
  const user = await requirePermission('rfq:quote')

  const parsed = applySchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: 'validation' }

  const { reference, currency, goods, services, newItems } = parsed.data
  const offerCurrency = currency.toUpperCase()

  /**
   * The rate comes from the draft, never from the payload.
   *
   * The screen shows the conversion before the desk applies it, but a server
   * action is reachable directly, so a posted rate would let anyone decide
   * what a dollar is worth on an offer a client is held to. This reads the
   * rate the desk saved and converts with that, or refuses.
   */
  const draft = await db.rfqPricing.findFirst({
    where: { rfq: { reference, deletedAt: null } },
    select: { exchangeRateFrom: true, exchangeRate: true },
  })
  const exchange: ExchangeRate | null =
    draft?.exchangeRateFrom && draft.exchangeRate
      ? { from: draft.exchangeRateFrom, rate: String(draft.exchangeRate) }
      : null

  // Re-parse every figure rather than trusting the string that arrived, and
  // convert anything that did not arrive in the offer's currency.
  const pricedGoods: { itemId: string; unitPrice: string }[] = []
  for (const line of goods) {
    const amount = parseAmount(line.unitPrice)
    if (amount.value === null) return { ok: false, error: 'unreadable_amount' }
    const converted = convertUnitPrice(
      amount.value,
      line.currency.toUpperCase(),
      offerCurrency,
      exchange
    )
    if (converted === null) return { ok: false, error: 'currency_mismatch' }
    pricedGoods.push({ itemId: line.itemId, unitPrice: converted })
  }

  /**
   * Lines to create, with their figures read again here.
   *
   * A quantity the document did not state becomes 1 rather than nothing: the
   * line has to carry one for the total to mean anything, and a supplier's
   * rate sheet quoting a price per metre against a size often states no
   * quantity at all. The desk sees it on screen and corrects it where the
   * client asked for more, which is the same thing they would do having typed
   * the line themselves.
   */
  const createdLines: {
    name: string
    quantity: string
    unit: UnitOfMeasure
    itemCode: string | null
    unitPrice: string
  }[] = []
  for (const line of newItems) {
    const price = parseAmount(line.unitPrice)
    if (price.value === null) return { ok: false, error: 'unreadable_amount' }
    const converted = convertUnitPrice(
      price.value,
      line.currency.toUpperCase(),
      offerCurrency,
      exchange
    )
    if (converted === null) return { ok: false, error: 'currency_mismatch' }
    const quantity = parseAmount(line.quantity)
    createdLines.push({
      name: line.name,
      quantity: quantity.value ?? '1',
      unit: line.unit,
      itemCode: line.itemCode?.trim() || null,
      unitPrice: converted,
    })
  }

  const newServices: {
    group: ServiceGroup
    name: string
    rateBasis: string | null
    amount: string
    destination: ChargeDestination
  }[] = []
  for (const line of services) {
    const amount = parseAmount(line.amount)
    if (amount.value === null) return { ok: false, error: 'unreadable_amount' }
    const converted = convertToOffer(
      amount.value,
      line.currency.toUpperCase(),
      offerCurrency,
      exchange
    )
    if (converted === null) return { ok: false, error: 'currency_mismatch' }
    newServices.push({
      group: line.group as ServiceGroup,
      name: line.name,
      rateBasis: line.rateBasis,
      amount: converted,
      destination: line.destination,
    })
  }

  try {
    const rfq = await db.rFQ.findFirst({
      where: { reference, deletedAt: null },
      select: {
        id: true,
        items: { select: { id: true } },
        pricing: {
          select: { quotationScope: true, otherChargesLabel: true },
        },
      },
    })
    if (!rfq) return { ok: false, error: 'not_found' }

    /**
     * The same rule the two boxes enforce on screen, enforced where it counts.
     *
     * A delivery-only offer prints a rate sheet and has no goods table, so a
     * unit price applied to it would sit in the record showing nowhere. A full
     * offer prints one Freight figure and has no rate sheet, so a service line
     * added to it would do the same. Each kind of figure is refused where it
     * would be invisible rather than written and lost.
     */
    const deliveryOnly = rfq.pricing?.quotationScope === 'DELIVERY_ONLY'
    if (deliveryOnly && (pricedGoods.length > 0 || createdLines.length > 0)) {
      return { ok: false, error: 'not_applicable' }
    }

    // Every priced line must belong to THIS request. An item id alone must not
    // be enough to write a price onto somebody else's quotation.
    const own = new Set(rfq.items.map((item) => item.id))
    if (pricedGoods.some((line) => !own.has(line.itemId))) {
      return { ok: false, error: 'not_found' }
    }

    /**
     * On a full offer the charges are added up on the way in.
     *
     * Summed here rather than on the screen that proposed them: the screen's
     * arithmetic is what the desk reads, and this is what gets written. They
     * are the same function, so they agree, and a request that reached this
     * action without going past that screen still totals correctly.
     *
     * A destination nobody sent a charge for is left alone. Replacing a
     * Freight figure the desk typed is one thing - they can see it happen and
     * the review told them it would - but zeroing an Insurance field because
     * this document did not mention insurance is not something they asked for.
     */
    const charged = new Map<ChargeDestination, string[]>()
    if (!deliveryOnly) {
      for (const line of newServices) {
        charged.set(line.destination, [...(charged.get(line.destination) ?? []), line.amount])
      }
    }
    const sums = new Map<ChargeDestination, string>()
    for (const [destination, amounts] of charged) {
      sums.set(destination, sumToTwoDecimals(amounts))
    }

    /** Names the Other field, but only when the desk has not named it. */
    const otherNames = newServices
      .filter((line) => line.destination === 'OTHER')
      .map((line) => line.name)
      .join(', ')
      .slice(0, 160)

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

      // Appended after whatever is already there, so the order the supplier
      // quoted in survives and an existing line does not move under the desk.
      let lineOrder = await tx.rFQItem.count({ where: { rfqId: rfq.id } })
      for (const line of createdLines) {
        await tx.rFQItem.create({
          data: {
            rfqId: rfq.id,
            name: line.name,
            quantity: line.quantity,
            unit: line.unit,
            itemCode: line.itemCode,
            unitPrice: line.unitPrice,
            sortOrder: lineOrder++,
          },
        })
      }

      if (deliveryOnly) {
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
      } else if (sums.size > 0) {
        await tx.rfqPricing.update({
          where: { id: pricing.id },
          data: {
            ...(sums.has('FREIGHT') ? { freightAmount: sums.get('FREIGHT') } : {}),
            ...(sums.has('INSURANCE') ? { insuranceAmount: sums.get('INSURANCE') } : {}),
            ...(sums.has('OTHER') ? { otherCharges: sums.get('OTHER') } : {}),
            ...(sums.has('OTHER') && !rfq.pricing?.otherChargesLabel && otherNames
              ? { otherChargesLabel: otherNames }
              : {}),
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
            scope: deliveryOnly ? 'DELIVERY_ONLY' : 'FULL',
            pricedLines: pricedGoods.length,
            addedLines: createdLines.length,
            addedServices: deliveryOnly ? newServices.length : 0,
            charges: Object.fromEntries(sums),
          },
        },
        tx
      )
    })

    revalidatePath(`/admin/pricing/${reference}`)
    return {
      ok: true,
      pricedLines: pricedGoods.length,
      addedLines: createdLines.length,
      addedServices: deliveryOnly ? newServices.length : 0,
      chargeFields: sums.size,
    }
  } catch (error) {
    console.error('[extraction] applyExtraction failed:', error)
    return { ok: false, error: 'server' }
  }
}
