import { describe, expect, it } from 'vitest'

import {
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
