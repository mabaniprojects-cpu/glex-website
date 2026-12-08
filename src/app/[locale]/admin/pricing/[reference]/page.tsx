import { Download } from 'lucide-react'
import type { Metadata } from 'next'
import { hasLocale } from 'next-intl'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { notFound } from 'next/navigation'
import { QuotationDocumentButton } from '@/components/admin/quotation-document-button'
import { RfqPricingPanel } from '@/components/admin/rfq-pricing-panel'
import { SupplierDocumentsPanel } from '@/components/admin/supplier-documents-panel'
import { IssueQuotationForm } from '@/components/admin/rfq-quotation-controls'
import { RfqStatusBadge } from '@/components/dashboard/status-badge'
import { Link } from '@/i18n/navigation'
import { routing } from '@/i18n/routing'
import { getRfqForPricing } from '@/lib/admin'
import { requirePermission } from '@/lib/auth-guards'
import { isAiConfigured } from '@/lib/env'
import { ATTACHMENT_KINDS, attachmentKind } from '@/lib/rfq-attachment-kinds'
import { computeTotals, formatAmount } from '@/lib/quotation-pricing'
import { formatDate, quotationItemCode, rfqClientName } from '@/lib/utils'

/**
 * Where a quotation is built: one request, full width.
 *
 * Everything on this page is internal. Nothing typed here reaches the client
 * until an offer is issued by the form at the foot of it, and an issued offer
 * then appears under Quotations, which is the finance view.
 */

export const metadata: Metadata = { robots: { index: false, follow: false } }

export default async function AdminPricingWorkspacePage({
  params,
}: {
  params: Promise<{ locale: string; reference: string }>
}) {
  const { locale, reference } = await params
  if (!hasLocale(routing.locales, locale)) notFound()
  setRequestLocale(locale)

  await requirePermission('rfq:quote')

  const rfq = await getRfqForPricing(reference)
  if (!rfq) notFound()

  const t = await getTranslations('rfq')
  const admin = await getTranslations('admin')
  const units = await getTranslations('units')
  const pricing = await getTranslations('pricing')

  /**
   * Whether the saved draft is a complete offer — computed with the same
   * module the panel and the server use, so the note on the issue form cannot
   * promise a document the action will then decline to build.
   */
  /**
   * Which half of the offer is being priced.
   *
   * A delivery-only offer prints a rate sheet and has no goods table, so a
   * materials quotation has nowhere to land on it; a full offer prints one
   * Freight figure and has no rate sheet, so a forwarder's charges are added
   * up instead of listed. Both boxes need to know which they are facing.
   */
  const deliveryOnly = rfq.pricing?.quotationScope === 'DELIVERY_ONLY'

  const pricedCurrency =
    rfq.pricing &&
    computeTotals(
      rfq.items.map((item) => ({
        quantity: Number(item.quantity),
        unitPrice: item.unitPrice === null ? null : Number(item.unitPrice),
      })),
      { freightAmount: null, insuranceAmount: null, otherCharges: null, vatRate: 0 }
    ).isComplete
      ? rfq.pricing.currency
      : null

  const clientName = rfqClientName(rfq)

  return (
    <div className="space-y-8">
      <div>
        <Link
          href="/admin/pricing"
          className="text-glex-green-700 text-sm underline-offset-4 hover:underline"
        >
          ← {admin('nav.pricing')}
        </Link>

        <div className="mt-3 flex flex-wrap items-center gap-4">
          <h1 className="font-mono text-2xl font-bold sm:text-3xl" dir="ltr">
            {rfq.reference}
          </h1>
          <RfqStatusBadge status={rfq.status} label={t(`status.${rfq.status}`)} />
        </div>

        {/* The facts the price depends on, so they need not be remembered from
            the request page: who it is for, where it goes, and by when. */}
        <dl className="border-border-subtle mt-5 grid gap-x-8 gap-y-3 rounded-xl border p-5 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-glex-green-800/60">{admin('nav.clients')}</dt>
            <dd className="mt-0.5 font-medium">{clientName}</dd>
          </div>
          <div>
            <dt className="text-glex-green-800/60">{t('destination')}</dt>
            <dd className="mt-0.5 font-medium">
              {[rfq.destinationCity, rfq.destinationCountry].filter(Boolean).join(', ')}
            </dd>
          </div>
          <div>
            <dt className="text-glex-green-800/60">{t('incoterm')}</dt>
            <dd className="mt-0.5 font-medium" dir="ltr">
              {rfq.incoterm ?? '—'}
            </dd>
          </div>
          <div>
            <dt className="text-glex-green-800/60">{t('deliveryDate')}</dt>
            <dd className="mt-0.5 font-medium">
              {rfq.requiredDeliveryDate
                ? formatDate(rfq.requiredDeliveryDate, locale, { dateStyle: 'medium' })
                : '—'}
            </dd>
          </div>
        </dl>

        <Link
          href={`/admin/rfqs/${rfq.reference}` as Parameters<typeof Link>[0]['href']}
          className="text-glex-green-700 mt-3 inline-block text-sm underline-offset-4 hover:underline"
        >
          {pricing('openRequest')} →
        </Link>
      </div>

      {/* Two boxes, because an offer is bought from two kinds of company and
          the figures go to two different places. The desk says which a
          document is by dropping it in one or the other, which is the one
          moment anybody knows for certain. */}
      <div className="mt-6 grid items-start gap-4 lg:grid-cols-2">
        {ATTACHMENT_KINDS.map((kind) => (
          <SupplierDocumentsPanel
            key={kind}
            kind={kind}
            deliveryOnly={deliveryOnly}
            reference={rfq.reference}
            locale={locale}
            documents={rfq.attachments.filter(
              (attachment) => attachmentKind(attachment.label) === kind
            )}
            offerCurrency={rfq.pricing?.currency ?? null}
            exchange={
              rfq.pricing?.exchangeRateFrom && rfq.pricing.exchangeRate
                ? {
                    from: rfq.pricing.exchangeRateFrom,
                    rate: String(rfq.pricing.exchangeRate),
                  }
                : null
            }
            canExtract={isAiConfigured()}
            requestLines={rfq.items.map((item) => ({
              id: item.id,
              name: item.name,
              itemCode: quotationItemCode(item),
            }))}
          />
        ))}
      </div>

      <RfqPricingPanel
        reference={rfq.reference}
        rfqId={rfq.id}
        requestedIncoterm={rfq.incoterm}
        items={rfq.items.map((item) => ({
          id: item.id,
          name: item.name,
          // Prisma Decimals cannot cross into a client component.
          quantity: Number(item.quantity),
          unit: item.unit,
          unitLabel: units(item.unit),
          itemCode: quotationItemCode(item),
          specification: item.specification,
          brand: item.brand,
          unitPrice: item.unitPrice === null ? null : Number(item.unitPrice),
        }))}
        draft={
          rfq.pricing
            ? {
                currency: rfq.pricing.currency,
                exchangeRateFrom: rfq.pricing.exchangeRateFrom,
                exchangeRate:
                  rfq.pricing.exchangeRate === null ? null : Number(rfq.pricing.exchangeRate),
                documentLanguage: rfq.pricing.documentLanguage,
                freightAmount:
                  rfq.pricing.freightAmount === null ? null : Number(rfq.pricing.freightAmount),
                insuranceAmount:
                  rfq.pricing.insuranceAmount === null ? null : Number(rfq.pricing.insuranceAmount),
                otherCharges:
                  rfq.pricing.otherCharges === null ? null : Number(rfq.pricing.otherCharges),
                otherChargesLabel: rfq.pricing.otherChargesLabel,
                vatRate: Number(rfq.pricing.vatRate),
                marginRate: Number(rfq.pricing.marginRate),
                incoterm: rfq.pricing.incoterm,
                incotermPlace: rfq.pricing.incotermPlace,
                paymentTerms: rfq.pricing.paymentTerms,
                leadTimeDays: rfq.pricing.leadTimeDays,
                quotationScope: rfq.pricing.quotationScope,
                routeOrigin: rfq.pricing.routeOrigin,
                routeScope: rfq.pricing.routeScope,
                portOfLoading: rfq.pricing.portOfLoading,
                equipment: rfq.pricing.equipment,
                services: rfq.pricing.services.map((service) => ({
                  group: service.group,
                  name: service.name,
                  rateBasis: service.rateBasis,
                  amount: Number(service.amount),
                })),
              }
            : null
        }
      />

      <IssueQuotationForm reference={rfq.reference} pricedCurrency={pricedCurrency} />

      {/* Offers already issued on this request, newest first. */}
      <section aria-labelledby="pricing-quotations-heading">
        <h2 id="pricing-quotations-heading" className="text-xl font-bold">
          {t('quotations')}
        </h2>

        {rfq.quotations.length === 0 ? (
          <p className="text-glex-green-800/70 mt-4">{pricing('noQuotations')}</p>
        ) : (
          <ol className="mt-4 space-y-3">
            {rfq.quotations.map((quotation) => (
              <li key={quotation.id} className="border-border-subtle rounded-lg border p-4 text-sm">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <span className="font-semibold" dir="ltr">
                    {quotation.reference}
                  </span>
                  {quotation.totalAmount !== null ? (
                    <span className="font-bold tabular-nums" dir="ltr">
                      {quotation.currency} {formatAmount(Number(quotation.totalAmount))}
                    </span>
                  ) : null}
                </div>

                <div className="text-glex-green-800/70 mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                  {quotation.version > 1 ? (
                    <span>{pricing('version', { n: quotation.version })}</span>
                  ) : null}
                  {quotation.sentAt ? (
                    <span>
                      {pricing('issued')}{' '}
                      <time dateTime={quotation.sentAt.toISOString()}>
                        {formatDate(quotation.sentAt, locale, { dateStyle: 'medium' })}
                      </time>
                    </span>
                  ) : null}
                  {quotation.validUntil ? (
                    <span>
                      {t('validUntil')}{' '}
                      <time dateTime={quotation.validUntil.toISOString()}>
                        {formatDate(quotation.validUntil, locale, { dateStyle: 'medium' })}
                      </time>
                    </span>
                  ) : null}
                  {quotation.incoterm ? (
                    <span dir="ltr">
                      {[quotation.incoterm, quotation.incotermPlace].filter(Boolean).join(' ')}
                    </span>
                  ) : null}
                </div>

                {quotation.fileId ? (
                  <a
                    href={'/api/files/' + quotation.fileId}
                    className="text-glex-green-700 mt-2 inline-flex items-center gap-1.5 text-xs font-semibold underline"
                  >
                    <Download className="size-3.5" aria-hidden="true" />
                    {pricing('download')}
                  </a>
                ) : (
                  <div>
                    <p className="text-glex-green-800/70 mt-2 text-xs">{pricing('noDocument')}</p>
                    {/* Only an offer that carries figures has anything to
                        print. One sent as a hand-built document does not. */}
                    {quotation.totalAmount !== null ? (
                      <QuotationDocumentButton reference={quotation.reference} />
                    ) : null}
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  )
}
