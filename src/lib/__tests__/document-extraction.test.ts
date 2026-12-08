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
  reconciles,
  isZeroAmount,
  EXTRACTION_PROMPT,
  defaultDestination,
  sumToTwoDecimals,
  unitFromDocument,
  OFFER_UNITS,
  convertToOffer,
  convertUnitPrice,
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

// --- Defects found by running six real documents through the extraction -----

/**
 * The four sections below each come from one document in that set. Every
 * figure is the one the document printed; none of them is invented, because
 * the point of each test is that the rule it guards was written after a real
 * document walked through the old one unchallenged.
 */

describe('a currency mark where an ISO code belongs', () => {
  /**
   * Richardson Supply's sheet prints "US$" in the price column and no ISO
   * code anywhere on the page. Under the old rule every line on it was
   * refused as currency_unknown - a true statement about the schema and a
   * false one about the document.
   */
  it('reads US$ as USD', () => {
    expect(normaliseCurrency('US$')).toBe('USD')
    expect(normaliseCurrency('us$')).toBe('USD')
    expect(normaliseCurrency(' US $ ')).toBe('USD')
  })

  it('reads the marks that mean one currency only', () => {
    expect(normaliseCurrency('€')).toBe('EUR')
    expect(normaliseCurrency('£')).toBe('GBP')
    expect(normaliseCurrency('RMB')).toBe('CNY')
  })

  /**
   * A bare dollar sign is USD, CAD, AUD, SGD and more; the riyal symbol and
   * the word serve Saudi, Qatar, Oman, Yemen and Iran, and Gulf suppliers are
   * who sends us documents. Refusing costs the desk three keystrokes. Guessing
   * costs a mispriced offer nobody can see.
   */
  it('still refuses a mark that names more than one currency', () => {
    expect(normaliseCurrency('$')).toBeNull()
    expect(normaliseCurrency('﷼')).toBeNull()
    expect(normaliseCurrency('SR')).toBeNull()
    expect(normaliseCurrency('riyals')).toBeNull()
  })

  it('does not let a three-letter alias through as its own currency', () => {
    // RMB would otherwise pass the ISO test and be compared against CNY as
    // though the two were different currencies.
    expect(normaliseCurrency('RMB')).not.toBe('RMB')
  })
})

describe('a quoted item priced at zero', () => {
  const declined = {
    itemCode: '31-4400',
    description: 'Regret No Offer',
    quantity: parseAmount('1'),
    unit: 'EA',
    unitPrice: parseAmount('0.00'),
    lineTotal: parseAmount('0.00'),
  }

  it('recognises zero however it is printed', () => {
    expect(isZeroAmount('0')).toBe(true)
    expect(isZeroAmount('0.00')).toBe(true)
    expect(isZeroAmount('0.0000')).toBe(true)
    expect(isZeroAmount('-0.00')).toBe(true)
    expect(isZeroAmount('0.01')).toBe(false)
    expect(isZeroAmount('10.00')).toBe(false)
  })

  /**
   * Richardson Supply's way of saying they will not supply an item is to list
   * it at 0.00. Applied as a cost, the item leaves here priced at the margin
   * on nothing - a giveaway, with nothing on the screen to show it.
   */
  it('refuses it rather than applying a cost of nothing', () => {
    const verdict = goodsLineVerdict(declined, 'USD', 'USD')
    expect(verdict.accept).toBe(false)
    if (!verdict.accept) expect(verdict.reason).toBe('zero_amount')
  })

  /**
   * Not the same rule for a freight charge. A forwarder listing a charge at
   * nil is stating that it is included elsewhere on the sheet, and applying
   * nil is the correct reading of that.
   */
  it('accepts a freight charge stated as nil', () => {
    const verdict = serviceLineVerdict(
      {
        group: 'EXTRAS',
        name: 'Terminal handling - included',
        rateBasis: 'Shipment',
        amount: parseAmount('0.00'),
        currency: 'USD',
      },
      'USD',
      'USD'
    )
    expect(verdict.accept).toBe(true)
  })
})

describe('a line that does not reconcile', () => {
  /**
   * Toyota Gibraltar's sheet prints a unit price of 2,855,000 against a line
   * total of 2,769,350 for a quantity of one. Both figures are real: one is
   * the list price and one is what they will actually charge. Nothing in the
   * layout says which is which, and taken as a cost the gross one carries a
   * 3% error into every price quoted from it.
   */
  it('flags a list price sitting above a net total', () => {
    expect(
      reconciles({
        quantity: parseAmount('1'),
        unitPrice: parseAmount('2,855,000'),
        lineTotal: parseAmount('2,769,350'),
      })
    ).toBe(false)
  })

  it('accepts a line that multiplies out', () => {
    expect(
      reconciles({
        quantity: parseAmount('2,205'),
        unitPrice: parseAmount('22.8047'),
        lineTotal: parseAmount('50284.36'),
      })
    ).toBe(true)
  })

  /**
   * A supplier who prints a rounded unit price and totals from the full one is
   * consistent, not wrong. 2,205 x 23.94 is 52,788.57 on the page but the
   * total was struck from 23.9449, so the tolerance has to carry the quantity:
   * half a halala on the unit price is five riyals across the line.
   */
  it('allows what rounding the printed unit price can explain', () => {
    expect(
      reconciles({
        quantity: parseAmount('2,205'),
        unitPrice: parseAmount('23.94'),
        lineTotal: parseAmount('52798.50'),
      })
    ).toBe(true)
  })

  it('does not stretch that tolerance to cover a different price', () => {
    expect(
      reconciles({
        quantity: parseAmount('2,205'),
        unitPrice: parseAmount('23.94'),
        lineTotal: parseAmount('50284.36'),
      })
    ).toBe(false)
  })

  it('says nothing when a figure is missing', () => {
    expect(
      reconciles({
        quantity: parseAmount('1'),
        unitPrice: parseAmount('2,855,000'),
        lineTotal: parseAmount(''),
      })
    ).toBeNull()
    expect(
      reconciles({
        quantity: parseAmount(''),
        unitPrice: parseAmount('45.00'),
        lineTotal: parseAmount('450.00'),
      })
    ).toBeNull()
  })

  /**
   * It is a warning and not a refusal. The price is readable and in the right
   * currency, and the desk may well be right to apply it - but not without
   * having looked at which of the two prices the supplier meant.
   */
  it('is reported beside the line without blocking it', () => {
    const toyota: Extraction = {
      documentKind: 'GOODS',
      supplierName: 'Toyota Gibraltar Stockholdings',
      documentReference: 'Quotation',
      issuedOn: null,
      currency: 'USD',
      validity: null,
      goodsLines: [
        {
          itemCode: null,
          description: 'Toyota Land Cruiser Hard Top',
          quantity: '1',
          unit: 'unit',
          unitPrice: '2,855,000',
          lineTotal: '2,769,350',
        },
        {
          itemCode: null,
          description: 'Spare wheel carrier',
          quantity: '2',
          unit: 'unit',
          unitPrice: '150.00',
          lineTotal: '300.00',
        },
      ],
      serviceLines: [],
      notes: [],
    }

    const reviewed = reviewProposal(toProposal(toyota), 'USD')
    expect(reviewed.goods[0].verdict.accept).toBe(true)
    expect(reviewed.goods[0].warnings).toEqual(['does_not_reconcile'])
    expect(reviewed.goods[1].warnings).toEqual([])
    expect(reviewed.warned).toBe(1)
    expect(reviewed.refused).toBe(0)
  })

  it('does not warn twice about a line it has already refused', () => {
    const reviewed = reviewProposal(
      toProposal({
        documentKind: 'GOODS',
        supplierName: null,
        documentReference: null,
        issuedOn: null,
        currency: 'SAR',
        validity: null,
        goodsLines: [
          {
            itemCode: null,
            description: 'Regret No Offer',
            quantity: '1',
            unit: 'EA',
            unitPrice: '0.00',
            lineTotal: '125.00',
          },
        ],
        serviceLines: [],
        notes: [],
      }),
      'SAR'
    )
    expect(reviewed.goods[0].verdict.accept).toBe(false)
    expect(reviewed.goods[0].warnings).toEqual([])
    expect(reviewed.warned).toBe(0)
  })
})

describe('a document that is not a quotation', () => {
  /**
   * The AWB customs invoice and the shipping bundle in the test set were both
   * read perfectly and both correctly classified as not a quotation. The old
   * single UNKNOWN kind meant the desk was told the document could not be
   * read, which sends someone to re-scan a file that was never at fault.
   */
  const base = {
    supplierName: 'Al Jazeera Freight',
    documentReference: 'AWB 157-12345678',
    issuedOn: null,
    currency: null,
    validity: null,
    goodsLines: [],
    serviceLines: [],
    notes: [],
  }

  it('keeps a legible non-quotation apart from one that could not be read', () => {
    expect(toProposal({ ...base, documentKind: 'OTHER' }).documentKind).toBe('OTHER')
    expect(toProposal({ ...base, documentKind: 'ILLEGIBLE' }).documentKind).toBe('ILLEGIBLE')
  })

  it('tells the model which is which', () => {
    expect(EXTRACTION_PROMPT).toContain('OTHER:')
    expect(EXTRACTION_PROMPT).toContain('ILLEGIBLE:')
    expect(EXTRACTION_PROMPT).not.toContain('UNKNOWN')
  })
})

// --- Folding a forwarder's charges into a full offer ------------------------

describe('sumToTwoDecimals', () => {
  /**
   * The Richardson Supply charges, which is what sent us looking for this.
   * In floating point 1814.40 + 25025.00 + 431.97 is 27271.369999999999, and
   * this figure is written straight into a draft a client is held to.
   */
  it('adds money exactly', () => {
    expect(sumToTwoDecimals(['1814.40', '25025.00', '431.97'])).toBe('27271.37')
  })

  it('keeps both decimal places on a round figure', () => {
    expect(sumToTwoDecimals(['1200'])).toBe('1200.00')
    expect(sumToTwoDecimals([])).toBe('0.00')
  })

  it('rounds half away from zero, like the rest of the pricing', () => {
    expect(sumToTwoDecimals(['0.005'])).toBe('0.01')
    expect(sumToTwoDecimals(['0.015'])).toBe('0.02')
    expect(sumToTwoDecimals(['-0.005'])).toBe('-0.01')
  })

  it('carries the extra places a charge was quoted to into the total', () => {
    // Four decimals are allowed on a line; the field keeps two. The rounding
    // happens once, on the total, not on each line on the way in.
    expect(sumToTwoDecimals(['10.0049', '10.0049'])).toBe('20.01')
  })

  it('handles a figure larger than any offer will ever be', () => {
    expect(sumToTwoDecimals(['99999999.99', '0.01'])).toBe('100000000.00')
  })

  it('refuses anything that is not a decimal rather than treating it as zero', () => {
    expect(() => sumToTwoDecimals(['1,814.40'])).toThrow()
    expect(() => sumToTwoDecimals(['USD 10'])).toThrow()
  })
})

describe('defaultDestination', () => {
  it('sends the moving of the cargo to Freight', () => {
    expect(defaultDestination({ group: 'ORIGIN', name: 'Precarriage' })).toBe('FREIGHT')
    expect(defaultDestination({ group: 'MAIN_TRANSPORT', name: 'Seafreight' })).toBe('FREIGHT')
  })

  it('sends everything else to Other charges', () => {
    expect(defaultDestination({ group: 'EXTRAS', name: 'B/L Fee Export' })).toBe('OTHER')
  })

  /**
   * Insurance arrives filed under EXTRAS, because that is where the model is
   * told to put anything it cannot place. The name is the only signal there
   * is - which is why this is a default the desk can change, not a rule.
   */
  it('recognises insurance by name, whatever group it arrived in', () => {
    expect(defaultDestination({ group: 'EXTRAS', name: 'Insurance' })).toBe('INSURANCE')
    expect(defaultDestination({ group: 'EXTRAS', name: 'Cargo insurance (all risks)' })).toBe(
      'INSURANCE'
    )
    expect(defaultDestination({ group: 'EXTRAS', name: 'Assurance marchandises' })).toBe(
      'INSURANCE'
    )
    expect(defaultDestination({ group: 'EXTRAS', name: 'التأمين على البضاعة' })).toBe('INSURANCE')
  })

  it('does not mistake a freight charge for insurance', () => {
    expect(defaultDestination({ group: 'MAIN_TRANSPORT', name: 'Air freight' })).toBe('FREIGHT')
    expect(defaultDestination({ group: 'EXTRAS', name: 'Terminal handling' })).toBe('OTHER')
  })
})

// --- A supplier's line becoming a line of the offer ------------------------

describe('unitFromDocument', () => {
  /**
   * Interplast quoted twenty UPVC and PPR pipe sizes against a request that
   * read "MEP, quantity 1, Piece". Those lines can now be added to the offer,
   * which means the unit each was priced in has to survive the trip.
   */
  it('reads the spellings suppliers actually use for a metre', () => {
    for (const printed of ['m', 'M', 'mtr', 'Mtrs', 'LM', 'metre', 'meters', 'linear meter']) {
      expect(unitFromDocument(printed)).toBe('METER')
    }
  })

  it('does not read an area or a volume as a length', () => {
    // "m2" contains "m", which is the whole reason these are matched first.
    for (const printed of ['m2', 'M2', 'sqm', 'sq.m', 'square metre']) {
      expect(unitFromDocument(printed)).toBe('SQUARE_METER')
    }
    for (const printed of ['m3', 'CBM', 'cu.m', 'cubic meters']) {
      expect(unitFromDocument(printed)).toBe('CUBIC_METER')
    }
  })

  it('reads the common piece and weight spellings', () => {
    for (const printed of ['PCS', 'ea', 'Each', 'No.', 'nos', 'unit']) {
      expect(unitFromDocument(printed)).toBe('PIECE')
    }
    expect(unitFromDocument('KG')).toBe('KILOGRAM')
    expect(unitFromDocument('MT')).toBe('TON')
    expect(unitFromDocument('CTN')).toBe('CARTON')
  })

  /**
   * A unit nobody recognises is a cosmetic problem on a line the desk is
   * looking at anyway. A unit guessed wrong turns a price per metre into a
   * price per tonne, so anything unclear becomes PIECE rather than a guess.
   */
  it('falls back to PIECE rather than guessing', () => {
    expect(unitFromDocument(null)).toBe('PIECE')
    expect(unitFromDocument('')).toBe('PIECE')
    expect(unitFromDocument('   ')).toBe('PIECE')
    expect(unitFromDocument('bundle')).toBe('PIECE')
    expect(unitFromDocument('lot')).toBe('PIECE')
  })

  it('only ever returns a unit the offer can hold', () => {
    const samples = ['m', 'm2', 'kg', 'PCS', 'CTN', 'roll', 'set', '40HC', 'nonsense', '']
    for (const printed of samples) {
      expect(OFFER_UNITS).toContain(unitFromDocument(printed))
    }
  })
})

describe('OFFER_UNITS', () => {
  /**
   * Copied from the schema because this module is client-safe and the Prisma
   * client is not. This is the guard that stops the copy drifting: a unit
   * added to the database and not here would be unreachable, and one removed
   * there would be written as an invalid value.
   */
  it('matches UnitOfMeasure in the schema exactly', async () => {
    const { readFileSync } = await import('node:fs')
    const schema = readFileSync('prisma/schema.prisma', 'utf8')
    const block = schema.match(/enum UnitOfMeasure \{([^}]*)\}/)
    expect(block).not.toBeNull()

    const inSchema = block![1]
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('//'))

    expect([...OFFER_UNITS].sort()).toEqual(inSchema.sort())
  })
})

// --- A cost that did not arrive in the offer's currency ---------------------

/**
 * GLEX buys materials from a Saudi supplier in riyals and the freight that
 * moves them in dollars, on every job. The guard that refused a mismatch was
 * built for a forwarder's quirk and turned out to stand across the normal
 * path, so the desk now gives a rate and the money is converted with it.
 *
 * The rate is the desk's, never the document's. A forwarder's own rate is
 * marked "for indication only" - K+N's implies 3.6917 SAR/USD against a
 * currency pegged at 3.75 - and nothing here reads one.
 */

const SAR_PER_USD = { from: 'USD', rate: '3.75' }

describe('convertToOffer', () => {
  it('converts a dollar freight bill into a riyal offer', () => {
    expect(convertToOffer('25025.00', 'USD', 'SAR', SAR_PER_USD)).toBe('93843.75')
    expect(convertToOffer('1814.40', 'USD', 'SAR', SAR_PER_USD)).toBe('6804.00')
  })

  it('converts the other way, where the offer is in dollars', () => {
    expect(convertToOffer('93843.75', 'SAR', 'USD', { from: 'SAR', rate: '0.266667' })).toBe(
      '25025.03'
    )
  })

  it('leaves a figure already in the offer currency alone', () => {
    expect(convertToOffer('1200', 'SAR', 'SAR', null)).toBe('1200.00')
    expect(convertToOffer('26.63', 'SAR', 'SAR', SAR_PER_USD)).toBe('26.63')
  })

  /**
   * Null is a refusal, not a zero. The caller shows the original figure and
   * asks a person, which is what happened before any of this existed.
   */
  it('refuses rather than guessing when there is no rate', () => {
    expect(convertToOffer('25025.00', 'USD', 'SAR', null)).toBeNull()
  })

  it('refuses a rate for a different currency', () => {
    expect(convertToOffer('1000', 'EUR', 'SAR', SAR_PER_USD)).toBeNull()
  })

  it('refuses a rate that is not a positive number', () => {
    expect(convertToOffer('1000', 'USD', 'SAR', { from: 'USD', rate: '0' })).toBeNull()
    expect(convertToOffer('1000', 'USD', 'SAR', { from: 'USD', rate: '-3.75' })).toBeNull()
    expect(convertToOffer('1000', 'USD', 'SAR', { from: 'USD', rate: 'about 3.75' })).toBeNull()
  })

  it('rounds half away from zero, like every other sum here', () => {
    // 0.005 x 1 lands exactly on the half.
    expect(convertToOffer('0.005', 'USD', 'SAR', { from: 'USD', rate: '1' })).toBe('0.01')
  })
})

describe('convertUnitPrice', () => {
  /**
   * Four decimals, not two. A unit price is multiplied by a quantity, so
   * rounding it on the way in moves the line total by that quantity: 2,205
   * metres against half a halala is eleven riyals of error.
   */
  it('keeps the four decimal places a unit price carries', () => {
    expect(convertUnitPrice('7.1013', 'USD', 'SAR', SAR_PER_USD)).toBe('26.6299')
  })

  it('does not round a converted price to the halala', () => {
    const converted = convertUnitPrice('22.8047', 'USD', 'SAR', SAR_PER_USD)
    expect(converted).toBe('85.5176')
    // Two decimals would have been 85.52, which across 2,205 metres is a
    // difference of five riyals on one line.
    expect(converted).not.toBe('85.52')
  })

  it('leaves a price already in the offer currency exactly as printed', () => {
    expect(convertUnitPrice('22.8047', 'SAR', 'SAR', null)).toBe('22.8047')
  })

  it('refuses on the same terms as a charge', () => {
    expect(convertUnitPrice('10', 'USD', 'SAR', null)).toBeNull()
    expect(convertUnitPrice('10', 'EUR', 'SAR', SAR_PER_USD)).toBeNull()
  })
})

describe('a charge in another currency, with and without a rate', () => {
  const charge = {
    group: 'MAIN_TRANSPORT' as const,
    name: "Air freight to N'Djamena",
    rateBasis: null,
    amount: parseAmount('25025.00'),
    currency: 'USD',
  }

  it('is still refused when the desk has given no rate', () => {
    const verdict = serviceLineVerdict(charge, 'USD', 'SAR', null)
    expect(verdict.accept).toBe(false)
    if (!verdict.accept) expect(verdict.reason).toBe('currency_mismatch')
  })

  it('is accepted once a rate covers it', () => {
    expect(serviceLineVerdict(charge, 'USD', 'SAR', SAR_PER_USD).accept).toBe(true)
  })

  /** One rate per offer, so a third currency has nothing to convert it with. */
  it('is refused again when the rate is for some other currency', () => {
    const verdict = serviceLineVerdict(charge, 'USD', 'SAR', { from: 'EUR', rate: '4.1' })
    expect(verdict.accept).toBe(false)
    if (!verdict.accept) expect(verdict.reason).toBe('currency_mismatch')
  })

  it('needs no rate when the charge already matches the offer', () => {
    expect(serviceLineVerdict({ ...charge, currency: 'SAR' }, 'SAR', 'SAR', null).accept).toBe(true)
  })
})
