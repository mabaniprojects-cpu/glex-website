/**
 * The arithmetic of a quotation.
 *
 * Pure and framework-free on purpose: the pricing form, the server action that
 * saves it, and the PDF generator all total the same offer, and the one thing
 * worse than a wrong total is three different ones. Everything here works in
 * integer minor units ("cents"), because 0.1 + 0.2 is not 0.3 and a commercial
 * offer is not the place to discover that.
 *
 * Amounts are bounded by Decimal(14,2) in the database — far inside the range
 * where integer cents are exact in JavaScript.
 */

/** A quantity/price pair. `unitPrice` is null while a line is still unpriced. */
export type PricingLine = {
  quantity: number
  unitPrice: number | null
}

export type PricingCharges = {
  freightAmount: number | null
  insuranceAmount: number | null
  otherCharges: number | null
  /** VAT as a percentage. 0 is a real answer — a zero-rated export. */
  vatRate: number
}

export type PricingTotals = {
  /** Per-line totals, in input order, null where the line has no price yet. */
  lineTotals: (number | null)[]
  goodsSubtotal: number
  freightAmount: number
  insuranceAmount: number
  otherCharges: number
  /** What VAT is charged on: goods plus every charge. */
  vatBase: number
  vatAmount: number
  total: number
  /** How many lines carry a price, and how many there are. */
  pricedLines: number
  totalLines: number
  /** True only when every line is priced — the gate on issuing an offer. */
  isComplete: boolean
}

/** Rounds to 2 decimal places, half away from zero, and returns minor units. */
function toCents(value: number): number {
  if (!Number.isFinite(value)) return 0
  const scaled = value * 100
  // `Math.round` rounds half UP, which biases negative amounts (a credit note
  // one day); half-away-from-zero keeps the two directions symmetrical.
  return scaled < 0 ? -Math.round(-scaled) : Math.round(scaled)
}

function fromCents(cents: number): number {
  return cents / 100
}

/**
 * Multiplies a quantity (up to 3 decimal places) by a unit price and rounds the
 * result to the currency's 2 places. Rounding happens per line, not once at the
 * end, because that is what the client can check with a calculator.
 */
function lineTotalCents(quantity: number, unitPrice: number): number {
  if (!Number.isFinite(quantity) || !Number.isFinite(unitPrice)) return 0
  // Quantity in thousandths times price in cents gives 100,000ths of a unit.
  const thousandths = Math.round(quantity * 1000)
  const priceCents = toCents(unitPrice)
  const product = thousandths * priceCents
  return product < 0 ? -Math.round(-product / 1000) : Math.round(product / 1000)
}

export function computeTotals(lines: PricingLine[], charges: PricingCharges): PricingTotals {
  const lineTotals: (number | null)[] = []
  let goodsCents = 0
  let pricedLines = 0

  for (const line of lines) {
    if (line.unitPrice === null || !Number.isFinite(line.unitPrice)) {
      lineTotals.push(null)
      continue
    }
    const cents = lineTotalCents(line.quantity, line.unitPrice)
    lineTotals.push(fromCents(cents))
    goodsCents += cents
    pricedLines += 1
  }

  const freightCents = toCents(charges.freightAmount ?? 0)
  const insuranceCents = toCents(charges.insuranceAmount ?? 0)
  const otherCents = toCents(charges.otherCharges ?? 0)

  // KSA VAT applies to the whole consideration, carriage and insurance
  // included — not to the goods alone.
  const vatBaseCents = goodsCents + freightCents + insuranceCents + otherCents
  const rate = Number.isFinite(charges.vatRate) ? charges.vatRate : 0
  const vatCents = Math.round((vatBaseCents * rate) / 100)

  return {
    lineTotals,
    goodsSubtotal: fromCents(goodsCents),
    freightAmount: fromCents(freightCents),
    insuranceAmount: fromCents(insuranceCents),
    otherCharges: fromCents(otherCents),
    vatBase: fromCents(vatBaseCents),
    vatAmount: fromCents(vatCents),
    total: fromCents(vatBaseCents + vatCents),
    pricedLines,
    totalLines: lines.length,
    isComplete: lines.length > 0 && pricedLines === lines.length,
  }
}

/**
 * A money amount with grouping and exactly two decimals.
 *
 * The currency CODE is printed beside the figure elsewhere rather than as a
 * symbol: "SAR" and "USD" both render as a symbol a Sudanese buyer may not
 * recognise, and an export offer should be unambiguous about its currency.
 */
export function formatAmount(amount: number, locale = 'en'): string {
  const formatted = new Intl.NumberFormat(locale === 'ar' ? 'en' : locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount)

  /**
   * French groups thousands with a NARROW no-break space (U+202F), which the
   * standard PDF fonts cannot encode — "45 500,50" printed as "45?500,50" on
   * a French offer. The ordinary no-break space is in WinAnsi, looks the same
   * to a reader, and still never breaks across a line, so the separator is
   * normalised here rather than left to surprise whichever renderer meets it.
   */
  return formatted.replace(/[  ]/g, ' ')
}

/** Parses a typed amount, tolerating thousands separators and blanks. */
export function parseAmount(input: string): number | null {
  const cleaned = input.replace(/[\s,\u066C\u00A0]/g, '').trim()
  if (cleaned === '') return null
  const value = Number(cleaned)
  return Number.isFinite(value) && value >= 0 ? value : null
}
