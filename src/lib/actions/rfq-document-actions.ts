'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { recordAudit } from '@/lib/audit'
import { requirePermission } from '@/lib/auth-guards'
import { db } from '@/lib/db'
import { ATTACHMENT_KINDS, DEFAULT_ATTACHMENT_KIND } from '@/lib/rfq-attachment-kinds'

/**
 * Supplier and forwarder documents attached to a request.
 *
 * The desk drops the quotation it was sent - Bahra's offer, a forwarder's rate
 * sheet - against the RFQ it belongs to, so the figures being typed can be
 * checked against their source without leaving the screen.
 *
 * `RFQAttachment` already existed in the schema and was wired to nothing; this
 * is what it was for.
 *
 * Everything here sits behind `rfq:quote`. A supplier's prices are the most
 * commercially sensitive thing GLEX holds, and a staff login alone is not
 * enough to read them.
 */

export type DocumentActionResult =
  { ok: true } | { ok: false; error: 'validation' | 'not_found' | 'server' }

const attachSchema = z.object({
  reference: z.string().trim().min(3).max(40),
  fileId: z.string().uuid(),
  /** Which box it was dropped in; see `@/lib/rfq-attachment-kinds`. */
  kind: z.enum(ATTACHMENT_KINDS).default(DEFAULT_ATTACHMENT_KIND),
})

export async function attachRfqDocument(input: unknown): Promise<DocumentActionResult> {
  const user = await requirePermission('rfq:quote')

  const parsed = attachSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: 'validation' }

  const { reference, fileId, kind } = parsed.data

  try {
    const rfq = await db.rFQ.findFirst({
      where: { reference, deletedAt: null },
      select: { id: true },
    })
    if (!rfq) return { ok: false, error: 'not_found' }

    // The file must exist and must not already be claimed elsewhere. An
    // unchecked id here would let any uploaded file be bound to any request.
    const file = await db.storedFile.findFirst({
      where: { id: fileId, deletedAt: null },
      select: { id: true, originalName: true, uploadedById: true },
    })
    if (!file) return { ok: false, error: 'not_found' }

    /**
     * Scoped to the box as well as the file.
     *
     * One document can be both: Richardson Supply's sheet prices three kit
     * lines and then charges for the air freight that moves them. Letting the
     * same file sit in both boxes is how the desk uses each half of it,
     * without either box having to apply figures it cannot show.
     */
    const existing = await db.rFQAttachment.findFirst({
      where: { rfqId: rfq.id, fileId, label: kind },
      select: { id: true },
    })
    if (existing) return { ok: true }

    await db.$transaction(async (tx) => {
      await tx.rFQAttachment.create({
        data: { rfqId: rfq.id, fileId, label: kind },
      })
      // The file is claimed for the request so `/api/files/[id]` stops
      // treating it as an ownerless upload.
      await tx.storedFile.update({
        where: { id: fileId },
        data: { uploadedById: file.uploadedById ?? user.id },
      })
      await recordAudit(
        {
          actorId: user.id,
          action: 'rfq.document_attached',
          entityType: 'RFQ',
          entityId: rfq.id,
          after: { reference, file: file.originalName, kind },
        },
        tx
      )
    })

    revalidatePath(`/admin/pricing/${reference}`)
    return { ok: true }
  } catch (error) {
    console.error('[rfq-documents] attachRfqDocument failed:', error)
    return { ok: false, error: 'server' }
  }
}

const removeSchema = z.object({
  reference: z.string().trim().min(3).max(40),
  attachmentId: z.string().uuid(),
})

export async function removeRfqDocument(input: unknown): Promise<DocumentActionResult> {
  const user = await requirePermission('rfq:quote')

  const parsed = removeSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: 'validation' }

  const { reference, attachmentId } = parsed.data

  try {
    // Scoped by reference as well as id: an attachment id alone must not be
    // enough to detach a document from someone else's request.
    const attachment = await db.rFQAttachment.findFirst({
      where: { id: attachmentId, rfq: { reference, deletedAt: null } },
      select: { id: true, rfqId: true, file: { select: { originalName: true } } },
    })
    if (!attachment) return { ok: false, error: 'not_found' }

    await db.$transaction(async (tx) => {
      await tx.rFQAttachment.delete({ where: { id: attachment.id } })
      await recordAudit(
        {
          actorId: user.id,
          action: 'rfq.document_removed',
          entityType: 'RFQ',
          entityId: attachment.rfqId,
          before: { reference, file: attachment.file.originalName },
        },
        tx
      )
    })

    revalidatePath(`/admin/pricing/${reference}`)
    return { ok: true }
  } catch (error) {
    console.error('[rfq-documents] removeRfqDocument failed:', error)
    return { ok: false, error: 'server' }
  }
}
