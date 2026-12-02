import { readFile } from 'node:fs/promises'
import path from 'node:path'
import PDFDocument from 'pdfkit'
import { GLEX_COMPANY } from '@/lib/company'
import { formatAmount } from '@/lib/quotation-pricing'

/**
 * Renders a quotation as a PDF on GLEX letterhead.
 *
 * The document is ENGLISH ONLY, deliberately. pdfkit draws glyphs in the order
 * it is handed them and performs no bidirectional reordering or Arabic shaping,
 * so an Arabic quotation would come out as disconnected letters in reverse —
 * worse than not offering one. An Arabic offer needs a shaping layer and an
 * embedded Arabic face; until then the covering email carries the client's
 * own language.
 *
 * Everything the caller passes is already computed: this module formats, it
 * does not price. The figures come from `quotation-pricing.ts`, so the screen,
 * the database and the paper cannot disagree.
 */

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

/** Column widths. Right-aligned except description and unit. Sums to 495.28. */
const COL = {
  description: 200.28,
  quantity: 52,
  // Wide enough for "Square meter" and "Cubic meter" on one line. At 65 the
  // longest unit label wrapped, putting "meter" on a line of its own.
  unit: 78,
  unitPrice: 80,
  amount: 85,
}

/**
 * The characters the standard PDF fonts can actually print.
 *
 * pdfkit encodes Helvetica as WinAnsi, which covers Latin-1 plus a named set
 * between 0x80 and 0x9F. Anything else is not rejected — it is silently
 * encoded as whatever byte falls out, so an Arabic product name came out as
 * "bO/dAE/" and a Chinese one as punctuation. A quotation full of plausible
 * Latin nonsense is worse than one with obvious gaps, because nobody proof-
 * reads a generated document for a language they were not expecting.
 *
 * An RFQ line is free text, and GLEX's clients write Arabic, so this is a
 * matter of when, not whether. Unprintable characters become "?" so that staff
 * see the problem on screen before the offer leaves. Printing those languages
 * properly needs an embedded font and a shaping layer; see the note at the top.
 */
const WINANSI_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ'.split(''))

export function printable(text: string): string {
  let out = ''
  let lastWasPlaceholder = false

  for (const character of text) {
    const code = character.codePointAt(0)!
    const ok =
      character === '\n' ||
      (code >= 0x20 && code <= 0x7e) ||
      (code >= 0xa0 && code <= 0xff) ||
      WINANSI_EXTRA.has(character)

    if (ok) {
      out += character
      lastWasPlaceholder = false
    } else if (!lastWasPlaceholder) {
      // One marker per run, so a whole Arabic phrase is not a wall of "?".
      out += '?'
      lastWasPlaceholder = true
    }
  }

  return out
}

function formatDate(value: Date): string {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Riyadh',
  }).format(value)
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

  const doc = new PDFDocument({
    size: 'A4',
    margin: MARGIN,
    bufferPages: true,
    info: {
      Title: 'Quotation ' + input.reference,
      Author: GLEX_COMPANY.legalName,
      Subject: 'Quotation against ' + input.rfqReference,
      Creator: GLEX_COMPANY.website,
    },
  })

  const chunks: Buffer[] = []
  doc.on('data', (chunk: Buffer) => chunks.push(chunk))
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)
  })

  // --- Letterhead ----------------------------------------------------------
  const headerTop = doc.y

  if (logo) {
    doc.image(logo, MARGIN, headerTop, { width: 170 })
  } else {
    doc
      .font('Helvetica-Bold')
      .fontSize(22)
      .fillColor(INK)
      .text(GLEX_COMPANY.brandName, MARGIN, headerTop)
    doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(GLEX_COMPANY.legalName.toUpperCase())
  }

  const issuerLines = [
    'King Road Tower, Office 1003',
    'Ash Shati District, P.O. Box 442',
    'Jeddah 21411, Kingdom of Saudi Arabia',
    'CR ' + GLEX_COMPANY.crNumber + '   |   VAT ' + GLEX_COMPANY.vatNumber,
    GLEX_COMPANY.phoneDisplay + '   |   www.exporthouse.com.sa',
  ]
  doc
    .font('Helvetica')
    .fontSize(8)
    .fillColor(MUTED)
    .text(issuerLines.join('\n'), MARGIN + CONTENT_WIDTH - 230, headerTop + 2, {
      width: 230,
      align: 'right',
      lineGap: 1.5,
    })

  // The letterhead is two independent blocks, so the cursor goes below
  // whichever of them ran longer.
  doc.y = Math.max(doc.y, headerTop + (logo ? 78 : 70))
  doc.x = MARGIN

  // --- Title ---------------------------------------------------------------
  rule(doc, 1.6, INK)
  doc.moveDown(0.5)

  const titleTop = doc.y
  doc
    .font('Helvetica-Bold')
    .fontSize(15)
    .fillColor(INK)
    .text('QUOTATION', MARGIN, titleTop, { characterSpacing: 1 })
  doc
    .font('Helvetica')
    .fontSize(9.5)
    .fillColor(MUTED)
    .text(
      input.version > 1 ? input.reference + '   ·   Revision ' + input.version : input.reference,
      MARGIN,
      titleTop + 3,
      { width: CONTENT_WIDTH, align: 'right' }
    )
  doc.x = MARGIN
  doc.y = titleTop + 22
  rule(doc, 0.7, RULE)
  doc.y += 16

  // --- Parties -------------------------------------------------------------
  const partiesTop = doc.y
  const columnWidth = (CONTENT_WIDTH - 30) / 3

  const partiesBottom = Math.max(
    party(doc, 'TO', MARGIN, partiesTop, columnWidth, [
      input.client.company,
      input.client.contact,
      [input.client.city, input.client.country].filter(Boolean).join(', '),
    ]),
    party(doc, 'AGAINST RFQ', MARGIN + columnWidth + 15, partiesTop, columnWidth, [
      input.rfqReference,
      input.rfqSubmittedAt ? 'Received ' + formatDate(input.rfqSubmittedAt) : null,
    ]),
    party(doc, 'ISSUED', MARGIN + (columnWidth + 15) * 2, partiesTop, columnWidth, [
      formatDate(input.issuedAt),
      input.validUntil ? 'Valid until ' + formatDate(input.validUntil) : 'Validity on request',
    ])
  )

  doc.x = MARGIN
  doc.y = partiesBottom + 18

  // --- Lines ---------------------------------------------------------------
  tableHeader(doc)

  for (const line of input.lines) {
    // A break mid-row would separate a price from the thing it prices.
    if (doc.y > 690) {
      doc.addPage()
      tableHeader(doc)
    }
    tableRow(doc, line)
  }

  // --- Totals --------------------------------------------------------------
  doc.y += 8
  if (doc.y > 660) doc.addPage()

  const totalsLeft = MARGIN + CONTENT_WIDTH - 240
  const labelWidth = 150
  const valueWidth = 90

  totalRow(doc, totalsLeft, labelWidth, valueWidth, 'Goods subtotal', input.goodsSubtotal)
  if (input.freightAmount > 0) {
    totalRow(doc, totalsLeft, labelWidth, valueWidth, 'Freight', input.freightAmount)
  }
  if (input.insuranceAmount > 0) {
    totalRow(doc, totalsLeft, labelWidth, valueWidth, 'Insurance', input.insuranceAmount)
  }
  if (input.otherCharges > 0) {
    totalRow(
      doc,
      totalsLeft,
      labelWidth,
      valueWidth,
      input.otherChargesLabel || 'Other charges',
      input.otherCharges
    )
  }
  // VAT prints even at zero: a buyer and an auditor both need to see that the
  // rate was considered and found to be nil, not that it was forgotten.
  totalRow(
    doc,
    totalsLeft,
    labelWidth,
    valueWidth,
    input.vatRate === 0 ? 'VAT — export, zero-rated (0%)' : 'VAT (' + input.vatRate + '%)',
    input.vatAmount
  )

  doc.y += 3
  doc
    .moveTo(totalsLeft, doc.y)
    .lineTo(MARGIN + CONTENT_WIDTH, doc.y)
    .lineWidth(1.4)
    .strokeColor(INK)
    .stroke()
  doc.y += 6

  const grandTop = doc.y
  doc
    .font('Helvetica-Bold')
    .fontSize(11)
    .fillColor(INK)
    .text('Total · ' + input.currency, totalsLeft, grandTop, { width: labelWidth })
  doc
    .font('Helvetica-Bold')
    .fontSize(11)
    .fillColor(INK)
    .text(formatAmount(input.total), totalsLeft + labelWidth, grandTop, {
      width: valueWidth,
      align: 'right',
    })

  doc.x = MARGIN
  doc.y = grandTop + 32

  // --- Terms ---------------------------------------------------------------
  rule(doc, 0.7, RULE)
  doc.y += 14

  const termsTop = doc.y
  const incoterm = input.incoterm
    ? [input.incoterm, input.incotermPlace].filter(Boolean).join(' ') + ' (Incoterms 2020)'
    : 'As agreed'

  const termsBottom = Math.max(
    party(doc, 'INCOTERM', MARGIN, termsTop, columnWidth, [incoterm]),
    party(doc, 'PAYMENT', MARGIN + columnWidth + 15, termsTop, columnWidth, [
      input.paymentTerms || 'As agreed',
    ]),
    party(doc, 'LEAD TIME', MARGIN + (columnWidth + 15) * 2, termsTop, columnWidth, [
      input.leadTimeDays === null
        ? 'On confirmation'
        : input.leadTimeDays + ' days from confirmed order',
    ])
  )

  doc.x = MARGIN
  const originBottom = party(doc, 'ORIGIN', MARGIN, termsBottom + 16, columnWidth, [
    'Kingdom of Saudi Arabia',
  ])
  doc.x = MARGIN
  doc.y = originBottom + 18

  if (input.notes) {
    doc
      .font('Helvetica-Bold')
      .fontSize(7)
      .fillColor(MUTED)
      .text('NOTES', MARGIN, doc.y, { characterSpacing: 0.8 })
    doc.y += 3
    doc
      .font('Helvetica')
      .fontSize(9)
      .fillColor(INK)
      .text(printable(input.notes), MARGIN, doc.y, { width: CONTENT_WIDTH, lineGap: 1.5 })
  }

  // --- Footer, on every page ----------------------------------------------
  // Needs `bufferPages`, or switchToPage throws on a document whose earlier
  // pages have already been flushed.
  const pages = doc.bufferedPageRange()
  for (let index = 0; index < pages.count; index += 1) {
    doc.switchToPage(pages.start + index)
    doc
      .font('Helvetica')
      .fontSize(7.5)
      .fillColor(MUTED)
      .text(
        GLEX_COMPANY.legalName +
          '   ·   CR ' +
          GLEX_COMPANY.crNumber +
          '   ·   VAT ' +
          GLEX_COMPANY.vatNumber +
          '   ·   ' +
          input.reference,
        MARGIN,
        795,
        { width: CONTENT_WIDTH, align: 'center', lineBreak: false }
      )
  }

  doc.end()
  return finished
}

// --- drawing helpers --------------------------------------------------------

type Doc = InstanceType<typeof PDFDocument>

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
  doc: Doc,
  label: string,
  x: number,
  y: number,
  width: number,
  values: (string | null)[]
): number {
  doc
    .font('Helvetica-Bold')
    .fontSize(7)
    .fillColor(MUTED)
    .text(label, x, y, { width, characterSpacing: 0.8 })
  doc
    .font('Helvetica')
    .fontSize(9)
    .fillColor(INK)
    .text(printable(values.filter(Boolean).join('\n')) || '—', x, y + 12, { width, lineGap: 1.5 })
  return doc.y
}

function totalRow(
  doc: Doc,
  left: number,
  labelWidth: number,
  valueWidth: number,
  label: string,
  amount: number
): void {
  const top = doc.y
  doc.font('Helvetica').fontSize(9).fillColor(MUTED)

  /**
   * Measured, not assumed.
   *
   * A long charge label ("Documentation and certificate of origin") wraps to
   * two lines, and a fixed 14pt step then drew the next row straight through
   * it — the VAT line and the word "origin" came out as one unreadable smear
   * of overlapping glyphs. Asking the document how tall the text actually is
   * costs nothing and cannot be out by one case.
   */
  const safeLabel = printable(label)
  const labelHeight = doc.heightOfString(safeLabel, { width: labelWidth })

  doc.text(safeLabel, left, top, { width: labelWidth })
  doc
    .font('Helvetica')
    .fontSize(9)
    .fillColor(INK)
    .text(formatAmount(amount), left + labelWidth, top, { width: valueWidth, align: 'right' })
  doc.x = MARGIN
  doc.y = top + Math.max(14, labelHeight + 3)
}

function tableHeader(doc: Doc): void {
  const top = doc.y
  const head = (text: string, x: number, width: number, align: 'left' | 'right') =>
    doc
      .font('Helvetica-Bold')
      .fontSize(7)
      .fillColor(MUTED)
      .text(text, x, top, { width, align, characterSpacing: 0.8 })

  let x = MARGIN
  head('DESCRIPTION', x, COL.description, 'left')
  x += COL.description
  head('QTY', x, COL.quantity, 'right')
  x += COL.quantity
  head('UNIT', x + 8, COL.unit - 8, 'left')
  x += COL.unit
  head('UNIT PRICE', x, COL.unitPrice, 'right')
  x += COL.unitPrice
  head('AMOUNT', x, COL.amount, 'right')

  doc.x = MARGIN
  doc.y = top + 12
  rule(doc, 0.7, RULE)
  doc.y += 8
}

function tableRow(doc: Doc, line: QuotationLineInput): void {
  const top = doc.y
  let x = MARGIN

  doc
    .font('Helvetica')
    .fontSize(9.5)
    .fillColor(INK)
    .text(printable(line.description), x, top, { width: COL.description - 8 })
  const afterDescription = doc.y

  if (line.detail) {
    doc
      .font('Helvetica')
      .fontSize(7.5)
      .fillColor(MUTED)
      .text(printable(line.detail), x, afterDescription + 1, { width: COL.description - 8 })
  }
  const rowBottom = Math.max(doc.y, top + 13)

  x += COL.description
  const cell = (text: string, width: number, align: 'left' | 'right', offset = 0) => {
    doc
      .font('Helvetica')
      .fontSize(9.5)
      .fillColor(INK)
      .text(text, x + offset, top, { width: width - offset, align })
    x += width
  }

  // Quantities print without trailing zeros: "70", not "70.000".
  cell(String(Number(line.quantity)), COL.quantity, 'right')
  cell(printable(line.unit), COL.unit, 'left', 8)
  cell(formatAmount(line.unitPrice), COL.unitPrice, 'right')
  cell(formatAmount(line.lineTotal), COL.amount, 'right')

  doc.x = MARGIN
  doc.y = rowBottom + 7
  rule(doc, 0.5, RULE)
  doc.y += 8
}
