'use client'

import { Loader2, Sparkles } from 'lucide-react'
import { useTranslations } from 'next-intl'
import * as React from 'react'
import { Button } from '@/components/ui/button'
import {
  CHARGE_DESTINATIONS,
  defaultDestination,
  matchGoodsToRequest,
  reviewProposal,
  sumToTwoDecimals,
  unitFromDocument,
  type OfferUnit,
  convertToOffer,
  type ChargeDestination,
  type ExchangeRate,
  type ExtractionProposal,
  type LineVerdict,
  type ProposedServiceLine,
  type RefusalReason,
  type RequestLine,
} from '@/lib/ai/document-extraction'
import {
  applyExtraction,
  extractRfqDocument,
  type ExtractionResult,
} from '@/lib/actions/extraction-actions'
import { useRouter } from '@/i18n/navigation'
import type { AttachmentKind } from '@/lib/rfq-attachment-kinds'
import { cn } from '@/lib/utils'

/**
 * What the document says, next to the document itself.
 *
 * Reading a supplier's quotation is the one thing here a machine does; every
 * figure it produces is shown with what it was read from and accepted by a
 * person. Nothing is written to the draft until the desk presses Apply, and a
 * line the rules refuse cannot be pressed at all.
 *
 * The desk is meant to skim this, not audit it - so the screen's job is to
 * make the two cases that need attention impossible to miss: a figure that
 * could not be read, and a charge in the wrong currency.
 */

export function ExtractionReview({
  reference,
  attachmentId,
  kind,
  deliveryOnly,
  offerCurrency,
  exchange,
  requestLines,
}: {
  reference: string
  attachmentId: string
  /** Which box this document was dropped in, and so which half of it is used. */
  kind: AttachmentKind
  /** A delivery offer keeps its charges as lines; a full offer adds them up. */
  deliveryOnly: boolean
  /** Null when the draft has no saved currency; see `currency` below. */
  offerCurrency: string | null
  /** The rate the draft converts a foreign cost at, or null if none is set. */
  exchange: ExchangeRate | null
  requestLines: RequestLine[]
}) {
  const t = useTranslations('pricing')
  const units = useTranslations('units')
  const router = useRouter()

  const shipping = kind === 'SHIPPING'

  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [proposal, setProposal] = React.useState<ExtractionProposal | null>(null)
  const [skipped, setSkipped] = React.useState<Set<string>>(new Set())

  /**
   * Where each charge is headed, keyed by its row.
   *
   * Only a full offer has anywhere to send them, and only the desk can settle
   * a case the document does not state. The defaults come from the charge's
   * own group and name; this holds the overrides.
   */
  const [destinations, setDestinations] = React.useState<Record<string, ChargeDestination>>({})

  /**
   * The currency this offer is judged against.
   *
   * A saved draft currency always wins - the desk chose it. Where none has
   * been saved, the document's own currency is adopted rather than falling
   * back to a default: nothing has been decided yet, so defaulting to USD
   * would refuse an entire SAR quotation over a choice nobody made. The
   * screen says which of the two happened.
   */
  const currency = offerCurrency ?? proposal?.currency ?? null
  const currencyFromDocument = offerCurrency === null && currency !== null

  const reviewed = React.useMemo(
    () => (proposal && currency ? reviewProposal(proposal, currency, exchange) : null),
    [proposal, currency, exchange]
  )
  const matches = React.useMemo(
    () => (proposal ? matchGoodsToRequest(proposal.goods, requestLines) : []),
    [proposal, requestLines]
  )

  function reason(key: RefusalReason): string {
    switch (key) {
      case 'currency_mismatch':
        return t('refusedCurrency', { currency: currency ?? '—' })
      case 'currency_unknown':
        return t('refusedCurrencyUnknown')
      case 'unreadable_amount':
        return t('refusedUnreadable')
      case 'no_amount':
        return t('refusedNoAmount')
      case 'zero_amount':
        return t('refusedZero')
      case 'no_description':
        return t('refusedNoName')
    }
  }

  /** The unit as the rest of the admin writes it, for the "add" label. */
  function unitLabel(unit: OfferUnit): string {
    return units(unit)
  }

  /**
   * What a foreign figure becomes, shown beside what the document printed.
   *
   * Never instead of it. The desk is checking this screen against a supplier's
   * PDF, so the figure they are matching has to stay on the row; the
   * conversion is what will actually be written, and both being visible is
   * the only way a rate typed the wrong way round is caught before it lands.
   */
  function converted(amount: string | null, lineCurrency: string | null) {
    if (amount === null || !lineCurrency || !currency || lineCurrency === currency) return null
    const value = convertToOffer(amount, lineCurrency, currency, exchange)
    if (value === null) return null
    return (
      <span className="text-glex-green-800 ms-1.5 font-semibold">
        → {currency} {value}
      </span>
    )
  }

  function destinationLabel(destination: ChargeDestination): string {
    switch (destination) {
      case 'FREIGHT':
        return t('destinationFreight')
      case 'INSURANCE':
        return t('destinationInsurance')
      case 'OTHER':
        return t('destinationOther')
    }
  }

  const toggle = (key: string) =>
    setSkipped((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  /**
   * Each box uses one half of the document and ignores the other.
   *
   * Richardson Supply's sheet prices three kit lines and then charges for the
   * air freight that moves them, so one file genuinely holds both. The box it
   * was dropped in decides which half is offered here; the other half is
   * named below, so the desk knows to attach the same file to the other box
   * rather than wondering where the figures went.
   */
  const goodsRows = shipping
    ? []
    : (reviewed?.goods ?? []).map((entry, index) => ({
        entry,
        match: matches[index],
        key: 'g' + index,
      }))

  const serviceRows = shipping
    ? (reviewed?.services ?? []).map((entry, index) => ({ entry, key: 's' + index }))
    : []

  /** How many lines of the kind this box does not handle the document also holds. */
  const otherHalf = shipping ? (reviewed?.goods.length ?? 0) : (reviewed?.services.length ?? 0)

  /** Goods that passed the rules, matched to a request line, and not skipped. */
  const applicableGoods = goodsRows.filter(
    (row) => row.entry.verdict.accept && row.match?.itemId && !skipped.has(row.key)
  )

  /**
   * Readable lines the request has no home for, which the desk can add.
   *
   * This is the case the feature was built for and could not do. A client
   * writes "MEP, quantity 1"; the supplier answers with twenty pipe sizes.
   * The matcher is right to refuse them - they are not that line - and until
   * the desk could create lines, twenty perfectly good prices had nowhere to
   * go and the screen reported "0 ready to apply".
   */
  const addableGoods = goodsRows.filter(
    (row) => row.entry.verdict.accept && !row.match?.itemId && !skipped.has(row.key)
  )

  const applicableServices = serviceRows.filter(
    (row) => row.entry.verdict.accept && !skipped.has(row.key)
  )

  const total = applicableGoods.length + addableGoods.length + applicableServices.length

  const refusedHere =
    goodsRows.filter((row) => !row.entry.verdict.accept).length +
    serviceRows.filter((row) => !row.entry.verdict.accept).length

  /**
   * Applicable lines whose money had to be moved into the offer's currency.
   *
   * A goods quotation is denominated once for the whole document, so either
   * all of its lines convert or none do. A forwarder's sheet is not: a charge
   * states its own currency where it differs, which is how a dollar ocean
   * freight and a riyal bill-of-lading fee arrive on one page.
   */
  const goodsConverted =
    proposal?.currency && proposal.currency !== currency
      ? applicableGoods.length + addableGoods.length
      : 0
  const convertedCount =
    goodsConverted +
    applicableServices.filter((row) => {
      const lineCurrency = row.entry.line.currency ?? proposal?.currency
      return lineCurrency && lineCurrency !== currency
    }).length

  /**
   * The currencies this box is refusing for want of a rate.
   *
   * A line refused as a currency mismatch is not a bad line — it is a figure
   * the screen read correctly, in a currency this offer has no rate for. The
   * remedy is two fields in the pricing panel further down, and a refusal
   * that only says "different currency" never points at them: the desk reads
   * it as the document being unusable and types twelve figures by hand.
   *
   * Read from the saved draft, like everything else here. A rate typed into
   * the panel and not yet saved is not a rate the server would convert at,
   * so previewing against it would show figures that applying then refuses.
   */
  const blockedOnCurrency = (verdict: LineVerdict) =>
    !verdict.accept && verdict.reason === 'currency_mismatch'

  const unratedCurrencies = (() => {
    const found = new Set<string>()

    // Goods are denominated once for the whole document; only a charge states
    // a currency of its own, which is how a dollar ocean freight and a riyal
    // bill-of-lading fee arrive on one forwarder's page.
    for (const row of goodsRows) {
      if (blockedOnCurrency(row.entry.verdict) && proposal?.currency) {
        found.add(proposal.currency)
      }
    }
    for (const row of serviceRows) {
      if (!blockedOnCurrency(row.entry.verdict)) continue
      const lineCurrency = row.entry.line.currency ?? proposal?.currency
      if (lineCurrency) found.add(lineCurrency)
    }

    found.delete(currency ?? '')
    return [...found]
  })()

  const warnedHere = goodsRows.filter(
    (row) => row.entry.verdict.accept && row.entry.warnings.length > 0
  ).length

  /** Where a charge is going: the desk's choice, else the one read off it. */
  const destinationOf = (row: { entry: { line: ProposedServiceLine }; key: string }) =>
    destinations[row.key] ?? defaultDestination(row.entry.line)

  /**
   * What each field will hold once this is applied.
   *
   * Summed with the same function the server uses to write it, so the figure
   * the desk reads here and the figure that lands in the draft cannot drift
   * apart. Only shown on a full offer, which is the only place charges are
   * added up at all.
   */
  const chargeSums = (() => {
    if (deliveryOnly) return []
    const byDestination = new Map<ChargeDestination, string[]>()
    for (const row of applicableServices) {
      const amount = row.entry.line.amount.value
      if (amount === null) continue
      const destination = destinationOf(row)
      byDestination.set(destination, [...(byDestination.get(destination) ?? []), amount])
    }
    return [...byDestination].map(([destination, amounts]) => ({
      destination,
      amount: sumToTwoDecimals(amounts),
    }))
  })()

  /**
   * What went wrong, in the words that lead to the right next step.
   *
   * "Could not be read" used to cover a legible invoice as well as a bad
   * scan, which sends the desk to re-scan a file that was never at fault.
   */
  function failure(key: Extract<ExtractionResult, { ok: false }>['error']): string {
    switch (key) {
      case 'not_a_quotation':
        return t('extractNotAQuotation')
      case 'unreadable':
        return t('extractUnreadable')
      case 'too_large':
        return t('extractTooLarge')
      default:
        return t('extractFailed')
    }
  }

  async function onExtract() {
    setBusy(true)
    setError(null)
    const result = await extractRfqDocument({ reference, attachmentId, kind })
    setBusy(false)
    if (!result.ok) {
      setError(failure(result.error))
      return
    }

    /**
     * A line whose figures do not reconcile starts unticked.
     *
     * It is not refused - the price is readable and in the right currency, and
     * the desk may well be right to apply it. But Toyota Gibraltar's sheet
     * prints a list price above a net total, and whichever of the two is
     * meant, nobody should apply it without having looked. Seeded here rather
     * than in an effect, so the list renders settled on first paint.
     */
    const seedCurrency = offerCurrency ?? result.proposal.currency
    const seedReview = seedCurrency ? reviewProposal(result.proposal, seedCurrency, exchange) : null
    const unchecked = new Set<string>()
    seedReview?.goods.forEach((entry, index) => {
      if (entry.verdict.accept && entry.warnings.length > 0) unchecked.add('g' + index)
    })

    setProposal(result.proposal)
    setSkipped(unchecked)
  }

  async function onApply() {
    if (!proposal) return
    setBusy(true)
    setError(null)

    const result = await applyExtraction({
      reference,
      currency: currency ?? '',
      goods: applicableGoods.map((row) => ({
        itemId: row.match!.itemId!,
        unitPrice: row.entry.line.unitPrice.value!,
        currency: row.entry.line.unitPrice.value
          ? (proposal.currency ?? offerCurrency)
          : offerCurrency,
      })),
      newItems: addableGoods.map((row) => ({
        name: row.entry.line.description,
        quantity: row.entry.line.quantity.value ?? '',
        unit: unitFromDocument(row.entry.line.unit),
        itemCode: row.entry.line.itemCode,
        unitPrice: row.entry.line.unitPrice.value!,
        currency: proposal.currency ?? currency ?? '',
      })),
      services: applicableServices.map((row) => ({
        group: row.entry.line.group,
        name: row.entry.line.name,
        rateBasis: row.entry.line.rateBasis,
        amount: row.entry.line.amount.value!,
        currency: row.entry.line.currency ?? proposal.currency ?? currency ?? '',
        destination: destinationOf(row),
      })),
    })

    setBusy(false)
    if (!result.ok) {
      setError(t('applyFailed'))
      return
    }
    setProposal(null)
    /**
     * A refresh, not a full page reload.
     *
     * This used to throw the whole document away, because the pricing panel
     * seeded its inputs once on mount and refreshed props never reached them -
     * the figures landed in the database and the screen kept showing blanks.
     * The panel now rebuilds itself when the saved record moves, so fetching
     * the new record is enough, and the desk keeps its scroll position and
     * the document list it was working through.
     */
    router.refresh()
  }

  if (!proposal) {
    return (
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onExtract}>
          {busy ? (
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          ) : (
            <Sparkles className="size-4" aria-hidden="true" />
          )}
          {busy ? t('extracting') : t('extract')}
        </Button>
        {error ? (
          <span role="alert" className="text-sm font-medium text-red-700">
            {error}
          </span>
        ) : null}
      </div>
    )
  }

  return (
    <div className="border-border-subtle bg-surface-muted mt-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-bold">{t('reviewTitle')}</h3>
        <span className="text-foreground-muted text-xs">
          {[proposal.supplierName, proposal.documentReference, proposal.currency]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </div>

      {proposal.validity ? (
        <p className="text-foreground-muted mt-1 text-xs">
          {t('documentValidity')}: {proposal.validity}
        </p>
      ) : null}

      {currencyFromDocument ? (
        <p className="text-foreground-muted mt-1 text-xs">
          {t('currencyFromDocument', { currency: currency ?? '' })}
        </p>
      ) : null}

      {/* The two counts that decide whether this can be skimmed or must be read
          against the original. Counted across this box's own rows only: the
          other half of the document is not this box's business. */}
      {/* Counted across this box's own rows only: the other half of the
          document is not this box's business. "New" is called out separately
          because adding lines to the request is a bigger thing than filling a
          price into one that exists. */}
      <p className="mt-2 text-xs font-medium">
        {t('reviewCounts', { ready: total, refused: refusedHere })}
        {addableGoods.length > 0 ? ' · ' + t('reviewNewLines', { count: addableGoods.length }) : ''}
      </p>

      {warnedHere > 0 ? (
        <p className="mt-1 text-xs font-medium text-amber-700">
          {t('reviewWarned', { count: warnedHere })}
        </p>
      ) : null}

      {/* What to do about the refusals, where there is something to do. Placed
          with the counts rather than on each row: the remedy is one action
          for the whole document, and repeating it twelve times would read as
          twelve problems. */}
      {unratedCurrencies.length > 0 && currency ? (
        <p className="mt-1 text-xs font-medium text-amber-700">
          {t('refusedNeedsRate', {
            foreign: unratedCurrencies.join(', '),
            offer: currency,
          })}
        </p>
      ) : null}

      {/* That a rate is in play at all, counted. A converted figure is shown
          on its own row, but the desk should know before scanning them that
          this offer is converting anything. */}
      {convertedCount > 0 && currency ? (
        <p className="text-glex-green-800 mt-1 text-xs font-medium">
          {t('reviewConverted', { count: convertedCount, currency })}
        </p>
      ) : null}

      {otherHalf > 0 ? (
        <p className="text-foreground-muted mt-1 text-xs">
          {shipping
            ? t('reviewAlsoGoods', { count: otherHalf })
            : t('reviewAlsoCharges', { count: otherHalf })}
        </p>
      ) : null}

      {goodsRows.length > 0 ? (
        <ul className="mt-3 space-y-1.5">
          {goodsRows.map(({ entry, match, key }) => {
            // An unmatched line is no longer blocked: it is offered as a new
            // line of the offer, which is the only way a supplier's twenty
            // sizes ever reach a request that asked for one thing.
            const unmatched = entry.verdict.accept && !match?.itemId
            const blocked = !entry.verdict.accept
            const warned = !blocked && entry.warnings.length > 0
            return (
              <li
                key={key}
                className={cn(
                  'flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-xs',
                  blocked
                    ? 'border-border-subtle bg-surface opacity-70'
                    : warned
                      ? 'border-amber-300 bg-amber-50'
                      : 'border-glex-green-200 bg-white'
                )}
              >
                <input
                  type="checkbox"
                  className="size-4 shrink-0"
                  checked={!blocked && !skipped.has(key)}
                  disabled={blocked}
                  onChange={() => toggle(key)}
                  aria-label={entry.line.description}
                />
                <span className="text-foreground-muted w-24 shrink-0 tabular-nums">
                  {entry.line.itemCode ?? '—'}
                </span>
                <span className="min-w-0 flex-1 truncate">{entry.line.description}</span>
                <span className="shrink-0 font-medium tabular-nums">
                  {entry.line.unitPrice.value ?? entry.line.unitPrice.raw}
                  {converted(entry.line.unitPrice.value, proposal.currency)}
                </span>
                <span className="w-full text-[0.6875rem] sm:w-auto sm:shrink-0">
                  {!entry.verdict.accept ? (
                    <span className="font-medium text-red-700">{reason(entry.verdict.reason)}</span>
                  ) : unmatched ? (
                    <span className="text-glex-green-800 font-medium">
                      {t('addAsNewLine', { unit: unitLabel(unitFromDocument(entry.line.unit)) })}
                    </span>
                  ) : warned ? (
                    <span className="font-medium text-amber-700">{t('warnedReconcile')}</span>
                  ) : (
                    <span className="text-foreground-muted">
                      {t(match!.on === 'code' ? 'matchedOnCode' : 'matchedOnName')}
                    </span>
                  )}
                </span>
              </li>
            )
          })}
        </ul>
      ) : null}

      {serviceRows.length > 0 ? (
        <ul className="mt-3 space-y-1.5">
          {serviceRows.map((row) => {
            const { entry, key } = row
            const blocked = !entry.verdict.accept
            return (
              <li
                key={key}
                className={cn(
                  'flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-xs',
                  blocked
                    ? 'border-border-subtle bg-surface opacity-70'
                    : 'border-glex-green-200 bg-white'
                )}
              >
                <input
                  type="checkbox"
                  className="size-4 shrink-0"
                  checked={!blocked && !skipped.has(key)}
                  disabled={blocked}
                  onChange={() => toggle(key)}
                  aria-label={entry.line.name}
                />
                <span className="text-foreground-muted w-32 shrink-0 uppercase">
                  {t(
                    entry.line.group === 'ORIGIN'
                      ? 'groupOrigin'
                      : entry.line.group === 'MAIN_TRANSPORT'
                        ? 'groupMainTransport'
                        : 'groupExtras'
                  )}
                </span>
                <span className="min-w-0 flex-1 truncate">{entry.line.name}</span>
                <span className="shrink-0 font-medium tabular-nums">
                  {entry.line.currency ? entry.line.currency + ' ' : ''}
                  {entry.line.amount.value ?? entry.line.amount.raw}
                  {converted(entry.line.amount.value, entry.line.currency ?? proposal.currency)}
                </span>

                {/* Where this charge is headed. Only a full offer adds charges
                    up, and only the desk can settle what the document leaves
                    unsaid - an insurance line comes back filed under extras,
                    because that is where anything unplaceable goes. */}
                {!deliveryOnly && !blocked ? (
                  <label className="flex shrink-0 items-center gap-1">
                    <span className="sr-only">
                      {t('chargeDestinationFor', { charge: entry.line.name })}
                    </span>
                    <span aria-hidden="true" className="text-foreground-muted">
                      →
                    </span>
                    <select
                      className="border-border-subtle rounded-md border bg-white px-1.5 py-0.5 text-[0.6875rem]"
                      value={destinationOf(row)}
                      onChange={(event) =>
                        setDestinations((current) => ({
                          ...current,
                          [key]: event.target.value as ChargeDestination,
                        }))
                      }
                    >
                      {CHARGE_DESTINATIONS.map((destination) => (
                        <option key={destination} value={destination}>
                          {destinationLabel(destination)}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}

                {!entry.verdict.accept ? (
                  <span className="w-full text-[0.6875rem] font-medium text-red-700 sm:w-auto sm:shrink-0">
                    {reason(entry.verdict.reason)}
                  </span>
                ) : null}
              </li>
            )
          })}
        </ul>
      ) : null}

      {/* What each field will hold once this is applied, worked out with the
          same function the server writes with. A full offer prints one Freight
          figure, so this is the last place the desk sees the charges that make
          it up. */}
      {chargeSums.length > 0 ? (
        <dl className="border-border-subtle mt-3 space-y-1 border-t pt-3 text-xs">
          {chargeSums.map((sum) => (
            <div key={sum.destination} className="flex items-baseline justify-between gap-3">
              <dt className="font-medium">{destinationLabel(sum.destination)}</dt>
              <dd className="font-bold tabular-nums">{(currency ?? '') + ' ' + sum.amount}</dd>
            </div>
          ))}
          <p className="text-foreground-muted pt-1">{t('chargeReplaceWarning')}</p>
        </dl>
      ) : null}

      {error ? (
        <p role="alert" className="mt-3 text-sm font-medium text-red-700">
          {error}
        </p>
      ) : null}

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button type="button" size="sm" disabled={busy || total === 0} onClick={onApply}>
          {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
          {t('applyFigures', { count: total })}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => setProposal(null)}>
          {t('discardReview')}
        </Button>
        <span className="text-foreground-muted text-xs">{t('reviewHint')}</span>
      </div>
    </div>
  )
}
