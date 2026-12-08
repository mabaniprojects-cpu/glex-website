import { z } from 'zod'

/**
 * Reading a supplier's quotation into rows the pricing desk can check.
 *
 * The desk receives a PDF - a cable maker's offer, a forwarder's rate sheet -
 * and retypes it into the pricing panel. This reads it instead. What it
 * produces is a PROPOSAL: nothing here writes to the draft, and nothing here
 * issues anything. A person confirms every figure against the document, which
 * is on the same screen.
 *
 * Three rules shape the whole module.
 *
 * **Amounts cross as strings.** The model transcribes the characters it sees
 * and this module parses them, rather than letting a model emit a number and
 * trusting it. `ProductPrice` exists at four decimal places precisely because
 * a supplier sheet carrying 23.9449 must not be rounded on the way in; a
 * figure that has been through someone else's float is already past saving.
 *
 * **Ambiguity is refused, not guessed.** `1.234,56` and `1,234.56` are the
 * same characters under two conventions and mean different things. A line that
 * cannot be read one way only is returned unparsed and marked for typing. A
 * confidently wrong price is far worse than a blank one.
 *
 * **Nothing is invented.** A field the document does not state comes back
 * null. The model is told this repeatedly because the failure it would
 * otherwise make - supplying a plausible unit, a plausible currency - is
 * invisible until a client has the offer.
 */

/**
 * What kind of document this is, which decides where its rows go.
 *
 * `OTHER` and `ILLEGIBLE` are kept apart because they are different facts
 * about the world and call for different actions. An air waybill or a customs
 * invoice is `OTHER`: perfectly legible, correctly refused, and the desk
 * should attach the quotation instead. A photograph of a fax is `ILLEGIBLE`:
 * the desk should ask the supplier for the file. Telling someone their clean
 * PDF "could not be read" sends them looking for a fault that is not there.
 */
export const DOCUMENT_KINDS = ['GOODS', 'FREIGHT', 'OTHER', 'ILLEGIBLE'] as const
export type DocumentKind = (typeof DOCUMENT_KINDS)[number]

/** Matches `ServiceGroup` in the schema, so a freight row lands in the right band. */
export const SERVICE_GROUPS = ['ORIGIN', 'MAIN_TRANSPORT', 'EXTRAS'] as const

/**
 * The shape the model must answer in.
 *
 * Every quantity and every amount is a string. See the module note: this is
 * the single most important decision in the file.
 */
export const extractionSchema = z.object({
  documentKind: z.enum(DOCUMENT_KINDS),
  supplierName: z.string().nullable(),
  documentReference: z.string().nullable(),
  issuedOn: z.string().nullable(),
  /** ISO 4217 if the document names one. Never inferred from the country. */
  currency: z.string().nullable(),
  /** Validity exactly as worded, e.g. "valid for 1 day only". */
  validity: z.string().nullable(),
  goodsLines: z.array(
    z.object({
      itemCode: z.string().nullable(),
      description: z.string(),
      quantity: z.string().nullable(),
      unit: z.string().nullable(),
      unitPrice: z.string().nullable(),
      lineTotal: z.string().nullable(),
    })
  ),
  serviceLines: z.array(
    z.object({
      group: z.enum(SERVICE_GROUPS),
      name: z.string(),
      rateBasis: z.string().nullable(),
      amount: z.string().nullable(),
      currency: z.string().nullable(),
    })
  ),
  /** Conditions worth the desk's eye: price escalation, surcharges, exclusions. */
  notes: z.array(z.string()),
})

export type Extraction = z.infer<typeof extractionSchema>

export const EXTRACTION_PROMPT = `You transcribe supplier and freight quotations for an export company's pricing desk. A member of staff checks everything you produce against the original document before it is used.

Transcribe. Do not interpret, convert, tidy or calculate.

AMOUNTS AND QUANTITIES
- Copy every number EXACTLY as printed, as a string, including its decimal places. "22.8047" stays "22.8047" - never "22.80" and never 22.8047 as a number.
- Keep thousands separators as printed. Do not reformat.
- Never compute a missing figure. If a unit price is not printed, unitPrice is null even when quantity and total are both present.
- Never round. Never convert currency.

WHAT YOU MUST NOT INVENT
- Any field the document does not state is null. This applies to currency, unit, item code and date.
- Do not infer currency from the country, the language or the supplier's address. Only from a currency actually printed.
- Do not translate descriptions. Copy them in the language they appear in.

DOCUMENT KIND
- GOODS: an offer to sell materials - item lines with quantities and unit prices.
- FREIGHT: a forwarder's or carrier's rate sheet - charges for moving cargo.
- OTHER: a legible document that is not a quotation - an invoice, an air waybill, a customs declaration, a packing list, a catalogue, a letter. Return OTHER with empty line arrays. Do not treat an invoice's prices as an offer.
- ILLEGIBLE: a document whose figures you cannot read with confidence - a poor scan, a photograph, a page cut off. Return ILLEGIBLE with empty line arrays rather than guessing.
Judge these two by the document, not by whether you found lines: a clean invoice is OTHER even though it has prices on it, and a blurred quotation is ILLEGIBLE even though you can tell it is one.

GOODS LINE OR SERVICE LINE
What a row IS decides where it goes, not which table it is printed in. A charge for moving, handling, clearing, documenting or insuring the cargo is a service line even when the document lists it in the same table as the goods, with an item number, a quantity and a line total beside them. Suppliers who arrange delivery do this routinely. Only materials actually being sold are goods lines.

FREIGHT GROUPS
- ORIGIN: charges at the loading end - handling, customs clearance, inland haulage to the port, documentation at origin.
- MAIN_TRANSPORT: the ocean or air freight itself, and surcharges carried with it.
- EXTRAS: everything else - insurance, destination charges, fees you cannot place.
When a charge could sit in two bands, choose EXTRAS. A misfiled charge is easier to spot than a missing one.

NOTES
Record conditions that change what the price means: validity, metal or fuel price escalation, surcharges, exclusions, minimum quantities. Quote them close to the document's wording.

If the document is a scan too poor to read, return ILLEGIBLE with empty arrays. Do not attempt a partial reading.`

/**
 * What the desk said this document was, added to the request.
 *
 * The two upload boxes are the one point where a person states what they are
 * looking at, so that statement is worth passing on. It settles the rows that
 * are genuinely ambiguous rather than overriding the ones that are not:
 * Richardson Supply's sheet lists air freight and insurance in the same table
 * as the medical kits, with item numbers and quantities beside them, and
 * which half of it the desk wants is not something the page itself says.
 *
 * It never changes what a row is. A kit is a goods line in either box.
 */
export function filedAsNote(kind: 'MATERIALS' | 'SHIPPING'): string {
  return kind === 'SHIPPING'
    ? 'The desk filed this document as a SHIPPING quotation: they are taking the cost of moving the cargo from it. Where a row could be read either way, read it as a charge.'
    : 'The desk filed this document as a MATERIALS quotation: they are taking the cost of the goods from it. Where a row could be read either way, read it as goods.'
}

/**
 * A number as the document printed it, and as a plain decimal string.
 *
 * `value` is null whenever the characters cannot be read exactly one way. The
 * caller shows `raw` and asks a person to type it, which is the correct
 * outcome: this module never guesses at money.
 */
export type ParsedAmount = {
  raw: string
  value: string | null
  reason: 'ok' | 'empty' | 'ambiguous' | 'malformed' | 'too_precise'
}

/** The most decimal places the database keeps for a unit price. */
export const MAX_DECIMALS = 4

/**
 * Reads a printed number without ever guessing.
 *
 * Accepted: `1234`, `1234.56`, `1,234.56`, `23.9449`, with an optional leading
 * minus and any currency letters or symbols around it.
 *
 * Refused as ambiguous: anything using a comma where a decimal point might
 * belong - `1.234,56`, `1,23`. Both conventions are in daily use among the
 * suppliers this reads, and nothing in the characters themselves settles which
 * is meant. Refused as too precise: more decimals than the database keeps,
 * because silently dropping one is the exact failure this module exists to
 * prevent.
 */
export function parseAmount(input: string | null | undefined): ParsedAmount {
  const raw = (input ?? '').trim()
  if (raw === '') return { raw, value: null, reason: 'empty' }

  // Strip currency marks and spacing, keep only what can form a number.
  const cleaned = raw
    .replace(/[\s  ]/g, '')
    .replace(/[A-Za-z؀-ۿ$€£¥﷼]/g, '')
    .replace(/^[+]/, '')

  if (cleaned === '') return { raw, value: null, reason: 'malformed' }

  const negative = cleaned.startsWith('-')
  const body = negative ? cleaned.slice(1) : cleaned

  // Comma-grouped with a decimal point: 1,234.56
  const grouped = /^\d{1,3}(,\d{3})+(\.\d+)?$/
  // Plain: 1234 or 1234.56
  const plain = /^\d+(\.\d+)?$/

  let digits: string
  if (grouped.test(body)) {
    digits = body.replace(/,/g, '')
  } else if (plain.test(body)) {
    digits = body
  } else {
    // Anything else - a comma acting as a decimal mark, several points,
    // stray characters - cannot be read one way only.
    return { raw, value: null, reason: 'ambiguous' }
  }

  const [, fraction = ''] = digits.split('.')
  if (fraction.length > MAX_DECIMALS) {
    return { raw, value: null, reason: 'too_precise' }
  }

  return { raw, value: (negative ? '-' : '') + digits, reason: 'ok' }
}

/**
 * What a document may print where an ISO code belongs.
 *
 * Only marks that name exactly one currency. A bare `$` is deliberately
 * absent: it is USD, CAD, AUD, SGD and more besides, and this module does not
 * guess at money. `US$` is not a guess - Richardson Supply's sheet prints it
 * and carries no ISO code anywhere, and without this entry every line on it is
 * refused as `currency_unknown`, which is a true statement about the schema
 * and a false one about the document.
 *
 * Keys are upper-case with all spacing removed, matching what
 * `normaliseCurrency` compares against.
 */
const CURRENCY_MARKS: Record<string, string> = {
  US$: 'USD',
  'U.S.$': 'USD',
  USD$: 'USD',
  USDOLLAR: 'USD',
  USDOLLARS: 'USD',
  '€': 'EUR',
  'EUR€': 'EUR',
  EURO: 'EUR',
  EUROS: 'EUR',
  '£': 'GBP',
  'GBP£': 'GBP',
  STG: 'GBP',
  'SAR﷼': 'SAR',
  RMB: 'CNY',
}

/**
 * Why there is no riyal here.
 *
 * `﷼`, `SR` and the word "riyal" all look obvious from Jeddah, and all of them
 * are wrong often enough to matter: the same symbol and the same word serve
 * the Qatari riyal, the Omani rial, the Yemeni rial and the Iranian rial, and
 * Gulf suppliers are exactly who sends us documents. A document that means
 * SAR and prints only `﷼` is refused as `currency_unknown` and the desk types
 * three letters. A document that means QAR and is read as SAR is a 3%
 * mispricing nobody sees.
 */

/**
 * A currency code, only when the document gave one that means one thing.
 *
 * Marks are resolved before the three-letter test, because some of them are
 * three letters and are not ISO codes - `RMB` would otherwise pass straight
 * through and be compared against `CNY` as though they were different
 * currencies.
 */
export function normaliseCurrency(input: string | null | undefined): string | null {
  const value = (input ?? '')
    .trim()
    .toUpperCase()
    .replace(/[\s  ]+/g, '')
  if (value === '') return null
  const mark = CURRENCY_MARKS[value]
  if (mark) return mark
  return /^[A-Z]{3}$/.test(value) ? value : null
}

/**
 * The rate an offer converts a foreign cost at, as the desk typed it.
 *
 * `from` is the currency the money arrives in; `rate` is how many units of
 * the OFFER's currency one unit of it buys. A SAR offer paying a dollar
 * freight bill carries { from: 'USD', rate: '3.75' }.
 */
export type ExchangeRate = { from: string; rate: string }

/**
 * A cost in the offer's own currency.
 *
 * Returns null when the money cannot be moved: no rate, a rate for a
 * different currency, or a rate that is not a positive number. Null is a
 * refusal, not a zero - the caller shows the original and asks a person.
 *
 * Rounded to two places, half away from zero, like every other sum here. A
 * unit price carries four decimals and a converted one is rounded to two
 * only where it becomes a charge; `convertUnitPrice` keeps the four.
 */
export function convertToOffer(
  amount: string,
  currency: string,
  offerCurrency: string,
  exchange: ExchangeRate | null
): string | null {
  if (currency === offerCurrency) return sumToTwoDecimals([amount])
  if (!exchange || exchange.from !== currency) return null

  const value = scaled(amount)
  const rate = scaled(exchange.rate)
  if (value === null || rate === null || rate <= ZERO) return null

  // Both scaled by 1e8, so the product carries 1e16 and one divide returns it
  // to the working scale before rounding.
  return roundScaledToTwo((value * rate) / UNIT)
}

/**
 * The same conversion for a unit price, which keeps four decimal places.
 *
 * A goods line's price is multiplied by a quantity, so rounding it to two on
 * the way in moves the line total by the quantity: 2,205 metres at a price
 * rounded by half a halala is eleven riyals of error.
 */
export function convertUnitPrice(
  amount: string,
  currency: string,
  offerCurrency: string,
  exchange: ExchangeRate | null
): string | null {
  if (currency === offerCurrency) return amount
  if (!exchange || exchange.from !== currency) return null

  const value = scaled(amount)
  const rate = scaled(exchange.rate)
  if (value === null || rate === null || rate <= ZERO) return null

  const product = (value * rate) / UNIT
  const divisor = BigInt(10000)
  let whole = product / divisor
  const remainder = product % divisor
  const magnitude = remainder < ZERO ? -remainder : remainder
  if (magnitude * BigInt(2) >= divisor) whole += product < ZERO ? BigInt(-1) : BigInt(1)

  const negative = whole < ZERO
  const digits = (negative ? -whole : whole).toString().padStart(5, '0')
  const body = digits.slice(0, -4) + '.' + digits.slice(-4)
  return negative ? '-' + body : body
}

/** Whether a parsed figure is zero, however it was printed. */
export function isZeroAmount(value: string): boolean {
  return /^-?0*(\.0*)?$/.test(value)
}

/** Decimal places the figure was printed to. */
function decimalsOf(value: string): number {
  const point = value.indexOf('.')
  return point === -1 ? 0 : value.length - point - 1
}

/**
 * One unit of the scale `scaled` works in: eight decimal places.
 *
 * Written as a call rather than a `100000000n` literal because the project
 * targets ES2017, where BigInt literals are a syntax error.
 */
const UNIT = BigInt(100000000)
const ZERO = BigInt(0)

/** A decimal string as an integer scaled by 1e8, or null if it will not fit. */
function scaled(value: string): bigint | null {
  if (!/^-?\d+(\.\d+)?$/.test(value)) return null
  const negative = value.startsWith('-')
  const body = negative ? value.slice(1) : value
  const [whole, fraction = ''] = body.split('.')
  if (fraction.length > 8) return null
  const magnitude = BigInt(whole + fraction.padEnd(8, '0'))
  return negative ? -magnitude : magnitude
}

/**
 * Whether quantity times unit price comes to the line total the document
 * printed. Null when any of the three could not be read.
 *
 * This is the check that catches a list price sitting above a net total.
 * Toyota Gibraltar's sheet prints 2,855,000 against a line total of 2,769,350
 * for a quantity of one: both figures are real, one is the list and one is
 * what they will actually charge, and nothing in the layout says which is
 * which. Taken as a cost, the gross one carries a 3% error into every price
 * quoted from it.
 *
 * The tolerance is what rounding can legitimately explain and no more: half a
 * unit of the last decimal the unit price was printed to, multiplied by the
 * quantity it was multiplied by, plus half a unit of the total's own last
 * decimal. A supplier who prints 23.94 and totals from 23.9449 reconciles
 * under this rule; one who prints two different prices does not.
 */
export function reconciles(line: {
  quantity: ParsedAmount
  unitPrice: ParsedAmount
  lineTotal: ParsedAmount
}): boolean | null {
  if (line.quantity.value === null) return null
  if (line.unitPrice.value === null) return null
  if (line.lineTotal.value === null) return null

  const quantity = scaled(line.quantity.value)
  const price = scaled(line.unitPrice.value)
  const total = scaled(line.lineTotal.value)
  if (quantity === null || price === null || total === null) return null

  const product = (quantity * price) / UNIT
  const difference = product > total ? product - total : total - product

  const halfUnit = (decimals: number) => BigInt(5) * BigInt(10) ** BigInt(7 - Math.min(decimals, 7))
  const magnitude = quantity < ZERO ? -quantity : quantity
  const tolerance =
    (magnitude * halfUnit(decimalsOf(line.unitPrice.value))) / UNIT +
    halfUnit(decimalsOf(line.lineTotal.value))

  return difference <= tolerance
}

// --- Turning a document's line into a line of the offer ---------------------

/**
 * The unit a document printed, as one of the units the offer can hold.
 *
 * Suppliers write units however they like - "m", "MTR", "Mtrs", "LM", "No.",
 * "PCS", "EA" - and the offer stores one of thirteen fixed values. This maps
 * what they wrote onto what we keep, and falls back to PIECE, which is what
 * someone typing the line by hand would have chosen for a unit they could not
 * place.
 *
 * Deliberately conservative. A unit that cannot be recognised is a cosmetic
 * problem on a line the desk is looking at anyway; a unit guessed wrong turns
 * a price per metre into a price per tonne. So only the spellings that are
 * unambiguous are mapped, and SQUARE_METER and CUBIC_METER are matched before
 * METER, because "m2" contains "m".
 */
/**
 * Mirrors `UnitOfMeasure` in the schema.
 *
 * Repeated here rather than imported because this module is client-safe and
 * the Prisma client is not. A test asserts the two lists stay identical, so
 * the copy cannot drift.
 */
export const OFFER_UNITS = [
  'PIECE',
  'BOX',
  'CARTON',
  'PACK',
  'PALLET',
  'KILOGRAM',
  'TON',
  'METER',
  'SQUARE_METER',
  'CUBIC_METER',
  'ROLL',
  'SET',
  'CONTAINER',
] as const
export type OfferUnit = (typeof OFFER_UNITS)[number]

const UNIT_SPELLINGS: [RegExp, OfferUnit][] = [
  [/^(m2|sqm|sq\.?m|m\^?2|square ?met(er|re)s?)$/i, 'SQUARE_METER'],
  [/^(m3|cbm|cu\.?m|m\^?3|cubic ?met(er|re)s?)$/i, 'CUBIC_METER'],
  [/^(m|mtr|mtrs|mts|lm|rm|met(er|re)s?|linear ?met(er|re)s?)$/i, 'METER'],
  [/^(kg|kgs|kilo(gram)?s?)$/i, 'KILOGRAM'],
  [/^(t|mt|ton(ne)?s?|metric ?ton(ne)?s?)$/i, 'TON'],
  [/^(pc|pcs|pce|pces|ea|each|no|nos|no\.|unit|units|piece|pieces)$/i, 'PIECE'],
  [/^(box|boxes|bx)$/i, 'BOX'],
  [/^(ctn|ctns|carton|cartons)$/i, 'CARTON'],
  [/^(pack|packs|pkt|pkts|packet|packets)$/i, 'PACK'],
  [/^(plt|plts|pallet|pallets)$/i, 'PALLET'],
  [/^(roll|rolls|rl)$/i, 'ROLL'],
  [/^(set|sets)$/i, 'SET'],
  [/^(cntr|container|containers|fcl|40hc|40'hc|20gp|40gp)$/i, 'CONTAINER'],
]

/** One of the offer's units, defaulting to PIECE where the document is unclear. */
export function unitFromDocument(printed: string | null | undefined): OfferUnit {
  const value = (printed ?? '').trim().replace(/\.$/, '')
  if (value === '') return 'PIECE'
  for (const [pattern, unit] of UNIT_SPELLINGS) {
    if (pattern.test(value)) return unit
  }
  return 'PIECE'
}

// --- Where a forwarder's charge lands on a full offer -----------------------

/**
 * The three fields a full offer carries its delivery in.
 *
 * A delivery-only offer prints a rate sheet, so a forwarder's charges stay as
 * the separate lines they were quoted as. A full offer prints one Freight
 * figure, one Insurance figure and one Other, which is what the desk and the
 * client both want to read - so the charges have to be added up on their way
 * in. Each one is shown with the field it is going to before anything is
 * applied, and the desk can move it.
 */
export const CHARGE_DESTINATIONS = ['FREIGHT', 'INSURANCE', 'OTHER'] as const
export type ChargeDestination = (typeof CHARGE_DESTINATIONS)[number]

/**
 * Insurance by name, because the schema has no group for it.
 *
 * A forwarder's insurance line comes back as EXTRAS, since that is where the
 * model is told to put anything it cannot place. Reading the name is a guess,
 * which is why it is only ever a default: the destination sits on the review
 * screen as a control, and a wrong guess costs one click to correct.
 */
const INSURANCE_NAME = /insur|assur|versicher|seguro|تأمين|保险/i

/** Where a charge goes unless the desk says otherwise. */
export function defaultDestination(line: {
  group: (typeof SERVICE_GROUPS)[number]
  name: string
}): ChargeDestination {
  if (INSURANCE_NAME.test(line.name)) return 'INSURANCE'
  return line.group === 'EXTRAS' ? 'OTHER' : 'FREIGHT'
}

/**
 * Adds decimal strings exactly and rounds the result to the two places the
 * column keeps, half away from zero - the same rounding the rest of the
 * pricing uses.
 *
 * Done in integers rather than floats because this is money being summed
 * before it is written to a draft: 1814.40 + 25025.00 + 431.97 must be
 * 27271.37 every time, not 27271.369999999999.
 */
export function sumToTwoDecimals(values: string[]): string {
  let total = ZERO
  for (const value of values) {
    const amount = scaled(value)
    if (amount === null) throw new Error('sumToTwoDecimals: not a decimal: ' + value)
    total += amount
  }
  return roundScaledToTwo(total)
}

/**
 * A figure at the working scale, as a two-decimal string, half away from zero.
 *
 * Shared by the summing and the converting so the two cannot round
 * differently: a charge added to a total and the same charge converted into
 * the offer's currency have to agree to the halala, or the desk is reading
 * one number and applying another.
 */
function roundScaledToTwo(total: bigint): string {
  const divisor = BigInt(1000000)
  let whole = total / divisor
  const remainder = total % divisor
  const magnitude = remainder < ZERO ? -remainder : remainder
  if (magnitude * BigInt(2) >= divisor) whole += total < ZERO ? BigInt(-1) : BigInt(1)

  const negative = whole < ZERO
  const digits = (negative ? -whole : whole).toString().padStart(3, '0')
  const body = digits.slice(0, -2) + '.' + digits.slice(-2)
  return negative ? '-' + body : body
}

/**
 * How confident the desk should be before trusting a row without re-reading it.
 *
 * A row missing its price, or carrying one that could not be parsed, is not a
 * row anybody should accept with a glance.
 */
export function goodsLineIsUsable(line: { description: string; unitPrice: ParsedAmount }): boolean {
  return line.description.trim().length > 0 && line.unitPrice.value !== null
}

// --- From the model's answer to something the desk can review ---------------

export type ProposedGoodsLine = {
  itemCode: string | null
  description: string
  quantity: ParsedAmount
  unit: string | null
  unitPrice: ParsedAmount
  lineTotal: ParsedAmount
}

export type ProposedServiceLine = {
  group: (typeof SERVICE_GROUPS)[number]
  name: string
  rateBasis: string | null
  amount: ParsedAmount
  currency: string | null
}

export type ExtractionProposal = {
  documentKind: DocumentKind
  supplierName: string | null
  documentReference: string | null
  issuedOn: string | null
  currency: string | null
  validity: string | null
  goods: ProposedGoodsLine[]
  services: ProposedServiceLine[]
  notes: string[]
  /**
   * Figures the document stated but which could not be read one way only.
   *
   * Surfaced as a count because it is the number that decides whether the desk
   * can skim the proposal or has to read it against the original.
   */
  unreadable: number
}

/**
 * Turns the model's answer into the reviewable proposal.
 *
 * Pure, and separate from the action that calls the model, so the part that
 * handles money can be tested without a network or an API key. Every amount
 * goes through `parseAmount`; nothing is trusted as a number because a model
 * said it was one.
 */
export function toProposal(raw: Extraction): ExtractionProposal {
  const goods: ProposedGoodsLine[] = raw.goodsLines.map((line) => ({
    itemCode: line.itemCode?.trim() || null,
    description: line.description.trim(),
    quantity: parseAmount(line.quantity),
    unit: line.unit?.trim() || null,
    unitPrice: parseAmount(line.unitPrice),
    lineTotal: parseAmount(line.lineTotal),
  }))

  const services: ProposedServiceLine[] = raw.serviceLines.map((line) => ({
    group: line.group,
    name: line.name.trim(),
    rateBasis: line.rateBasis?.trim() || null,
    amount: parseAmount(line.amount),
    currency: normaliseCurrency(line.currency),
  }))

  // An empty or absent figure is not "unreadable" - the document simply did
  // not state one. Only a figure that WAS printed and could not be read counts,
  // because that is the one a person has to go and look at.
  const refused = (reason: ParsedAmount['reason']) =>
    reason === 'ambiguous' || reason === 'too_precise' || reason === 'malformed'

  const unreadable =
    goods.filter((line) => refused(line.unitPrice.reason)).length +
    services.filter((line) => refused(line.amount.reason)).length

  return {
    documentKind: raw.documentKind,
    supplierName: raw.supplierName?.trim() || null,
    documentReference: raw.documentReference?.trim() || null,
    issuedOn: raw.issuedOn?.trim() || null,
    currency: normaliseCurrency(raw.currency),
    validity: raw.validity?.trim() || null,
    goods,
    services,
    notes: raw.notes.map((note) => note.trim()).filter(Boolean),
    unreadable,
  }
}

// --- Whether a proposed line may be applied to the draft --------------------

/**
 * Why a proposed line cannot be accepted into the pricing draft.
 *
 * `currency_mismatch` is the one with teeth. A forwarder's sheet routinely
 * mixes currencies - a Kuehne + Nagel rate carries its ocean freight in USD
 * and the local bill-of-lading fee in SAR, because their own terms invoice
 * local charges in the local currency. `RfqServiceLine.amount` has no currency
 * of its own; it inherits the offer's. So SAR 175 applied to a USD offer
 * becomes $175, and after margin the client is billed $183.75 for something
 * worth $49. Nearly four times over, with nothing on screen to show it.
 */
export type RefusalReason =
  | 'no_description'
  | 'no_amount'
  | 'unreadable_amount'
  | 'zero_amount'
  | 'currency_mismatch'
  | 'currency_unknown'

export type LineVerdict = { accept: true } | { accept: false; reason: RefusalReason }

/**
 * Something true about an accepted line that the desk should see before
 * trusting it. Not a refusal: the figure is readable and in the right
 * currency, and a person may still be right to apply it.
 */
export type LineWarning = 'does_not_reconcile'

const ACCEPT: LineVerdict = { accept: true }
const refuse = (reason: RefusalReason): LineVerdict => ({ accept: false, reason })

/**
 * The currency a line is actually denominated in.
 *
 * A line states its own currency only where it differs from the rest of the
 * document, so an absent one inherits the document's. Null when neither says.
 */
export function effectiveCurrency(
  lineCurrency: string | null,
  documentCurrency: string | null
): string | null {
  return lineCurrency ?? documentCurrency
}

/**
 * Whether a freight charge may be applied to the draft.
 *
 * Converts where the desk has given a rate, and refuses where it has not.
 *
 * This used to refuse every mismatch outright, on the reasoning that the only
 * rate on a forwarder's sheet is one they marked "for indication only" -
 * K+N's implies 3.6917 SAR/USD against a currency pegged at 3.75. That
 * reasoning still holds for the DOCUMENT's rate, and nothing here reads one.
 * What it got wrong was assuming a mismatch is rare: GLEX buys materials in
 * riyals and freight in dollars on every job, so the guard stood across the
 * normal path rather than beside it.
 *
 * So the rate comes from the desk, per offer, and a charge in the currency it
 * names is converted. A charge in some third currency is still refused,
 * because there is nothing to convert it with.
 */
export function serviceLineVerdict(
  line: ProposedServiceLine,
  documentCurrency: string | null,
  offerCurrency: string,
  exchange: ExchangeRate | null = null
): LineVerdict {
  if (line.name.trim() === '') return refuse('no_description')
  if (line.amount.reason === 'empty') return refuse('no_amount')
  if (line.amount.value === null) return refuse('unreadable_amount')

  // Zero is allowed here, unlike on a goods line. A forwarder listing a charge
  // at nil is stating that it is included elsewhere on the sheet, and applying
  // nil is the correct reading of that.

  const currency = effectiveCurrency(line.currency, documentCurrency)
  if (currency === null) return refuse('currency_unknown')
  if (currency !== offerCurrency) {
    if (convertToOffer(line.amount.value, currency, offerCurrency, exchange) === null) {
      return refuse('currency_mismatch')
    }
  }

  return ACCEPT
}

/**
 * Whether a goods line's cost may be applied to the draft.
 *
 * A goods quotation is denominated once for the whole document, so the
 * currency question is settled at the header rather than per line.
 */
export function goodsLineVerdict(
  line: ProposedGoodsLine,
  documentCurrency: string | null,
  offerCurrency: string,
  exchange: ExchangeRate | null = null
): LineVerdict {
  if (line.description.trim() === '') return refuse('no_description')
  if (line.unitPrice.reason === 'empty') return refuse('no_amount')
  if (line.unitPrice.value === null) return refuse('unreadable_amount')

  /**
   * A quoted item priced at zero is not a price.
   *
   * Richardson Supply's sheet carries a line reading "Regret No Offer" at
   * 0.00 - their way of saying they will not supply it. Applied as a cost it
   * is a cost of nothing, and the item leaves here priced at the margin alone.
   * The desk has to see that the supplier declined, so the figure is refused
   * rather than passed on.
   */
  if (isZeroAmount(line.unitPrice.value)) return refuse('zero_amount')

  if (documentCurrency === null) return refuse('currency_unknown')
  if (documentCurrency !== offerCurrency) {
    // Converted at four decimal places, not two: this figure is multiplied by
    // a quantity, and rounding it on the way in moves the line total by that
    // quantity.
    if (
      convertUnitPrice(line.unitPrice.value, documentCurrency, offerCurrency, exchange) === null
    ) {
      return refuse('currency_mismatch')
    }
  }

  return ACCEPT
}

export type ReviewedProposal = {
  goods: { line: ProposedGoodsLine; verdict: LineVerdict; warnings: LineWarning[] }[]
  services: { line: ProposedServiceLine; verdict: LineVerdict }[]
  acceptable: number
  refused: number
  /** Accepted lines carrying at least one warning. */
  warned: number
  reasons: Partial<Record<RefusalReason, number>>
}

/**
 * Judges every line against the offer being priced.
 *
 * The desk still confirms each accepted line by hand; this only decides what
 * may be offered for acceptance at all. A refused line is never silently
 * dropped - it is shown with its reason, so the figure can be typed.
 */
export function reviewProposal(
  proposal: ExtractionProposal,
  offerCurrency: string,
  exchange: ExchangeRate | null = null
): ReviewedProposal {
  const goods = proposal.goods.map((line) => {
    const verdict = goodsLineVerdict(line, proposal.currency, offerCurrency, exchange)
    const warnings: LineWarning[] = []
    // Only on an accepted line: a refused one already carries a reason, and
    // two complaints about the same row say less than one.
    if (verdict.accept && reconciles(line) === false) warnings.push('does_not_reconcile')
    return { line, verdict, warnings }
  })
  const services = proposal.services.map((line) => ({
    line,
    verdict: serviceLineVerdict(line, proposal.currency, offerCurrency, exchange),
  }))

  const reasons: Partial<Record<RefusalReason, number>> = {}
  let acceptable = 0
  let refused = 0

  for (const { verdict } of [...goods, ...services]) {
    if (verdict.accept) {
      acceptable++
    } else {
      refused++
      reasons[verdict.reason] = (reasons[verdict.reason] ?? 0) + 1
    }
  }

  const warned = goods.filter((entry) => entry.verdict.accept && entry.warnings.length > 0).length

  return { goods, services, acceptable, refused, warned, reasons }
}

// --- Matching a supplier's lines to the client's request --------------------

/** One line of the request being priced, as the matcher needs to see it. */
export type RequestLine = { id: string; name: string; itemCode: string | null }

export type GoodsMatch = {
  /** The request line this supplier line prices, or null if none fits. */
  itemId: string | null
  /** How it was matched, so the screen can say so rather than just assert it. */
  on: 'code' | 'description' | null
}

function matchKeyName(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ')
}

/**
 * Pairs each supplier line with the request line it prices.
 *
 * The request is the client's; the quotation answers it. So this fills prices
 * into lines that already exist rather than inventing new ones - a supplier
 * offering something nobody asked for is a conversation, not a row.
 *
 * Code first, description second, and a request line is claimed at most once.
 * Nothing fuzzy: "Cable lug 35/10" and "Cable lug 50/10" differ by two
 * characters and by a factor in price, so a near-match is no match. An
 * unmatched line is returned with a null id and shown to the desk, never
 * guessed into place.
 */
export function matchGoodsToRequest(
  lines: ProposedGoodsLine[],
  request: RequestLine[]
): GoodsMatch[] {
  const claimed = new Set<string>()
  const matches: GoodsMatch[] = lines.map(() => ({ itemId: null, on: null }))

  // Pass one: item codes, which identify where they exist.
  lines.forEach((line, index) => {
    const code = line.itemCode?.trim().toUpperCase()
    if (!code) return
    const hit = request.find(
      (item) => !claimed.has(item.id) && item.itemCode?.trim().toUpperCase() === code
    )
    if (hit) {
      claimed.add(hit.id)
      matches[index] = { itemId: hit.id, on: 'code' }
    }
  })

  // Pass two: exact descriptions, for the lines that carry no code.
  lines.forEach((line, index) => {
    if (matches[index].itemId) return
    const name = matchKeyName(line.description)
    if (!name) return
    const hit = request.find((item) => !claimed.has(item.id) && matchKeyName(item.name) === name)
    if (hit) {
      claimed.add(hit.id)
      matches[index] = { itemId: hit.id, on: 'description' }
    }
  })

  return matches
}
