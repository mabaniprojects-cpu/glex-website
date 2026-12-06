import 'dotenv/config'
import { db } from '../src/lib/db'

/**
 * Do the catalogue's products carry GLEX codes?
 *
 * READ ONLY. Nothing here writes, updates or deletes; it counts and prints.
 * Run against production to answer one question: whether the ITEM CODE column
 * on a quotation has anything to fall back on for a catalogue line.
 *
 * A visible product with no code matters twice over. The buyer has no number
 * to quote back, and `quotationItemCode` finds nothing to print, so the offer
 * goes out with a blank code against a real line.
 */

const where = { deletedAt: null } as const

const [total, coded, visible, visibleUncoded, hiddenCoded] = await Promise.all([
  db.product.count({ where }),
  db.product.count({ where: { ...where, glexCode: { not: null } } }),
  db.product.count({ where: { ...where, isVisible: true } }),
  db.product.count({ where: { ...where, isVisible: true, glexCode: null } }),
  db.product.count({ where: { ...where, isVisible: false, glexCode: { not: null } } }),
])

console.log('')
console.log('  products (not deleted)      ' + total)
console.log('  carrying a GLEX code        ' + coded)
console.log('  visible on the website      ' + visible)
console.log('  VISIBLE WITH NO CODE        ' + visibleUncoded)
console.log('  hidden but already coded    ' + hiddenCoded)
console.log('')

if (coded > 0) {
  const samples = await db.product.findMany({
    where: { ...where, glexCode: { not: null } },
    select: { glexCode: true, name: true },
    orderBy: { glexCode: 'asc' },
    take: 5,
  })
  console.log('  a few of the codes in use:')
  for (const sample of samples) {
    console.log('    ' + sample.glexCode + '  ' + sample.name.slice(0, 48))
  }
  console.log('')
}

// The quotation side of the same question: lines already sent to a client
// that printed no code at all.
const [quotationLines, linesWithCode] = await Promise.all([
  db.quotationLine.count(),
  db.quotationLine.count({ where: { itemCode: { not: null } } }),
])
console.log('  quotation lines ever issued ' + quotationLines)
console.log('  of those, carrying a code   ' + linesWithCode)
console.log('')

await db.$disconnect()
