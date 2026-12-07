import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { printable } from '@/lib/quotation-pdf'

/**
 * What a generated quotation can and cannot print.
 *
 * The standard PDF fonts encode WinAnsi. Anything outside it is not rejected
 * by pdfkit — it is encoded as whatever byte falls out, so Arabic text came
 * out as plausible-looking Latin nonsense with no error anywhere. These tests
 * pin the two halves of the rule: what must survive untouched, and what must
 * become a visible gap instead of fiction.
 */
describe('printable', () => {
  it('leaves ordinary commercial text alone', () => {
    const text = 'Steel Rebar B500B, 12 mm - Grade A (mill cert.) 70% / 30%'
    expect(printable(text)).toBe(text)
  })

  it('keeps the typography a quotation actually uses', () => {
    // All of these ARE in WinAnsi, and replacing them would be a regression:
    // the middle dot separates the total from its currency, and the
    // multiplication sign is in catalogue product names.
    const text = 'Total · USD — 600×600 — 25 m² — Ø20 — café'
    expect(printable(text)).toBe(text)
  })

  it('keeps curly quotes and dashes from pasted text', () => {
    const text = '\u2018quoted\u2019 \u201Cdouble\u201D \u2013 dash \u2026'
    expect(printable(text)).toBe(text)
  })

  it('replaces an Arabic phrase with markers rather than gibberish', () => {
    // The real failure: this rendered as "bO/dAE/" on a client-facing offer.
    expect(printable('Steel حديد تسليح Rebar')).toBe('Steel ? ? Rebar')
  })

  it('replaces Chinese the same way', () => {
    expect(printable('Rebar 钢筋 12mm')).toBe('Rebar ? 12mm')
  })

  it('leaves one marker per word, so the loss is visible word for word', () => {
    expect(printable('حديد تسليح مجلفن')).toBe('? ? ?')
  })

  it('keeps line breaks, which the document relies on', () => {
    expect(printable('Line one\nLine two')).toBe('Line one\nLine two')
  })

  it('drops control characters without leaving a marker run', () => {
    expect(printable('A\u0000\u0001B')).toBe('A?B')
  })
})

/**
 * Every `pricing` message key the new components ask for must exist.
 *
 * `verify-locales.mjs` proves the five catalogues agree with each other; it
 * cannot know whether a call site asks for a key none of them has. next-intl
 * throws at render for a missing key, which a build does not catch — the page
 * would compile and then fail for whoever opened an RFQ.
 */
describe('pricing message keys', () => {
  const ROOT = path.join(__dirname, '..', '..')
  const messages = JSON.parse(
    readFileSync(path.join(ROOT, '..', 'messages', 'en.json'), 'utf8')
  ) as { pricing: Record<string, string> }

  const COMPONENTS = [
    'components/admin/rfq-pricing-panel.tsx',
    'components/admin/quotation-document-button.tsx',
    'components/admin/rfq-quotation-controls.tsx',
    'app/[locale]/admin/rfqs/[reference]/page.tsx',
    // The pricing section: the queue and the workspace where an offer is
    // built. Pricing wording lives here now, so the check has to look here.
    'app/[locale]/admin/pricing/page.tsx',
    'app/[locale]/admin/pricing/[reference]/page.tsx',
    // Raising a quotation with no request behind it.
    'app/[locale]/admin/pricing/new/page.tsx',
    'components/admin/direct-quotation-form.tsx',
    // The ITEM CODE field's suggestion list, which words its own popup.
    'components/admin/item-code-combobox.tsx',
    // Supplier and forwarder documents attached to the request being priced.
    'components/admin/supplier-documents-panel.tsx',
    // Reviewing what extraction read out of an attached document.
    'components/admin/extraction-review.tsx',
  ]

  it.each(COMPONENTS)('%s asks only for keys that exist', (relative) => {
    const source = readFileSync(path.join(ROOT, relative), 'utf8')

    // Matches t('key') / pricing('key') for the pricing translator only. The
    // components name it `t` or `pricing`; both are checked.
    const used = new Set<string>()
    for (const match of source.matchAll(/\b(?:t|pricing)\(\s*'([a-zA-Z]+)'/g)) {
      used.add(match[1])
    }

    expect(used.size, relative + ' matched no translator calls; update the regex').toBeGreaterThan(
      0
    )

    // A key may legitimately belong to another namespace in the same file, so
    // only keys this file could mean are checked — those the pricing
    // namespace is expected to own.
    const missing = [...used].filter(
      (key) => messages.pricing[key] === undefined && !OTHER_NAMESPACE_KEYS.has(key)
    )
    expect(missing).toEqual([])
  })

  /** Keys in these files that belong to `rfq`, `admin` or `common`. */
  const OTHER_NAMESPACE_KEYS = new Set([
    'items',
    'verifyRequired',
    'itemName',
    'quantity',
    'unit',
    'incoterm',
    'messages',
    'quotations',
    'validUntil',
    'preferredBrands',
    'activity',
    'status',
    'notes',
    'attachments',
    'destination',
    'destinationCountry',
    'destinationCity',
    'destinationPort',
    'projectName',
    'projectDetails',
    'deliveryDate',
    'allowEquivalents',
    'issueQuotation',
    'quotationFile',
    'quotationNotes',
    'replyVisibility',
    'replyInternal',
    'replyClient',
    'sendToClient',
    'saveNote',
    'replySent',
    'errorClosed',
    'errorNotApproved',
  ])

  it('has no pricing key that nothing uses', () => {
    const sources = COMPONENTS.map((relative) =>
      readFileSync(path.join(ROOT, relative), 'utf8')
    ).join('\n')

    const unused = Object.keys(messages.pricing).filter((key) => !sources.includes("'" + key + "'"))
    expect(unused).toEqual([])
  })
})

/**
 * The words printed on the document itself.
 *
 * `verify-locales.mjs` already proves the five catalogues hold the same keys.
 * What it cannot see is whether the renderer asks for a key none of them has:
 * the lookup falls back to the key name, so a typo would print "colUnitPrice"
 * in the column heading of a document already on its way to a client.
 */
describe('quotation document message keys', () => {
  const ROOT = path.join(__dirname, '..', '..')
  const LOCALES = ['en', 'ar', 'de', 'fr', 'zh-CN'] as const

  const catalogues = Object.fromEntries(
    LOCALES.map((locale) => [
      locale,
      (
        JSON.parse(readFileSync(path.join(ROOT, '..', 'messages', locale + '.json'), 'utf8')) as {
          quotationDocument: Record<string, string>
        }
      ).quotationDocument,
    ])
  ) as Record<(typeof LOCALES)[number], Record<string, string>>

  const source = readFileSync(path.join(ROOT, 'lib', 'quotation-pdf.ts'), 'utf8')
  const asked = [...source.matchAll(/\bt\('([A-Za-z0-9_]+)'/g)].map((match) => match[1]!)

  it('asks for at least the headings a quotation must have', () => {
    for (const key of ['title', 'colDescription', 'colAmount', 'total', 'origin']) {
      expect(asked).toContain(key)
    }
  })

  it.each(LOCALES)('%s has every key the renderer asks for', (locale) => {
    const missing = [...new Set(asked)].filter((key) => catalogues[locale][key] === undefined)
    expect(missing).toEqual([])
  })

  it('has no document key that the renderer never asks for', () => {
    const unused = Object.keys(catalogues.en).filter((key) => !asked.includes(key))
    expect(unused).toEqual([])
  })

  it('keeps the placeholders identical across languages', () => {
    // "{days} days from confirmed order" must still carry {days} in Arabic,
    // or the number silently vanishes from the offer.
    for (const key of Object.keys(catalogues.en)) {
      const expected = [...catalogues.en[key]!.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
      for (const locale of LOCALES) {
        const actual = [...catalogues[locale][key]!.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
        expect(actual, locale + '.' + key).toEqual(expected)
      }
    }
  })
})
