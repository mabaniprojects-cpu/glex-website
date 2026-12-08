import type { Metadata } from 'next'
import { hasLocale } from 'next-intl'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { notFound } from 'next/navigation'
import { ShipmentForm } from '@/components/admin/shipment-form'
import { Link } from '@/i18n/navigation'
import { routing } from '@/i18n/routing'
import { listClientOrganizations } from '@/lib/admin'
import { requirePermission } from '@/lib/auth-guards'
import { db } from '@/lib/db'
import { formatDate } from '@/lib/utils'

/**
 * One shipment, as the desk maintains it.
 *
 * The carrier's identifiers arrive after the booking does, so this screen
 * exists mainly to be returned to: a bill of lading on Tuesday, a container
 * number on Thursday. Without it those columns could never be filled, which
 * is the state the product was in.
 *
 * The timeline below is the same list the client sees on the tracking page,
 * so the desk can tell at a glance whether the carrier's feed is arriving.
 */

export const metadata: Metadata = { robots: { index: false, follow: false } }

/** The date inputs want YYYY-MM-DD, not an ISO instant. */
function dateInput(value: Date | null): string {
  return value ? value.toISOString().slice(0, 10) : ''
}

export default async function AdminShipmentPage({
  params,
}: {
  params: Promise<{ locale: string; reference: string }>
}) {
  const { locale, reference } = await params
  if (!hasLocale(routing.locales, locale)) notFound()
  setRequestLocale(locale)

  await requirePermission('shipment:write')

  const shipment = await db.shipment.findFirst({
    where: { reference, deletedAt: null },
    select: {
      reference: true,
      status: true,
      mode: true,
      organizationId: true,
      originCountry: true,
      originCity: true,
      originPort: true,
      destinationCountry: true,
      destinationCity: true,
      destinationPort: true,
      carrier: true,
      carrierTrackingNumber: true,
      containerNumber: true,
      billOfLading: true,
      estimatedDeparture: true,
      estimatedArrival: true,
      exceptionNote: true,
      progressPercent: true,
      lastSyncedAt: true,
      events: {
        orderBy: { occurredAt: 'desc' },
        take: 25,
        select: {
          id: true,
          title: true,
          location: true,
          occurredAt: true,
          source: true,
          isException: true,
        },
      },
    },
  })
  if (!shipment) notFound()

  const t = await getTranslations('shipments')
  const admin = await getTranslations('admin')
  const tracking = await getTranslations('tracking')
  const organizations = await listClientOrganizations()

  return (
    <div className="container-glex py-10">
      <Link
        href="/admin/shipments"
        className="text-glex-green-700 text-sm font-medium underline-offset-4 hover:underline"
      >
        ← {admin('nav.shipments')}
      </Link>

      <div className="mt-4 flex flex-wrap items-baseline justify-between gap-3">
        <h1 className="font-mono text-3xl font-black" dir="ltr">
          {shipment.reference}
        </h1>
        <span className="text-glex-green-800/70 text-sm font-medium">
          {tracking(`status.${shipment.status}` as 'status.DELIVERED')} ·{' '}
          {t('progressPercent', { percent: shipment.progressPercent })}
        </span>
      </div>

      <ShipmentForm
        organizations={organizations}
        shipment={{
          reference: shipment.reference,
          status: shipment.status,
          mode: shipment.mode,
          organizationId: shipment.organizationId,
          originCountry: shipment.originCountry,
          originCity: shipment.originCity ?? '',
          originPort: shipment.originPort ?? '',
          destinationCountry: shipment.destinationCountry,
          destinationCity: shipment.destinationCity ?? '',
          destinationPort: shipment.destinationPort ?? '',
          carrier: shipment.carrier ?? '',
          carrierTrackingNumber: shipment.carrierTrackingNumber ?? '',
          containerNumber: shipment.containerNumber ?? '',
          billOfLading: shipment.billOfLading ?? '',
          estimatedDeparture: dateInput(shipment.estimatedDeparture),
          estimatedArrival: dateInput(shipment.estimatedArrival),
          notes: shipment.exceptionNote ?? '',
        }}
      />

      <section aria-labelledby="shipment-timeline-heading" className="mt-12">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="shipment-timeline-heading" className="text-xl font-bold">
            {tracking('timeline')}
          </h2>
          <span className="text-glex-green-800/70 text-xs font-medium">
            {shipment.lastSyncedAt
              ? tracking('lastUpdate') +
                ': ' +
                formatDate(shipment.lastSyncedAt, locale, { dateStyle: 'medium' })
              : tracking('neverSynced')}
          </span>
        </div>

        {shipment.events.length === 0 ? (
          <p className="text-glex-green-800/70 mt-4 text-sm">{t('noEvents')}</p>
        ) : (
          <ul className="border-border-subtle mt-4 divide-y rounded-xl border">
            {shipment.events.map((event) => (
              <li
                key={event.id}
                className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3"
              >
                <span className="text-sm font-medium">{event.title}</span>
                {event.location ? (
                  <span className="text-glex-green-800/70 text-sm">{event.location}</span>
                ) : null}
                <span className="text-glex-green-800/70 ms-auto text-xs">
                  {formatDate(event.occurredAt, locale, { dateStyle: 'medium' })}
                  {' · '}
                  {/* Where it came from, which is how the desk tells a live
                      carrier feed from a status somebody typed. */}
                  {event.source === 'manual' ? t('sourceManual') : t('sourceCarrier')}
                </span>
                {event.isException ? (
                  <span className="w-full text-xs font-medium text-red-700">
                    {tracking('exception')}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
