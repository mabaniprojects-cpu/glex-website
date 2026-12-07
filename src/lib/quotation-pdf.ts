import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { toCardinal as arCardinal } from 'n2words/ar'
import { toCardinal as deCardinal } from 'n2words/de'
import { toCardinal as enCardinal } from 'n2words/en-GB'
import { toCardinal as frCardinal } from 'n2words/fr'
import { toCardinal as zhCardinal } from 'n2words/zh-Hans-CN'
import PDFDocument from 'pdfkit'
import arMessages from '../../messages/ar.json'
import deMessages from '../../messages/de.json'
import enMessages from '../../messages/en.json'
import frMessages from '../../messages/fr.json'
import zhMessages from '../../messages/zh-CN.json'
import { GLEX_COMPANY } from '@/lib/company'
import { drawText, measureText, registerDocumentFonts } from '@/lib/pdf-text'
import {
  formatAmount,
  formatUnitPrice,
  SERVICE_GROUP_ORDER,
  type ServiceGroupName,
} from '@/lib/quotation-pricing'

/**
 * Renders a quotation as a PDF on GLEX letterhead, in any of the five
 * languages the site speaks.
 *
 * The layout follows the UN Layout Key for Trade Documents (UNECE
 * Recommendation 1; the field list is the one the Layout Key defines for the
 * 380 commercial invoice form) as closely as a quotation sensibly can. That
 * is what gives the document the boxes a freight forwarder, a bank or a
 * customs broker expects to find: identified seller and buyer, a document
 * number and date, the reference it answers, country of origin and of
 * destination, the currency stated once and plainly, a commodity code per
 * line, totals, the amount repeated in words, and a place and date of issue
 * beside a signature area. Pages are numbered "n of total" and every
 * continuation page repeats the document identification, which the Layout
 * Key asks for and which matters the moment a two-page offer is printed and
 * the staples come out.
 *
 * Boxes the Layout Key defines that this document does NOT carry, because
 * GLEX does not yet record the data: marks and numbers, number and kind of
 * packages, gross and net weight, cube, port of loading and port of
 * discharge. The Incoterm and its named place stand in for delivery terms.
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
const CATALOGUES: Record<
  DocumentLanguage,
  { quotationDocument: Record<string, string>; units: Record<string, string> }
> = {
  en: enMessages,
  ar: arMessages,
  de: deMessages,
  fr: frMessages,
  'zh-CN': zhMessages,
}

/** English dates are day-first, as GLEX has always written them. */
const DATE_LOCALE: Record<DocumentLanguage, string> = {
  en: 'en-GB',
  ar: 'ar',
  de: 'de',
  fr: 'fr',
  'zh-CN': 'zh-CN',
}

/**
 * Spelling out the total, for the "amount in words" box.
 *
 * English uses the en-GB cardinals — "seventy-seven thousand AND ninety" —
 * to match the day-first dates the document already prints, and because that
 * is the usual register of international commercial English.
 */
const CARDINAL: Record<DocumentLanguage, (value: number) => string> = {
  en: (value) => enCardinal(value),
  ar: (value) => arCardinal(value),
  de: (value) => deCardinal(value),
  fr: (value) => frCardinal(value),
  'zh-CN': (value) => zhCardinal(value),
}

export type QuotationLineInput = {
  description: string
  /** A second line under the description — specification, brand, origin. */
  detail?: string | null
  /** GLEX catalogue code, printed so the client can quote it back. */
  itemCode?: string | null
  /** Customs commodity code (HS), which an export document is expected to carry. */
  commodityCode?: string | null
  quantity: number
  /** A human unit label ("Ton"), already resolved from the enum. */
  unit: string
  unitPrice: number
  lineTotal: number
}

/** One charge on a delivery offer's rate sheet. Margin already folded in. */
export type QuotationServiceInput = {
  group: ServiceGroupName
  name: string
  /** What the rate is charged against: "Container", "Shipment". */
  rateBasis?: string | null
  amount: number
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
    address: string | null
    city: string | null
    country: string | null
    crNumber?: string | null
    vatNumber?: string | null
  }
  /** Country of destination, which is the shipment's, not the buyer's address. */
  destination: { city: string | null; country: string }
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

  /** --- Delivery-only offers ---------------------------------------------
   * Absent means a full quotation, which is every offer issued before this
   * existed. When DELIVERY_ONLY, the route and the rate sheet are printed
   * in place of the goods table, and `services`/`servicesSubtotal` carry
   * the figures that `lines`/`goodsSubtotal` carry on a full offer.
   */
  scope?: 'FULL' | 'DELIVERY_ONLY'
  route?: {
    origin: string | null
    /** The span of the service as the trade writes it: "Door → Port". */
    scope: string | null
    portOfLoading: string | null
    equipment: string | null
  } | null
  services?: QuotationServiceInput[]
  servicesSubtotal?: number
}

const INK = '#0F2B22'
const MUTED = '#6C7C73'
const RULE = '#D9E0D3'
/**
 * The brand hues, sampled from the logo artwork rather than guessed: the two
 * circles are #007850 and #D8B038. A document that sits beside the mark has
 * to agree with it.
 */
const GREEN = '#017A4D'
const DEEP = '#01462C'
const GOLD = '#D8B038'
const PAPER = '#FFFFFF'
/** Alternate row tint. Light enough to survive a fax and a bad photocopier. */
const STRIPE = '#F7F9F6'

const MARGIN = 50
const PAGE_WIDTH = 595.28
const PAGE_HEIGHT = 841.89
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2
/** The letterhead mark, in points. 110pt is about 39mm on A4. */
const LOGO_WIDTH = 110
const FOOTER_Y = 795
/** Nothing may be drawn below this without taking a new page first. */
const CONTENT_BOTTOM = 742

/** Column widths, in logical order. Sums to 495.28. */
const COL = {
  item: 18,
  // The catalogue code gets its own column rather than sitting under the
  // description: buyers read it back to us on their purchase order, and
  // every supplier quotation we receive puts it second, after the line
  // number. A 13-character code is the longest the catalogue generates;
  // CEM425000-OPC measures 64.5pt at 8pt Helvetica, so 72 (66 usable after
  // padding) clears it. At 64 it wrapped onto a second line.
  code: 72,
  description: 131.28,
  quantity: 44,
  // Wide enough for "Square meter" and "Cubic meter" on one line. At 65 the
  // longest unit label wrapped, putting "meter" on a line of its own.
  unit: 72,
  unitPrice: 78,
  amount: 80,
}

/** Rate sheet columns. Sums to 495.28, like COL. */
const SVC = {
  name: 250,
  basis: 125.28,
  amount: 120,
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
  /** A per-unit price, which carries up to four decimals rather than two. */
  unitMoney: (amount: number) => string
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
    unitMoney: (amount) => formatUnitPrice(amount, language),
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
 * The total, spelled out.
 *
 * A figure can be altered with a pen; the same figure in words cannot be,
 * which is why commercial documents have carried both for as long as they
 * have existed. Only the major unit is spelled out, with the minor as a
 * fraction of 100 — that avoids naming the subunit of every currency GLEX
 * quotes in, in every language it writes in, which is a lot of ways to be
 * subtly wrong on a document about money.
 */
function amountInWords(ctx: Ctx, total: number, currency: string): string {
  const cents = Math.round(total * 100)
  const whole = Math.floor(cents / 100)
  const fraction = cents % 100

  let words: string
  try {
    words = CARDINAL[ctx.language](whole)
  } catch (error) {
    console.error('[quotation-pdf] Could not spell out', whole, error)
    return ''
  }

  // Sentence case: the cardinals come back lowercase, and a box of lowercase
  // under a heading reads like an accident.
  const cased = words.charAt(0).toUpperCase() + words.slice(1)

  return fraction === 0
    ? ctx.t('amountInWordsWhole', { currency, words: cased })
    : ctx.t('amountInWordsFraction', {
        currency,
        words: cased,
        fraction: String(fraction).padStart(2, '0'),
      })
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
    /**
     * The full-colour mark - gold and green circles, wordmark, both taglines.
     *
     * The 640px variant, not the 3000px master. At 110pt wide this is already
     * about 420 DPI, comfortably above print; the master works out near 2000
     * DPI and adds some 370KB to every quotation for nothing a reader or a
     * printer can see.
     */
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
    // 110pt wide, about 39mm, which puts the mark at roughly a fifth of the
    // content width. It was 165pt — 58mm, a third of the width and 71pt tall,
    // filling almost the whole 76pt header band and reading as a letterhead
    // for a brochure rather than for a commercial document. The seller block
    // opposite it is what the reader needs first.
    doc.image(logo, place(MARGIN, LOGO_WIDTH), headerTop, { width: LOGO_WIDTH })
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

  // The seller box of the Layout Key. Labelled, because an unlabelled address
  // beside a logo is branding; the document needs it to be a party.
  drawText(doc, t('seller'), {
    x: place(MARGIN + CONTENT_WIDTH - 230, 230),
    y: headerTop,
    width: 230,
    align: 'end',
    rtl,
    size: 6.5,
    bold: true,
    color: MUTED,
    characterSpacing: rtl ? 0 : 0.8,
  })

  const issuerLines = [
    GLEX_COMPANY.legalName,
    t('addressLine1'),
    t('addressLine2'),
    t('addressLine3'),
    t('crLabel') +
      ' ' +
      GLEX_COMPANY.crNumber +
      '   |   ' +
      t('vatLabel') +
      ' ' +
      GLEX_COMPANY.vatNumber,
    GLEX_COMPANY.phoneDisplay + '   |   www.exporthouse.com.sa',
  ].join('\n')

  const issuerBottom = drawText(doc, issuerLines, {
    x: place(MARGIN + CONTENT_WIDTH - 230, 230),
    y: headerTop + 11,
    width: 230,
    align: 'end',
    rtl,
    size: 8,
    color: MUTED,
    lineGap: 1.2,
  })

  // The letterhead is two independent blocks, so the cursor goes below
  // whichever of them ran longer.
  doc.y = Math.max(issuerBottom, headerTop + (logo ? 76 : 70)) + 6

  // --- Title ---------------------------------------------------------------
  // Gold over green, both off the mark: the pairing is what makes a page read
  // as GLEX's at arm's length, before any of the words are taken in.
  rule(doc, 2.2, GOLD)
  doc.y += 1
  rule(doc, 0.6, GREEN)
  doc.y += 9

  const titleTop = doc.y
  drawText(doc, t('title'), {
    x: place(MARGIN, 300),
    y: titleTop,
    width: 300,
    align: 'start',
    rtl,
    size: 20,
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
      y: titleTop + 8,
      width: CONTENT_WIDTH,
      align: 'end',
      rtl,
      size: 9.5,
      color: MUTED,
    }
  )
  doc.y = titleTop + 29
  rule(doc, 0.7, RULE)
  doc.y += 14

  // --- Parties and consignment --------------------------------------------
  const columnWidth = (CONTENT_WIDTH - 30) / 3
  const columnX = (index: number) => MARGIN + (columnWidth + 15) * index

  const firstRowTop = doc.y
  const firstRowBottom = Math.max(
    party(ctx, t('buyer'), columnX(0), firstRowTop, columnWidth, [
      input.client.company,
      input.client.contact,
      input.client.address,
      [input.client.city, input.client.country].filter(Boolean).join(', '),
      input.client.crNumber ? t('crLabel') + ' ' + input.client.crNumber : null,
      input.client.vatNumber ? t('vatLabel') + ' ' + input.client.vatNumber : null,
    ]),
    party(ctx, t('againstRfq'), columnX(1), firstRowTop, columnWidth, [
      input.rfqReference,
      input.rfqSubmittedAt ? t('received', { date: date(input.rfqSubmittedAt) }) : null,
    ]),
    party(ctx, t('issued'), columnX(2), firstRowTop, columnWidth, [
      date(input.issuedAt),
      input.validUntil ? t('validUntil', { date: date(input.validUntil) }) : t('validityOnRequest'),
    ])
  )

  const deliveryOnly = input.scope === 'DELIVERY_ONLY'

  const secondRowTop = firstRowBottom + 12
  const secondRowBottom = Math.max(
    // ORIGIN is where the GOODS come from, and on a delivery offer the client
    // bought them somewhere we had no part in. Printing our own country there
    // would be a claim about cargo we never handled — false outright on a
    // route that never touches the Kingdom. The ROUTE row below says where
    // the carriage actually starts, which is the only origin we can vouch for.
    deliveryOnly
      ? secondRowTop
      : party(ctx, t('origin'), columnX(0), secondRowTop, columnWidth, [t('originCountry')]),
    party(ctx, t('destination'), columnX(1), secondRowTop, columnWidth, [
      [input.destination.city, input.destination.country].filter(Boolean).join(', '),
    ]),
    party(ctx, t('currencyLabel'), columnX(2), secondRowTop, columnWidth, [input.currency])
  )

  doc.y = secondRowBottom + 16

  // --- Route ---------------------------------------------------------------
  // A rate is meaningless without the journey it prices, and the header above
  // carries only the destination: the goods on a full offer come from our
  // warehouse, but carriage we sell may start anywhere.
  if (deliveryOnly && input.route) {
    const route = input.route
    const rowTop = doc.y
    const rowBottom = Math.max(
      party(ctx, t('route'), columnX(0), rowTop, columnWidth, [
        [routeText(route.origin), input.destination.city || input.destination.country]
          .filter(Boolean)
          .join(ROUTE_SEPARATOR),
        route.portOfLoading ? t('viaPort', { port: routeText(route.portOfLoading)! }) : null,
      ]),
      party(ctx, t('serviceScope'), columnX(1), rowTop, columnWidth, [routeText(route.scope)]),
      party(ctx, t('equipment'), columnX(2), rowTop, columnWidth, [routeText(route.equipment)])
    )
    doc.y = rowBottom + 16
  }

  // --- Lines, or the rate sheet in their place -----------------------------
  if (deliveryOnly) {
    serviceTableHeader(ctx)

    for (const group of SERVICE_GROUP_ORDER) {
      const inGroup = (input.services ?? []).filter((service) => service.group === group)
      // An offer with no origin charges should not print an empty heading.
      if (inGroup.length === 0) continue

      // A heading stranded at the foot of a page is worse than no heading.
      if (doc.y > CONTENT_BOTTOM - 60) {
        continuationPage(ctx, input)
        serviceTableHeader(ctx)
      }
      serviceGroupHeading(ctx, serviceGroupLabel(ctx, group))

      for (const service of inGroup) {
        if (doc.y > CONTENT_BOTTOM - 40) {
          continuationPage(ctx, input)
          serviceTableHeader(ctx)
        }
        serviceRow(ctx, service)
      }
    }
  } else {
    tableHeader(ctx)

    for (const [index, line] of input.lines.entries()) {
      // A break mid-row would separate a price from the thing it prices.
      if (doc.y > CONTENT_BOTTOM - 40) {
        continuationPage(ctx, input)
        tableHeader(ctx)
      }
      tableRow(ctx, line, index + 1)
    }
  }

  // --- Totals --------------------------------------------------------------
  doc.y += 6
  if (doc.y > CONTENT_BOTTOM - 110) continuationPage(ctx, input)

  const totalsX = MARGIN + CONTENT_WIDTH - 240
  const labelWidth = 150
  const valueWidth = 90

  if (deliveryOnly) {
    // The charges above, added up. There is no goods subtotal to print and
    // no carriage to add to it: the carriage IS the offer.
    totalRow(
      ctx,
      totalsX,
      labelWidth,
      valueWidth,
      t('servicesSubtotal'),
      input.servicesSubtotal ?? 0
    )
  } else {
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

  // The grand total sits in a tinted bar rather than under a rule: it is the
  // one number most readers look for, and it should be findable at arm's
  // length.
  doc.y += 4
  const grandTop = doc.y
  doc.rect(place(totalsX, 240), grandTop, 240, 22).fill(GREEN)

  drawText(doc, t('total') + '  ' + input.currency, {
    x: place(totalsX + 8, labelWidth - 8),
    y: grandTop + 6,
    width: labelWidth - 8,
    align: 'start',
    rtl,
    size: 11,
    bold: true,
    color: PAPER,
  })
  drawText(doc, money(input.total), {
    x: place(totalsX + labelWidth, valueWidth - 8),
    y: grandTop + 6,
    width: valueWidth - 8,
    align: 'end',
    rtl,
    size: 11,
    bold: true,
    color: PAPER,
  })

  doc.y = grandTop + 32

  // --- Amount in words -----------------------------------------------------
  const words = amountInWords(ctx, input.total, input.currency)
  if (words) {
    doc.y = labelled(ctx, t('amountInWords'), words, MARGIN, doc.y, CONTENT_WIDTH) + 14
  }

  // --- Terms ---------------------------------------------------------------
  if (doc.y > CONTENT_BOTTOM - 70) continuationPage(ctx, input)

  rule(doc, 0.7, RULE)
  doc.y += 12

  const termsTop = doc.y
  const incoterm = input.incoterm
    ? [input.incoterm, input.incotermPlace].filter(Boolean).join(' ') + ' ' + t('incotermsEdition')
    : t('asAgreed')

  doc.y =
    Math.max(
      party(ctx, t('incoterm'), columnX(0), termsTop, columnWidth, [incoterm]),
      party(ctx, t('payment'), columnX(1), termsTop, columnWidth, [
        input.paymentTerms || t('asAgreed'),
      ]),
      party(ctx, t('leadTime'), columnX(2), termsTop, columnWidth, [
        input.leadTimeDays === null
          ? t('onConfirmation')
          : t('leadTimeValue', { days: input.leadTimeDays }),
      ])
    ) + 14

  if (input.notes) {
    if (doc.y > CONTENT_BOTTOM - 40) continuationPage(ctx, input)
    doc.y = labelled(ctx, t('notes'), input.notes, MARGIN, doc.y, CONTENT_WIDTH) + 12
  }

  // --- Issue and signatures ------------------------------------------------
  // The Layout Key's authentication area. It needs about 100pt; starting it
  // at the foot of a page and running the signature lines off the bottom
  // would be worse than a clean break.
  if (doc.y > CONTENT_BOTTOM - 110) continuationPage(ctx, input)

  rule(doc, 0.7, RULE)
  doc.y += 12

  doc.y =
    labelled(
      ctx,
      t('placeOfIssue'),
      t('issuePlace') + '   ·   ' + date(input.issuedAt),
      MARGIN,
      doc.y,
      CONTENT_WIDTH
    ) + 16

  const signatureWidth = (CONTENT_WIDTH - 30) / 2
  // Captured before either block is drawn. Read inline, the second argument
  // would see a `doc.y` that the first block had already moved, and the two
  // signature panels came out at different heights.
  const signatureTop = doc.y
  doc.y =
    Math.max(
      signatureBlock(ctx, t('signatureFor'), MARGIN, signatureTop, signatureWidth),
      signatureBlock(
        ctx,
        t('signatureAccepted'),
        MARGIN + signatureWidth + 30,
        signatureTop,
        signatureWidth
      )
    ) + 12

  drawText(doc, t('notATaxInvoice'), {
    x: MARGIN,
    y: doc.y,
    width: CONTENT_WIDTH,
    align: 'start',
    rtl,
    size: 7,
    color: MUTED,
  })

  // --- Footer, on every page ----------------------------------------------
  // Needs `bufferPages`, or switchToPage throws on a document whose earlier
  // pages have already been flushed. Page "n of total" can only be written
  // once the total is known, which is the other reason for buffering.
  const identity = [
    GLEX_COMPANY.legalName,
    t('crLabel') + ' ' + GLEX_COMPANY.crNumber,
    t('vatLabel') + ' ' + GLEX_COMPANY.vatNumber,
    input.reference,
  ].join('   ·   ')

  const pages = doc.bufferedPageRange()
  for (let index = 0; index < pages.count; index += 1) {
    doc.switchToPage(pages.start + index)

    doc
      .moveTo(MARGIN, FOOTER_Y - 8)
      .lineTo(MARGIN + CONTENT_WIDTH, FOOTER_Y - 8)
      .lineWidth(0.5)
      .strokeColor(RULE)
      .stroke()

    drawText(doc, identity, {
      x: MARGIN,
      y: FOOTER_Y,
      width: CONTENT_WIDTH - 90,
      align: 'start',
      rtl,
      size: 7,
      color: MUTED,
    })
    drawText(doc, t('page', { n: index + 1, total: pages.count }), {
      x: place(MARGIN + CONTENT_WIDTH - 90, 90),
      y: FOOTER_Y,
      width: 90,
      align: 'end',
      rtl,
      size: 7,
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
 * Starts a continuation page.
 *
 * The Layout Key asks a continuation page to repeat the document's
 * identification, and it is simply good sense: a loose second sheet with
 * nothing but numbers on it cannot be matched back to the offer it belongs
 * to. Page numbering is added at the end, once the total is known.
 */
function continuationPage(ctx: Ctx, input: QuotationDocumentInput): void {
  const { doc, rtl, t, place } = ctx
  doc.addPage()

  const top = MARGIN
  drawText(doc, t('title'), {
    x: place(MARGIN, 200),
    y: top,
    width: 200,
    align: 'start',
    rtl,
    size: 10,
    bold: true,
    color: INK,
    characterSpacing: rtl ? 0 : 0.8,
  })
  drawText(
    doc,
    input.version > 1
      ? input.reference + '   ·   ' + t('revision', { n: input.version })
      : input.reference,
    {
      x: MARGIN,
      y: top + 1,
      width: CONTENT_WIDTH,
      align: 'end',
      rtl,
      size: 8.5,
      color: MUTED,
    }
  )

  doc.y = top + 16
  rule(doc, 1.4, GOLD)
  doc.y += 0.8
  rule(doc, 0.5, GREEN)
  doc.y += 12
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
  return labelled(ctx, label, values.filter(Boolean).join('\n') || '—', x, y, width)
}

/** The same label-over-value block, for a single string. */
function labelled(
  ctx: Ctx,
  label: string,
  value: string,
  x: number,
  y: number,
  width: number
): number {
  const { doc, rtl, place } = ctx
  const physicalX = place(x, width)

  drawText(doc, label, {
    x: physicalX,
    y,
    width,
    align: 'start',
    rtl,
    size: 6.5,
    bold: true,
    color: MUTED,
    characterSpacing: rtl ? 0 : 0.8,
  })

  return drawText(doc, value, {
    x: physicalX,
    y: y + 11,
    width,
    align: 'start',
    rtl,
    size: 9,
    color: INK,
    lineGap: 1.4,
  })
}

/** A caption with ruled lines under it for a name, a signature and a date. */
function signatureBlock(ctx: Ctx, caption: string, x: number, y: number, width: number): number {
  const { doc, rtl, t, place } = ctx
  const physicalX = place(x, width)

  drawText(doc, caption, {
    x: physicalX,
    y,
    width,
    align: 'start',
    rtl,
    size: 6.5,
    bold: true,
    color: MUTED,
    characterSpacing: rtl ? 0 : 0.8,
  })

  let cursor = y + 24
  for (const label of [t('signatureName'), t('signatureSign'), t('signatureDate')]) {
    doc
      .moveTo(physicalX, cursor)
      .lineTo(physicalX + width, cursor)
      .lineWidth(0.5)
      .strokeColor(RULE)
      .stroke()

    drawText(doc, label, {
      x: physicalX,
      y: cursor + 2,
      width,
      align: 'start',
      rtl,
      size: 6.5,
      color: MUTED,
    })
    cursor += 26
  }

  return cursor - 12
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
  const labelHeight = measureText(doc, label, {
    x: 0,
    y: 0,
    width: labelWidth - 8,
    size: 9,
    color: MUTED,
    rtl,
  })

  drawText(doc, label, {
    x: place(x + 8, labelWidth - 8),
    y: top,
    width: labelWidth - 8,
    align: 'start',
    rtl,
    size: 9,
    color: MUTED,
  })
  drawText(doc, money(amount), {
    x: place(x + labelWidth, valueWidth - 8),
    y: top,
    width: valueWidth - 8,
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

  // A solid band rather than a tint: it separates the goods from everything
  // above them at a glance, marks where the table restarts on a continuation
  // page, and is the strongest single cue that this came from GLEX.
  doc.rect(MARGIN, top, CONTENT_WIDTH, 16).fill(DEEP)

  const head = (text: string, x: number, width: number, align: 'start' | 'end', offset = 0) =>
    drawText(doc, text, {
      x: place(x + offset, width - offset),
      y: top + 5,
      width: width - offset,
      align,
      rtl,
      size: 6.5,
      bold: true,
      color: PAPER,
      characterSpacing: rtl ? 0 : 0.8,
    })

  let x = MARGIN
  head(t('colItem'), x, COL.item, 'start', 4)
  x += COL.item
  head(t('colItemCode'), x, COL.code, 'start')
  x += COL.code
  head(t('colDescription'), x, COL.description, 'start')
  x += COL.description
  head(t('colQuantity'), x, COL.quantity, 'end')
  x += COL.quantity
  head(t('colUnit'), x, COL.unit, 'start', 8)
  x += COL.unit
  head(t('colUnitPrice'), x, COL.unitPrice, 'end')
  x += COL.unitPrice
  head(t('colAmount'), x, COL.amount, 'end', 0)

  doc.y = top + 16 + 8
}

function tableRow(ctx: Ctx, line: QuotationLineInput, number: number): void {
  const { doc, rtl, place, money, unitMoney, t } = ctx
  const top = doc.y
  let x = MARGIN

  // The codes a customs broker and a buyer's purchasing system need, under
  // the words a human reads. Built here rather than where it is drawn so the
  // row can be measured first.
  const detail = [
    line.commodityCode ? t('commodityCode', { code: line.commodityCode }) : null,
    line.detail,
  ]
    .filter(Boolean)
    .join('   ·   ')

  /**
   * Every second row carries a faint tint, as on the reference document.
   *
   * It has to be painted before the text, and a PDF has no z-order to rescue
   * a rectangle drawn afterwards - it would simply cover the row. So the two
   * cells that can wrap are measured first and the band is drawn to fit. A
   * description runs to three lines often enough that a fixed height would
   * slice one.
   */
  if (number % 2 === 0) {
    const measure = (text: string, width: number, size: number) =>
      text ? measureText(doc, text, { x: 0, y: 0, width, size, color: INK, rtl }) : 0

    const codeHeight = measure(line.itemCode ?? '', COL.code - 6, 8)
    let bodyHeight = measure(line.description, COL.description - 8, 9.5)
    if (detail) bodyHeight += 1 + measure(detail, COL.description - 8, 7)

    const height = Math.max(codeHeight, bodyHeight, 13) + 7
    doc.rect(MARGIN, top - 3.5, CONTENT_WIDTH, height).fill(STRIPE)
  }

  drawText(doc, String(number), {
    x: place(x + 4, COL.item - 4),
    y: top,
    width: COL.item - 4,
    align: 'start',
    rtl,
    size: 9.5,
    color: MUTED,
  })
  x += COL.item

  // Inked rather than muted, unlike the codes below: this is the field a
  // buyer copies onto their purchase order, so it has to read as content.
  const codeBottom = drawText(doc, line.itemCode ?? '', {
    x: place(x, COL.code - 6),
    y: top,
    width: COL.code - 6,
    align: 'start',
    rtl,
    size: 8,
    color: INK,
  })
  x += COL.code

  let descriptionBottom = drawText(doc, line.description, {
    x: place(x, COL.description - 8),
    y: top,
    width: COL.description - 8,
    align: 'start',
    rtl,
    size: 9.5,
    color: INK,
  })

  if (detail) {
    descriptionBottom = drawText(doc, detail, {
      x: place(x, COL.description - 8),
      y: descriptionBottom + 1,
      width: COL.description - 8,
      align: 'start',
      rtl,
      size: 7,
      color: MUTED,
    })
  }
  const rowBottom = Math.max(descriptionBottom, codeBottom, top + 13)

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
  cell(unitMoney(line.unitPrice), COL.unitPrice, 'end')
  cell(money(line.lineTotal), COL.amount, 'end')

  doc.y = rowBottom + 7
  rule(doc, 0.5, RULE)
  doc.y += 7
}

/**
 * Latin text is drawn in Helvetica, a PDF built-in, so it can only carry what
 * WinAnsiEncoding holds — and that has no arrow. A route typed or pasted as
 * "Door → Port", which is exactly how a forwarder writes it, would lose the
 * arrow with no error and no mark on the page. An en dash says the same
 * thing, survives every encoding here, and reads the right way round in
 * Arabic, where an arrow would not.
 */
const ROUTE_SEPARATOR = ' – '

function routeText(value: string | null | undefined): string | null {
  if (!value) return null
  return value.replace(/[←→⟵⟶➔➜]/g, '–')
}

/**
 * --- The rate sheet -------------------------------------------------------
 *
 * A delivery offer prints charges, not goods: no line numbers, no
 * quantities, no unit prices. What a forwarder gives instead is a service
 * name, the basis it is charged against, and an amount, read in three bands.
 */
function serviceTableHeader(ctx: Ctx): void {
  const { doc, rtl, t, place } = ctx
  const top = doc.y

  doc.rect(MARGIN, top, CONTENT_WIDTH, 16).fill(DEEP)

  const head = (text: string, x: number, width: number, align: 'start' | 'end', offset = 0) =>
    drawText(doc, text, {
      x: place(x + offset, width - offset),
      y: top + 5,
      width: width - offset,
      align,
      rtl,
      size: 6.5,
      bold: true,
      color: PAPER,
      characterSpacing: rtl ? 0 : 0.8,
    })

  let x = MARGIN
  head(t('colServices'), x, SVC.name, 'start', 4)
  x += SVC.name
  head(t('colRateBasis'), x, SVC.basis, 'start')
  x += SVC.basis
  head(t('colAmount'), x, SVC.amount, 'end')

  doc.y = top + 16 + 8
}

/**
 * Which band a group is called.
 *
 * A switch rather than a lookup table: the test that hunts for message keys
 * nobody asks for reads the source for `t('…')` literals, and a key reached
 * through a record is invisible to it — it would report these three as dead
 * and be wrong. TypeScript still checks the switch is exhaustive.
 */
function serviceGroupLabel(ctx: Ctx, group: ServiceGroupName): string {
  switch (group) {
    case 'ORIGIN':
      return ctx.t('groupOrigin')
    case 'MAIN_TRANSPORT':
      return ctx.t('groupMainTransport')
    case 'EXTRAS':
      return ctx.t('groupExtras')
  }
}

/** The band naming a group. Nothing is drawn for a group with no charges. */
function serviceGroupHeading(ctx: Ctx, label: string): void {
  const { doc, rtl, place } = ctx
  const top = doc.y

  // A short green keyline beside the name, rather than a filled band: three
  // of these on one rate sheet would otherwise fight the table header above
  // them for attention.
  doc.rect(place(MARGIN, 3), top + 1.5, 3, 8).fill(GREEN)

  drawText(doc, label, {
    x: place(MARGIN + 8, CONTENT_WIDTH - 8),
    y: top,
    width: CONTENT_WIDTH - 8,
    align: 'start',
    rtl,
    size: 7.5,
    bold: true,
    color: DEEP,
    characterSpacing: rtl ? 0 : 0.6,
  })

  doc.y = top + 13
}

function serviceRow(ctx: Ctx, service: QuotationServiceInput): void {
  const { doc, rtl, place, money } = ctx
  const top = doc.y

  const nameBottom = drawText(doc, service.name, {
    x: place(MARGIN + 4, SVC.name - 8),
    y: top,
    width: SVC.name - 8,
    align: 'start',
    rtl,
    size: 9.5,
    color: INK,
  })

  drawText(doc, service.rateBasis ?? '', {
    x: place(MARGIN + SVC.name, SVC.basis - 8),
    y: top,
    width: SVC.basis - 8,
    align: 'start',
    rtl,
    size: 9.5,
    color: MUTED,
  })

  drawText(doc, money(service.amount), {
    x: place(MARGIN + SVC.name + SVC.basis, SVC.amount),
    y: top,
    width: SVC.amount,
    align: 'end',
    rtl,
    size: 9.5,
    color: INK,
  })

  doc.y = Math.max(nameBottom, top + 13) + 7
  rule(doc, 0.5, RULE)
  doc.y += 7
}

/** Exported for the layout test: the page the footer must never be drawn over. */
export const LAYOUT = { PAGE_HEIGHT, FOOTER_Y, CONTENT_BOTTOM, CONTENT_WIDTH, COL }
