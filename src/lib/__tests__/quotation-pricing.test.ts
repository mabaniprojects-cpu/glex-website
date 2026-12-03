import { describe, expect, it } from 'vitest'
import { computeTotals, formatAmount, parseAmount } from '@/lib/quotation-pricing'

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
