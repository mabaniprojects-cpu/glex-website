/**
 * Smoke-tests the two queries behind the pricing section.
 *
 * A development aid: it reads and writes nothing. It exists because the two
 * queries are the only part of that section a type-check cannot prove —
 * whether Prisma will actually accept the relation filters and the select.
 *
 *   npx tsx scripts/check-pricing-queue.mts
 */

import 'dotenv/config'
import { getRfqForPricing, listPricingQueue } from '../src/lib/admin'

const awaiting = await listPricingQueue({ take: 10 })
const issued = await listPricingQueue({ take: 10, issued: true })

console.log('awaiting a price: ' + awaiting.total)
for (const row of awaiting.items) {
  console.log(
    '  ' +
      row.reference.padEnd(24) +
      (row.organization?.name ?? row.guestCompany ?? '—').padEnd(26) +
      row.pricedLines +
      ' of ' +
      row.totalLines +
      ' priced'
  )
}

console.log('offer sent: ' + issued.total)
for (const row of issued.items) {
  const q = row.latestQuotation
  console.log(
    '  ' +
      row.reference.padEnd(24) +
      (q ? q.reference + '  v' + q.version + '  ' + q.currency + ' ' + q.totalAmount : 'none')
  )
}

// The two lists must not overlap: an RFQ is either waiting or sent, and a
// reference appearing in both would mean the filter is wrong, not that the
// desk has two jobs.
const overlap = awaiting.items
  .map((row) => row.reference)
  .filter((reference) => issued.items.some((row) => row.reference === reference))
console.log(overlap.length === 0 ? 'ok  the two views are disjoint' : 'FAIL overlap: ' + overlap)

const first = awaiting.items[0] ?? issued.items[0]
if (first) {
  const rfq = await getRfqForPricing(first.reference)
  console.log(
    rfq
      ? 'ok  workspace loaded ' +
          rfq.reference +
          ': ' +
          rfq.items.length +
          ' items, ' +
          rfq.quotations.length +
          ' quotations, draft ' +
          (rfq.pricing ? 'present' : 'none')
      : 'FAIL workspace query returned nothing for ' + first.reference
  )
}
