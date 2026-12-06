import { describe, expect, it } from 'vitest'

import {
  dedupeSuggestions,
  matchLastCosts,
  suggestionKey,
  type CostCandidate,
  type CostLine,
  type ItemSuggestion,
} from '@/lib/item-lookup'

function suggestion(partial: Partial<ItemSuggestion>): ItemSuggestion {
  return {
    code: null,
    name: 'Item',
    unit: 'PIECE',
    source: 'history',
    ...partial,
  }
}

describe('suggestionKey', () => {
  // The same code is typed as CEM425000-OPC one week and cem425000-opc the
  // next. Treating those as two items would offer the desk both and make the
  // history look twice as full as it is.
  it('ignores the case of a code', () => {
    expect(suggestionKey(suggestion({ code: 'CEM425000-OPC' }))).toBe(
      suggestionKey(suggestion({ code: 'cem425000-opc' }))
    )
  })

  it('ignores surrounding space in a code', () => {
    expect(suggestionKey(suggestion({ code: ' FC0076 ' }))).toBe(
      suggestionKey(suggestion({ code: 'FC0076' }))
    )
  })

  // A free-text line entered without a code has nothing else to identify it.
  it('falls back to the description when there is no code', () => {
    expect(suggestionKey(suggestion({ code: null, name: 'Rebar 12mm' }))).toBe(
      suggestionKey(suggestion({ code: null, name: 'rebar 12mm' }))
    )
  })

  // A coded catalogue product and a codeless typed line are different things
  // even when they read the same, and the desk should see both to choose.
  it('does not merge a coded item with a codeless one of the same name', () => {
    expect(suggestionKey(suggestion({ code: 'REB012000-STB', name: 'Rebar 12mm' }))).not.toBe(
      suggestionKey(suggestion({ code: null, name: 'Rebar 12mm' }))
    )
  })
})

describe('dedupeSuggestions', () => {
  it('keeps the first of two suggestions sharing a code', () => {
    const result = dedupeSuggestions(
      [
        suggestion({
          code: 'CEM425000-OPC',
          name: 'Ordinary Portland Cement 42.5',
          source: 'catalogue',
        }),
        suggestion({
          code: 'cem425000-opc',
          name: 'cement opc 42.5 - as typed',
          source: 'history',
        }),
      ],
      8
    )

    expect(result).toHaveLength(1)
    // The caller passes the catalogue first deliberately: it carries the
    // reviewed name, where the history carries whatever someone typed.
    expect(result[0].name).toBe('Ordinary Portland Cement 42.5')
    expect(result[0].source).toBe('catalogue')
  })

  it('keeps distinct items', () => {
    const result = dedupeSuggestions(
      [
        suggestion({ code: 'A1', name: 'First' }),
        suggestion({ code: 'B2', name: 'Second' }),
        suggestion({ code: null, name: 'Third' }),
      ],
      8
    )
    expect(result.map((item) => item.name)).toEqual(['First', 'Second', 'Third'])
  })

  it('stops at the limit', () => {
    const many = Array.from({ length: 20 }, (_, index) =>
      suggestion({ code: `C${index}`, name: `Item ${index}` })
    )
    expect(dedupeSuggestions(many, 8)).toHaveLength(8)
  })

  it('returns nothing for nothing', () => {
    expect(dedupeSuggestions([], 8)).toEqual([])
  })
})

describe('matchLastCosts', () => {
  const nov = new Date('2026-11-14T09:00:00Z')
  const dec = new Date('2026-12-04T09:00:00Z')

  function candidate(partial: Partial<CostCandidate>): CostCandidate {
    return {
      itemCode: 'FC0076',
      name: 'Cable lug 50/10 ring type',
      amount: '45.0000',
      currency: 'SAR',
      at: dec,
      ...partial,
    }
  }

  function line(partial: Partial<CostLine>): CostLine {
    return { key: 'line-1', code: 'FC0076', name: 'Cable lug 50/10 ring type', ...partial }
  }

  // Candidates arrive newest-first, so the first match for a line is the
  // newest cost. An older row must not overwrite it.
  it('takes the newest matching cost', () => {
    const costs = matchLastCosts(
      [line({})],
      [candidate({ amount: '48.5000', at: dec }), candidate({ amount: '45.0000', at: nov })]
    )

    expect(costs).toHaveLength(1)
    expect(costs[0].amount).toBe('48.5000')
    expect(costs[0].at).toBe(dec)
  })

  it('matches a code regardless of case or surrounding space', () => {
    const costs = matchLastCosts([line({ code: ' fc0076 ' })], [candidate({ itemCode: 'FC0076' })])
    expect(costs).toHaveLength(1)
  })

  it('returns the cost under the line id it was asked about', () => {
    const costs = matchLastCosts([line({ key: 'row-7' })], [candidate({})])
    expect(costs[0].key).toBe('row-7')
  })

  // The item-code column is new, so nearly every line in the history has no
  // code. Without this fallback the feature would show nothing for months.
  it('falls back to the description when the line has no code', () => {
    const costs = matchLastCosts(
      [line({ code: null, name: 'Cable lug 50/10 ring type' })],
      [candidate({ itemCode: null, name: 'cable lug 50/10 RING TYPE', amount: '3.5000' })]
    )

    expect(costs).toHaveLength(1)
    expect(costs[0].amount).toBe('3.5000')
  })

  // The loose match is the dangerous one: these are different parts at very
  // different prices, and one must never be priced as the other.
  it('does not match a description that merely contains the line', () => {
    const costs = matchLastCosts(
      [line({ code: null, name: 'Cable lug' })],
      [candidate({ itemCode: null, name: 'Cable lug 35/10 ring type' })]
    )
    expect(costs).toEqual([])
  })

  // Once a code exists it is the identity of the item. Offering a coded
  // candidate to an uncoded line would undo the distinction the code draws.
  it('does not offer a coded past line to a line with no code', () => {
    const costs = matchLastCosts(
      [line({ code: null })],
      [candidate({ itemCode: 'FC0076', name: 'Cable lug 50/10 ring type' })]
    )
    expect(costs).toEqual([])
  })

  it('does not match a line by name when the line carries a code', () => {
    const costs = matchLastCosts(
      [line({ code: 'SEW.4X50.SWA' })],
      [candidate({ itemCode: null, name: 'Cable lug 50/10 ring type' })]
    )
    expect(costs).toEqual([])
  })

  // A cost with no currency behind it cannot be compared with the currency of
  // the offer being priced. Showing the bare figure would invite someone to
  // paste 45 SAR into a USD offer, so it is withheld entirely.
  it('skips a cost whose RFQ has no pricing currency', () => {
    expect(matchLastCosts([line({})], [candidate({ currency: null })])).toEqual([])
  })

  it('falls through to an older row when the newest has no currency', () => {
    const costs = matchLastCosts(
      [line({})],
      [
        candidate({ amount: '48.5000', currency: null, at: dec }),
        candidate({ amount: '45.0000', currency: 'SAR', at: nov }),
      ]
    )
    expect(costs).toHaveLength(1)
    expect(costs[0].amount).toBe('45.0000')
    expect(costs[0].currency).toBe('SAR')
  })

  it('skips a row with no amount', () => {
    expect(matchLastCosts([line({})], [candidate({ amount: null })])).toEqual([])
  })

  // Four decimals survive as text. Passing the figure through a float is the
  // one thing this must not do: a cost per metre is quoted to four, and the
  // whole offer is built on it.
  it('carries the stored decimal through unchanged', () => {
    const costs = matchLastCosts([line({})], [candidate({ amount: '23.9449' })])
    expect(costs[0].amount).toBe('23.9449')
  })

  it('returns nothing for a line with no match at all', () => {
    expect(matchLastCosts([line({ code: 'NOTHING' })], [candidate({})])).toEqual([])
  })

  it('answers several lines from one pass of candidates', () => {
    const costs = matchLastCosts(
      [
        line({ key: 'a', code: 'FC0076' }),
        line({ key: 'b', code: 'SEW.4X50.SWA' }),
        line({ key: 'c', code: null, name: 'Portland Cement Type I' }),
      ],
      [
        candidate({ itemCode: 'FC0076', amount: '45.0000' }),
        candidate({ itemCode: 'SEW.4X50.SWA', amount: '112.2500' }),
        candidate({ itemCode: null, name: 'Portland Cement Type I', amount: '23.9449' }),
      ]
    )

    expect(costs.map((cost) => [cost.key, cost.amount])).toEqual([
      ['a', '45.0000'],
      ['b', '112.2500'],
      ['c', '23.9449'],
    ])
  })
})

describe('dedupeSuggestions and codes', () => {
  // Seen live: the same description listed twice, once carrying a code and
  // once not, reads as a duplicate even though the two are keyed apart.
  it('drops a codeless entry when the same description appears with a code', () => {
    const result = dedupeSuggestions(
      [
        suggestion({ code: 'CEM425000-OPC', name: 'Portland Cement Type I' }),
        suggestion({ code: null, name: 'Portland Cement Type I' }),
      ],
      8
    )

    expect(result).toHaveLength(1)
    expect(result[0].code).toBe('CEM425000-OPC')
  })

  it('drops it whichever order the two arrive in', () => {
    const result = dedupeSuggestions(
      [
        suggestion({ code: null, name: 'Portland Cement Type I' }),
        suggestion({ code: 'CEM425000-OPC', name: 'Portland Cement Type I' }),
      ],
      8
    )

    expect(result).toHaveLength(1)
    expect(result[0].code).toBe('CEM425000-OPC')
  })

  it('keeps a codeless entry whose description appears nowhere with a code', () => {
    const result = dedupeSuggestions(
      [
        suggestion({ code: 'CEM425000-OPC', name: 'Portland Cement Type I' }),
        suggestion({ code: null, name: 'Cable lug 50/10 ring type' }),
      ],
      8
    )
    expect(result).toHaveLength(2)
  })
})
