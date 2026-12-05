/**
 * Renders a sample quotation PDF so the layout can be looked at.
 *
 * A development aid, not part of the application: it touches no database and
 * writes nowhere but the path given. Run it after changing `quotation-pdf.ts`.
 *
 *   npx tsx scripts/render-sample-quotation.mts <output.pdf>
 *
 * The figures are invented. They are not GLEX pricing.
 */

import { writeFile } from 'node:fs/promises'
import { computeTotals } from '../src/lib/quotation-pricing'
import { renderQuotationPdf } from '../src/lib/quotation-pdf'

const output = process.argv[2]
if (!output) {
  console.error('Usage: npx tsx scripts/render-sample-quotation.mts <output.pdf>')
  process.exit(1)
}

const lines = [
  { quantity: 70, unitPrice: 650 },
  { quantity: 1200, unitPrice: 12.4 },
  { quantity: 18.5, unitPrice: 333.333 },
]

const totals = computeTotals(lines, {
  freightAmount: 6800,
  insuranceAmount: 540,
  otherCharges: 150,
  vatRate: 0,
})

const descriptions = [
  {
    description: 'Steel Rebar',
    detail: 'Grade B500B, 12 mm — Saudi origin',
    unit: 'Ton',
    itemCode: 'REB012000-STB',
    commodityCode: '7214.20',
  },
  {
    description: 'Portland Cement OPC 42.5N',
    detail: 'Bagged, 50 kg, shrink-wrapped on pallets',
    unit: 'Ton',
    itemCode: 'CEM425000-OPC',
  },
  {
    description:
      'Ceramic Floor Tile, 600 x 600 mm, rectified porcelain, matt finish, grade AA — a deliberately long description, to prove the row grows instead of overlapping the column beside it',
    detail: null,
    unit: 'Square metre',
    itemCode: 'TIL600600-POR',
  },
]

const pdf = await renderQuotationPdf({
  reference: 'GLEX-QUO-2026-000001',
  version: 1,
  issuedAt: new Date(),
  validUntil: new Date(Date.now() + 29 * 24 * 60 * 60 * 1000),
  currency: 'USD',
  rfqReference: 'GLEX-RFQ-2026-000002',
  rfqSubmittedAt: new Date('2026-10-06T09:00:00Z'),
  client: {
    company: 'Khairy Construction',
    contact: 'Hossam Khairy',
    address: null,
    city: 'Khartoum',
    country: 'Sudan',
  },
  destination: { city: 'Khartoum', country: 'Sudan' },
  lines: descriptions.map((item, index) => ({
    ...item,
    quantity: lines[index].quantity,
    unitPrice: lines[index].unitPrice,
    lineTotal: totals.lineTotals[index] ?? 0,
  })),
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
  notes:
    'Prices are firm for the validity period above and subject to material availability at the time of order confirmation. Partial shipment is permitted.',
})

await writeFile(output, pdf)
console.log('Wrote ' + output + ' (' + pdf.length + ' bytes)')
