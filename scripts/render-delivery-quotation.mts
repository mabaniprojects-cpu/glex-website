/**
 * Renders a DELIVERY-ONLY quotation so the rate sheet layout can be looked at.
 *
 * The figures are Kuehne + Nagel's own offer to GLEX, FEJED261123000401, so
 * what comes out can be held beside the document it is modelled on.
 */
import { writeFile } from 'node:fs/promises'

import { computeDeliveryTotals } from '../src/lib/quotation-pricing'
import { renderQuotationPdf, type QuotationServiceInput } from '../src/lib/quotation-pdf'

const output = process.argv[2]
if (!output) {
  console.error('Usage: npx tsx scripts/render-delivery-quotation.mts <output.pdf>')
  process.exit(1)
}

const costs: QuotationServiceInput[] = [
  { group: 'ORIGIN', name: 'Precarriage', rateBasis: 'Container', amount: 1280 },
  { group: 'MAIN_TRANSPORT', name: 'Seafreight', rateBasis: 'Container', amount: 1620 },
  { group: 'EXTRAS', name: 'B/L fee, export', rateBasis: 'Shipment', amount: 175 },
]

const totals = computeDeliveryTotals(costs, { vatRate: 0, marginRate: 5 })

const pdf = await renderQuotationPdf({
  reference: 'GLEX-QUO-2026-000002',
  version: 1,
  issuedAt: new Date(),
  validUntil: new Date(Date.now() + 26 * 24 * 60 * 60 * 1000),
  currency: 'USD',
  rfqReference: 'GLEX-RFQ-2026-000014',
  rfqSubmittedAt: new Date('2026-11-23T09:00:00Z'),
  client: {
    company: 'Khairy Construction',
    contact: 'Hossam Khairy',
    address: null,
    city: 'Khartoum',
    country: 'Sudan',
  },
  destination: { city: 'Port Sudan', country: 'Sudan' },

  scope: 'DELIVERY_ONLY',
  route: {
    origin: 'Riyadh',
    scope: 'Door → Port',
    portOfLoading: 'Jeddah',
    equipment: '1 x 40HC',
  },
  services: costs.map((service, index) => ({
    ...service,
    amount: totals.sellingAmounts[index]!,
  })),
  servicesSubtotal: totals.servicesSubtotal,

  // Nothing on the goods side: that is the point of the document.
  lines: [],
  goodsSubtotal: 0,
  freightAmount: 0,
  insuranceAmount: 0,
  otherCharges: 0,
  otherChargesLabel: null,

  vatRate: totals.vatRate,
  vatAmount: totals.vatAmount,
  total: totals.total,
  incoterm: 'CFR',
  incotermPlace: 'Port Sudan',
  paymentTerms: '100% against bill of lading',
  leadTimeDays: 21,
  notes:
    'Rates are subject to space and equipment availability, and to fuel and currency fluctuation at the time of shipment. Destination local charges are not included.',
})

await writeFile(output, pdf)
console.log('Wrote ' + output + ' (' + pdf.length + ' bytes)')
