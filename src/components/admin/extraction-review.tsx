'use client'

import { Loader2, Sparkles } from 'lucide-react'
import { useTranslations } from 'next-intl'
import * as React from 'react'
import { Button } from '@/components/ui/button'
import {
  matchGoodsToRequest,
  reviewProposal,
  type ExtractionProposal,
  type RefusalReason,
  type RequestLine,
} from '@/lib/ai/document-extraction'
import {
  applyExtraction,
  extractRfqDocument,
  type ExtractionResult,
} from '@/lib/actions/extraction-actions'
import { useRouter } from '@/i18n/navigation'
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
  offerCurrency,
  requestLines,
}: {
  reference: string
  attachmentId: string
  /** Null when the draft has no saved currency; see `currency` below. */
  offerCurrency: string | null
  requestLines: RequestLine[]
}) {
  const t = useTranslations('pricing')
  const router = useRouter()

  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [proposal, setProposal] = React.useState<ExtractionProposal | null>(null)
  const [skipped, setSkipped] = React.useState<Set<string>>(new Set())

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
    () => (proposal && currency ? reviewProposal(proposal, currency) : null),
    [proposal, currency]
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

  const toggle = (key: string) =>
    setSkipped((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  /** Goods that passed the rules, matched to a request line, and not skipped. */
  const applicableGoods = (reviewed?.goods ?? [])
    .map((entry, index) => ({ entry, match: matches[index], key: 'g' + index }))
    .filter((row) => row.entry.verdict.accept && row.match?.itemId && !skipped.has(row.key))

  const applicableServices = (reviewed?.services ?? [])
    .map((entry, index) => ({ entry, key: 's' + index }))
    .filter((row) => row.entry.verdict.accept && !skipped.has(row.key))

  const total = applicableGoods.length + applicableServices.length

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
    const result = await extractRfqDocument({ reference, attachmentId })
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
    const seedReview = seedCurrency ? reviewProposal(result.proposal, seedCurrency) : null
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
      services: applicableServices.map((row) => ({
        group: row.entry.line.group,
        name: row.entry.line.name,
        rateBasis: row.entry.line.rateBasis,
        amount: row.entry.line.amount.value!,
        currency: row.entry.line.currency ?? proposal.currency ?? currency ?? '',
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
          against the original. */}
      <p className="mt-2 text-xs font-medium">
        {t('reviewCounts', { ready: total, refused: reviewed?.refused ?? 0 })}
      </p>

      {reviewed && reviewed.warned > 0 ? (
        <p className="mt-1 text-xs font-medium text-amber-700">
          {t('reviewWarned', { count: reviewed.warned })}
        </p>
      ) : null}

      {reviewed && reviewed.goods.length > 0 ? (
        <ul className="mt-3 space-y-1.5">
          {reviewed.goods.map((entry, index) => {
            const key = 'g' + index
            const match = matches[index]
            const unmatched = entry.verdict.accept && !match?.itemId
            const blocked = !entry.verdict.accept || unmatched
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
                </span>
                <span className="w-full text-[0.6875rem] sm:w-auto sm:shrink-0">
                  {!entry.verdict.accept ? (
                    <span className="font-medium text-red-700">{reason(entry.verdict.reason)}</span>
                  ) : unmatched ? (
                    <span className="font-medium text-amber-700">{t('refusedNoMatch')}</span>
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

      {reviewed && reviewed.services.length > 0 ? (
        <ul className="mt-3 space-y-1.5">
          {reviewed.services.map((entry, index) => {
            const key = 's' + index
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
                </span>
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
