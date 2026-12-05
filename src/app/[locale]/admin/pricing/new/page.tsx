import type { Metadata } from 'next'
import { hasLocale } from 'next-intl'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { notFound } from 'next/navigation'
import { DirectQuotationForm } from '@/components/admin/direct-quotation-form'
import { Link } from '@/i18n/navigation'
import { routing } from '@/i18n/routing'
import { listClientOrganizations } from '@/lib/admin'
import { requirePermission } from '@/lib/auth-guards'

/**
 * Raising a quotation with no request behind it.
 *
 * Sits at /admin/pricing/new, which cannot collide with the workspace at
 * /admin/pricing/<reference>: a static segment wins over a dynamic one, and
 * no reference is ever the word "new".
 */

export const metadata: Metadata = { robots: { index: false, follow: false } }

export default async function AdminNewQuotationPage({
  params,
}: {
  params: Promise<{ locale: string }>
}) {
  const { locale } = await params
  if (!hasLocale(routing.locales, locale)) notFound()
  setRequestLocale(locale)

  await requirePermission('rfq:quote')

  const t = await getTranslations('pricing')
  const admin = await getTranslations('admin')

  const organizations = await listClientOrganizations()

  return (
    <div>
      <Link
        href="/admin/pricing"
        className="text-glex-green-700 text-sm underline-offset-4 hover:underline"
      >
        ← {admin('nav.pricing')}
      </Link>

      <h1 className="mt-3 text-2xl font-bold sm:text-3xl">{t('newQuotation')}</h1>
      <p className="text-glex-green-800/70 mt-2 max-w-2xl">{t('newQuotationIntro')}</p>

      <DirectQuotationForm
        organizations={organizations.map((organization) => ({
          id: organization.id,
          name: organization.name,
          country: organization.country,
        }))}
      />
    </div>
  )
}
