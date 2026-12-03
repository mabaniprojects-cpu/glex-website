/**
 * Exercises the quotation flow end to end against the LOCAL database.
 *
 * It mirrors what `issueQuotation` writes, then calls the real document
 * generator, and checks what came back out of the database and the storage
 * provider. The server action itself needs a session, which a script has no
 * way to hold; everything downstream of it is the same code the action calls.
 *
 *   npx tsx scripts/verify-quotation-flow.mts <RFQ reference>
 *
 * Writes a quotation to the local database. Never run against production.
 */

import 'dotenv/config'

import { writeFile } from 'node:fs/promises'
import { db } from '../src/lib/db'
import { attachGeneratedQuotationPdf } from '../src/lib/quotation-document'
import { computeTotals } from '../src/lib/quotation-pricing'
import { nextReference, REFERENCE_SCOPES } from '../src/lib/references'
import { getStorageProvider } from '../src/lib/storage'

const reference = process.argv[2]
// Optional fourth argument: the document language to issue in.
const language = process.argv[4] ?? 'en'
if (!reference) {
  console.error('Usage: npx tsx scripts/verify-quotation-flow.mts <RFQ reference>')
  process.exit(1)
}

const fail = (message: string) => {
  console.error('FAIL: ' + message)
  process.exitCode = 1
}
const pass = (message: string) => console.log('  ok  ' + message)

const rfq = await db.rFQ.findFirst({
  where: { reference, deletedAt: null },
  select: {
    id: true,
    items: {
      orderBy: { sortOrder: 'asc' },
      select: { id: true, name: true, quantity: true, unit: true, sortOrder: true },
    },
    _count: { select: { quotations: true } },
  },
})
if (!rfq) {
  console.error('No such RFQ: ' + reference)
  process.exit(1)
}

console.log('RFQ ' + reference + ' has ' + rfq.items.length + ' lines')

// --- 1. Save a priced draft, as the pricing action does --------------------

// One price per metre to four decimal places and one in whole units: the
// four-decimal one is the case Decimal(16,4) exists for, and a run that only
// used round figures would pass whatever the column's scale was.
const UNIT_PRICES = [23.9449, 650]

for (const [index, item] of rfq.items.entries()) {
  await db.rFQItem.update({
    where: { id: item.id },
    data: { unitPrice: UNIT_PRICES[index % UNIT_PRICES.length] },
  })
}

await db.rfqPricing.upsert({
  where: { rfqId: rfq.id },
  create: {
    rfqId: rfq.id,
    currency: 'USD',
    documentLanguage: language,
    freightAmount: 6800,
    insuranceAmount: 540,
    otherCharges: 150,
    otherChargesLabel: 'Documentation and certificate of origin',
    vatRate: 0,
    incoterm: 'CFR',
    incotermPlace: 'Port Sudan',
    paymentTerms: '30% advance, 70% against bill of lading',
    leadTimeDays: 35,
  },
  update: { currency: 'USD', documentLanguage: language, freightAmount: 6800, insuranceAmount: 540 },
})
pass('pricing draft saved')

// --- 2. Issue, as the quotation action does --------------------------------

const priced = await db.rFQ.findFirstOrThrow({
  where: { id: rfq.id },
  select: {
    items: {
      orderBy: { sortOrder: 'asc' },
      select: {
        id: true,
        name: true,
        quantity: true,
        unit: true,
        unitPrice: true,
        sortOrder: true,
      },
    },
    pricing: true,
  },
})

const totals = computeTotals(
  priced.items.map((item) => ({
    quantity: Number(item.quantity),
    unitPrice: item.unitPrice === null ? null : Number(item.unitPrice),
  })),
  {
    freightAmount: Number(priced.pricing!.freightAmount ?? 0),
    insuranceAmount: Number(priced.pricing!.insuranceAmount ?? 0),
    otherCharges: Number(priced.pricing!.otherCharges ?? 0),
    vatRate: Number(priced.pricing!.vatRate),
  }
)

if (!totals.isComplete) fail('totals should be complete after pricing every line')
else pass('every line priced, total ' + totals.total)

const quotation = await db.$transaction(async (tx) => {
  const quotationRef = await nextReference(tx, REFERENCE_SCOPES.QUOTATION)
  return tx.quotation.create({
    data: {
      rfqId: rfq.id,
      reference: quotationRef,
      version: rfq._count.quotations + 1,
      currency: priced.pricing!.currency,
      documentLanguage: priced.pricing!.documentLanguage,
      validUntil: new Date(Date.now() + 29 * 24 * 60 * 60 * 1000),
      sentAt: new Date(),
      notes: 'Prices are firm for the validity period above.',
      goodsSubtotal: totals.goodsSubtotal,
      freightAmount: totals.freightAmount,
      insuranceAmount: totals.insuranceAmount,
      otherCharges: totals.otherCharges,
      otherChargesLabel: priced.pricing!.otherChargesLabel,
      vatRate: Number(priced.pricing!.vatRate),
      vatAmount: totals.vatAmount,
      totalAmount: totals.total,
      incoterm: priced.pricing!.incoterm,
      incotermPlace: priced.pricing!.incotermPlace,
      paymentTerms: priced.pricing!.paymentTerms,
      leadTimeDays: priced.pricing!.leadTimeDays,
      lines: {
        create: priced.items.map((item, index) => ({
          rfqItemId: item.id,
          description: item.name,
          quantity: item.quantity,
          unit: item.unit,
          unitPrice: item.unitPrice!,
          lineTotal: totals.lineTotals[index]!,
          sortOrder: item.sortOrder,
        })),
      },
    },
    select: { id: true, reference: true },
  })
})
pass('quotation ' + quotation.reference + ' created with ' + priced.items.length + ' lines')

// --- 3. The lines and totals that actually landed --------------------------

const stored = await db.quotation.findUniqueOrThrow({
  where: { id: quotation.id },
  select: {
    totalAmount: true,
    goodsSubtotal: true,
    vatAmount: true,
    lines: {
      orderBy: { sortOrder: 'asc' },
      select: { description: true, lineTotal: true, unitPrice: true },
    },
  },
})

if (stored.lines.length !== priced.items.length) fail('line count mismatch')
else pass('lines persisted: ' + stored.lines.map((l) => l.description).join(', '))

// The reason for the (16,4) migration: a price per metre has to come back out
// of the database the way it went in, not rounded to the nearest halala.
for (const [index, line] of stored.lines.entries()) {
  const written = UNIT_PRICES[index % UNIT_PRICES.length]!
  const readBack = Number(line.unitPrice)
  if (readBack !== written) {
    fail('unit price ' + written + ' came back as ' + readBack + ' (lost decimals?)')
  } else {
    pass('unit price ' + written + ' survived the round trip')
  }
}

const lineSum = stored.lines.reduce((total, line) => total + Number(line.lineTotal), 0)
if (Math.abs(lineSum - Number(stored.goodsSubtotal)) > 0.005) {
  fail('lines do not add up to the stored subtotal: ' + lineSum + ' vs ' + stored.goodsSubtotal)
} else {
  pass('lines add up to the stored subtotal')
}

// --- 4. The document -------------------------------------------------------

const result = await attachGeneratedQuotationPdf(quotation.reference, null)
if (!result.ok) {
  fail('document generation failed: ' + result.error)
} else {
  pass('document generated, file ' + result.fileId)

  const file = await db.storedFile.findUniqueOrThrow({
    where: { id: result.fileId },
    select: { key: true, mimeType: true, size: true, originalName: true, checksum: true },
  })
  pass('stored as ' + file.originalName + ' (' + file.size + ' bytes, ' + file.mimeType + ')')

  const linked = await db.quotation.findUniqueOrThrow({
    where: { id: quotation.id },
    select: { fileId: true },
  })
  if (linked.fileId !== result.fileId) fail('quotation.fileId was not updated')
  else pass('quotation points at the generated file')

  const bytes = await getStorageProvider().get(file.key)
  if (!bytes) fail('the file is not readable back from storage')
  else if (bytes.subarray(0, 5).toString() !== '%PDF-') fail('stored bytes are not a PDF')
  else pass('readable back from storage and begins with %PDF-')

  if (bytes) {
    const out = process.argv[3]
    if (out) {
      await writeFile(out, bytes)
      console.log('  ->  wrote a copy to ' + out)
    }
  }

  // Regenerating must be safe to do twice and must not change the offer.
  const again = await attachGeneratedQuotationPdf(quotation.reference, null)
  if (!again.ok) fail('regeneration failed')
  else {
    const after = await db.quotation.findUniqueOrThrow({
      where: { id: quotation.id },
      select: { totalAmount: true, fileId: true },
    })
    if (Number(after.totalAmount) !== Number(stored.totalAmount))
      fail('regeneration changed the total')
    else pass('regeneration left the offer unchanged (total ' + after.totalAmount + ')')
  }
}

console.log('')
console.log(process.exitCode ? 'FAILURES ABOVE' : 'All checks passed.')
await db.$disconnect()
