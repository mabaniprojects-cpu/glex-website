import { describe, expect, it } from 'vitest'

import {
  goodsLineVerdict,
  matchGoodsToRequest,
  reviewProposal,
  serviceLineVerdict,
  toProposal,
  type Extraction,
  goodsLineIsUsable,
  MAX_DECIMALS,
  normaliseCurrency,
  parseAmount,
} from '@/lib/ai/document-extraction'

/**
 * These tests guard the one thing extraction must never get wrong: a price.
 *
 * Every other defect in the feature is visible to the person reviewing the
 * draft. A number that was silently rounded, or a European decimal read as a
 * thousands separator, looks exactly like a correct number on the screen.
 */

describe('parseAmount', () => {
  it('keeps four decimal places exactly as printed', () => {
    // The figure from a real cable quotation. Rounding this to 22.80 moves a
    // 2,205 metre line by more than fifty riyals.
    const parsed = parseAmount('22.8047')
    expect(parsed.value).toBe('22.8047')
    expect(parsed.reason).toBe('ok')
  })

  it('does not strip a trailing zero', () => {
    // "45.00" must not become "45": the decimals are what tell the desk the
    // supplier quoted to the halala, not to the riyal.
    expect(parseAmount('45.00').value).toBe('45.00')
  })

  it('removes thousands separators', () => {
    expect(parseAmount('1,575.00').value).toBe('1575.00')
    expect(parseAmount('227,409.61').value).toBe('227409.61')
  })

  it('ignores currency marks around the number', () => {
    expect(parseAmount('SAR 45.00').value).toBe('45.00')
    expect(parseAmount('$ 1,280.00').value).toBe('1280.00')
    expect(parseAmount('112.25 USD').value).toBe('112.25')
  })

  it('reads a plain integer', () => {
    expect(parseAmount('1280').value).toBe('1280')
  })

  it('keeps a negative sign', () => {
    expect(parseAmount('-45.50').value).toBe('-45.50')
  })

  // The heart of it. Both conventions appear among the suppliers this reads,
  // and nothing in the characters themselves settles which is meant - so the
  // only safe answer is to refuse and let a person type it.
  it('refuses a comma used as a decimal mark', () => {
    const parsed = parseAmount('1.234,56')
    expect(parsed.value).toBeNull()
    expect(parsed.reason).toBe('ambiguous')
  })

  it('refuses a short comma decimal', () => {
    expect(parseAmount('1,23').reason).toBe('ambiguous')
  })

  it('refuses two decimal points', () => {
    expect(parseAmount('1.234.56').reason).toBe('ambiguous')
  })

  it('refuses mis-grouped digits rather than guessing the intent', () => {
    // Not a valid thousands grouping. It might be a typo, it might be a
    // different convention; either way it is not readable one way only.
    expect(parseAmount('12,34,567').reason).toBe('ambiguous')
  })

  // Dropping a decimal place silently is the exact failure the four-decimal
  // column was created to prevent, so an over-precise figure is refused too.
  it('refuses more decimals than the database keeps', () => {
    const parsed = parseAmount('23.94491')
    expect(parsed.value).toBeNull()
    expect(parsed.reason).toBe('too_precise')
    expect(MAX_DECIMALS).toBe(4)
  })

  it('accepts exactly four decimals', () => {
    expect(parseAmount('0.0001').value).toBe('0.0001')
  })

  it('reports an empty field as empty, not as an error', () => {
    expect(parseAmount('').reason).toBe('empty')
    expect(parseAmount(null).reason).toBe('empty')
    expect(parseAmount(undefined).reason).toBe('empty')
  })

  it('reports text with no number as malformed', () => {
    expect(parseAmount('on request').reason).toBe('malformed')
    expect(parseAmount('TBC').reason).toBe('malformed')
  })

  it('always returns the raw text so the desk can see what was printed', () => {
    expect(parseAmount(' 1.234,56 ').raw).toBe('1.234,56')
    expect(parseAmount('on request').raw).toBe('on request')
  })

  it('never produces a value that differs numerically from the raw text', () => {
    const samples = ['22.8047', '1,575.00', '227,409.61', '8.0695', '476.2048', '0.0001', '1280']
    for (const sample of samples) {
      const parsed = parseAmount(sample)
      expect(parsed.value).not.toBeNull()
      expect(Number(parsed.value)).toBe(Number(sample.replace(/,/g, '')))
    }
  })
})

describe('normaliseCurrency', () => {
  it('accepts a three-letter code', () => {
    expect(normaliseCurrency('sar')).toBe('SAR')
    expect(normaliseCurrency(' USD ')).toBe('USD')
  })

  // A symbol does not identify a currency: "$" is used by a dozen countries.
  it('refuses anything that is not a code', () => {
    expect(normaliseCurrency('$')).toBeNull()
    expect(normaliseCurrency('riyal')).toBeNull()
    expect(normaliseCurrency('')).toBeNull()
    expect(normaliseCurrency(null)).toBeNull()
  })
})

describe('goodsLineIsUsable', () => {
  it('accepts a line with a description and a readable price', () => {
    expect(
      goodsLineIsUsable({ description: 'Cable 4x25', unitPrice: parseAmount('51.0340') })
    ).toBe(true)
  })

  it('rejects a line whose price could not be read', () => {
    expect(
      goodsLineIsUsable({ description: 'Cable 4x25', unitPrice: parseAmount('1.234,56') })
    ).toBe(false)
  })

  it('rejects a line with no price at all', () => {
    expect(goodsLineIsUsable({ description: 'Cable 4x25', unitPrice: parseAmount('') })).toBe(false)
  })

  it('rejects a line with no description', () => {
    expect(goodsLineIsUsable({ description: '   ', unitPrice: parseAmount('51.03') })).toBe(false)
  })
})

describe('toProposal', () => {
  /**
   * The five lines of a real Bahra quotation, as the document prints them.
   *
   * Written out in full because these are the figures the feature exists to
   * carry: a per-metre cable price to four decimal places, with comma-grouped
   * quantities and totals beside it.
   */
  const bahra: Extraction = {
    documentKind: 'GOODS',
    supplierName: 'Bahra Advanced Cable Manufacture Co. Ltd.',
    documentReference: '10322214-1',
    issuedOn: '01/12/2026',
    currency: 'SAR',
    validity: 'This offer is valid for 1 day only.',
    goodsLines: [
      {
        itemCode: '14511308',
        description: 'Cu / XLPE / PVC 1kV 4X10 mm2 RM IEC 60502-1 FR-IEC 60332-1',
        quantity: '2,205.00',
        unit: 'm',
        unitPrice: '22.8047',
        lineTotal: '50,284.36',
      },
      {
        itemCode: '14511310',
        description: 'Cu / XLPE / PVC 1kV 4X25 mm2 RM IEC 60502-1 FR-IEC 60332-1',
        quantity: '1,575.00',
        unit: 'm',
        unitPrice: '51.0340',
        lineTotal: '80,378.55',
      },
      {
        itemCode: '12163170',
        description: 'Cu / PVC 450 / 750 V H07V2-R 90 10 mm2 RM G/Y (100 Y) Coil',
        quantity: '24.00',
        unit: 'CL92m',
        unitPrice: '476.2048',
        lineTotal: '11,428.92',
      },
    ],
    serviceLines: [],
    notes: ['Prices EX-FACTORY BAHRA, subject to LME adjustment at order confirmation.'],
  }

  it('carries every price through at full precision', () => {
    const proposal = toProposal(bahra)
    expect(proposal.goods.map((line) => line.unitPrice.value)).toEqual([
      '22.8047',
      '51.0340',
      '476.2048',
    ])
  })

  it('ungroups quantities and totals without altering them', () => {
    const proposal = toProposal(bahra)
    expect(proposal.goods[0].quantity.value).toBe('2205.00')
    expect(proposal.goods[0].lineTotal.value).toBe('50284.36')
  })

  it('keeps the document header the desk needs to judge the figures', () => {
    const proposal = toProposal(bahra)
    expect(proposal.documentReference).toBe('10322214-1')
    expect(proposal.currency).toBe('SAR')
    // The one-day validity is the difference between a live price and a dead
    // one, so it has to survive to the screen.
    expect(proposal.validity).toContain('1 day')
  })

  it('reports nothing unreadable when every figure parsed', () => {
    expect(toProposal(bahra).unreadable).toBe(0)
  })

  it('counts a figure that was printed but could not be read', () => {
    const proposal = toProposal({
      ...bahra,
      goodsLines: [
        { ...bahra.goodsLines[0], unitPrice: '1.234,56' },
        { ...bahra.goodsLines[1], unitPrice: '23.94491' },
        bahra.goodsLines[2],
      ],
    })

    expect(proposal.unreadable).toBe(2)
    expect(proposal.goods[0].unitPrice.value).toBeNull()
    expect(proposal.goods[0].unitPrice.raw).toBe('1.234,56')
    // The third line is untouched by its neighbours' problems.
    expect(proposal.goods[2].unitPrice.value).toBe('476.2048')
  })

  it('does not count a price the document never stated', () => {
    // An absent figure is not a reading failure; it is a blank the desk fills.
    const proposal = toProposal({
      ...bahra,
      goodsLines: [{ ...bahra.goodsLines[0], unitPrice: null }],
    })
    expect(proposal.unreadable).toBe(0)
    expect(proposal.goods[0].unitPrice.reason).toBe('empty')
  })

  it('maps a forwarder rate sheet into service bands', () => {
    const proposal = toProposal({
      ...bahra,
      documentKind: 'FREIGHT',
      goodsLines: [],
      serviceLines: [
        {
          group: 'ORIGIN',
          name: 'Terminal handling, Jeddah',
          rateBasis: 'Container',
          amount: '1,280.00',
          currency: 'USD',
        },
        {
          group: 'MAIN_TRANSPORT',
          name: 'Ocean freight',
          rateBasis: 'Container',
          amount: '1,620.00',
          currency: 'USD',
        },
      ],
    })

    expect(proposal.documentKind).toBe('FREIGHT')
    expect(proposal.services.map((s) => [s.group, s.amount.value, s.currency])).toEqual([
      ['ORIGIN', '1280.00', 'USD'],
      ['MAIN_TRANSPORT', '1620.00', 'USD'],
    ])
  })

  it('refuses a currency that is not a real code', () => {
    expect(toProposal({ ...bahra, currency: '$' }).currency).toBeNull()
  })

  it('drops empty notes rather than showing blank rows', () => {
    const proposal = toProposal({ ...bahra, notes: ['  ', 'Valid 1 day', ''] })
    expect(proposal.notes).toEqual(['Valid 1 day'])
  })
})

describe('refusing a line that cannot be applied', () => {
  /**
   * The real Kuehne + Nagel rate sheet, as extraction read it.
   *
   * Two charges in USD and a local bill-of-lading fee in SAR - not an
   * oversight by the forwarder but their stated policy: "all charges will be
   * invoiced in local currency of the invoicing country".
   */
  const kuehneNagel: Extraction = {
    documentKind: 'FREIGHT',
    supplierName: 'Kuehne + Nagel Ltd.',
    documentReference: 'FEJED261123000401',
    issuedOn: '23.11.2026',
    currency: 'USD',
    validity: '23.11.2026 - 31.12.2026',
    goodsLines: [],
    serviceLines: [
      {
        group: 'ORIGIN',
        name: 'Precarriage',
        rateBasis: 'Container',
        amount: '1,280.00',
        currency: 'USD',
      },
      {
        group: 'MAIN_TRANSPORT',
        name: 'Seafreight',
        rateBasis: 'Container',
        amount: '1,620.00',
        currency: 'USD',
      },
      {
        group: 'EXTRAS',
        name: 'B/L Fee Export',
        rateBasis: 'Shipment',
        amount: '175.00',
        currency: 'SAR',
      },
    ],
    notes: [],
  }

  /**
   * The failure this whole guard exists for. SAR 175 applied to a USD offer
   * becomes $175; after the 5% margin the client is billed $183.75 for a
   * charge worth about $49.
   */
  it('refuses a charge quoted in a currency the offer is not in', () => {
    const reviewed = reviewProposal(toProposal(kuehneNagel), 'USD')

    expect(reviewed.acceptable).toBe(2)
    expect(reviewed.refused).toBe(1)
    expect(reviewed.reasons.currency_mismatch).toBe(1)

    const blFee = reviewed.services.find((s) => s.line.name === 'B/L Fee Export')!
    expect(blFee.verdict).toEqual({ accept: false, reason: 'currency_mismatch' })
  })

  it('accepts the charges that are in the offer currency', () => {
    const reviewed = reviewProposal(toProposal(kuehneNagel), 'USD')
    const accepted = reviewed.services.filter((s) => s.verdict.accept).map((s) => s.line.name)
    expect(accepted).toEqual(['Precarriage', 'Seafreight'])
  })

  // Pricing the same sheet as a SAR offer inverts it - which is the point:
  // the rule is about the offer, not about any one currency being "right".
  it('refuses the other two when the offer is priced in SAR', () => {
    const reviewed = reviewProposal(toProposal(kuehneNagel), 'SAR')
    expect(reviewed.acceptable).toBe(1)
    expect(reviewed.reasons.currency_mismatch).toBe(2)
  })

  it('lets a line with no stated currency inherit the document', () => {
    const line = toProposal({
      ...kuehneNagel,
      serviceLines: [{ ...kuehneNagel.serviceLines[0], currency: null }],
    }).services[0]

    expect(serviceLineVerdict(line, 'USD', 'USD')).toEqual({ accept: true })
    expect(serviceLineVerdict(line, 'USD', 'SAR')).toEqual({
      accept: false,
      reason: 'currency_mismatch',
    })
  })

  // Assuming SAR because the supplier is Saudi is exactly the guess that puts
  // a wrong figure on an offer, so an unstated currency is refused outright.
  it('refuses when no currency is stated anywhere', () => {
    const line = toProposal({
      ...kuehneNagel,
      currency: null,
      serviceLines: [{ ...kuehneNagel.serviceLines[0], currency: null }],
    }).services[0]

    expect(serviceLineVerdict(line, null, 'USD')).toEqual({
      accept: false,
      reason: 'currency_unknown',
    })
  })

  it('refuses an amount it could not read', () => {
    const line = toProposal({
      ...kuehneNagel,
      serviceLines: [{ ...kuehneNagel.serviceLines[0], amount: '1.234,56' }],
    }).services[0]

    expect(serviceLineVerdict(line, 'USD', 'USD')).toEqual({
      accept: false,
      reason: 'unreadable_amount',
    })
  })

  it('separates a missing amount from an unreadable one', () => {
    const line = toProposal({
      ...kuehneNagel,
      serviceLines: [{ ...kuehneNagel.serviceLines[0], amount: null }],
    }).services[0]

    expect(serviceLineVerdict(line, 'USD', 'USD')).toEqual({ accept: false, reason: 'no_amount' })
  })

  it('refuses a charge with no name', () => {
    const line = toProposal({
      ...kuehneNagel,
      serviceLines: [{ ...kuehneNagel.serviceLines[0], name: '   ' }],
    }).services[0]

    expect(serviceLineVerdict(line, 'USD', 'USD')).toEqual({
      accept: false,
      reason: 'no_description',
    })
  })

  it('applies the same currency rule to a goods quotation', () => {
    const bahraLines = toProposal({
      documentKind: 'GOODS',
      supplierName: 'Bahra',
      documentReference: '10322214-1',
      issuedOn: '01/12/2026',
      currency: 'SAR',
      validity: null,
      goodsLines: [
        {
          itemCode: '14511308',
          description: 'Cu / XLPE / PVC 1kV 4X10 mm2',
          quantity: '2,205.00',
          unit: 'm',
          unitPrice: '22.8047',
          lineTotal: '50,284.36',
        },
      ],
      serviceLines: [],
      notes: [],
    }).goods

    expect(goodsLineVerdict(bahraLines[0], 'SAR', 'SAR')).toEqual({ accept: true })
    expect(goodsLineVerdict(bahraLines[0], 'SAR', 'USD')).toEqual({
      accept: false,
      reason: 'currency_mismatch',
    })
  })

  // A refused line must never vanish. The desk has to see it to type it.
  it('keeps every line in the review, accepted or not', () => {
    const reviewed = reviewProposal(toProposal(kuehneNagel), 'USD')
    expect(reviewed.services).toHaveLength(3)
    expect(reviewed.acceptable + reviewed.refused).toBe(3)
  })
})

describe('matchGoodsToRequest', () => {
  function line(partial: Partial<{ itemCode: string | null; description: string }>) {
    return toProposal({
      documentKind: 'GOODS',
      supplierName: null,
      documentReference: null,
      issuedOn: null,
      currency: 'SAR',
      validity: null,
      goodsLines: [
        {
          itemCode: partial.itemCode ?? null,
          description: partial.description ?? 'Cable',
          quantity: '1',
          unit: 'm',
          unitPrice: '10.00',
          lineTotal: '10.00',
        },
      ],
      serviceLines: [],
      notes: [],
    }).goods[0]
  }

  it('matches on item code before anything else', () => {
    const matches = matchGoodsToRequest(
      [line({ itemCode: '14511308', description: 'something else entirely' })],
      [
        { id: 'a', name: 'Cable 4x10', itemCode: '14511308' },
        { id: 'b', name: 'something else entirely', itemCode: null },
      ]
    )
    expect(matches[0]).toEqual({ itemId: 'a', on: 'code' })
  })

  it('ignores the case and spacing of a code', () => {
    const matches = matchGoodsToRequest(
      [line({ itemCode: ' fc0076 ' })],
      [{ id: 'a', name: 'Lug', itemCode: 'FC0076' }]
    )
    expect(matches[0].itemId).toBe('a')
  })

  it('falls back to an exact description', () => {
    const matches = matchGoodsToRequest(
      [line({ itemCode: null, description: 'Portland Cement Type I' })],
      [{ id: 'a', name: 'portland  cement  type i', itemCode: null }]
    )
    expect(matches[0]).toEqual({ itemId: 'a', on: 'description' })
  })

  // Two characters apart, and a very different price. A near-match here puts
  // one part's price against another part's name on a client's offer.
  it('refuses a near-match on description', () => {
    const matches = matchGoodsToRequest(
      [line({ description: 'Cable lug 35/10 ring type' })],
      [{ id: 'a', name: 'Cable lug 50/10 ring type', itemCode: null }]
    )
    expect(matches[0]).toEqual({ itemId: null, on: null })
  })

  it('claims each request line at most once', () => {
    const matches = matchGoodsToRequest(
      [line({ description: 'Cable 4x10' }), line({ description: 'Cable 4x10' })],
      [{ id: 'a', name: 'Cable 4x10', itemCode: null }]
    )
    expect(matches[0].itemId).toBe('a')
    expect(matches[1].itemId).toBeNull()
  })

  it('leaves a supplier line nobody asked for unmatched', () => {
    const matches = matchGoodsToRequest(
      [line({ itemCode: 'ZZ999', description: 'Unrequested extra' })],
      [{ id: 'a', name: 'Cable 4x10', itemCode: '14511308' }]
    )
    expect(matches[0]).toEqual({ itemId: null, on: null })
  })

  // The two codes are from different systems: RFQItem.itemCode is GLEX's own,
  // the supplier line carries the maker's part number. So codes that disagree
  // are no evidence at all that the items differ, and an exact description
  // still matches.
  it('still matches on description when the two codes are from different systems', () => {
    const matches = matchGoodsToRequest(
      [line({ itemCode: '14511308', description: 'Cable 4x10' })],
      [{ id: 'a', name: 'Cable 4x10', itemCode: '99999999' }]
    )
    expect(matches[0].on).toBe('description')
    expect(matches[0].itemId).toBe('a')
  })

  it('returns one result per supplier line, in order', () => {
    const matches = matchGoodsToRequest(
      [line({ itemCode: 'A' }), line({ itemCode: 'B' }), line({ itemCode: 'C' })],
      [
        { id: 'b', name: 'second', itemCode: 'B' },
        { id: 'a', name: 'first', itemCode: 'A' },
      ]
    )
    expect(matches.map((m) => m.itemId)).toEqual(['a', 'b', null])
  })
})
