import { readFile } from 'node:fs/promises'
import path from 'node:path'
import PDFDocument from 'pdfkit'
import arMessages from '../../messages/ar.json'
import deMessages from '../../messages/de.json'
import enMessages from '../../messages/en.json'
import frMessages from '../../messages/fr.json'
import zhMessages from '../../messages/zh-CN.json'
import { GLEX_COMPANY } from '@/lib/company'
import { drawText, measureText, registerDocumentFonts } from '@/lib/pdf-text'
import { formatAmount } from '@/lib/quotation-pricing'

/**
 * Renders a quotation as a PDF on GLEX letterhead, in any of the five
 * languages the site speaks.
 *
 * The language is chosen per quotation and frozen onto it when the offer is
 * issued, so regenerating reproduces the document that was sent rather than
 * whatever the person pressing the button prefers today.
 *
 * Arabic is a genuine right-to-left document: the letterhead, the table and
 * the totals are mirrored, not merely translated. The three things that make
 * that possible — an embedded face, contextual shaping and the bidirectional
 * algorithm — live in `pdf-text.ts`, which every piece of text on this page
 * goes through.
 *
 * Everything the caller passes is already computed: this module formats, it
 * does not price. The figures come from `quotation-pricing.ts`, so the screen,
 * the database and the paper cannot disagree.
 */

export { printable } from '@/lib/pdf-text'

export const DOCUMENT_LANGUAGES = ['en', 'ar', 'de', 'fr', 'zh-CN'] as const
export type DocumentLanguage = (typeof DOCUMENT_LANGUAGES)[number]

export function isDocumentLanguage(value: unknown): value is DocumentLanguage {
  return typeof value === 'string' && (DOCUMENT_LANGUAGES as readonly string[]).includes(value)
}

/**
 * The catalogues, imported rather than fetched through `getTranslations`.
 *
 * A document must be buildable outside a request — from a script, or from a
 * background job — and next-intl resolves to its client build there, throwing
 * "getTranslations is not supported in Client Components". Importing the JSON
 * keeps one source of truth without needing a request context.
 */
const CATALOGUES: Record<DocumentLanguage, { quotationDocument: Record<string, string>; units: Record<string, string> }> = {
  en: enMessages,
  ar: arMessages,
  de: deMessages,
  fr: frMessages,
  'zh-CN': zhMessages,
}

/** English date conventions, but day-first as GLEX has always written them. */
const DATE_LOCALE: Record<DocumentLanguage, string> = {
  en: 'en-GB',
  ar: 'ar',
  de: 'de',
  fr: 'fr',
  'zh-CN': 'zh-CN',
}

export type QuotationLineInput = {
  description: string
  /** A second line under the description — specification, brand, origin. */
  detail?: string | null
  quantity: number
  /** A human unit label ("Ton"), already resolved from the enum. */
  unit: string
  unitPrice: number
  lineTotal: number
}

export type QuotationDocumentInput = {
  reference: string
  version: number
  issuedAt: Date
  validUntil: Date | null
  currency: string
  rfqReference: string
  rfqSubmittedAt: Date | null
  /** Defaults to English when an older quotation has none recorded. */
  language?: DocumentLanguage
  client: {
    company: string | null
    contact: string | null
    city: string | null
    country: string
  }
  lines: QuotationLineInput[]
  goodsSubtotal: number
  freightAmount: number
  insuranceAmount: number
  otherCharges: number
  otherChargesLabel: string | null
  vatRate: number
  vatAmount: number
  total: number
  incoterm: string | null
  incotermPlace: string | null
  paymentTerms: string | null
  leadTimeDays: number | null
  notes: string | null
}

const INK = '#0F2B22'
const MUTED = '#6C7C73'
const RULE = '#D9E0D3'

const MARGIN = 50
const PAGE_WIDTH = 595.28
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2

/** Column widths, in logical order. Sums to 495.28. */
const COL = {
  description: 200.28,
  quantity: 52,
  // Wide enough for "Square meter" and "Cubic meter" on one line. At 65 the
  // longest unit label wrapped, putting "meter" on a line of its own.
  unit: 78,
  unitPrice: 80,
  amount: 85,
}

type Doc = InstanceType<typeof PDFDocument>

/**
 * Everything the drawing helpers need to know about the document's language.
 *
 * `place` is the whole of the right-to-left story as far as layout goes: a
 * helper is given the position a column would occupy in an English document
 * and returns where it belongs in this one. Mirroring the box and mirroring
 * the alignment inside it produces a true mirror rather than Arabic words
 * poured into a left-to-right skeleton.
 */
type Ctx = {
  doc: Doc
  rtl: boolean
  language: DocumentLanguage
  t: (key: string, vars?: Record<string, string | number>) => string
  money: (amount: number) => string
  date: (value: Date) => string
  /** Logical x and width in, physical x out. */
  place: (x: number, width: number) => number
}

function makeContext(doc: Doc, language: DocumentLanguage): Ctx {
  const strings = CATALOGUES[language].quotationDocument
  const rtl = language === 'ar'

  return {
    doc,
    rtl,
    language,
    t: (key, vars) => {
      const template = strings[key] ?? CATALOGUES.en.quotationDocument[key] ?? key
      if (!vars) return template
      return Object.entries(vars).reduce(
        (text, [name, value]) => text.replaceAll('{' + name + '}', String(value)),
        template
      )
    },
    money: (amount) => formatAmount(amount, language),
    date: (value) =>
      new Intl.DateTimeFormat(DATE_LOCALE[language], {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        timeZone: 'Asia/Riyadh',
      }).format(value),
    place: (x, width) => (rtl ? MARGIN + CONTENT_WIDTH - (x - MARGIN) - width : x),
  }
}

/**
 * The letterhead mark.
 *
 * Returns null rather than throwing when the file is missing: a quotation
 * without its logo is still a document someone can send, and a quotation that
 * failed to generate is not.
 */
async function loadLogo(): Promise<Buffer | null> {
  try {
    return await readFile(path.join(process.cwd(), 'public', 'brand', 'glex-logo-nav@2x.png'))
  } catch (error) {
    console.error('[quotation-pdf] Logo unavailable, continuing without it:', error)
    return null
  }
}

export async function renderQuotationPdf(input: QuotationDocumentInput): Promise<Buffer> {
  const logo = await loadLogo()
  const language = input.language ?? 'en'

  const doc = new PDFDocument({
    size: 'A4',
    margin: MARGIN,
    bufferPages: true,
    info: {
      Title: CATALOGUES[language].quotationDocument.title + ' ' + input.reference,
      Author: GLEX_COMPANY.legalName,
      Subject: 'Quotation against ' + input.rfqReference,
      Creator: GLEX_COMPANY.website,
    },
  })

  registerDocumentFonts(doc)
  const ctx = makeContext(doc, language)
  const { t, money, date, place, rtl } = ctx

  const chunks: Buffer[] = []
  doc.on('data', (chunk: Buffer) => chunks.push(chunk))
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)
  })

  // --- Letterhead ----------------------------------------------------------
  const headerTop = doc.y

  if (logo) {
    doc.image(logo, place(MARGIN, 170), headerTop, { width: 170 })
  } else {
    drawText(doc, GLEX_COMPANY.brandName, {
      x: place(MARGIN, 300),
      y: headerTop,
      width: 300,
      align: 'start',
      rtl,
      size: 22,
      bold: true,
      color: INK,
    })
  }

  const issuerLines = [
    t('addressLine1'),
    t('addressLine2'),
    t('addressLine3'),
    t('crLabel') + ' ' + GLEX_COMPANY.crNumber + '   |   ' + t('vatLabel') + ' ' + GLEX_COMPANY.vatNumber,
    GLEX_COMPANY.phoneDisplay + '   |   www.exporthouse.com.sa',
  ].join('\n')

  const issuerBottom = drawText(doc, issuerLines, {
    x: place(MARGIN + CONTENT_WIDTH - 230, 230),
    y: headerTop + 2,
    width: 230,
    align: 'end',
    rtl,
    size: 8,
    color: MUTED,
    lineGap: 1.5,
  })

  // The letterhead is two independent blocks, so the cursor goes below
  // whichever of them ran longer.
  doc.y = Math.max(issuerBottom, headerTop + (logo ? 78 : 70))

  // --- Title ---------------------------------------------------------------
  rule(doc, 1.6, INK)
  doc.y += 8

  const titleTop = doc.y
  drawText(doc, t('title'), {
    x: place(MARGIN, 300),
    y: titleTop,
    width: 300,
    align: 'start',
    rtl,
    size: 15,
    bold: true,
    color: INK,
    characterSpacing: rtl ? 0 : 1,
  })
  drawText(
    doc,
    input.version > 1
      ? input.reference + '   ·   ' + t('revision', { n: input.version })
      : input.reference,
    {
      x: MARGIN,
      y: titleTop + 3,
      width: CONTENT_WIDTH,
      align: 'end',
      rtl,
      size: 9.5,
      color: MUTED,
    }
  )
  doc.y = titleTop + 24
  rule(doc, 0.7, RULE)
  doc.y += 16

  // --- Parties -------------------------------------------------------------
  const partiesTop = doc.y
  const columnWidth = (CONTENT_WIDTH - 30) / 3
  const columnX = (index: number) => MARGIN + (columnWidth + 15) * index

  const partiesBottom = Math.max(
    party(ctx, t('to'), columnX(0), partiesTop, columnWidth, [
      input.client.company,
      input.client.contact,
      [input.client.city, input.client.country].filter(Boolean).join(', '),
    ]),
    party(ctx, t('againstRfq'), columnX(1), partiesTop, columnWidth, [
      input.rfqReference,
      input.rfqSubmittedAt ? t('received', { date: date(input.rfqSubmittedAt) }) : null,
    ]),
    party(ctx, t('issued'), columnX(2), partiesTop, columnWidth, [
      date(input.issuedAt),
      input.validUntil ? t('validUntil', { date: date(input.validUntil) }) : t('validityOnRequest'),
    ])
  )

  doc.y = partiesBottom + 18

  // --- Lines ---------------------------------------------------------------
  tableHeader(ctx)

  for (const line of input.lines) {
    // A break mid-row would separate a price from the thing it prices.
    if (doc.y > 690) {
      doc.addPage()
      tableHeader(ctx)
    }
    tableRow(ctx, line)
  }

  // --- Totals --------------------------------------------------------------
  doc.y += 8
  if (doc.y > 660) doc.addPage()

  const totalsX = MARGIN + CONTENT_WIDTH - 240
  const labelWidth = 150
  const valueWidth = 90

  totalRow(ctx, totalsX, labelWidth, valueWidth, t('goodsSubtotal'), input.goodsSubtotal)
  if (input.freightAmount > 0) {
    totalRow(ctx, totalsX, labelWidth, valueWidth, t('freight'), input.freightAmount)
  }
  if (input.insuranceAmount > 0) {
    totalRow(ctx, totalsX, labelWidth, valueWidth, t('insurance'), input.insuranceAmount)
  }
  if (input.otherCharges > 0) {
    totalRow(
      ctx,
      totalsX,
      labelWidth,
      valueWidth,
      input.otherChargesLabel || t('otherCharges'),
      input.otherCharges
    )
  }
  // VAT prints even at zero: a buyer and an auditor both need to see that the
  // rate was considered and found to be nil, not that it was forgotten.
  totalRow(
    ctx,
    totalsX,
    labelWidth,
    valueWidth,
    input.vatRate === 0 ? t('vatZeroRated') : t('vatAtRate', { rate: input.vatRate }),
    input.vatAmount
  )

  doc.y += 3
  const totalsLeft = place(totalsX, 240)
  doc
    .moveTo(totalsLeft, doc.y)
    .lineTo(totalsLeft + 240, doc.y)
    .lineWidth(1.4)
    .strokeColor(INK)
    .stroke()
  doc.y += 6

  const grandTop = doc.y
  drawText(doc, t('total') + ' · ' + input.currency, {
    x: place(totalsX, labelWidth),
    y: grandTop,
    width: labelWidth,
    align: 'start',
    rtl,
    size: 11,
    bold: true,
    color: INK,
  })
  drawText(doc, money(input.total), {
    x: place(totalsX + labelWidth, valueWidth),
    y: grandTop,
    width: valueWidth,
    align: 'end',
    rtl,
    size: 11,
    bold: true,
    color: INK,
  })

  doc.y = grandTop + 32

  // --- Terms ---------------------------------------------------------------
  rule(doc, 0.7, RULE)
  doc.y += 14

  const termsTop = doc.y
  const incoterm = input.incoterm
    ? [input.incoterm, input.incotermPlace].filter(Boolean).join(' ') + ' ' + t('incotermsEdition')
    : t('asAgreed')

  const termsBottom = Math.max(
    party(ctx, t('incoterm'), columnX(0), termsTop, columnWidth, [incoterm]),
    party(ctx, t('payment'), columnX(1), termsTop, columnWidth, [
      input.paymentTerms || t('asAgreed'),
    ]),
    party(ctx, t('leadTime'), columnX(2), termsTop, columnWidth, [
      input.leadTimeDays === null
        ? t('onConfirmation')
        : t('leadTimeValue', { days: input.leadTimeDays }),
    ])
  )

  const originBottom = party(ctx, t('origin'), columnX(0), termsBottom + 16, columnWidth, [
    t('originCountry'),
  ])
  doc.y = originBottom + 18

  if (input.notes) {
    const notesTop = doc.y
    drawText(doc, t('notes'), {
      x: place(MARGIN, CONTENT_WIDTH),
      y: notesTop,
      width: CONTENT_WIDTH,
      align: 'start',
      rtl,
      size: 7,
      bold: true,
      color: MUTED,
      characterSpacing: rtl ? 0 : 0.8,
    })
    drawText(doc, input.notes, {
      x: place(MARGIN, CONTENT_WIDTH),
      y: notesTop + 12,
      width: CONTENT_WIDTH,
      align: 'start',
      rtl,
      size: 9,
      color: INK,
      lineGap: 1.5,
    })
  }

  // --- Footer, on every page ----------------------------------------------
  // Needs `bufferPages`, or switchToPage throws on a document whose earlier
  // pages have already been flushed.
  const footer = [
    GLEX_COMPANY.legalName,
    t('crLabel') + ' ' + GLEX_COMPANY.crNumber,
    t('vatLabel') + ' ' + GLEX_COMPANY.vatNumber,
    input.reference,
  ].join('   ·   ')

  const pages = doc.bufferedPageRange()
  for (let index = 0; index < pages.count; index += 1) {
    doc.switchToPage(pages.start + index)
    drawText(doc, footer, {
      x: MARGIN,
      y: 795,
      width: CONTENT_WIDTH,
      align: 'center',
      rtl,
      size: 7.5,
      color: MUTED,
    })
  }

  doc.end()
  return finished
}

// --- drawing helpers --------------------------------------------------------

function rule(doc: Doc, width: number, color: string): void {
  doc
    .moveTo(MARGIN, doc.y)
    .lineTo(MARGIN + CONTENT_WIDTH, doc.y)
    .lineWidth(width)
    .strokeColor(color)
    .stroke()
}

/**
 * A small caps-label block with one or more lines of value under it.
 *
 * Returns the y it ended at. Three of these sit side by side, and any of them
 * may wrap to a different number of lines — payment terms are a sentence —
 * so the caller advances past the TALLEST rather than past an assumed height.
 */
function party(
  ctx: Ctx,
  label: string,
  x: number,
  y: number,
  width: number,
  values: (string | null)[]
): number {
  const { doc, rtl, place } = ctx
  const physicalX = place(x, width)

  drawText(doc, label, {
    x: physicalX,
    y,
    width,
    align: 'start',
    rtl,
    size: 7,
    bold: true,
    color: MUTED,
    characterSpacing: rtl ? 0 : 0.8,
  })

  return drawText(doc, values.filter(Boolean).join('\n') || '—', {
    x: physicalX,
    y: y + 12,
    width,
    align: 'start',
    rtl,
    size: 9,
    color: INK,
    lineGap: 1.5,
  })
}

function totalRow(
  ctx: Ctx,
  x: number,
  labelWidth: number,
  valueWidth: number,
  label: string,
  amount: number
): void {
  const { doc, rtl, place, money } = ctx
  const top = doc.y

  /**
   * Measured, not assumed.
   *
   * A long charge label ("Documentation and certificate of origin") wraps to
   * two lines, and a fixed 14pt step then drew the next row straight through
   * it — the VAT line and the word "origin" came out as one unreadable smear
   * of overlapping glyphs. Asking how tall the text actually is costs nothing
   * and cannot be out by one case.
   */
  const style = { x: 0, y: 0, width: labelWidth, size: 9, color: MUTED } as const
  const labelHeight = measureText(doc, label, style)

  drawText(doc, label, {
    x: place(x, labelWidth),
    y: top,
    width: labelWidth,
    align: 'start',
    rtl,
    size: 9,
    color: MUTED,
  })
  drawText(doc, money(amount), {
    x: place(x + labelWidth, valueWidth),
    y: top,
    width: valueWidth,
    align: 'end',
    rtl,
    size: 9,
    color: INK,
  })

  doc.y = top + Math.max(14, labelHeight + 3)
}

function tableHeader(ctx: Ctx): void {
  const { doc, rtl, t, place } = ctx
  const top = doc.y

  const head = (text: string, x: number, width: number, align: 'start' | 'end', offset = 0) =>
    drawText(doc, text, {
      x: place(x + offset, width - offset),
      y: top,
      width: width - offset,
      align,
      rtl,
      size: 7,
      bold: true,
      color: MUTED,
      characterSpacing: rtl ? 0 : 0.8,
    })

  let x = MARGIN
  head(t('colDescription'), x, COL.description, 'start')
  x += COL.description
  head(t('colQuantity'), x, COL.quantity, 'end')
  x += COL.quantity
  head(t('colUnit'), x, COL.unit, 'start', 8)
  x += COL.unit
  head(t('colUnitPrice'), x, COL.unitPrice, 'end')
  x += COL.unitPrice
  head(t('colAmount'), x, COL.amount, 'end')

  doc.y = top + 12
  rule(doc, 0.7, RULE)
  doc.y += 8
}

function tableRow(ctx: Ctx, line: QuotationLineInput): void {
  const { doc, rtl, place, money } = ctx
  const top = doc.y
  let x = MARGIN

  let descriptionBottom = drawText(doc, line.description, {
    x: place(x, COL.description - 8),
    y: top,
    width: COL.description - 8,
    align: 'start',
    rtl,
    size: 9.5,
    color: INK,
  })

  if (line.detail) {
    descriptionBottom = drawText(doc, line.detail, {
      x: place(x, COL.description - 8),
      y: descriptionBottom + 1,
      width: COL.description - 8,
      align: 'start',
      rtl,
      size: 7.5,
      color: MUTED,
    })
  }
  const rowBottom = Math.max(descriptionBottom, top + 13)

  x += COL.description
  const cell = (text: string, width: number, align: 'start' | 'end', offset = 0) => {
    drawText(doc, text, {
      x: place(x + offset, width - offset),
      y: top,
      width: width - offset,
      align,
      rtl,
      size: 9.5,
      color: INK,
    })
    x += width
  }

  // Quantities print without trailing zeros: "70", not "70.000".
  cell(String(Number(line.quantity)), COL.quantity, 'end')
  cell(line.unit, COL.unit, 'start', 8)
  cell(money(line.unitPrice), COL.unitPrice, 'end')
  cell(money(line.lineTotal), COL.amount, 'end')

  doc.y = rowBottom + 7
  rule(doc, 0.5, RULE)
  doc.y += 8
}
