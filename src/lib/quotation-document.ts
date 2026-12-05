import { createHash } from 'node:crypto'
import type { UnitOfMeasure } from '@prisma/client'
import arMessages from '../../messages/ar.json'
import deMessages from '../../messages/de.json'
import englishMessages from '../../messages/en.json'
import frMessages from '../../messages/fr.json'
import zhMessages from '../../messages/zh-CN.json'
import { db } from '@/lib/db'
import { isDocumentLanguage, renderQuotationPdf, type DocumentLanguage } from '@/lib/quotation-pdf'
import { getStorageProvider } from '@/lib/storage'

/**
 * Turns a saved quotation into the PDF the client receives.
 *
 * Lives apart from the server action that issues the offer because it is also
 * the recovery path: if rendering or storage failed the first time, the panel
 * can ask for the document again without re-issuing the quotation or burning
 * another reference number.
 *
 * It reads the Quotation row rather than the RFQ. The RFQ's prices are a
 * working draft that may already have moved on; the offer that was sent is
 * what must be printed, and that is the snapshot on the quotation itself.
 */

export type GenerateResult =
  { ok: true; fileId: string } | { ok: false; error: 'not_found' | 'not_priced' | 'server' }

/** Groups generated offers under their own storage prefix. */
const STORAGE_PREFIX = 'quotations/generated'

/**
 * Unit labels, read straight from the catalogues.
 *
 * Not through `getTranslations`: that needs a request context, and outside one
 * next-intl resolves to its client build and throws "getTranslations is not
 * supported in Client Components" — which is exactly what happened the first
 * time a document was generated outside a server action. A document must be
 * buildable from a script or a background job too, and reading the catalogue
 * directly keeps the single source of truth without the request.
 *
 * The unit follows the document's language: a Ton on an Arabic offer is a طن,
 * not an English word stranded in an Arabic column.
 */
const UNIT_LABELS: Record<DocumentLanguage, Record<string, string>> = {
  en: englishMessages.units,
  ar: arMessages.units,
  de: deMessages.units,
  fr: frMessages.units,
  'zh-CN': zhMessages.units,
}

function unitLabel(unit: UnitOfMeasure, language: DocumentLanguage): string {
  // Falls back to English and then to the enum name rather than printing
  // nothing: a quotation with "70 TON" is ugly, and one with "70" beside no
  // unit is a dispute.
  return UNIT_LABELS[language][unit] ?? UNIT_LABELS.en[unit] ?? unit
}

export async function attachGeneratedQuotationPdf(
  reference: string,
  actorId: string | null
): Promise<GenerateResult> {
  const quotation = await db.quotation.findUnique({
    where: { reference },
    select: {
      id: true,
      reference: true,
      version: true,
      currency: true,
      notes: true,
      validUntil: true,
      sentAt: true,
      createdAt: true,
      goodsSubtotal: true,
      freightAmount: true,
      insuranceAmount: true,
      otherCharges: true,
      otherChargesLabel: true,
      vatRate: true,
      vatAmount: true,
      totalAmount: true,
      incoterm: true,
      incotermPlace: true,
      paymentTerms: true,
      leadTimeDays: true,
      documentLanguage: true,
      quotationScope: true,
      routeOrigin: true,
      routeScope: true,
      portOfLoading: true,
      equipment: true,
      servicesSubtotal: true,
      lines: { orderBy: { sortOrder: 'asc' } },
      services: { orderBy: { sortOrder: 'asc' } },
      rfq: {
        select: {
          reference: true,
          submittedAt: true,
          guestName: true,
          guestCompany: true,
          destinationCity: true,
          destinationCountry: true,
          organization: {
            select: {
              name: true,
              address: true,
              city: true,
              country: true,
              crNumber: true,
              vatNumber: true,
            },
          },
          createdBy: { select: { name: true } },
        },
      },
    },
  })

  if (!quotation) return { ok: false, error: 'not_found' }
  // An offer with nothing on it cannot be rendered — but a delivery offer
  // legitimately has no goods lines, and its charges are what it is for.
  const priced =
    quotation.quotationScope === 'DELIVERY_ONLY'
      ? quotation.services.length > 0
      : quotation.lines.length > 0
  if (quotation.totalAmount === null || !priced) {
    return { ok: false, error: 'not_priced' }
  }

  const language = isDocumentLanguage(quotation.documentLanguage)
    ? quotation.documentLanguage
    : 'en'

  try {
    const pdf = await renderQuotationPdf({
      language,
      reference: quotation.reference,
      version: quotation.version,
      issuedAt: quotation.sentAt ?? quotation.createdAt,
      validUntil: quotation.validUntil,
      currency: quotation.currency,
      rfqReference: quotation.rfq.reference,
      rfqSubmittedAt: quotation.rfq.submittedAt,
      client: {
        company: quotation.rfq.organization?.name ?? quotation.rfq.guestCompany ?? null,
        contact: quotation.rfq.createdBy?.name ?? quotation.rfq.guestName ?? null,
        // The buyer's OWN address. Separate from the destination below,
        // because goods are routinely shipped somewhere the buyer is not.
        address: quotation.rfq.organization?.address ?? null,
        city: quotation.rfq.organization?.city ?? null,
        country: quotation.rfq.organization?.country ?? null,
        crNumber: quotation.rfq.organization?.crNumber ?? null,
        vatNumber: quotation.rfq.organization?.vatNumber ?? null,
      },
      destination: {
        city: quotation.rfq.destinationCity,
        country: quotation.rfq.destinationCountry,
      },
      lines: quotation.lines.map((line) => ({
        description: line.description,
        itemCode: line.itemCode,
        commodityCode: line.commodityCode,
        quantity: Number(line.quantity),
        unit: unitLabel(line.unit, language),
        unitPrice: Number(line.unitPrice),
        lineTotal: Number(line.lineTotal),
      })),
      goodsSubtotal: Number(quotation.goodsSubtotal ?? 0),
      freightAmount: Number(quotation.freightAmount ?? 0),
      insuranceAmount: Number(quotation.insuranceAmount ?? 0),
      otherCharges: Number(quotation.otherCharges ?? 0),
      otherChargesLabel: quotation.otherChargesLabel,
      vatRate: Number(quotation.vatRate ?? 0),
      vatAmount: Number(quotation.vatAmount ?? 0),
      total: Number(quotation.totalAmount),
      incoterm: quotation.incoterm,
      incotermPlace: quotation.incotermPlace,
      paymentTerms: quotation.paymentTerms,
      leadTimeDays: quotation.leadTimeDays,
      notes: quotation.notes,

      // Null on every offer issued before delivery-only existed, all of
      // which were full quotations.
      scope: quotation.quotationScope ?? 'FULL',
      route:
        quotation.quotationScope === 'DELIVERY_ONLY'
          ? {
              origin: quotation.routeOrigin,
              scope: quotation.routeScope,
              portOfLoading: quotation.portOfLoading,
              equipment: quotation.equipment,
            }
          : null,
      services: quotation.services.map((service) => ({
        group: service.group,
        name: service.name,
        rateBasis: service.rateBasis,
        amount: Number(service.amount),
      })),
      servicesSubtotal: Number(quotation.servicesSubtotal ?? 0),
    })

    // The reference is unique and carries the revision, so regenerating
    // overwrites rather than littering storage with near-identical documents.
    const key = `${STORAGE_PREFIX}/${quotation.reference}.pdf`
    const provider = getStorageProvider()
    await provider.put({ key, body: pdf, contentType: 'application/pdf' })

    const fileId = await db.$transaction(async (tx) => {
      /**
       * Upsert, not create.
       *
       * `StoredFile.key` is unique and the key is derived from the quotation
       * reference, so a second generation of the same offer collided on it —
       * regeneration, the whole point of this function, failed with a unique
       * constraint violation. Reusing the row is also the correct outcome: it
       * is the same document at the same key, and the quotation already points
       * at it, so nothing downstream has to be re-linked.
       */
      const stored = await tx.storedFile.upsert({
        where: { key },
        create: {
          key,
          originalName: `${quotation.reference}.pdf`,
          mimeType: 'application/pdf',
          size: pdf.length,
          checksum: createHash('sha256').update(pdf).digest('hex'),
          provider: provider.name,
          uploadedById: actorId,
          // Generated by GLEX from its own data, so there is nothing to scan
          // and saying "not scanned" would misrepresent the risk.
          scannedAt: new Date(),
          scanResult: 'generated_internally',
        },
        update: {
          size: pdf.length,
          checksum: createHash('sha256').update(pdf).digest('hex'),
          provider: provider.name,
          // Clears a soft delete: the file is demonstrably here again.
          deletedAt: null,
        },
        select: { id: true },
      })

      await tx.quotation.update({
        where: { id: quotation.id },
        data: { fileId: stored.id },
      })

      return stored.id
    })

    return { ok: true, fileId }
  } catch (error) {
    console.error('[quotation-document] Generation failed for', reference, error)
    return { ok: false, error: 'server' }
  }
}
