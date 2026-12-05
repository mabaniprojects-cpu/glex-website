'use server'

import { RfqStatus, RfqWorkflowStage } from '@prisma/client'
import { revalidatePath } from 'next/cache'
import { recordAudit } from '@/lib/audit'
import { requirePermission } from '@/lib/auth-guards'
import { db } from '@/lib/db'
import { nextReference } from '@/lib/references'
import { directQuotationSchema, type DirectQuotationInput } from '@/lib/validation/rfq'

/**
 * Raising a quotation for a client who never sent a request.
 *
 * Most offers answer an RFQ from the website. Some do not: a client
 * telephones, emails, or is met at a trade fair, and sales needs to put an
 * offer in front of them the same day.
 *
 * The offer is still built on an RFQ record, because that is where the goods
 * live — a quotation prices a list of items going to a destination, and
 * `Quotation.rfqId` is not nullable. Rather than make it so and teach every
 * downstream view to cope with an offer that belongs to nothing, this writes
 * the request sales was given verbally. The result is one pipeline: the
 * document, the finance view, shipments and the audit trail all keep working
 * without knowing how the request arrived.
 *
 * What differs from a website submission is only its provenance, and that is
 * recorded rather than hidden: the activity entry says DIRECT, and the file
 * starts at the pricing desk instead of at intake, because the desks before
 * it have nothing to add to a request sales took down itself.
 */

export type DirectQuotationResult =
  | { ok: true; reference: string }
  | { ok: false; error: 'validation' | 'server'; fields?: Record<string, string> }

export async function createDirectQuotation(
  input: DirectQuotationInput
): Promise<DirectQuotationResult> {
  // The same permission that prices an offer and issues one. Somebody who may
  // not quote may not conjure a request to quote against either.
  const user = await requirePermission('rfq:quote')

  const parsed = directQuotationSchema.safeParse(input)
  if (!parsed.success) {
    const fields: Record<string, string> = {}
    for (const issue of parsed.error.issues) {
      const key = issue.path.join('.')
      if (key) fields[key] = issue.message
    }
    return { ok: false, error: 'validation', fields }
  }
  const data = parsed.data

  try {
    // An organization id from the form is re-read rather than trusted: a
    // hand-posted payload must not be able to attach an offer to a company
    // that is deleted, or to one that is not a client at all.
    const organization = data.organizationId
      ? await db.organization.findFirst({
          where: { id: data.organizationId, deletedAt: null },
          select: { id: true, name: true, country: true, city: true },
        })
      : null
    if (data.organizationId && !organization) {
      return { ok: false, error: 'validation', fields: { organizationId: 'not_found' } }
    }

    // Catalogue lines are re-read for the same reason they are on the public
    // form: a product id must name a product that exists and is visible.
    const catalogueIds = data.items
      .map((item) => item.productId)
      .filter((id): id is string => Boolean(id))
    const products = catalogueIds.length
      ? await db.product.findMany({
          where: { id: { in: catalogueIds }, isVisible: true, deletedAt: null },
          select: { id: true, name: true },
        })
      : []
    const productById = new Map(products.map((product) => [product.id, product]))

    const reference = await db.$transaction(async (tx) => {
      const ref = await nextReference(tx, 'RFQ')

      const rfq = await tx.rFQ.create({
        data: {
          reference: ref,
          status: RfqStatus.SUBMITTED,
          // Not a guest: a member of staff raised this and stands behind the
          // contact details, so there is no email for a client to verify.
          isGuest: false,
          emailVerified: true,
          guestCompany: organization ? null : data.clientCompany || null,
          guestName: data.clientName || null,
          guestEmail: data.clientEmail || null,
          guestPhone: data.clientPhone || null,

          // Who took the request down, so the file has an owner from the
          // start. `createdById` stays null: that field means the client who
          // submitted it, and no client did.
          assigneeId: user.id,
          organizationId: organization?.id ?? null,

          destinationCountry: data.destinationCountry,
          destinationCity: data.destinationCity || null,
          destinationPort: data.destinationPort || null,
          incoterm: data.incoterm || null,
          requiredDeliveryDate: data.requiredDeliveryDate
            ? new Date(data.requiredDeliveryDate)
            : null,
          projectName: data.projectName || null,
          notes: data.notes || null,

          submittedAt: new Date(),
          // Straight to the pricing desk. Intake and sourcing exist to turn a
          // client's words into a priceable list, and sales has just done that.
          workflowStage: RfqWorkflowStage.PRICING,

          items: {
            create: data.items.map((item, index) => ({
              productId: item.productId && productById.has(item.productId) ? item.productId : null,
              name: item.productId
                ? (productById.get(item.productId)?.name ?? item.name)
                : item.name,
              quantity: item.quantity,
              unit: item.unit,
              brand: item.brand || null,
              // Left null on a catalogue line so the code resolves from the
              // product at issue, and keeps resolving if the catalogue is
              // recoded before the offer goes out.
              itemCode: item.itemCode?.trim() || null,
              specification: item.specification || null,
              sortOrder: index,
            })),
          },

          activities: {
            create: [
              {
                actorId: user.id,
                action: 'SUBMITTED',
                toStatus: RfqStatus.SUBMITTED,
                // How it reached us, so nobody later reads this as a website
                // submission and wonders why intake never saw it.
                metadata: { source: 'direct' },
              },
            ],
          },
        },
        select: { id: true, reference: true },
      })

      await recordAudit(
        {
          actorId: user.id,
          action: 'rfq.created_direct',
          entityType: 'RFQ',
          entityId: rfq.id,
          after: {
            reference: rfq.reference,
            client: organization?.name ?? data.clientCompany ?? data.clientName ?? null,
            destinationCountry: data.destinationCountry,
            items: data.items.length,
          },
        },
        tx
      )

      return rfq.reference
    })

    revalidatePath('/admin/pricing')
    revalidatePath('/admin/rfqs')
    return { ok: true, reference }
  } catch {
    return { ok: false, error: 'server' }
  }
}
