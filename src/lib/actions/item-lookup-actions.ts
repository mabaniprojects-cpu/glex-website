'use server'

import type { UnitOfMeasure } from '@prisma/client'
import { z } from 'zod'
import { requirePermission } from '@/lib/auth-guards'
import { db } from '@/lib/db'
import {
  dedupeSuggestions,
  matchLastCosts,
  MIN_LOOKUP_QUERY,
  type ItemSuggestion,
  type LastCost,
} from '@/lib/item-lookup'

/**
 * Reading the desk's own item and cost history.
 *
 * Both actions are read-only, and both sit behind `rfq:quote` — the same
 * permission that lets someone see a draft price at all. A cost GLEX paid is
 * commercial information and must not become readable to anyone who merely
 * holds a staff login.
 *
 * See `lib/item-lookup.ts` for why the catalogue and the history are read
 * separately, and why a selling price is never offered back as a cost.
 */

const SUGGESTION_LIMIT = 8

const querySchema = z.object({ query: z.string().trim().max(120) })

const linesSchema = z.object({
  // Bounded because the caller passes one entry per line on screen; an
  // unbounded list would turn one page load into an unbounded OR.
  lines: z
    .array(
      z.object({
        key: z.string().trim().min(1).max(80),
        code: z.string().trim().max(80).nullable(),
        name: z.string().trim().min(1).max(400),
      })
    )
    .max(60),
  excludeRfqId: z.string().uuid().optional(),
})

export type ItemLookupResult =
  { ok: true; suggestions: ItemSuggestion[] } | { ok: false; error: 'validation' | 'server' }

export async function lookupItems(input: unknown): Promise<ItemLookupResult> {
  await requirePermission('rfq:quote')

  const parsed = querySchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: 'validation' }

  const term = parsed.data.query
  if (term.length < MIN_LOOKUP_QUERY) return { ok: true, suggestions: [] }

  const contains = { contains: term, mode: 'insensitive' } as const

  try {
    const [products, history] = await Promise.all([
      db.product.findMany({
        where: { deletedAt: null, OR: [{ glexCode: contains }, { name: contains }] },
        select: { glexCode: true, name: true, availableUnits: true },
        orderBy: [{ glexCode: 'asc' }, { name: 'asc' }],
        take: SUGGESTION_LIMIT,
      }),
      db.rFQItem.findMany({
        // Catalogue lines are covered above; reading them here would list the
        // same product twice under two names.
        where: { productId: null, OR: [{ itemCode: contains }, { name: contains }] },
        select: { itemCode: true, name: true, unit: true },
        orderBy: { updatedAt: 'desc' },
        // Over-fetched because the same line recurs across many RFQs, and the
        // duplicates are only visible once they are keyed.
        take: SUGGESTION_LIMIT * 5,
      }),
    ])

    const suggestions = dedupeSuggestions(
      [
        ...products.map((product) => ({
          code: product.glexCode,
          name: product.name,
          // A product with no unit declared still has to arrive with one, and
          // the desk corrects it on the line.
          unit: product.availableUnits[0] ?? ('PIECE' as UnitOfMeasure),
          source: 'catalogue' as const,
        })),
        ...history.map((item) => ({
          code: item.itemCode,
          name: item.name,
          unit: item.unit,
          source: 'history' as const,
        })),
      ],
      SUGGESTION_LIMIT
    )

    return { ok: true, suggestions }
  } catch (error) {
    console.error('[item-lookup] lookupItems failed:', error)
    return { ok: false, error: 'server' }
  }
}

export type LastCostResult =
  { ok: true; costs: LastCost[] } | { ok: false; error: 'validation' | 'server' }

/**
 * The most recent cost the desk set against each of these lines.
 *
 * Drafts count. A code priced yesterday on an offer not yet issued is the most
 * likely thing anyone wants to reuse, and excluding it would make the feature
 * miss its commonest case. The date returned with every figure is what makes
 * that safe: a cost shown without one invites reuse of a copper price from two
 * months ago.
 *
 * `excludeRfqId` keeps the file being priced out of its own history — without
 * it, every row would offer back the number just typed into it.
 */
export async function lookupLastCosts(input: unknown): Promise<LastCostResult> {
  await requirePermission('rfq:quote')

  const parsed = linesSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: 'validation' }

  const { lines, excludeRfqId } = parsed.data
  if (lines.length === 0) return { ok: true, costs: [] }

  const codes = [
    ...new Set(lines.map((line) => line.code).filter((code): code is string => Boolean(code))),
  ]
  // Only uncoded lines need a name match, and asking for the others' names
  // would widen the query for nothing.
  const names = [...new Set(lines.filter((line) => !line.code).map((line) => line.name))]

  try {
    const rows = await db.rFQItem.findMany({
      where: {
        unitPrice: { not: null },
        ...(excludeRfqId ? { rfqId: { not: excludeRfqId } } : {}),
        OR: [
          ...codes.map((code) => ({ itemCode: { equals: code, mode: 'insensitive' as const } })),
          ...names.map((name) => ({ name: { equals: name, mode: 'insensitive' as const } })),
        ],
      },
      select: {
        itemCode: true,
        name: true,
        unitPrice: true,
        updatedAt: true,
        rfq: { select: { pricing: { select: { currency: true } } } },
      },
      orderBy: { updatedAt: 'desc' },
    })

    const costs = matchLastCosts(
      lines,
      rows.map((row) => ({
        itemCode: row.itemCode,
        name: row.name,
        // toString() rather than toNumber(): the figure keeps four decimals
        // and must cross to the browser as the stored decimal.
        amount: row.unitPrice === null ? null : row.unitPrice.toString(),
        currency: row.rfq.pricing?.currency ?? null,
        at: row.updatedAt,
      }))
    )

    return { ok: true, costs }
  } catch (error) {
    console.error('[item-lookup] lookupLastCosts failed:', error)
    return { ok: false, error: 'server' }
  }
}
