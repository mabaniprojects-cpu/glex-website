import type { UnitOfMeasure } from '@prisma/client'

/**
 * Reusing what the desk has already typed.
 *
 * Staff raise quotations for the same products week after week, and typing a
 * description, unit and price again is both slow and a chance to get one of
 * them wrong. Two separate memories are read, and it matters that they stay
 * separate:
 *
 * `Product` is the **public catalogue** - categorised, translated, published.
 * Nothing here writes to it. A code that keeps recurring deserves a catalogue
 * entry, but that is a deliberate act by a person, not a side effect of
 * pricing an offer.
 *
 * `RFQItem` is the **desk's own history** - every line any member of staff has
 * entered, with the cost set against it. This is where free-text lines live,
 * and it is the half that saves the retyping.
 *
 * What is deliberately NOT read: `QuotationLine.unitPrice`. That is a
 * *selling* price with the margin already folded in, and the field it would be
 * suggested into holds *cost*. Offering it would apply the margin a second
 * time on every reused line - the same mistake as writing quotation prices
 * back into `ProductPrice`.
 *
 * This module holds only the parts with no database behind them, so the
 * combobox in the browser can import the threshold and the types without
 * pulling a Prisma client into the client bundle. The queries live in
 * `actions/item-lookup-actions.ts`.
 */

/** The shortest query worth a round trip; one character matches most of the catalogue. */
export const MIN_LOOKUP_QUERY = 2

export type ItemSuggestionSource = 'catalogue' | 'history'

export type ItemSuggestion = {
  /** What belongs in the ITEM CODE column. Null for a history line typed without one. */
  code: string | null
  name: string
  unit: UnitOfMeasure
  source: ItemSuggestionSource
}

export type LastCost = {
  /** Which line on screen this cost belongs to; the caller's own line id. */
  key: string
  /** A plain decimal string: the exact figure stored, never a float of it. */
  amount: string
  currency: string
  /** When the cost was last set - the whole safeguard against reusing a stale one. */
  at: Date
}

/** A line on screen, waiting to be matched against the history. */
export type CostLine = {
  key: string
  code: string | null
  name: string
}

/** A past line read out of the database and flattened. Newest first. */
export type CostCandidate = {
  itemCode: string | null
  name: string
  amount: string | null
  currency: string | null
  at: Date
}

/**
 * The key two suggestions must share to be considered the same item.
 *
 * Codes are retyped by hand, so case is ignored; a line with no code falls
 * back to its description, because that is all that distinguishes it.
 */
export function suggestionKey(suggestion: ItemSuggestion): string {
  return suggestion.code
    ? 'code:' + suggestion.code.trim().toUpperCase()
    : 'name:' + suggestion.name.trim().toLowerCase()
}

/**
 * Collapses the two sources into one list, first occurrence winning.
 *
 * Callers pass the catalogue ahead of the history deliberately: a published
 * product carries a reviewed name and a GLEX code, where a history line
 * carries whatever somebody typed in a hurry.
 */
export function dedupeSuggestions(suggestions: ItemSuggestion[], limit: number): ItemSuggestion[] {
  /**
   * Descriptions that appear somewhere with a code.
   *
   * A codeless entry for such a description is dropped. It is keyed
   * differently - a code identifies an item and a description does not - but on
   * screen the two read as the same row twice, one of them simply missing its
   * code. Once an item has acquired a code, the coded row is the one worth
   * offering.
   */
  const coded = new Set(
    suggestions
      .filter((suggestion) => suggestion.code)
      .map((suggestion) => suggestion.name.trim().toLowerCase())
  )

  const seen = new Set<string>()
  const unique: ItemSuggestion[] = []
  for (const suggestion of suggestions) {
    if (!suggestion.code && coded.has(suggestion.name.trim().toLowerCase())) continue
    const key = suggestionKey(suggestion)
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(suggestion)
    if (unique.length === limit) break
  }
  return unique
}

function normaliseCode(code: string | null | undefined): string | null {
  const trimmed = code?.trim()
  return trimmed ? trimmed.toUpperCase() : null
}

function normaliseName(name: string): string {
  return name.trim().toLowerCase()
}

/**
 * The newest usable cost for each line on screen.
 *
 * Matched on the item code where the line carries one, and otherwise on an
 * **exact** description. That fallback is what makes the feature work at all
 * today: the item-code column is new, so almost nothing in the history has one
 * yet, and a code-only match would show nothing for months.
 *
 * The name match is exact rather than partial on purpose. "Cable lug 35/10"
 * and "Cable lug 50/10" are different parts at different prices, and a loose
 * match would put one of them on an offer under the other's name. A coded
 * candidate is also never offered to an uncoded line: once a code exists it is
 * the identity of the item, and matching past it would undo the distinction
 * the code was added to draw.
 *
 * `candidates` must already be newest-first, so the first match for a line is
 * the newest one. A row with no currency behind it is skipped rather than
 * guessed at: a bare figure cannot be compared with the currency of the offer
 * being priced, and pasting 45 SAR into a USD offer is exactly the error this
 * feature must not introduce.
 */
export function matchLastCosts(lines: CostLine[], candidates: CostCandidate[]): LastCost[] {
  const usable = candidates.filter(
    (candidate) => candidate.amount !== null && Boolean(candidate.currency)
  )

  const costs: LastCost[] = []
  for (const line of lines) {
    const code = normaliseCode(line.code)
    const name = normaliseName(line.name)

    const match = usable.find((candidate) =>
      code
        ? normaliseCode(candidate.itemCode) === code
        : normaliseName(candidate.name) === name && !normaliseCode(candidate.itemCode)
    )

    if (!match || match.amount === null || !match.currency) continue
    costs.push({ key: line.key, amount: match.amount, currency: match.currency, at: match.at })
  }

  return costs
}
