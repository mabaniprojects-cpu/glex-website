import type { UserRole } from '@prisma/client'
import { can } from '@/lib/rbac'

/**
 * What the admin sidebar offers a given role, in sections.
 *
 * Pure, and separate from the layout that renders it, so the shape can be
 * asserted for every role at once. The thing worth asserting is not which
 * links appear - the pages guard themselves - but that no role is shown a
 * caption with nothing under it. Twenty-one links in one column is only a
 * problem for the two roles that can open all of them; a PMO user sees four,
 * and four links under six empty headings would be worse than the flat list
 * this replaces.
 *
 * The sidebar only offers what the role may open. Every page and every server
 * action repeats its own guard: a navigation list is not a security boundary.
 */

export type AdminIconName =
  | 'overview'
  | 'products'
  | 'categories'
  | 'news'
  | 'rfqs'
  | 'pricing'
  | 'suppliers'
  | 'shipments'
  | 'inquiries'
  | 'tickets'
  | 'chats'
  | 'faq'
  | 'offices'
  | 'routes'
  | 'emails'
  | 'settings'
  | 'finance'
  | 'users'
  | 'organizations'
  | 'audit'

export type AdminNavItem = {
  href: string
  label: string
  icon: AdminIconName
}

/**
 * A captioned run of links.
 *
 * `label` is null for the run above the first caption, which is where
 * Overview sits - it belongs to no section and should not be given one.
 */
export type AdminNavGroup = {
  label: string | null
  items: AdminNavItem[]
}

/** Resolves a key under `admin.nav`. */
export type NavLabel = (key: string) => string

export function buildAdminNav(role: UserRole, t: NavLabel): AdminNavGroup[] {
  const groups: AdminNavGroup[] = []
  const section = (label: string | null, items: AdminNavItem[]) => {
    if (items.length > 0) groups.push({ label, items })
  }

  section(null, [{ href: '/admin', label: t('overview'), icon: 'overview' }])

  const trade: AdminNavItem[] = []
  if (can(role, 'rfq:read:all')) {
    trade.push({ href: '/admin/rfqs', label: t('rfqs'), icon: 'rfqs' })
  }
  // Pricing is its own desk, not a margin of the request it prices: the
  // question 'what is waiting to be quoted?' needs a list of its own.
  if (can(role, 'rfq:quote')) {
    trade.push({ href: '/admin/pricing', label: t('pricing'), icon: 'pricing' })
  }
  if (can(role, 'finance:read')) {
    trade.push({ href: '/admin/finance', label: t('finance'), icon: 'finance' })
  }
  if (can(role, 'shipment:read:all')) {
    trade.push({ href: '/admin/shipments', label: t('shipments'), icon: 'shipments' })
  }
  section(t('groupTrade'), trade)

  const catalogue: AdminNavItem[] = []
  if (can(role, 'product:write')) {
    catalogue.push({ href: '/admin/products', label: t('products'), icon: 'products' })
  }
  if (can(role, 'category:write')) {
    catalogue.push({ href: '/admin/categories', label: t('categories'), icon: 'categories' })
  }
  section(t('groupCatalogue'), catalogue)

  const users: AdminNavItem[] = []
  if (can(role, 'user:read')) {
    users.push({ href: '/admin/users', label: t('users'), icon: 'users' })
  }
  if (can(role, 'supplier:read:all')) {
    users.push({ href: '/admin/suppliers', label: t('suppliers'), icon: 'suppliers' })
  }
  if (can(role, 'organization:read')) {
    users.push({ href: '/admin/organizations', label: t('organizations'), icon: 'organizations' })
  }
  section(t('groupUsers'), users)

  const inbox: AdminNavItem[] = []
  if (can(role, 'inquiry:read')) {
    inbox.push({ href: '/admin/inquiries', label: t('inquiries'), icon: 'inquiries' })
  }
  if (can(role, 'ticket:manage')) {
    inbox.push({ href: '/admin/tickets', label: t('tickets'), icon: 'tickets' })
    inbox.push({ href: '/admin/chats', label: t('chats'), icon: 'chats' })
  }
  section(t('groupInbox'), inbox)

  const content: AdminNavItem[] = []
  if (can(role, 'news:write')) {
    content.push({ href: '/admin/news', label: t('news'), icon: 'news' })
    content.push({
      href: '/admin/news/categories',
      label: t('newsCategories'),
      icon: 'categories',
    })
  }
  if (can(role, 'knowledge:write')) {
    content.push({ href: '/admin/faq', label: t('faq'), icon: 'faq' })
  }
  section(t('groupContent'), content)

  const configuration: AdminNavItem[] = []
  if (can(role, 'settings:write')) {
    configuration.push({ href: '/admin/offices', label: t('offices'), icon: 'offices' })
    configuration.push({ href: '/admin/routes', label: t('routes'), icon: 'routes' })
    configuration.push({ href: '/admin/emails', label: t('emails'), icon: 'emails' })
    configuration.push({ href: '/admin/settings', label: t('settings'), icon: 'settings' })
  }
  if (can(role, 'audit:read')) {
    configuration.push({ href: '/admin/audit', label: t('audit'), icon: 'audit' })
  }
  section(t('groupConfiguration'), configuration)

  return groups
}
