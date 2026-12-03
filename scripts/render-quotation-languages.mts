/**
 * Renders the same quotation in every language the site speaks, so the five
 * documents can be looked at side by side.
 *
 * A development aid, not part of the application: it touches no database and
 * writes nowhere but the directory given. Run it after changing
 * `quotation-pdf.ts` or `pdf-text.ts`.
 *
 *   npx tsx scripts/render-quotation-languages.mts <output directory>
 *
 * One line is deliberately Arabic and one Chinese whatever the document's own
 * language is, because a client writes their RFQ in their own words and the
 * renderer has to cope with a script the document was not expecting. One more
 * is priced per metre to four decimal places, which is how cable is sold and
 * the reason the unit price column carries more places than the amount.
 *
 * The figures are invented. They are not GLEX pricing.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { DOCUMENT_LANGUAGES, renderQuotationPdf } from '../src/lib/quotation-pdf'
import { computeTotals } from '../src/lib/quotation-pricing'

const outputDir = process.argv[2]
if (!outputDir) {
  console.error('Usage: npx tsx scripts/render-quotation-languages.mts <output directory>')
  process.exit(1)
}

const UNIT_LABELS: Record<string, Record<string, string>> = {
  en: { ton: 'Ton', m2: 'Square meter', piece: 'Piece', metre: 'Metre' },
  ar: { ton: 'طن', m2: 'متر مربّع', piece: 'قطعة', metre: 'متر' },
  de: { ton: 'Tonne', m2: 'Quadratmeter', piece: 'Stück', metre: 'Meter' },
  fr: { ton: 'Tonne', m2: 'Mètre carré', piece: 'Pièce', metre: 'Mètre' },
  'zh-CN': { ton: '吨', m2: '平方米', piece: '件', metre: '米' },
}

const quantities = [70, 500, 24, 2000]
// The fourth price is per metre and carries four decimals, as a mill quotes
// cable. The amount column still rounds to two: 2,000 x 23.9449 = 47,889.80.
const prices = [650, 42.5, 118.75, 23.9449]

const totals = computeTotals(
  quantities.map((quantity, index) => ({ quantity, unitPrice: prices[index]! })),
  { freightAmount: 6800, insuranceAmount: 540, otherCharges: 150, vatRate: 0 }
)

await mkdir(outputDir, { recursive: true })

for (const language of DOCUMENT_LANGUAGES) {
  const units = UNIT_LABELS[language]!

  const pdf = await renderQuotationPdf({
    language,
    reference: 'GLEX-QUO-2026-000101',
    version: 2,
    issuedAt: new Date('2026-12-03T09:00:00Z'),
    validUntil: new Date('2027-01-02T09:00:00Z'),
    currency: 'USD',
    rfqReference: 'GLEX-RFQ-2026-000055',
    rfqSubmittedAt: new Date('2026-11-20T09:00:00Z'),
    client: {
      company: 'Zadna International Co.',
      contact: 'Procurement Department',
      address: 'Al Amarat, Street 15',
      city: 'Khartoum',
      country: 'Sudan',
      crNumber: '1-234-567',
      vatNumber: 'SD-998877',
    },
    destination: { city: 'Port Sudan', country: 'Sudan' },
    lines: [
      {
        // Arabic in the description whatever the document language is.
        description: 'حديد تسليح B500B 12 مم',
        itemCode: 'GLEX-STL-0412',
        commodityCode: '7214.20',
        detail: 'Bahra Cables, KSA — IEC 60502-1',
        quantity: quantities[0]!,
        unit: units.ton!,
        unitPrice: prices[0]!,
        lineTotal: totals.lineTotals[0]!,
      },
      {
        description: 'Porcelain Floor Tile 600×600, polished',
        itemCode: 'GLEX-TIL-0600',
        commodityCode: '6907.21',
        detail: 'Origin: Kingdom of Saudi Arabia',
        quantity: quantities[1]!,
        unit: units.m2!,
        unitPrice: prices[1]!,
        lineTotal: totals.lineTotals[1]!,
      },
      {
        // Chinese in the description whatever the document language is.
        description: '钢制承插井盖 D400',
        itemCode: 'GLEX-INF-0400',
        commodityCode: '7325.10',
        detail: 'EN 124 D400',
        quantity: quantities[2]!,
        unit: units.piece!,
        unitPrice: prices[2]!,
        lineTotal: totals.lineTotals[2]!,
      },
      {
        description: 'Copper Power Cable 4 x 25 mm², XLPE/PVC 0.6/1 kV',
        itemCode: 'GLEX-CBL-0425',
        commodityCode: '8544.49',
        detail: 'Bahra Cables, KSA — IEC 60502-1',
        quantity: quantities[3]!,
        unit: units.metre!,
        unitPrice: prices[3]!,
        lineTotal: totals.lineTotals[3]!,
      },
    ],
    goodsSubtotal: totals.goodsSubtotal,
    freightAmount: totals.freightAmount,
    insuranceAmount: totals.insuranceAmount,
    otherCharges: totals.otherCharges,
    otherChargesLabel: 'Documentation and certificate of origin',
    vatRate: 0,
    vatAmount: totals.vatAmount,
    total: totals.total,
    incoterm: 'CFR',
    incotermPlace: 'Port Sudan',
    paymentTerms: '30% advance, 70% against bill of lading',
    leadTimeDays: 35,
    notes: 'Prices are firm for the validity period above.',
  })

  const file = path.join(outputDir, 'quotation-' + language + '.pdf')
  await writeFile(file, pdf)
  console.log(language.padEnd(6) + ' ' + String(pdf.length).padStart(7) + ' bytes  ' + file)
}
