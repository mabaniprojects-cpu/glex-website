'use server'

import { z } from 'zod'
import { recordAudit } from '@/lib/audit'
import { requirePermission } from '@/lib/auth-guards'
import {
  EXTRACTION_PROMPT,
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
      error: 'validation' | 'not_found' | 'not_configured' | 'too_large' | 'unreadable' | 'server'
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

    if (
      proposal.documentKind === 'UNKNOWN' &&
      proposal.goods.length === 0 &&
      proposal.services.length === 0
    ) {
      return { ok: false, error: 'unreadable' }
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
