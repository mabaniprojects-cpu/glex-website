/**
 * Prints the stored precision of every money column that holds a price, so a
 * migration that was meant to widen one can be checked rather than believed.
 *
 *   npx tsx scripts/check-price-precision.mts
 */

import 'dotenv/config'
import { db } from '../src/lib/db'

const rows = await db.$queryRaw<
  { table_name: string; column_name: string; numeric_precision: number; numeric_scale: number }[]
>`
  SELECT table_name, column_name, numeric_precision, numeric_scale
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND data_type = 'numeric'
    AND (column_name ILIKE '%price%' OR column_name ILIKE '%amount%' OR column_name = 'lineTotal')
  ORDER BY table_name, column_name
`

for (const row of rows) {
  console.log(
    (row.table_name + '.' + row.column_name).padEnd(34) +
      'Decimal(' +
      row.numeric_precision +
      ',' +
      row.numeric_scale +
      ')'
  )
}

await db.$disconnect()
