import { Plus } from 'lucide-react'
import type { Metadata } from 'next'
import { hasLocale } from 'next-intl'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { notFound } from 'next/navigation'
import { ListRange } from '@/components/ui/list-range'
import { Pagination } from '@/components/ui/pagination'
import { Link } from '@/i18n/navigation'
import { routing } from '@/i18n/routing'
import { listPricingQueue } from '@/lib/admin'
import { requirePermission } from '@/lib/auth-guards'
import { buildPageHref, pageCount, pageWindow } from '@/lib/pagination'
import { formatAmount } from '@/lib/quotation-pricing'
import { cn, formatDate, rfqClientName } from '@/lib/utils'

/**
 * The pricing desk's queue: what is waiting to be quoted, and what has gone.
 *
 * This list is the reason the section exists. Pricing was previously a panel
 * in the right-hand margin of a single RFQ, which meant the only way to find
 * the work was to remember which request needed it.
 */

export const metadata: Metadata = { robots: { index: false, follow: false } }

export default async function AdminPricingPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { locale } = await params
  if (!hasLocale(routing.locales, locale)) notFound()
  setRequestLocale(locale)

  await requirePermission('rfq:quote')

  const t = await getTranslations('pricing')
  const rfqT = await getTranslations('rfq')
  const admin = await getTranslations('admin')
  const common = await getTranslations('common')

  const rawParams = await searchParams
  const { page, skip, take } = pageWindow(rawParams.page)
  const issued = rawParams.view === 'issued'

  const { items, total } = await listPricingQueue({ take, skip, issued })

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold sm:text-3xl">{admin('nav.pricing')}</h1>
          <p className="text-glex-green-800/70 mt-2">{t('queueIntro')}</p>
        </div>

        {/* Not every offer answers a request from the website. A client who
            telephones still needs one, and should not need a staff member to
            fill in the public form on their behalf first. */}
        <Link
          href="/admin/pricing/new"
          className="bg-glex-green-600 hover:bg-glex-green-700 inline-flex h-10 shrink-0 items-center gap-2 rounded-full px-4 text-sm font-semibold text-white transition-colors"
        >
          <Plus className="size-4" aria-hidden="true" />
          {t('newQuotation')}
        </Link>
      </div>

      <nav aria-label={admin('nav.pricing')} className="mt-5 flex flex-wrap gap-2">
        {([false, true] as const).map((option) => (
          <Link
            key={String(option)}
            href={
              (option ? '/admin/pricing?view=issued' : '/admin/pricing') as Parameters<
                typeof Link
              >[0]['href']
            }
            aria-current={issued === option ? 'page' : undefined}
            className={cn(
              'inline-flex h-10 items-center rounded-full px-4 text-sm font-medium transition-colors',
              issued === option
                ? 'bg-glex-green-600 text-white'
                : 'border-border-subtle text-glex-green-800 hover:bg-glex-green-50 border'
            )}
          >
            {option ? t('queueIssued') : t('queueAwaiting')}
          </Link>
        ))}
      </nav>

      <ListRange page={page} take={take} count={items.length} total={total} />

      {items.length === 0 ? (
        <p className="text-glex-green-800/70 mt-10">
          {issued ? t('noQuotations') : t('queueEmpty')}
        </p>
      ) : (
        <>
          <div className="mt-6 hidden overflow-x-auto lg:block">
            <table className="w-full border-collapse text-sm">
              <caption className="sr-only">{admin('nav.pricing')}</caption>
              <thead>
                <tr className="border-border-subtle border-b">
                  <th scope="col" className="py-3 pe-4 text-start font-semibold">
                    {common('reference')}
                  </th>
                  <th scope="col" className="py-3 pe-4 text-start font-semibold">
                    {admin('nav.clients')}
                  </th>
                  <th scope="col" className="py-3 pe-4 text-start font-semibold">
                    {rfqT('destination')}
                  </th>
                  <th scope="col" className="py-3 pe-4 text-start font-semibold">
                    {/* Waiting, the column carries how far the draft has got;
                        sent, it carries the figure that went out. */}
                    {issued ? t('issued') : common('status')}
                  </th>
                  <th scope="col" className="py-3 text-start font-semibold">
                    {common('date')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((row) => (
                  <tr key={row.id} className="border-border-subtle border-b">
                    <td className="py-3 pe-4">
                      <Link
                        href={
                          `/admin/pricing/${row.reference}` as Parameters<typeof Link>[0]['href']
                        }
                        className="text-glex-green-700 font-mono font-medium underline-offset-4 hover:underline"
                        dir="ltr"
                      >
                        {row.reference}
                      </Link>
                    </td>
                    <td className="py-3 pe-4">{rfqClientName(row)}</td>
                    <td className="py-3 pe-4">
                      {[row.destinationCountry, row.incoterm].filter(Boolean).join(' · ')}
                    </td>
                    <td className="py-3 pe-4">
                      {row.latestQuotation ? (
                        <span className="font-medium tabular-nums" dir="ltr">
                          {row.latestQuotation.totalAmount === null
                            ? row.latestQuotation.reference
                            : `${row.latestQuotation.currency} ${formatAmount(
                                Number(row.latestQuotation.totalAmount)
                              )}`}
                        </span>
                      ) : (
                        <PricedBadge priced={row.pricedLines} total={row.totalLines} label={t} />
                      )}
                    </td>
                    <td className="py-3">
                      {formatDate(
                        row.latestQuotation?.sentAt ?? row.submittedAt ?? row.createdAt,
                        locale,
                        { dateStyle: 'medium' }
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile cards */}
          <ul className="mt-6 space-y-4 lg:hidden">
            {items.map((row) => (
              <li key={row.id} className="border-border-subtle rounded-xl border p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <Link
                    href={`/admin/pricing/${row.reference}` as Parameters<typeof Link>[0]['href']}
                    className="text-glex-green-700 font-mono font-medium underline-offset-4 hover:underline"
                    dir="ltr"
                  >
                    {row.reference}
                  </Link>
                  {row.latestQuotation ? null : (
                    <PricedBadge priced={row.pricedLines} total={row.totalLines} label={t} />
                  )}
                </div>
                <dl className="mt-3 space-y-1 text-sm">
                  <div className="flex gap-2">
                    <dt className="text-glex-green-800/60">{admin('nav.clients')}:</dt>
                    <dd className="font-medium">{rfqClientName(row)}</dd>
                  </div>
                  <div className="flex gap-2">
                    <dt className="text-glex-green-800/60">{rfqT('destination')}:</dt>
                    <dd>{row.destinationCountry}</dd>
                  </div>
                  {row.latestQuotation?.totalAmount !== null &&
                  row.latestQuotation !== null &&
                  row.latestQuotation !== undefined ? (
                    <div className="flex gap-2">
                      <dt className="text-glex-green-800/60">{t('issued')}:</dt>
                      <dd className="font-medium tabular-nums" dir="ltr">
                        {row.latestQuotation.currency}{' '}
                        {formatAmount(Number(row.latestQuotation.totalAmount))}
                      </dd>
                    </div>
                  ) : null}
                </dl>
              </li>
            ))}
          </ul>

          <Pagination
            page={page}
            pageCount={pageCount(total, take)}
            buildHref={(target) => buildPageHref('/admin/pricing', rawParams, target)}
          />
        </>
      )}
    </div>
  )
}

/**
 * How far the draft has got. Gold while work remains, green once every line
 * carries a price — the queue should be readable at a glance, not counted.
 */
function PricedBadge({
  priced,
  total,
  label,
}: {
  priced: number
  total: number
  label: (key: 'pricedCount', values: { priced: number; total: number }) => string
}) {
  const done = total > 0 && priced === total
  return (
    <span
      className={cn(
        'rounded-full px-2.5 py-1 text-xs font-medium',
        done ? 'bg-glex-green-100 text-glex-green-800' : 'bg-glex-gold-100 text-glex-gold-800'
      )}
    >
      {label('pricedCount', { priced, total })}
    </span>
  )
}
