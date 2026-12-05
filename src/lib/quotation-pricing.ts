/**
 * The arithmetic of a quotation.
 *
 * Pure and framework-free on purpose: the pricing form, the server action that
 * saves it, and the PDF generator all total the same offer, and the one thing
 * worse than a wrong total is three different ones. Everything here works in
 * integer minor units ("cents"), because 0.1 + 0.2 is not 0.3 and a commercial
 * offer is not the place to discover that.
 *
 * Amounts are bounded by Decimal(14,2) in the database, and unit prices by
 * Decimal(16,4). Cable, wire and additives are priced per metre or per kilo to
 * four places: rounding 23.9449 to 23.94 before multiplying by a 2,000 m line
 * loses more than the rounding saves, and the client's own calculator would
 * not agree with the offer. So a quantity is held in thousandths, a unit price
 * in ten-thousandths, and the product is taken in BigInt before being rounded
 * once, to cents — BigInt because thousandths times ten-thousandths leaves the
 * range where a double is exact, and a quotation is not the place to find out.
 *
 * MARGIN. The price the desk types is the base — what the goods cost us. The
 * client is quoted that plus a margin, and the margin is applied PER UNIT,
 * before the line is multiplied out, rather than as a lump added at the end.
 * Two reasons. The printed line totals must add up to the printed subtotal,
 * because the client will check them with a calculator, and a lump sum at the
 * foot would have to appear as a line of its own to make the sum work — a
 * line that would tell the client exactly what our margin is. Folding it into
 * the unit price leaves nothing on the document to read: it is simply the
 * price. `baseSubtotal` and `marginAmount` are returned for the pricing
 * screen, which is internal, and must never be printed.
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
  /**
   * Margin as a percentage, added to each unit price before anything is
   * totalled. Optional so that every caller written before it existed still
   * compiles and still means what it meant: absent is zero.
   */
  marginRate?: number
}

export type PricingTotals = {
  /** Per-line totals, in input order, null where the line has no price yet. */
  lineTotals: (number | null)[]
  /**
   * What the client will be charged per unit: the entered price plus margin.
   * This is the figure that reaches the document; the entered one never does.
   */
  sellingPrices: (number | null)[]
  /** The margin as applied, so a caller never has to assume a default. */
  marginRate: number
  /** Goods at the entered prices, before margin. Internal only. */
  baseSubtotal: number
  /** What the margin adds. Internal only — see the note on this module. */
  marginAmount: number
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

/** How many decimal places a unit price carries. Matches Decimal(16,4). */
export const UNIT_PRICE_DECIMALS = 4

/**
 * Rounds a unit price to its four stored places and returns ten-thousandths.
 *
 * Rounding here rather than leaving it to the database means the total shown
 * while typing is the total read back after saving: Postgres rounds a fifth
 * decimal away on insert, and a form that did not would disagree with itself
 * on reload.
 */
export function toTenThousandths(value: number): number {
  if (!Number.isFinite(value)) return 0
  const scaled = value * 10_000
  return scaled < 0 ? -Math.round(-scaled) : Math.round(scaled)
}

/** A unit price as the database will keep it, to four places. */
export function roundUnitPrice(value: number): number {
  return toTenThousandths(value) / 10_000
}

/**
 * The price a client is quoted for one unit: the base plus the margin.
 *
 * Rounded to the same four places the base is, so that the figure printed on
 * the document is the figure the line total was computed from. Rounding it
 * later, or printing an unrounded one, would put the offer a few cents out of
 * agreement with itself on a long line.
 */
export function sellingUnitPrice(basePrice: number, marginRate: number): number {
  if (!Number.isFinite(basePrice)) return 0
  const rate = Number.isFinite(marginRate) ? marginRate : 0
  return roundUnitPrice(basePrice * (1 + rate / 100))
}

/**
 * Written as BigInt() calls rather than 0n literals: the project compiles at
 * an ES2017 target, where the literal form is a type error. Raising the target
 * for one multiplication would change how every other file is checked.
 */
const ZERO = BigInt(0)
const TWO = BigInt(2)
/** Thousandths times ten-thousandths are ten-millionths; cents are hundredths. */
const TEN_MILLIONTHS_PER_CENT = BigInt(100_000)

/** Divides, rounding half away from zero, so the two signs stay symmetrical. */
function divideRound(numerator: bigint, denominator: bigint): bigint {
  const negative = numerator < ZERO
  const absolute = negative ? -numerator : numerator
  const quotient = (absolute + denominator / TWO) / denominator
  return negative ? -quotient : quotient
}

/**
 * Multiplies a quantity (3 decimal places) by a unit price (4) and rounds the
 * result to the currency's 2. Rounding happens per line, not once at the end,
 * because that is what the client can check with a calculator.
 */
function lineTotalCents(quantity: number, unitPrice: number): number {
  if (!Number.isFinite(quantity) || !Number.isFinite(unitPrice)) return 0
  const thousandths = BigInt(Math.round(quantity * 1000))
  const tenThousandths = BigInt(toTenThousandths(unitPrice))
  return Number(divideRound(thousandths * tenThousandths, TEN_MILLIONTHS_PER_CENT))
}

export function computeTotals(lines: PricingLine[], charges: PricingCharges): PricingTotals {
  const lineTotals: (number | null)[] = []
  const sellingPrices: (number | null)[] = []
  let goodsCents = 0
  let baseCents = 0
  let pricedLines = 0

  const marginRate =
    charges.marginRate !== undefined && Number.isFinite(charges.marginRate)
      ? charges.marginRate
      : 0

  for (const line of lines) {
    if (line.unitPrice === null || !Number.isFinite(line.unitPrice)) {
      lineTotals.push(null)
      sellingPrices.push(null)
      continue
    }
    // The margin goes on the unit price, then the line is multiplied out —
    // see the note at the top of this module for why, and not the other way.
    const selling = sellingUnitPrice(line.unitPrice, marginRate)
    const cents = lineTotalCents(line.quantity, selling)
    lineTotals.push(fromCents(cents))
    sellingPrices.push(selling)
    goodsCents += cents
    baseCents += lineTotalCents(line.quantity, line.unitPrice)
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
    sellingPrices,
    marginRate,
    baseSubtotal: fromCents(baseCents),
    marginAmount: fromCents(goodsCents - baseCents),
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
 * French groups thousands with a NARROW no-break space (U+202F), which the
 * standard PDF fonts cannot encode — "45 500,50" printed as "45?500,50" on a
 * French offer. The ordinary no-break space is in WinAnsi, looks the same to a
 * reader, and still never breaks across a line, so the separator is normalised
 * here rather than left to surprise whichever renderer meets it.
 */
function normaliseSeparators(formatted: string): string {
  return formatted.replace(/[  ]/g, ' ')
}

/**
 * A money amount with grouping and exactly two decimals.
 *
 * The currency CODE is printed beside the figure elsewhere rather than as a
 * symbol: "SAR" and "USD" both render as a symbol a Sudanese buyer may not
 * recognise, and an export offer should be unambiguous about its currency.
 */
export function formatAmount(amount: number, locale = 'en'): string {
  return normaliseSeparators(
    new Intl.NumberFormat(locale === 'ar' ? 'en' : locale, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount)
  )
}

/**
 * A unit price: two decimals at least, four at most.
 *
 * Trailing zeros past the second place are dropped, so a price set in whole
 * riyals still reads "650.00" while one set per metre reads "23.9449". Printing
 * four places on every line would claim a precision most of the catalogue does
 * not have, and printing two would hide the precision that matters.
 */
export function formatUnitPrice(amount: number, locale = 'en'): string {
  return normaliseSeparators(
    new Intl.NumberFormat(locale === 'ar' ? 'en' : locale, {
      minimumFractionDigits: 2,
      maximumFractionDigits: UNIT_PRICE_DECIMALS,
    }).format(amount)
  )
}

/** Parses a typed amount, tolerating thousands separators and blanks. */
export function parseAmount(input: string): number | null {
  const cleaned = input.replace(/[\s,\u066C\u00A0]/g, '').trim()
  if (cleaned === '') return null
  const value = Number(cleaned)
  return Number.isFinite(value) && value >= 0 ? value : null
}

/**
 * --- Delivery-only offers -------------------------------------------------
 *
 * A rate sheet has no quantities and no unit prices: a forwarder charges a
 * whole amount against a basis ("per container", "per shipment"), so there is
 * nothing to multiply out and two decimals are enough.
 *
 * The margin still goes on each LINE rather than on the total, for the same
 * reason it goes on a unit price rather than the foot of a full quotation:
 * the printed lines have to add up to the printed total. Mark up only the
 * total and the arithmetic visibly fails, which tells the client something
 * was added on top and roughly how much. Per line, there is nothing to see —
 * it is simply the rate. `baseSubtotal` and `marginAmount` come back for the
 * pricing screen, which is internal, and must never be printed.
 */

/** The order a rate sheet is read in. Origin, then the sea, then the extras. */
export const SERVICE_GROUP_ORDER = ['ORIGIN', 'MAIN_TRANSPORT', 'EXTRAS'] as const

export type ServiceGroupName = (typeof SERVICE_GROUP_ORDER)[number]

/** One charge. `amount` is what the carrier charges US, before margin. */
export type ServiceLineInput = {
  amount: number
}

export type DeliveryCharges = {
  vatRate: number
  marginRate?: number
}

export type DeliveryTotals = {
  /** Per line, after margin, in the order given. What prints. */
  sellingAmounts: number[]
  marginRate: number
  /** INTERNAL — what the carriage costs us. Never printed. */
  baseSubtotal: number
  /** INTERNAL — the difference. Never printed. */
  marginAmount: number
  servicesSubtotal: number
  vatRate: number
  vatAmount: number
  total: number
}

/** Applies the margin to one amount in cents, rounding half away from zero. */
function withMarginCents(costCents: number, marginRate: number): number {
  const scaled = costCents * (1 + marginRate / 100)
  return scaled < 0 ? -Math.round(-scaled) : Math.round(scaled)
}

export function computeDeliveryTotals(
  services: ServiceLineInput[],
  charges: DeliveryCharges
): DeliveryTotals {
  const marginRate =
    charges.marginRate !== undefined && Number.isFinite(charges.marginRate)
      ? charges.marginRate
      : 0

  const sellingAmounts: number[] = []
  let baseCents = 0
  let servicesCents = 0

  for (const service of services) {
    const costCents = toCents(service.amount)
    const sellCents = withMarginCents(costCents, marginRate)
    baseCents += costCents
    servicesCents += sellCents
    sellingAmounts.push(fromCents(sellCents))
  }

  // KSA VAT applies to the whole consideration. On a delivery offer the
  // service charges ARE the whole consideration.
  const rate = Number.isFinite(charges.vatRate) ? charges.vatRate : 0
  const vatCents = Math.round((servicesCents * rate) / 100)

  return {
    sellingAmounts,
    marginRate,
    baseSubtotal: fromCents(baseCents),
    marginAmount: fromCents(servicesCents - baseCents),
    servicesSubtotal: fromCents(servicesCents),
    vatRate: rate,
    vatAmount: fromCents(vatCents),
    total: fromCents(servicesCents + vatCents),
  }
}
