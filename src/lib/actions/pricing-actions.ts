'use server'

import { Incoterm, QuotationScope, RfqStatus, ServiceGroup } from '@prisma/client'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { isZeroAmount, parseAmount } from '@/lib/ai/document-extraction'
import { recordAudit } from '@/lib/audit'
import { requirePermission } from '@/lib/auth-guards'
import { db } from '@/lib/db'
import { DOCUMENT_LANGUAGES } from '@/lib/quotation-pdf'
import { roundUnitPrice } from '@/lib/quotation-pricing'

/**
 * Pricing an RFQ.
 *
 * This is the DRAFT side of a quotation: the figures sales is working on,
 * saved as often as they like and visible only inside GLEX. Issuing an offer
 * is a separate, deliberate act in `quotation-actions.ts`, which freezes a
 * copy of whatever this holds at that moment.
 *
 * Nothing written here reaches the client. `getMyRfq` withholds the draft
 * price field by name, and a test enforces that.
 */

export type PricingActionResult =
  { ok: true } | { ok: false; error: 'validation' | 'not_found' | 'closed' | 'server' }

/** An amount as typed. Empty means "not set", which is not the same as zero. */
const optionalAmount = z
  .union([z.literal(''), z.coerce.number().nonnegative().max(99_999_999_999.99)])
  .optional()
  .transform((value) => (value === '' || value === undefined ? null : value))

/**
 * A unit price as typed, rounded to the four places Decimal(16,4) keeps.
 *
 * Rounded here rather than left to Postgres so that what the form totalled is
 * what the database stores: a fifth decimal would be rounded away on insert,
 * and the offer would then disagree with the figures sales had just checked.
 */
const optionalUnitPrice = z
  .union([z.literal(''), z.coerce.number().nonnegative().max(99_999_999_999.9999)])
  .optional()
  .transform((value) => (value === '' || value === undefined ? null : roundUnitPrice(value)))

const lineSchema = z.object({
  itemId: z.string().uuid(),
  unitPrice: optionalUnitPrice,
})

/** One charge on a delivery offer, as the desk types it: cost, not price. */
const serviceSchema = z.object({
  group: z.nativeEnum(ServiceGroup),
  name: z.string().trim().min(1).max(160),
  rateBasis: z.string().trim().max(60).optional(),
  amount: z.coerce.number().nonnegative().max(99_999_999_999.99),
})

const pricingSchema = z.object({
  reference: z.string().trim().min(3).max(40),
  currency: z.string().trim().length(3),
  /**
   * The one foreign currency this offer converts from, and the rate.
   *
   * A job buys materials in riyals and the freight that moves them in
   * dollars, so one side of nearly every offer arrives in the wrong money.
   * The rate is typed by the desk rather than fetched: GLEX converts at
   * whatever its bank gives it, and a rate this system invented would
   * understate every cost it touched.
   */
  exchangeRateFrom: z.string().trim().length(3).optional().or(z.literal('')),
  exchangeRate: z.string().trim().max(24).optional().or(z.literal('')),
  // The language the PDF will be written in. Validated against the site’s
  // own locale list, so a hand-posted value cannot ask for a font we do not
  // ship.
  documentLanguage: z.enum(DOCUMENT_LANGUAGES),
  lines: z.array(lineSchema).max(200),
  freightAmount: optionalAmount,
  insuranceAmount: optionalAmount,
  otherCharges: optionalAmount,
  otherChargesLabel: z.string().trim().max(80).optional(),
  // A percentage, not a fraction. 0 is the common answer and a valid one.
  vatRate: z.coerce.number().min(0).max(100),
  /**
   * Margin as a percentage. Capped at 1000 rather than 100: a margin is a
   * markup on cost, not a share of the price, so it may legitimately exceed
   * a hundred per cent, and the cap exists only to stop a fat finger.
   */
  marginRate: z.coerce.number().min(0).max(1000),
  incoterm: z.union([z.literal(''), z.nativeEnum(Incoterm)]).optional(),
  incotermPlace: z.string().trim().max(120).optional(),
  paymentTerms: z.string().trim().max(300).optional(),
  leadTimeDays: z
    .union([z.literal(''), z.coerce.number().int().min(0).max(3650)])
    .optional()
    .transform((value) => (value === '' || value === undefined ? null : value)),

  /** FULL prints the goods; DELIVERY_ONLY prints the rate sheet instead. */
  quotationScope: z.nativeEnum(QuotationScope).default(QuotationScope.FULL),
  routeOrigin: z.string().trim().max(120).optional(),
  routeScope: z.string().trim().max(120).optional(),
  portOfLoading: z.string().trim().max(120).optional(),
  equipment: z.string().trim().max(80).optional(),
  services: z.array(serviceSchema).max(60),
})

export async function saveRfqPricing(input: unknown): Promise<PricingActionResult> {
  const user = await requirePermission('rfq:quote')

  const parsed = pricingSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: 'validation' }

  const data = parsed.data

  /**
   * The rate, kept whole or discarded whole.
   *
   * A currency with no rate beside it, or a rate with no currency, would sit
   * in the record meaning nothing and quietly fail to convert anything. The
   * pair is only stored when both halves are present and the rate is a
   * positive number; anything else clears both, and the desk sees the
   * mismatch refused again rather than converted at a figure nobody set.
   *
   * A rate pointing at the offer's own currency is also cleared: converting
   * SAR into SAR at 3.75 is not a rate, it is an error waiting to be applied.
   */
  const rateValue = parseAmount(data.exchangeRate ?? '')
  const rateFrom = (data.exchangeRateFrom ?? '').toUpperCase()
  const usable =
    rateFrom !== '' &&
    rateFrom !== data.currency.toUpperCase() &&
    rateValue.value !== null &&
    !isZeroAmount(rateValue.value) &&
    !rateValue.value.startsWith('-')
  const fx = usable ? { from: rateFrom, rate: rateValue.value } : { from: null, rate: null }

  const rfq = await db.rFQ.findFirst({
    where: { reference: data.reference, deletedAt: null },
    select: {
      id: true,
      status: true,
      items: { select: { id: true } },
    },
  })
  if (!rfq) return { ok: false, error: 'not_found' }

  if (
    rfq.status === RfqStatus.CANCELLED ||
    rfq.status === RfqStatus.REJECTED ||
    rfq.status === RfqStatus.EXPIRED
  ) {
    return { ok: false, error: 'closed' }
  }

  /**
   * Every line must belong to THIS RFQ.
   *
   * The ids arrive from the browser, so without this check a staff member
   * could price another client's RFQ by editing one field in the request.
   */
  const ownIds = new Set(rfq.items.map((item) => item.id))
  if (data.lines.some((line) => !ownIds.has(line.itemId))) {
    return { ok: false, error: 'validation' }
  }

  try {
    await db.$transaction(async (tx) => {
      for (const line of data.lines) {
        await tx.rFQItem.update({
          where: { id: line.itemId },
          data: { unitPrice: line.unitPrice },
        })
      }

      await tx.rfqPricing.upsert({
        where: { rfqId: rfq.id },
        create: {
          rfqId: rfq.id,
          currency: data.currency.toUpperCase(),
          exchangeRateFrom: fx.from,
          exchangeRate: fx.rate,
          documentLanguage: data.documentLanguage,
          freightAmount: data.freightAmount,
          insuranceAmount: data.insuranceAmount,
          otherCharges: data.otherCharges,
          otherChargesLabel: data.otherChargesLabel || null,
          vatRate: data.vatRate,
          marginRate: data.marginRate,
          incoterm: data.incoterm || null,
          incotermPlace: data.incotermPlace || null,
          paymentTerms: data.paymentTerms || null,
          leadTimeDays: data.leadTimeDays,
          quotationScope: data.quotationScope,
          routeOrigin: data.routeOrigin || null,
          routeScope: data.routeScope || null,
          portOfLoading: data.portOfLoading || null,
          equipment: data.equipment || null,
          updatedById: user.id,
        },
        update: {
          currency: data.currency.toUpperCase(),
          exchangeRateFrom: fx.from,
          exchangeRate: fx.rate,
          documentLanguage: data.documentLanguage,
          freightAmount: data.freightAmount,
          insuranceAmount: data.insuranceAmount,
          otherCharges: data.otherCharges,
          otherChargesLabel: data.otherChargesLabel || null,
          vatRate: data.vatRate,
          marginRate: data.marginRate,
          incoterm: data.incoterm || null,
          incotermPlace: data.incotermPlace || null,
          paymentTerms: data.paymentTerms || null,
          leadTimeDays: data.leadTimeDays,
          quotationScope: data.quotationScope,
          routeOrigin: data.routeOrigin || null,
          routeScope: data.routeScope || null,
          portOfLoading: data.portOfLoading || null,
          equipment: data.equipment || null,
          updatedById: user.id,
        },
      })

      /**
       * Replaced wholesale rather than reconciled row by row.
       *
       * A rate sheet is short, and the desk reorders and renames charges as
       * a forwarder's offer is read off. Matching rows up by id would buy
       * nothing here and would quietly keep a charge the desk had deleted.
       * The draft has no history worth preserving; the issued offer, which
       * does, is a separate frozen copy.
       */
      const saved = await tx.rfqPricing.findUniqueOrThrow({
        where: { rfqId: rfq.id },
        select: { id: true },
      })
      await tx.rfqServiceLine.deleteMany({ where: { pricingId: saved.id } })
      if (data.services.length > 0) {
        await tx.rfqServiceLine.createMany({
          data: data.services.map((service, index) => ({
            pricingId: saved.id,
            group: service.group,
            name: service.name,
            rateBasis: service.rateBasis || null,
            amount: service.amount,
            sortOrder: index,
          })),
        })
      }

      /**
       * Audited, but the figures are not copied into the audit row.
       *
       * A draft is saved over and over while an offer is worked out; writing
       * every intermediate price into the audit log would turn it into a
       * pricing history nobody asked for. What matters is who touched the
       * commercial terms of which RFQ, and when.
       */
      await recordAudit(
        {
          actorId: user.id,
          action: 'rfq.pricing_saved',
          entityType: 'RFQ',
          entityId: rfq.id,
          after: { reference: data.reference, currency: data.currency.toUpperCase() },
        },
        tx
      )
    })

    // Staff pages only. The client's view of this RFQ is unchanged by pricing,
    // and revalidating it would be a lie about what happened.
    revalidatePath('/[locale]/admin/rfqs/[reference]', 'page')
    return { ok: true }
  } catch (error) {
    console.error('[pricing] Save failed:', error)
    return { ok: false, error: 'server' }
  }
}
