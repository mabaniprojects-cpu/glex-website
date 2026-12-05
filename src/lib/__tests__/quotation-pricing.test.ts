import { describe, expect, it } from 'vitest'
import {
  computeDeliveryTotals,
  computeTotals,
  formatAmount,
  formatUnitPrice,
  parseAmount,
  roundUnitPrice,
  sellingUnitPrice,
} from '@/lib/quotation-pricing'

const NO_CHARGES = {
  freightAmount: null,
  insuranceAmount: null,
  otherCharges: null,
  vatRate: 0,
}

describe('computeTotals', () => {
  it('prices the Khartoum rebar offer the way a calculator would', () => {
    const totals = computeTotals([{ quantity: 70, unitPrice: 650 }], {
      freightAmount: 6800,
      insuranceAmount: 540,
      otherCharges: null,
      vatRate: 0,
    })

    expect(totals.goodsSubtotal).toBe(45500)
    expect(totals.vatAmount).toBe(0)
    expect(totals.total).toBe(52840)
    expect(totals.isComplete).toBe(true)
  })

  it('charges VAT on carriage and insurance, not on the goods alone', () => {
    // The mistake worth catching: 15% of 1000 is 150, but the consideration
    // here is 1200, so the tax is 180. Getting this wrong under-charges ZATCA.
    const totals = computeTotals([{ quantity: 1, unitPrice: 1000 }], {
      freightAmount: 150,
      insuranceAmount: 50,
      otherCharges: null,
      vatRate: 15,
    })

    expect(totals.vatBase).toBe(1200)
    expect(totals.vatAmount).toBe(180)
    expect(totals.total).toBe(1380)
  })

  it('does not accumulate binary floating point error', () => {
    // 0.1 + 0.2 territory: three lines that each cost a tenth.
    const totals = computeTotals(
      [
        { quantity: 1, unitPrice: 0.1 },
        { quantity: 1, unitPrice: 0.2 },
        { quantity: 1, unitPrice: 0.3 },
      ],
      NO_CHARGES
    )

    expect(totals.goodsSubtotal).toBe(0.6)
    expect(totals.total).toBe(0.6)
  })

  it('rounds each line before summing, so the document adds up on paper', () => {
    // 3 x 0.005 is 0.015. Rounded per line it is 3 x 0.01 = 0.03; summed first
    // and rounded once it would be 0.02, and the printed lines would not add
    // up to the printed total.
    const totals = computeTotals(
      [
        { quantity: 1, unitPrice: 0.005 },
        { quantity: 1, unitPrice: 0.005 },
        { quantity: 1, unitPrice: 0.005 },
      ],
      NO_CHARGES
    )

    expect(totals.lineTotals).toEqual([0.01, 0.01, 0.01])
    expect(totals.goodsSubtotal).toBe(0.03)
  })

  it('handles a fractional quantity exactly', () => {
    const totals = computeTotals([{ quantity: 12.345, unitPrice: 7.5 }], NO_CHARGES)
    expect(totals.lineTotals[0]).toBe(92.59)
  })

  it('is incomplete while any line is unpriced, and ignores it in the subtotal', () => {
    const totals = computeTotals(
      [
        { quantity: 2, unitPrice: 100 },
        { quantity: 5, unitPrice: null },
      ],
      NO_CHARGES
    )

    expect(totals.goodsSubtotal).toBe(200)
    expect(totals.lineTotals).toEqual([200, null])
    expect(totals.pricedLines).toBe(1)
    expect(totals.isComplete).toBe(false)
  })

  it('treats an RFQ with no lines as incomplete rather than a free offer', () => {
    expect(computeTotals([], NO_CHARGES).isComplete).toBe(false)
  })

  it('counts charges even when no line is priced yet', () => {
    const totals = computeTotals([{ quantity: 1, unitPrice: null }], {
      ...NO_CHARGES,
      freightAmount: 100,
    })
    expect(totals.total).toBe(100)
    expect(totals.isComplete).toBe(false)
  })
})

describe('parseAmount', () => {
  it('accepts a typed figure with thousands separators', () => {
    expect(parseAmount('45,500.00')).toBe(45500)
    expect(parseAmount(' 1 250.5 ')).toBe(1250.5)
  })

  it('reads an empty field as "not set" rather than as zero', () => {
    // Zero is a real price. Blank is not, and they must not collapse.
    expect(parseAmount('')).toBeNull()
    expect(parseAmount('   ')).toBeNull()
    expect(parseAmount('0')).toBe(0)
  })

  it('refuses anything that is not a non-negative number', () => {
    expect(parseAmount('abc')).toBeNull()
    expect(parseAmount('-5')).toBeNull()
  })
})

describe('formatAmount across the document languages', () => {
  it('uses a separator the PDF fonts can actually print', () => {
    // French groups with U+202F, which is outside WinAnsi: a French offer
    // printed "45?500,50" until this was normalised.
    const french = formatAmount(45500.5, 'fr')
    expect(french).not.toMatch(/[\u202F\u2009]/)
    expect(french).toBe('45\u00A0500,50')
  })

  it('keeps each language its own grouping and decimal mark', () => {
    expect(formatAmount(45500.5, 'en')).toBe('45,500.50')
    expect(formatAmount(45500.5, 'de')).toBe('45.500,50')
    expect(formatAmount(45500.5, 'zh-CN')).toBe('45,500.50')
  })

  it('keeps Western digits in Arabic', () => {
    // An Arabic commercial invoice in Saudi Arabia uses Western digits; the
    // Arabic-Indic set would be wrong on an export document.
    expect(formatAmount(45500.5, 'ar')).toBe('45,500.50')
  })
})

describe('four-decimal unit prices', () => {
  it('prices a cable order per metre without losing the third and fourth place', () => {
    // The case this precision exists for. At two decimals the price stored is
    // 23.94, and 2,000 m of it comes to 47,880.00 -- SAR 9.80 short of what
    // the mill charges, on one line of what is usually a dozen.
    const totals = computeTotals([{ quantity: 2000, unitPrice: 23.9449 }], NO_CHARGES)

    expect(totals.lineTotals[0]).toBe(47889.8)
    expect(totals.goodsSubtotal).toBe(47889.8)
  })

  it('keeps the fourth decimal and rounds away the fifth', () => {
    // Postgres rounds the fifth place off on insert. The form has to do the
    // same, or the total checked before saving is not the total stored.
    expect(roundUnitPrice(23.94494)).toBe(23.9449)
    expect(roundUnitPrice(23.94495)).toBe(23.945)
    expect(roundUnitPrice(650)).toBe(650)
  })

  it('totals a line from the rounded price, not the typed one', () => {
    // 23.94495 is stored as 23.945, so the line must total 47,890.00 and not
    // the 47,889.90 the untruncated figure would give.
    const totals = computeTotals([{ quantity: 2000, unitPrice: 23.94495 }], NO_CHARGES)
    expect(totals.lineTotals[0]).toBe(47890)
  })

  it('stays exact where a double product would already have drifted', () => {
    // Far beyond any real order, and that is the point: thousandths times
    // ten-thousandths leaves the range where a double multiply is exact, so
    // the arithmetic runs in BigInt. Taken as a double this line comes out a
    // cent high.
    const totals = computeTotals(
      [{ quantity: 33_942_035.173, unitPrice: 5271.3381 }],
      NO_CHARGES
    )

    expect(totals.lineTotals[0]).toBe(178_919_943_198.97)
  })

  it('still rounds each line half away from zero', () => {
    // 0.00005 sits exactly on the fourth-place boundary and must go up.
    expect(roundUnitPrice(0.00005)).toBe(0.0001)
    const totals = computeTotals([{ quantity: 1, unitPrice: 0.0001 }], NO_CHARGES)
    // A hundredth of a cent, rounded to the cent the client is billed.
    expect(totals.lineTotals[0]).toBe(0)
  })
})

describe('formatUnitPrice', () => {
  it('shows two decimals for a round price and four when they are there', () => {
    expect(formatUnitPrice(650)).toBe('650.00')
    expect(formatUnitPrice(12.5)).toBe('12.50')
    expect(formatUnitPrice(23.9449)).toBe('23.9449')
    expect(formatUnitPrice(23.945)).toBe('23.945')
  })

  it('groups thousands the way the document language does', () => {
    expect(formatUnitPrice(1234.5678, 'en')).toBe('1,234.5678')
    expect(formatUnitPrice(1234.5678, 'de')).toBe('1.234,5678')
  })

  it('uses a separator the PDF fonts can print', () => {
    // Same reason as formatAmount: French would otherwise group with U+202F,
    // which WinAnsi cannot encode.
    expect(formatUnitPrice(1234.5678, 'fr')).not.toContain(String.fromCharCode(0x202f))
    expect(formatUnitPrice(1234.5678, 'fr')).toContain(String.fromCharCode(0x00a0))
  })

  it('keeps a total at two decimals even when a unit price has four', () => {
    // The pair a reader sees side by side on the document: four places in the
    // unit price column, two in the amount column.
    expect(formatUnitPrice(23.9449)).toBe('23.9449')
    expect(formatAmount(47889.8)).toBe('47,889.80')
  })
})

/**
 * The margin, checked against a real supplier offer.
 *
 * The figures below are Tabark Al-Momyza's quotation QT-12615722 of 1
 * December 2026 — eight lines of armoured cable and lugs, SAR 63,883.00
 * before VAT. That is what the goods cost GLEX, which is exactly what the
 * pricing desk types in, so it is the right thing to test the margin on.
 */
const TABARK_COST = [
  { quantity: 700, unitPrice: 76 }, // 4x35mm SWA, Jeddah
  { quantity: 55, unitPrice: 107 }, // 4x50mm SWA, El Sewedy
  { quantity: 55, unitPrice: 38 }, // 4x16mm SWA, Jeddah
  { quantity: 42, unitPrice: 49 }, // lugs 500/16
  { quantity: 8, unitPrice: 25 }, // lugs 300/16
  { quantity: 12, unitPrice: 3.5 }, // lugs 50/10
  { quantity: 156, unitPrice: 2.5 }, // lugs 35/10
  { quantity: 12, unitPrice: 1.5 }, // lugs 16/10
]

describe('profit margin', () => {
  it('reproduces the supplier subtotal when the margin is zero', () => {
    const totals = computeTotals(TABARK_COST, { ...NO_CHARGES, marginRate: 0 })
    expect(totals.goodsSubtotal).toBe(63_883)
    expect(totals.baseSubtotal).toBe(63_883)
    expect(totals.marginAmount).toBe(0)
  })

  it('leaves an offer untouched when no margin is given at all', () => {
    // The guarantee behind the migration: a draft priced before the column
    // existed must total exactly what it totalled yesterday.
    const withoutField = computeTotals(TABARK_COST, NO_CHARGES)
    const explicitZero = computeTotals(TABARK_COST, { ...NO_CHARGES, marginRate: 0 })
    expect(withoutField.goodsSubtotal).toBe(explicitZero.goodsSubtotal)
    expect(withoutField.total).toBe(explicitZero.total)
  })

  it('adds five per cent to the goods and nothing to the document', () => {
    const totals = computeTotals(TABARK_COST, { ...NO_CHARGES, vatRate: 15, marginRate: 5 })
    expect(totals.baseSubtotal).toBe(63_883)
    expect(totals.goodsSubtotal).toBe(67_077.15)
    expect(totals.marginAmount).toBe(3_194.15)
    expect(totals.vatAmount).toBe(10_061.57)
    expect(totals.total).toBe(77_138.72)
  })

  it('keeps the printed lines adding up to the printed subtotal', () => {
    // The whole reason the margin goes on the unit price rather than the
    // foot of the offer: the client checks the column with a calculator.
    const totals = computeTotals(TABARK_COST, { ...NO_CHARGES, marginRate: 5 })
    const summed = totals.lineTotals.reduce<number>((runningTotal, line) => runningTotal + (line ?? 0), 0)
    expect(Number(summed.toFixed(2))).toBe(totals.goodsSubtotal)
  })

  it('needs the fourth decimal that a two-decimal price would have lost', () => {
    // SAR 3.50 of lugs at 5% is 3.675 exactly. Rounded to 3.68 before the
    // multiply, twelve of them come to 44.16 instead of 44.10.
    expect(sellingUnitPrice(3.5, 5)).toBe(3.675)
    const totals = computeTotals([{ quantity: 12, unitPrice: 3.5 }], {
      ...NO_CHARGES,
      marginRate: 5,
    })
    expect(totals.lineTotals[0]).toBe(44.1)
    expect(totals.lineTotals[0]).not.toBe(44.16)
  })

  it('reports the selling price for each line, and nothing for an unpriced one', () => {
    const totals = computeTotals(
      [{ quantity: 700, unitPrice: 76 }, { quantity: 10, unitPrice: null }],
      { ...NO_CHARGES, marginRate: 5 }
    )
    expect(totals.sellingPrices).toEqual([79.8, null])
    expect(totals.lineTotals).toEqual([55_860, null])
  })

  it('rounds a selling price to the four places the column keeps', () => {
    expect(sellingUnitPrice(23.9449, 5)).toBe(25.1421) // 25.142145 rounded
    expect(sellingUnitPrice(100, 0)).toBe(100)
    expect(sellingUnitPrice(100, 12.5)).toBe(112.5)
  })

  it('treats a margin above a hundred per cent as a markup, not a share', () => {
    // A 100% margin doubles the cost; it does not make the price infinite.
    expect(sellingUnitPrice(50, 100)).toBe(100)
  })
})

describe('computeDeliveryTotals', () => {
  // Kuehne + Nagel's own offer to GLEX, FEJED261123000401: precarriage
  // 1,280.00 and seafreight 1,620.00, USD, rate total 2,900.00.
  const KN = [{ amount: 1280 }, { amount: 1620 }]

  it('marks up what the carrier charges us', () => {
    const totals = computeDeliveryTotals(KN, { vatRate: 0, marginRate: 5 })

    expect(totals.sellingAmounts).toEqual([1344, 1701])
    expect(totals.servicesSubtotal).toBe(3045)
    expect(totals.total).toBe(3045)
  })

  it('keeps the cost off the printed figures but available to the desk', () => {
    const totals = computeDeliveryTotals(KN, { vatRate: 0, marginRate: 5 })

    expect(totals.baseSubtotal).toBe(2900)
    expect(totals.marginAmount).toBe(145)
    // What prints is the marked-up figure, with nothing beside it to subtract.
    expect(totals.servicesSubtotal).toBe(2900 + 145)
  })

  it('gives the same answer as marking up the total', () => {
    const totals = computeDeliveryTotals(KN, { vatRate: 0, marginRate: 5 })

    expect(totals.servicesSubtotal).toBe(2900 * 1.05)
  })

  it('always has the printed lines add up to the printed total', () => {
    // Deliberately awkward: 5 cents at 5% is 5.25 cents, which rounds back to
    // 5 — so per line the pair comes to 0.10, while marking up the total
    // would give 0.11. We take the per-line answer, because a client with a
    // calculator must be able to add the lines and reach the total. The cent
    // is the price of the margin staying invisible.
    const totals = computeDeliveryTotals([{ amount: 0.05 }, { amount: 0.05 }], {
      vatRate: 0,
      marginRate: 5,
    })

    const summed = totals.sellingAmounts.reduce((a, b) => a + b, 0)
    expect(summed).toBeCloseTo(totals.servicesSubtotal, 2)
    expect(totals.servicesSubtotal).toBe(0.1)
  })

  it('passes the carrier price straight through at zero margin', () => {
    const totals = computeDeliveryTotals(KN, { vatRate: 0, marginRate: 0 })

    expect(totals.sellingAmounts).toEqual([1280, 1620])
    expect(totals.servicesSubtotal).toBe(2900)
    expect(totals.marginAmount).toBe(0)
  })

  it('treats a missing margin as none rather than as five', () => {
    const totals = computeDeliveryTotals(KN, { vatRate: 0 })

    expect(totals.marginRate).toBe(0)
    expect(totals.servicesSubtotal).toBe(2900)
  })

  it('charges VAT on what the client pays, not on what it cost us', () => {
    const totals = computeDeliveryTotals(KN, { vatRate: 15, marginRate: 5 })

    // 15% of 3,045.00, not of 2,900.00.
    expect(totals.vatAmount).toBe(456.75)
    expect(totals.total).toBe(3501.75)
  })

  it('zero-rates an export, which is the default', () => {
    const totals = computeDeliveryTotals(KN, { vatRate: 0, marginRate: 5 })

    expect(totals.vatAmount).toBe(0)
    expect(totals.total).toBe(totals.servicesSubtotal)
  })

  it('totals an empty rate sheet to nothing rather than to NaN', () => {
    const totals = computeDeliveryTotals([], { vatRate: 15, marginRate: 5 })

    expect(totals.servicesSubtotal).toBe(0)
    expect(totals.vatAmount).toBe(0)
    expect(totals.total).toBe(0)
  })
})
