import type { Metadata } from 'next'
import { hasLocale } from 'next-intl'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { notFound } from 'next/navigation'
import { ShipmentForm } from '@/components/admin/shipment-form'
import { Link } from '@/i18n/navigation'
import { routing } from '@/i18n/routing'
import { listClientOrganizations } from '@/lib/admin'
import { requirePermission } from '@/lib/auth-guards'

/**
 * Raising a shipment that no request produced.
 *
 * Standalone, like the direct quotation: a booking often arrives by email
 * against nothing in the system, and the desk needs a GLEX reference for it
 * before anything else can happen.
 */

export const metadata: Metadata = { robots: { index: false, follow: false } }

export default async function AdminNewShipmentPage({
  params,
}: {
  params: Promise<{ locale: string }>
}) {
  const { locale } = await params
  if (!hasLocale(routing.locales, locale)) notFound()
  setRequestLocale(locale)

  await requirePermission('shipment:write')

  const t = await getTranslations('shipments')
  const admin = await getTranslations('admin')
  const organizations = await listClientOrganizations()

  return (
    <div className="container-glex py-10">
      <Link
        href="/admin/shipments"
        className="text-glex-green-700 text-sm font-medium underline-offset-4 hover:underline"
      >
        ← {admin('nav.shipments')}
      </Link>

      <h1 className="mt-4 text-3xl font-black">{t('newTitle')}</h1>
      <p className="text-glex-green-800/70 mt-2 max-w-2xl">{t('newDescription')}</p>

      <ShipmentForm organizations={organizations} />
    </div>
  )
}
