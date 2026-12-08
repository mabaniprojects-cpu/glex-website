import { UserRole } from '@prisma/client'
import { describe, expect, it } from 'vitest'

import { buildAdminNav } from '@/lib/admin-nav'

/**
 * The admin sidebar, in sections.
 *
 * Grouping twenty-one links helps the two roles that can open all of them and
 * risks hurting everyone else: a PMO user sees four links, and four links
 * under six empty captions would be worse than the flat list this replaced.
 * So the property worth holding is not which links appear - the pages guard
 * themselves - but that nobody is ever shown a heading with nothing under it.
 */

/** Returns the key itself, so assertions read against keys not English. */
const label = (key: string) => key

const STAFF = Object.values(UserRole).filter((role) => !String(role).startsWith('CLIENT'))

describe('buildAdminNav', () => {
  it('never renders a caption with nothing under it', () => {
    for (const role of STAFF) {
      for (const group of buildAdminNav(role, label)) {
        expect(group.items.length, `${role} / ${group.label}`).toBeGreaterThan(0)
      }
    }
  })

  it('gives every role an overview, uncaptioned and first', () => {
    for (const role of STAFF) {
      const [first] = buildAdminNav(role, label)
      expect(first.label, String(role)).toBeNull()
      expect(first.items.map((i) => i.href)).toEqual(['/admin'])
    }
  })

  it('captions every section after the first', () => {
    for (const role of STAFF) {
      for (const group of buildAdminNav(role, label).slice(1)) {
        expect(group.label, String(role)).toBeTruthy()
      }
    }
  })

  it('lists no link twice, within a section or across them', () => {
    for (const role of STAFF) {
      const hrefs = buildAdminNav(role, label).flatMap((g) => g.items.map((i) => i.href))
      expect(new Set(hrefs).size, String(role)).toBe(hrefs.length)
    }
  })

  /**
   * The flat list this replaced offered exactly these to a super admin.
   * Grouping was meant to rearrange the sidebar, not quietly drop a page from
   * it or add one nobody asked for.
   */
  it('still offers an administrator every page it used to', () => {
    const hrefs = buildAdminNav(UserRole.SUPER_ADMIN, label)
      .flatMap((g) => g.items.map((i) => i.href))
      .sort()

    expect(hrefs).toEqual(
      [
        '/admin',
        '/admin/audit',
        '/admin/categories',
        '/admin/chats',
        '/admin/emails',
        '/admin/faq',
        '/admin/finance',
        '/admin/inquiries',
        '/admin/news',
        '/admin/news/categories',
        '/admin/offices',
        '/admin/organizations',
        '/admin/pricing',
        '/admin/products',
        '/admin/rfqs',
        '/admin/routes',
        '/admin/settings',
        '/admin/shipments',
        '/admin/suppliers',
        '/admin/tickets',
        '/admin/users',
      ].sort()
    )
  })

  /** A restricted role is the case grouping could most easily spoil. */
  it('keeps a narrow role narrow', () => {
    const groups = buildAdminNav(UserRole.PMO_TECHNICAL, label)
    const hrefs = groups.flatMap((g) => g.items.map((i) => i.href))

    expect(hrefs).toEqual(['/admin', '/admin/rfqs', '/admin/pricing', '/admin/suppliers'])
    // Two captions for three links, not six captions for three links.
    expect(groups.map((g) => g.label)).toEqual([null, 'groupTrade', 'groupUsers'])
  })

  it('offers a content editor nothing from the trade desk', () => {
    const hrefs = buildAdminNav(UserRole.CONTENT_EDITOR, label).flatMap((g) =>
      g.items.map((i) => i.href)
    )

    expect(hrefs).not.toContain('/admin/pricing')
    expect(hrefs).not.toContain('/admin/finance')
    expect(hrefs).toContain('/admin/news')
  })
})
