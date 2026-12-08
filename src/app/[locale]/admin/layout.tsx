import { hasLocale } from 'next-intl'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { notFound } from 'next/navigation'
import type { ReactNode } from 'react'
import { AdminShell } from '@/components/admin/admin-shell'
import { routing } from '@/i18n/routing'
import { buildAdminNav } from '@/lib/admin-nav'
import { requireStaff } from '@/lib/auth-guards'

/**
 * Admin portal chrome.
 *
 * `requireStaff()` runs here, but every page and every server action repeats
 * its own guard — a layout is not a security boundary, and Server Actions POST
 * to the page's own URL.
 *
 * The sidebar's shape lives in `@/lib/admin-nav`, away from the rendering, so
 * what each role is offered can be asserted for every role at once.
 */
export default async function AdminLayout({
  children,
  params,
}: {
  children: ReactNode
  params: Promise<{ locale: string }>
}) {
  const { locale } = await params
  if (!hasLocale(routing.locales, locale)) notFound()
  setRequestLocale(locale)

  const user = await requireStaff()
  const t = await getTranslations('admin')

  const groups = buildAdminNav(user.role, (key) => t(`nav.${key}` as Parameters<typeof t>[0]))

  return (
    <AdminShell groups={groups} title={t('title')}>
      {children}
    </AdminShell>
  )
}
