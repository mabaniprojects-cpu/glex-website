/**
 * Hides every open RFQ, so the RFQ tab starts clean.
 *
 * SOFT delete: it sets `deletedAt` and nothing else. Every RFQ query in the
 * application filters on that column, so the requests disappear from the
 * admin list, the pricing queue and the client dashboard at once — and come
 * back with a single UPDATE if that turns out to be wrong.
 *
 * It deliberately does NOT hard delete. An RFQ row cascades into eight
 * tables, Quotation among them, so removing one destroys the frozen record
 * of an offer that was actually sent to a client. Issued quotations are not
 * touched here and stay visible under Quotations, because the finance view
 * selects on `sentAt` rather than through the request.
 *
 * It does NOT reset reference numbering either. The counter is a separate
 * table keyed by scope and year; it rolls over to 000001 on 1 January by
 * itself, and forcing it earlier risks handing out a reference that is
 * already printed on a document in somebody's inbox.
 *
 *   npx tsx scripts/archive-rfqs.mts                 # dry run, prints only
 *   npx tsx scripts/archive-rfqs.mts --apply         # hides them
 *   npx tsx scripts/archive-rfqs.mts --apply --keep-quoted
 *   npx tsx scripts/archive-rfqs.mts --apply --except GLEX-RFQ-2026-000002
 *
 * Reversing it:
 *   UPDATE "RFQ" SET "deletedAt" = NULL WHERE "deletedAt" IS NOT NULL;
 */

import 'dotenv/config'
import { db } from '../src/lib/db'

const args = process.argv.slice(2)
const apply = args.includes('--apply')
const keepQuoted = args.includes('--keep-quoted')
const except = args
  .flatMap((arg, i) => (arg === '--except' ? [args[i + 1]] : []))
  .filter((value): value is string => Boolean(value))

const rows = await db.rFQ.findMany({
  where: { deletedAt: null },
  orderBy: { createdAt: 'asc' },
  select: {
    id: true,
    reference: true,
    status: true,
    createdAt: true,
    organization: { select: { name: true } },
    guestCompany: true,
    guestName: true,
    createdBy: { select: { name: true } },
    _count: { select: { items: true, quotations: true } },
    quotations: { where: { sentAt: { not: null } }, select: { reference: true } },
  },
})

const client = (row: (typeof rows)[number]) =>
  row.organization?.name || row.guestCompany || row.guestName || row.createdBy?.name || '—'

const skipped: typeof rows = []
const target: typeof rows = []
for (const row of rows) {
  const isExcepted = except.includes(row.reference)
  const isQuoted = keepQuoted && row.quotations.length > 0
  if (isExcepted || isQuoted) skipped.push(row)
  else target.push(row)
}

console.log('open RFQs: ' + rows.length + '   to hide: ' + target.length + '   keeping: ' + skipped.length)
console.log('')
for (const row of rows) {
  const sent = row.quotations.map((q) => q.reference).join(', ')
  console.log(
    (target.includes(row) ? '  hide  ' : '  KEEP  ') +
      row.reference.padEnd(22) +
      client(row).slice(0, 26).padEnd(28) +
      row.status.padEnd(20) +
      row.createdAt.toISOString().slice(0, 10) +
      '  ' + row._count.items + ' items' +
      (sent ? '  sent: ' + sent : '')
  )
}
console.log('')

if (!apply) {
  console.log('Dry run. Nothing was changed. Add --apply to hide the rows marked "hide".')
  await db.$disconnect()
  process.exit(0)
}

if (target.length === 0) {
  console.log('Nothing to do.')
  await db.$disconnect()
  process.exit(0)
}

const now = new Date()
const result = await db.rFQ.updateMany({
  where: { id: { in: target.map((row) => row.id) }, deletedAt: null },
  data: { deletedAt: now },
})

console.log('hidden: ' + result.count + ' RFQ(s) at ' + now.toISOString())
console.log('issued quotations are untouched and still listed under Quotations')
console.log('to undo:  UPDATE "RFQ" SET "deletedAt" = NULL WHERE "deletedAt" = \'' + now.toISOString() + '\';')
await db.$disconnect()
