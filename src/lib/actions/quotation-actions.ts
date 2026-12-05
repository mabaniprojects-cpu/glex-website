'use server'

import { QuotationScope, RfqStatus, RfqWorkflowStage } from '@prisma/client'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { recordAudit } from '@/lib/audit'
import { requirePermission } from '@/lib/auth-guards'
import { db } from '@/lib/db'
import { attachGeneratedQuotationPdf } from '@/lib/quotation-document'
import { computeDeliveryTotals, computeTotals } from '@/lib/quotation-pricing'
import { can } from '@/lib/rbac'
import { nextReference, REFERENCE_SCOPES } from '@/lib/references'
import { fromDateTimeLocalInput, quotationItemCode } from '@/lib/utils'

/**
 * The staff side of an RFQ conversation: issuing quotations and replying to
 * the client.
 *
 * A quotation is a commercial offer, so it is issued in one transaction with
 * its reference, its priced lines, its activity record and its audit entry — a
 * reference must never exist without the offer it names, and vice versa.
 *
 * The figures are a SNAPSHOT of whatever the pricing panel held at this
 * moment, copied rather than referenced. Re-pricing the RFQ afterwards, for a
 * revision, must not retroactively change what a client was already sent.
 *
 * An offer can still be sent as a hand-built document with no figures at all:
 * that is the path every quotation took before this existed, and an uploaded
 * file still wins over a generated one.
 */

export type QuotationActionResult =
  | { ok: true; reference?: string }
  | { ok: false; error: 'validation' | 'not_found' | 'closed' | 'not_approved' | 'server' }

const issueSchema = z.object({
  reference: z.string().trim().min(3).max(40),
  /** The uploaded offer document. Optional so a figure can be sent by hand. */
  fileId: z.union([z.literal(''), z.string().uuid()]).optional(),
  currency: z.string().trim().length(3).default('SAR'),
  notes: z.string().trim().max(2000).optional(),
  validUntil: z
    .union([z.literal(''), z.string().max(40)])
    .optional()
    .transform((value) => fromDateTimeLocalInput(value)),
})

export async function issueQuotation(input: unknown): Promise<QuotationActionResult> {
  const user = await requirePermission('rfq:quote')

  const parsed = issueSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: 'validation' }

  const { reference, fileId, currency, notes, validUntil } = parsed.data

  // An offer that has already lapsed cannot be sent as a live one.
  if (validUntil && validUntil.getTime() <= Date.now()) {
    return { ok: false, error: 'validation' }
  }

  const rfq = await db.rFQ.findFirst({
    where: { reference, deletedAt: null },
    select: {
      id: true,
      status: true,
      workflowStage: true,
      items: {
        orderBy: { sortOrder: 'asc' },
        select: {
          id: true,
          name: true,
          quantity: true,
          unit: true,
          brand: true,
          specification: true,
          unitPrice: true,
          itemCode: true,
          sortOrder: true,
          // Read so the codes can be FROZEN onto the quotation line below.
          product: { select: { hsCode: true, glexCode: true } },
        },
      },
      pricing: { include: { services: { orderBy: { sortOrder: 'asc' } } } },
      _count: { select: { quotations: true } },
    },
  })
  if (!rfq) return { ok: false, error: 'not_found' }

  /**
   * The internal process ends here, and this is the gate that makes it real:
   * a quotation may only be sent from READY_TO_SEND, the stage an approval
   * produces. Without it, anyone holding `rfq:quote` could send an unapproved
   * offer straight from the pricing stage and the approval step would be
   * decoration.
   *
   * Whoever may approve may also send — that is the same authority, and it
   * leaves an administrator able to answer a client when a desk is away.
   */
  if (
    rfq.workflowStage !== RfqWorkflowStage.READY_TO_SEND &&
    rfq.workflowStage !== RfqWorkflowStage.SENT &&
    !can(user.role, 'rfq:approve')
  ) {
    return { ok: false, error: 'not_approved' }
  }

  if (
    rfq.status === RfqStatus.CANCELLED ||
    rfq.status === RfqStatus.REJECTED ||
    rfq.status === RfqStatus.EXPIRED
  ) {
    return { ok: false, error: 'closed' }
  }

  // A referenced file must exist, or the client gets a download that 404s.
  if (fileId) {
    const file = await db.storedFile.findUnique({ where: { id: fileId }, select: { id: true } })
    if (!file) return { ok: false, error: 'validation' }
  }

  /**
   * The figures, as they stand right now.
   *
   * Lines with no price are simply absent from the offer rather than quoted at
   * zero — a line priced at nothing is a line given away. The pricing panel
   * will not let an offer be issued while any line is unpriced, so this is the
   * belt to that braces.
   */
  const pricing = rfq.pricing
  const lines = rfq.items.map((item) => ({
    quantity: Number(item.quantity),
    unitPrice: item.unitPrice === null ? null : Number(item.unitPrice),
  }))
  const totals = computeTotals(lines, {
    freightAmount: pricing?.freightAmount === undefined ? null : Number(pricing.freightAmount ?? 0),
    insuranceAmount:
      pricing?.insuranceAmount === undefined ? null : Number(pricing.insuranceAmount ?? 0),
    otherCharges: pricing?.otherCharges === undefined ? null : Number(pricing.otherCharges ?? 0),
    vatRate: pricing ? Number(pricing.vatRate) : 0,
    marginRate: pricing ? Number(pricing.marginRate) : 0,
  })

  /**
   * A delivery offer is priced by its charges instead. There are no lines to
   * leave unpriced, so what makes it issuable is simply having charges on it:
   * an empty rate sheet is not an offer.
   */
  const deliveryOnly = pricing?.quotationScope === 'DELIVERY_ONLY'
  const deliveryTotals = computeDeliveryTotals(
    (pricing?.services ?? []).map((service) => ({ amount: Number(service.amount) })),
    {
      vatRate: pricing ? Number(pricing.vatRate) : 0,
      marginRate: pricing ? Number(pricing.marginRate) : 0,
    }
  )

  // Priced only when EVERY line carries a price. A partly priced offer is a
  // mistake, not a discount.
  const isPriced = deliveryOnly
    ? Boolean(pricing) && (pricing?.services.length ?? 0) > 0
    : Boolean(pricing) && totals.isComplete
  // The pricing panel owns the currency once it has been used, so the two
  // cannot drift apart and print one code beside another's figures.
  const offerCurrency = (pricing?.currency ?? currency).toUpperCase()

  try {
    const created = await db.$transaction(async (tx) => {
      const quotationRef = await nextReference(tx, REFERENCE_SCOPES.QUOTATION)

      const row = await tx.quotation.create({
        data: {
          rfqId: rfq.id,
          reference: quotationRef,
          // Revisions are numbered rather than overwritten, so a superseded
          // offer stays on the record.
          version: rfq._count.quotations + 1,
          fileId: fileId || null,
          currency: offerCurrency,
          notes: notes || null,
          validUntil,
          // Issued and sent are the same act here; there is no draft state.
          sentAt: new Date(),

          ...(isPriced && deliveryOnly
            ? {
                // A rate sheet, frozen. No goods subtotal and no carriage
                // added to it: the carriage IS the offer.
                quotationScope: QuotationScope.DELIVERY_ONLY,
                routeOrigin: pricing!.routeOrigin,
                routeScope: pricing!.routeScope,
                portOfLoading: pricing!.portOfLoading,
                equipment: pricing!.equipment,
                servicesSubtotal: deliveryTotals.servicesSubtotal,
                vatRate: Number(pricing!.vatRate),
                vatAmount: deliveryTotals.vatAmount,
                totalAmount: deliveryTotals.total,
                incoterm: pricing!.incoterm,
                incotermPlace: pricing!.incotermPlace,
                paymentTerms: pricing!.paymentTerms,
                leadTimeDays: pricing!.leadTimeDays,
                documentLanguage: pricing!.documentLanguage,
                marginRate: Number(pricing!.marginRate),
                services: {
                  create: pricing!.services.map((service, index) => ({
                    group: service.group,
                    name: service.name,
                    rateBasis: service.rateBasis,
                    // What the carrier charges us plus the margin. The cost
                    // stays on the draft and never leaves the building.
                    amount: deliveryTotals.sellingAmounts[index]!,
                    sortOrder: service.sortOrder,
                  })),
                },
              }
            : {}),
          ...(isPriced && !deliveryOnly
            ? {
                quotationScope: QuotationScope.FULL,
                goodsSubtotal: totals.goodsSubtotal,
                freightAmount: totals.freightAmount,
                insuranceAmount: totals.insuranceAmount,
                otherCharges: totals.otherCharges,
                otherChargesLabel: pricing!.otherChargesLabel,
                vatRate: Number(pricing!.vatRate),
                vatAmount: totals.vatAmount,
                totalAmount: totals.total,
                incoterm: pricing!.incoterm,
                incotermPlace: pricing!.incotermPlace,
                paymentTerms: pricing!.paymentTerms,
                leadTimeDays: pricing!.leadTimeDays,
                // Frozen with the figures. Rebuilding the document a year
                // later must produce the language the client was sent, not
                // whatever the draft has drifted to since.
                documentLanguage: pricing!.documentLanguage,
                // Kept so the commercial result can be read back later. Like
                // the draft it came from, it is never printed.
                marginRate: Number(pricing!.marginRate),
                lines: {
                  create: rfq.items.map((item, index) => ({
                    rfqItemId: item.id,
                    description: item.name,
                    quantity: item.quantity,
                    unit: item.unit,
                    // Base plus margin. The entered price is what the goods
                    // cost us and must not leave the building; what is frozen
                    // here is what the client is charged.
                    unitPrice: totals.sellingPrices[index]!,
                    lineTotal: totals.lineTotals[index]!,
                    commodityCode: item.product?.hsCode ?? null,
                    itemCode: quotationItemCode(item),
                    sortOrder: item.sortOrder,
                  })),
                },
              }
            : {}),
        },
        select: { id: true, reference: true, version: true },
      })

      await tx.rFQ.update({
        where: { id: rfq.id },
        data: { status: RfqStatus.QUOTATION_SENT, workflowStage: RfqWorkflowStage.SENT },
      })

      await tx.rFQActivity.create({
        data: {
          rfqId: rfq.id,
          actorId: user.id,
          action: 'QUOTATION_SENT',
          fromStatus: rfq.status,
          toStatus: RfqStatus.QUOTATION_SENT,
          metadata: { quotation: row.reference, version: row.version },
        },
      })

      await recordAudit(
        {
          actorId: user.id,
          action: 'rfq.quotation_issued',
          entityType: 'Quotation',
          entityId: row.id,
          after: {
            rfq: reference,
            quotation: row.reference,
            version: row.version,
            // The figure that was actually offered belongs in the audit record:
            // unlike a draft, this one was sent to a customer.
            ...(isPriced ? { total: totals.total, currency: offerCurrency } : {}),
          },
        },
        tx
      )

      return row
    })

    /**
     * The document is rendered AFTER the offer is committed, not inside the
     * transaction.
     *
     * It needs the reference, which is allocated in there, and it writes to
     * object storage — holding a database transaction open across a network
     * write to S3 is how a busy table ends up locked. If rendering fails the
     * quotation still exists, correctly numbered and recorded, with no file
     * attached; that is recoverable, and the panel offers to generate it
     * again. The reverse — a stored document belonging to no quotation —
     * would not be.
     *
     * An uploaded file always wins: if someone attached their own document,
     * that is the offer, and generating a second one would be presumptuous.
     */
    if (isPriced && !fileId) {
      await attachGeneratedQuotationPdf(created.reference, user.id)
    }

    revalidateRfq()
    return { ok: true, reference: created.reference }
  } catch (error) {
    console.error('[quotations] Issue failed:', error)
    return { ok: false, error: 'server' }
  }
}

/**
 * Builds the document for a quotation that already exists.
 *
 * The recovery path for an offer whose PDF failed to render or store, and the
 * way to pick up a corrected letterhead without issuing a new version. It does
 * not touch the figures: a regenerated document is the same offer, printed
 * again. Changing an offer means issuing a revision.
 */
export async function regenerateQuotationDocument(input: unknown): Promise<QuotationActionResult> {
  const user = await requirePermission('rfq:quote')

  const parsed = z.object({ reference: z.string().trim().min(3).max(40) }).safeParse(input)
  if (!parsed.success) return { ok: false, error: 'validation' }

  const result = await attachGeneratedQuotationPdf(parsed.data.reference, user.id)
  if (!result.ok) {
    return {
      ok: false,
      // An unpriced offer has nothing to print. That is a statement about the
      // quotation, not a server fault, so it must not be reported as one.
      error: result.error === 'not_priced' ? 'validation' : result.error,
    }
  }

  await recordAudit({
    actorId: user.id,
    action: 'rfq.quotation_document_regenerated',
    entityType: 'Quotation',
    entityId: result.fileId,
    after: { quotation: parsed.data.reference },
  })

  revalidateRfq()
  return { ok: true, reference: parsed.data.reference }
}

// --- Staff reply ------------------------------------------------------------

const replySchema = z.object({
  reference: z.string().trim().min(3).max(40),
  body: z.string().trim().min(2).max(4000),
  /**
   * Whether the message stays inside GLEX.
   *
   * Explicit rather than defaulted, so writing to the client is always a
   * deliberate act and an internal note can never become one by omission.
   */
  isInternal: z.boolean(),
})

export async function replyOnRfqAsStaff(input: unknown): Promise<QuotationActionResult> {
  const user = await requirePermission('rfq:manage')

  const parsed = replySchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: 'validation' }

  const { reference, body, isInternal } = parsed.data

  const rfq = await db.rFQ.findFirst({
    where: { reference, deletedAt: null },
    select: { id: true },
  })
  if (!rfq) return { ok: false, error: 'not_found' }

  try {
    await db.$transaction(async (tx) => {
      await tx.rFQMessage.create({
        data: { rfqId: rfq.id, authorId: user.id, body, isInternal },
      })

      await tx.rFQActivity.create({
        data: {
          rfqId: rfq.id,
          actorId: user.id,
          action: isInternal ? 'INTERNAL_NOTE_ADDED' : 'STAFF_REPLIED',
        },
      })

      // Only a client-visible reply is audited as outbound communication; an
      // internal note is already captured by the activity record.
      if (!isInternal) {
        await recordAudit(
          {
            actorId: user.id,
            action: 'rfq.client_message_sent',
            entityType: 'RFQ',
            entityId: rfq.id,
            after: { reference },
          },
          tx
        )
      }
    })

    revalidateRfq()
    return { ok: true }
  } catch (error) {
    console.error('[quotations] Staff reply failed:', error)
    return { ok: false, error: 'server' }
  }
}

/**
 * Both sides of the conversation.
 *
 * NOTE: revalidated by ROUTE PATTERN. An interpolated reference matches no
 * route and silently does nothing.
 */
function revalidateRfq() {
  revalidatePath('/[locale]/admin/rfqs/[reference]', 'page')
  revalidatePath('/[locale]/admin/rfqs', 'page')
  revalidatePath('/[locale]/dashboard/rfqs/[reference]', 'page')
  revalidatePath('/[locale]/dashboard/rfqs', 'page')
}
