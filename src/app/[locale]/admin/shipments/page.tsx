import type { Metadata } from 'next'
import { hasLocale } from 'next-intl'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { notFound } from 'next/navigation'
import { ShipmentStatusBadge } from '@/components/dashboard/status-badge'
import { ListRange } from '@/components/ui/list-range'
import { Pagination } from '@/components/ui/pagination'
import { Link } from '@/i18n/navigation'
import { routing } from '@/i18n/routing'
import { requirePermission } from '@/lib/auth-guards'
import { can } from '@/lib/rbac'
import { listShipmentsForAdmin } from '@/lib/admin'
import { buildPageHref, pageCount, pageWindow } from '@/lib/pagination'
import { formatDate } from '@/lib/utils'

export const metadata: Metadata = { robots: { index: false, follow: false } }

export default async function AdminShipmentsPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { locale } = await params
  if (!hasLocale(routing.locales, locale)) notFound()
  setRequestLocale(locale)

  const user = await requirePermission('shipment:read:all')
  // Raising and maintaining a shipment is a different permission from
  // reading the list, and most roles that can read it cannot write.
  const canWrite = can(user.role, 'shipment:write')

  const tracking = await getTranslations('tracking')
  const admin = await getTranslations('admin')
  const common = await getTranslations('common')
  const shipmentsT = await getTranslations('shipments')

  const rawParams = await searchParams
  const { page, skip, take } = pageWindow(rawParams.page)

  const { items: shipments, total } = await listShipmentsForAdmin({ take, skip })

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold sm:text-3xl">{admin('nav.shipments')}</h1>
        {canWrite ? (
          <Link
            href="/admin/shipments/new"
            className="bg-glex-green-900 hover:bg-glex-green-800 rounded-lg px-4 py-2 text-sm font-semibold text-white transition-colors"
          >
            {shipmentsT('create')}
          </Link>
        ) : null}
      </div>
      <ListRange page={page} take={take} count={shipments.length} total={total} />

      {shipments.length === 0 ? (
        <p className="text-glex-green-800/70 mt-10">{common('noResults')}</p>
      ) : (
        <div className="mt-6 overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">{admin('nav.shipments')}</caption>
            <thead>
              <tr className="border-border-subtle border-b">
                <th scope="col" className="py-3 pe-4 text-start font-semibold">
                  {common('reference')}
                </th>
                <th scope="col" className="py-3 pe-4 text-start font-semibold">
                  {common('status')}
                </th>
                <th scope="col" className="py-3 pe-4 text-start font-semibold">
                  {tracking('origin')}
                </th>
                <th scope="col" className="py-3 pe-4 text-start font-semibold">
                  {tracking('destination')}
                </th>
                <th scope="col" className="py-3 pe-4 text-start font-semibold">
                  {admin('nav.clients')}
                </th>
                <th scope="col" className="py-3 text-start font-semibold">
                  {tracking('eta')}
                </th>
              </tr>
            </thead>
            <tbody>
              {shipments.map((row) => (
                <tr key={row.id} className="border-border-subtle border-b">
                  <td className="py-3 pe-4">
                    {/* To the desk's own view when this person may maintain
                        it, otherwise to the public tracking page, which is
                        all a read-only role could do with it anyway. */}
                    <Link
                      href={
                        (canWrite
                          ? `/admin/shipments/${row.reference}`
                          : {
                              pathname: '/tracking',
                              query: { ref: row.reference },
                            }) as Parameters<typeof Link>[0]['href']
                      }
                      className="text-glex-green-700 font-mono font-medium underline-offset-4 hover:underline"
                      dir="ltr"
                    >
                      {row.reference}
                    </Link>
                    {row.isDemo ? (
                      <span className="bg-glex-gold-100 text-glex-gold-800 ms-2 rounded-full px-2 py-0.5 text-xs font-semibold">
                        {common('demoBadge')}
                      </span>
                    ) : null}
                  </td>
                  <td className="py-3 pe-4">
                    <ShipmentStatusBadge
                      status={row.status}
                      label={tracking(`status.${row.status}`)}
                    />
                  </td>
                  <td className="py-3 pe-4">{row.originCountry}</td>
                  <td className="py-3 pe-4">{row.destinationCountry}</td>
                  <td className="py-3 pe-4">{row.organization?.name ?? '—'}</td>
                  <td className="py-3 whitespace-nowrap">
                    {row.estimatedArrival
                      ? formatDate(row.estimatedArrival, locale, { dateStyle: 'medium' })
                      : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <Pagination
            page={page}
            pageCount={pageCount(total, take)}
            buildHref={(target) => buildPageHref('/admin/shipments', rawParams, target)}
          />
        </div>
      )}
    </div>
  )
}
