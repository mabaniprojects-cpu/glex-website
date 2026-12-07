'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { recordAudit } from '@/lib/audit'
import { requirePermission } from '@/lib/auth-guards'
import { db } from '@/lib/db'

/**
 * Removing a line from an offer being built.
 *
 * Until now a line could be created only when a request was submitted, and
 * never removed. That was survivable while the lines always came from the
 * client. It stopped being survivable once a supplier's document can add
 * twenty of them: a document dropped in the wrong box, or an old placeholder
 * nobody wants, would be permanent.
 *
 * It also unblocks the case that started this. An offer can only be issued
 * when EVERY line carries a price, so a leftover "MEP, quantity 1" sits there
 * unpriced and stops the offer going out. Pricing a line that means nothing,
 * to get past a check, is exactly the sort of invented figure this codebase
 * works to prevent.
 *
 * What is removed is the line of the OFFER. An issued quotation keeps its own
 * copies in `QuotationLine`, so nothing already sent to a client changes.
 * The removal is audited with the line as it stood, because a record of what
 * someone asked for should not be able to vanish silently.
 */

const removeSchema = z.object({
  reference: z.string().trim().min(3).max(40),
  itemId: z.string().uuid(),
})

export type RemoveLineResult =
  { ok: true; remaining: number } | { ok: false; error: 'validation' | 'not_found' | 'server' }

export async function removeRfqLine(input: unknown): Promise<RemoveLineResult> {
  const user = await requirePermission('rfq:quote')

  const parsed = removeSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: 'validation' }

  const { reference, itemId } = parsed.data

  try {
    /**
     * Scoped by reference as well as id.
     *
     * An item id on its own must never be enough to delete a line off
     * somebody else's request, the same rule the document actions follow.
     */
    const item = await db.rFQItem.findFirst({
      where: { id: itemId, rfq: { reference, deletedAt: null } },
      select: {
        id: true,
        rfqId: true,
        name: true,
        quantity: true,
        unit: true,
        unitPrice: true,
      },
    })
    if (!item) return { ok: false, error: 'not_found' }

    const remaining = await db.$transaction(async (tx) => {
      await tx.rFQItem.delete({ where: { id: item.id } })

      await recordAudit(
        {
          actorId: user.id,
          action: 'rfq.line_removed',
          entityType: 'RFQ',
          entityId: item.rfqId,
          before: {
            reference,
            name: item.name,
            quantity: String(item.quantity),
            unit: item.unit,
            // Kept because removing a PRICED line is the one worth being able
            // to reconstruct later.
            unitPrice: item.unitPrice === null ? null : String(item.unitPrice),
          },
        },
        tx
      )

      return tx.rFQItem.count({ where: { rfqId: item.rfqId } })
    })

    revalidatePath(`/admin/pricing/${reference}`)
    return { ok: true, remaining }
  } catch (error) {
    console.error('[rfq-lines] removeRfqLine failed:', error)
    return { ok: false, error: 'server' }
  }
}
