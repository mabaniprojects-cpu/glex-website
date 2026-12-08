import 'dotenv/config'
import { nextCode, sizeDigits } from '../src/lib/catalogue-code'
import { db } from '../src/lib/db'
import { guessType } from '../src/lib/import/product-type'

/**
 * Gives a GLEX catalogue number to every product that has none.
 *
 *   npx tsx scripts/assign-glex-codes.mts            # dry run
 *   npx tsx scripts/assign-glex-codes.mts --confirm  # apply
 *
 * A code is permanent once issued — it goes on quotations and buyers quote
 * it back — so this never touches a product that already has one, and the
 * dry run prints every proposal for reading before anything is written.
 *
 * The type is guessed from the product name and confirmed by eye here. A
 * product the guesser cannot place gets GEN, which is listed separately at
 * the end: GEN sorts into one undifferentiated heap, which is the thing
 * these codes exist to avoid, so those are worth naming properly.
 */

const confirmed = process.argv.includes('--confirm')

const [products, taken] = await Promise.all([
  db.product.findMany({
    where: { deletedAt: null, glexCode: null },
    select: {
      id: true,
      name: true,
      hsCode: true,
      category: { select: { name: true } },
    },
    orderBy: { name: 'asc' },
  }),
  db.product.findMany({
    where: { glexCode: { not: null } },
    select: { glexCode: true },
  }),
])

const issued = new Set(taken.map((row) => row.glexCode!))

console.log(`products without a code : ${products.length}`)
console.log(`codes already issued    : ${issued.size}\n`)

if (products.length === 0) {
  console.log('Nothing to do.')
  await db.$disconnect()
  process.exit(0)
}

/**
 * The material that tells two products of the same type apart.
 *
 * A curated table, not a guess. These codes are permanent and buyers quote
 * them back, so a tag is only worth having when somebody reading it knows
 * what it means. Anything not listed here gets no tag, which is the right
 * answer for a type that only one product has.
 *
 * Order matters where one pattern contains another.
 */
const MATERIALS: [RegExp, string][] = [
  [/\bPPGI\b|\bprepainted\b/i, 'PPG'],
  [/\bHDPE\b/i, 'HDP'],
  [/\bPPR\b/i, 'PPR'],
  [/\bu?PVC\b/i, 'PVC'],
  [/\bGI\b|\bgalvani[sz]ed\b/i, 'GI'],
  [/\bductile iron\b/i, 'DI'],
  [/\bstainless\b/i, 'SS'],
  [/\bsteel\b/i, 'STL'],
  [/\bEPS\b/i, 'EPS'],
  [/\bXPS\b/i, 'XPS'],
  [/\bPU\b|\bpolyurethane\b/i, 'PU'],
  [/\brock\s?wool\b/i, 'RW'],
  [/\bglass\s?wool\b/i, 'GW'],
  [/\bOPC\b/i, 'OPC'],
  [/\bSRC\b/i, 'SRC'],
  [/\bwhite\b/i, 'WHT'],
  [/\bporcelain\b/i, 'POR'],
  [/\bceramic\b/i, 'CER'],
  [/\bcopper\b/i, 'CU'],
  [/\baluminium\b|\baluminum\b/i, 'AL'],
  [/\bconcrete\b/i, 'CON'],
  [/\bplastic\b/i, 'PLA'],
]

function materialTag(name: string): string | null {
  for (const [pattern, tag] of MATERIALS) {
    if (pattern.test(name)) return tag
  }
  return null
}

const planned: { id: string; name: string; code: string; type: string }[] = []

/**
 * Two passes, so a tag is added where it earns its place and nowhere else.
 *
 * The first works out which stems more than one product wants. A type only
 * one product has needs nothing after it: GGR says geogrids and there is
 * nothing to tell it apart from. A type several products share needs the
 * material, or the codes fall back to a variant letter that encodes the
 * order the script happened to read them in - which is how PIP-B came to
 * mean HDPE, and why nobody could ever have worked that out.
 */
const stems = new Map<string, number>()
for (const product of products) {
  const type = guessType(product.name, product.category?.name)
  const stem = type + sizeDigits(product.name)
  stems.set(stem, (stems.get(stem) ?? 0) + 1)
}

const untagged: { name: string; code: string }[] = []

for (const product of products) {
  const type = guessType(product.name, product.category?.name)
  // The size lives in the name for this catalogue — "Steel Rebar 16mm" —
  // so the digits come from there.
  const stem = type + sizeDigits(product.name)
  const shared = (stems.get(stem) ?? 0) > 1
  const material = shared ? materialTag(product.name) : null

  const code = nextCode({ type, size: product.name, material }, issued)
  issued.add(code)

  // A product sharing a stem with no material we recognise still gets a
  // unique code, but an opaque one. Worth naming, so it is listed.
  if (shared && !material) untagged.push({ name: product.name, code })

  planned.push({ id: product.id, name: product.name, code, type })
}

const unplaced = planned.filter((entry) => entry.type === 'GEN')

for (const entry of planned.filter((e) => e.type !== 'GEN')) {
  console.log(`  ${entry.code.padEnd(16)} ${entry.name}`)
}

if (untagged.length > 0) {
  console.log(`\n  ${untagged.length} product(s) sharing a type with no material we recognise:`)
  for (const entry of untagged) console.log(`  ${entry.code.padEnd(16)} ${entry.name}`)
  console.log('\n  These got a variant letter, which says nothing to whoever reads it.')
  console.log('  Add a pattern to MATERIALS in this script before assigning.')
}

if (unplaced.length > 0) {
  console.log(`\n  ${unplaced.length} product(s) the type guesser could not place:`)
  for (const entry of unplaced) console.log(`  ${entry.code.padEnd(16)} ${entry.name}`)
  console.log('\n  Add a rule to src/lib/import/product-type.ts rather than')
  console.log('  letting these keep a GEN code — a code is permanent.')
}

if (!confirmed) {
  console.log(`\nDry run — nothing written. Re-run with --confirm to assign ${planned.length}.`)
  await db.$disconnect()
  process.exit(0)
}

await db.$transaction(async (tx) => {
  for (const entry of planned) {
    await tx.product.update({ where: { id: entry.id }, data: { glexCode: entry.code } })
  }

  await tx.auditLog.create({
    data: {
      actorId: null,
      action: 'product.codes_assigned',
      entityType: 'Product',
      entityId: planned[0]!.id,
      changes: { after: { assigned: planned.length, unplaced: unplaced.length } },
    },
  })
})

console.log(`\nAssigned ${planned.length} catalogue numbers.`)
await db.$disconnect()
