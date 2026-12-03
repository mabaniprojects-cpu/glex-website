import { describe, expect, it } from 'vitest'
import {
  computeTotals,
  formatAmount,
  formatUnitPrice,
  parseAmount,
  roundUnitPrice,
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
