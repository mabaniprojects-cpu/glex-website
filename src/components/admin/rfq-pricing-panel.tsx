'use client'

import { Calculator, Loader2, Plus, Save, Trash2 } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'
import * as React from 'react'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldInput, FieldLabel, FieldSelect } from '@/components/ui/field'
import { useRouter } from '@/i18n/navigation'
import { localeLabels, locales } from '@/i18n/routing'
import { lookupLastCosts } from '@/lib/actions/item-lookup-actions'
import { convertToOffer } from '@/lib/ai/document-extraction'
import { saveRfqPricing } from '@/lib/actions/pricing-actions'
import { removeRfqLine } from '@/lib/actions/rfq-line-actions'
import type { LastCost } from '@/lib/item-lookup'
import {
  computeDeliveryTotals,
  computeTotals,
  formatAmount,
  formatUnitPrice,
  parseAmount,
  SERVICE_GROUP_ORDER,
  type ServiceGroupName,
} from '@/lib/quotation-pricing'
import { formatDate } from '@/lib/utils'

/**
 * Where a quotation is actually built.
 *
 * The item rows are the client's own request, read-only — this panel prices
 * what was asked for and never changes it. Everything typed here is a draft
 * inside GLEX: nothing reaches the client until an offer is issued, which is
 * a separate control below.
 *
 * Totals are computed in the browser as the figures are typed AND again on the
 * server when they are saved, by the same module. The screen must never be the
 * only place a number was added up.
 */

export const CURRENCIES = ['USD', 'SAR', 'EUR', 'AED'] as const

const INCOTERMS = ['EXW', 'FCA', 'FOB', 'CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP'] as const

export type PricingItem = {
  id: string
  name: string
  /** Plain numbers: a Prisma Decimal cannot cross into a client component. */
  quantity: number
  unit: string
  unitLabel: string
  itemCode: string | null
  specification: string | null
  brand: string | null
  unitPrice: number | null
}

export type PricingDraft = {
  currency: string
  /** The one foreign currency this offer converts from, and the rate. */
  exchangeRateFrom: string | null
  exchangeRate: number | null
  freightAmount: number | null
  insuranceAmount: number | null
  otherCharges: number | null
  otherChargesLabel: string | null
  vatRate: number
  marginRate: number
  incoterm: string | null
  incotermPlace: string | null
  paymentTerms: string | null
  documentLanguage: string
  leadTimeDays: number | null
  quotationScope: string
  routeOrigin: string | null
  routeScope: string | null
  portOfLoading: string | null
  equipment: string | null
  services: {
    group: string
    name: string
    rateBasis: string | null
    /** What the carrier charges US. The margin is added on top of it. */
    amount: number
  }[]
}

/** An amount held as the text that was typed, so a half-typed "1." survives. */
function initialAmount(value: number | null): string {
  return value === null ? '' : String(value)
}

/** Exactly what the form below seeds its fields from. */
type PricingSeed = {
  items: PricingItem[]
  draft: PricingDraft | null
  /** What the client asked for, offered as the default when nothing is set. */
  requestedIncoterm: string | null
}

/**
 * The pricing screen, rebuilt whenever the saved record changes beneath it.
 *
 * Every field in the form below is seeded from the record with `useState`, and
 * a `useState` initialiser runs once. So when something other than typing
 * changes the record - applying the figures read off a supplier's document is
 * the case that caught us - refreshed props reach this component and never
 * reach the inputs. The figures were in the database and the screen showed
 * blanks, and the next Save wrote those blanks back over them.
 *
 * Twenty fields cannot each be kept in step with an effect without eventually
 * missing one. Instead the form is rebuilt: `key` is a fingerprint of the
 * record it was seeded from, so new server data remounts it and every
 * initialiser runs again against the truth.
 *
 * The fingerprint changes only when the SAVED data changes, which is what
 * makes this safe to type into - attaching a document refreshes the route but
 * moves nothing the form reads, so the fingerprint holds and half-typed prices
 * survive. When the record really has moved, rebuilding is the point.
 *
 * The cost lookup stays out here on purpose. It is this component's own
 * state, not the record's, and re-querying it on every save would be a round
 * trip spent to arrive back where it started.
 */
export function RfqPricingPanel({
  reference,
  rfqId,
  items,
  draft,
  requestedIncoterm,
}: PricingSeed & {
  reference: string
  /** Used only to keep this file out of its own cost history. */
  rfqId: string
}) {
  /**
   * The last cost the desk set against each line on this screen, keyed by the
   * line's own id.
   *
   * Looked up rather than carried in with the page: it is a convenience, and a
   * slow or failed lookup must leave the panel fully usable. Nothing is filled
   * in automatically either - a cost is offered, with its date beside it, and
   * the desk decides whether a figure from that long ago still holds.
   */
  const [lastCosts, setLastCosts] = React.useState<Record<string, LastCost>>({})

  // A stable dependency: the prop array is a new object on every render of the
  // parent, and depending on it directly would re-query on each one.
  const linesKey = JSON.stringify(
    items.map((item) => [item.id, item.itemCode?.trim() ?? '', item.name])
  )

  React.useEffect(() => {
    const lines = (JSON.parse(linesKey) as [string, string, string][]).map(([key, code, name]) => ({
      key,
      code: code || null,
      name,
    }))
    if (lines.length === 0) return

    let cancelled = false
    void lookupLastCosts({ lines, excludeRfqId: rfqId }).then((result) => {
      if (cancelled || !result.ok) return
      setLastCosts(Object.fromEntries(result.costs.map((cost) => [cost.key, cost])))
    })
    return () => {
      cancelled = true
    }
  }, [linesKey, rfqId])

  return (
    <PricingForm
      key={seedFingerprint({ items, draft, requestedIncoterm })}
      reference={reference}
      items={items}
      draft={draft}
      requestedIncoterm={requestedIncoterm}
      lastCosts={lastCosts}
    />
  )
}

/**
 * A string that changes when, and only when, the saved record changes.
 *
 * Taken from the seed values themselves rather than from a timestamp, because
 * not every write that matters here touches one: applying an extraction sets
 * item prices and adds service lines without the draft row's own `updatedAt`
 * moving. Reading the values is the one version that cannot drift from them.
 */
function seedFingerprint(seed: PricingSeed): string {
  return JSON.stringify([seed.items, seed.draft, seed.requestedIncoterm])
}

function PricingForm({
  reference,
  items,
  draft,
  requestedIncoterm,
  lastCosts,
}: PricingSeed & {
  reference: string
  lastCosts: Record<string, LastCost>
}) {
  const t = useTranslations('pricing')
  const admin = useTranslations('admin')
  const common = useTranslations('common')
  const rfqT = useTranslations('rfq')
  const incotermT = useTranslations('incoterms')
  const locale = useLocale()

  const router = useRouter()
  const [pending, startTransition] = React.useTransition()
  const [message, setMessage] = React.useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  /** The line currently being removed, so only its own control spins. */
  const [removing, setRemoving] = React.useState<string | null>(null)
  /** The line whose remove control has been clicked once and is awaiting the second. */
  const [armed, setArmed] = React.useState<string | null>(null)

  const [prices, setPrices] = React.useState<Record<string, string>>(() =>
    Object.fromEntries(items.map((item) => [item.id, initialAmount(item.unitPrice)]))
  )

  const [currency, setCurrency] = React.useState(draft?.currency ?? 'USD')
  const [exchangeRateFrom, setExchangeRateFrom] = React.useState(draft?.exchangeRateFrom ?? '')
  const [exchangeRate, setExchangeRate] = React.useState(
    draft?.exchangeRate === null || draft?.exchangeRate === undefined
      ? ''
      : String(draft.exchangeRate)
  )

  /**
   * A worked example under the rate box.
   *
   * The direction of a rate is the thing people get wrong, and the error is
   * silent: 3.75 typed the wrong way round turns a 25,025 dollar freight
   * bill into 6,673 riyals instead of 93,844, and nothing on the screen looks
   * odd. One unit converted in front of them makes the direction obvious
   * before anything is applied.
   */
  const exchangeRateExample = React.useMemo(() => {
    if (!exchangeRateFrom) return null
    const converted = convertToOffer('1', exchangeRateFrom, currency, {
      from: exchangeRateFrom,
      rate: exchangeRate,
    })
    return converted === null ? null : `1 ${exchangeRateFrom} = ${converted} ${currency}`
  }, [exchangeRateFrom, exchangeRate, currency])
  const [documentLanguage, setDocumentLanguage] = React.useState(draft?.documentLanguage ?? 'en')
  const [freight, setFreight] = React.useState(initialAmount(draft?.freightAmount ?? null))
  const [insurance, setInsurance] = React.useState(initialAmount(draft?.insuranceAmount ?? null))
  const [other, setOther] = React.useState(initialAmount(draft?.otherCharges ?? null))
  const [otherLabel, setOtherLabel] = React.useState(draft?.otherChargesLabel ?? '')
  const [vatRate, setVatRate] = React.useState(String(draft?.vatRate ?? 0))
  // 5 for a new draft, matching the column default, so the screen and the
  // database agree before anything is saved.
  const [marginRate, setMarginRate] = React.useState(String(draft?.marginRate ?? 5))
  const [incoterm, setIncoterm] = React.useState(draft?.incoterm ?? requestedIncoterm ?? '')
  const [incotermPlace, setIncotermPlace] = React.useState(draft?.incotermPlace ?? '')
  const [paymentTerms, setPaymentTerms] = React.useState(draft?.paymentTerms ?? '')
  const [scope, setScope] = React.useState(draft?.quotationScope ?? 'FULL')
  const deliveryOnly = scope === 'DELIVERY_ONLY'
  const [routeOrigin, setRouteOrigin] = React.useState(draft?.routeOrigin ?? '')
  const [routeScope, setRouteScope] = React.useState(draft?.routeScope ?? '')
  const [portOfLoading, setPortOfLoading] = React.useState(draft?.portOfLoading ?? '')
  const [equipment, setEquipment] = React.useState(draft?.equipment ?? '')
  // Amounts are held as typed text, like the item prices above, so a
  // half-typed "1.2" does not get parsed to something the desk did not mean.
  const [services, setServices] = React.useState(() =>
    (draft?.services ?? []).map((service) => ({
      group: service.group as ServiceGroupName,
      name: service.name,
      rateBasis: service.rateBasis ?? '',
      amount: initialAmount(service.amount),
    }))
  )

  function updateService(index: number, patch: Partial<(typeof services)[number]>) {
    setServices((current) =>
      current.map((service, i) => (i === index ? { ...service, ...patch } : service))
    )
  }

  const [leadTimeDays, setLeadTimeDays] = React.useState(
    draft?.leadTimeDays === null || draft?.leadTimeDays === undefined
      ? ''
      : String(draft.leadTimeDays)
  )

  const totals = computeTotals(
    items.map((item) => ({
      quantity: item.quantity,
      unitPrice: parseAmount(prices[item.id] ?? ''),
    })),
    {
      freightAmount: parseAmount(freight),
      insuranceAmount: parseAmount(insurance),
      otherCharges: parseAmount(other),
      vatRate: parseAmount(vatRate) ?? 0,
      marginRate: parseAmount(marginRate) ?? 0,
    }
  )

  const deliveryTotals = computeDeliveryTotals(
    services.map((service) => ({ amount: parseAmount(service.amount) ?? 0 })),
    { vatRate: parseAmount(vatRate) ?? 0, marginRate: parseAmount(marginRate) ?? 0 }
  )
  const shownVat = deliveryOnly ? deliveryTotals.vatAmount : totals.vatAmount
  const shownTotal = deliveryOnly ? deliveryTotals.total : totals.total

  /** Group labels, as literals so the unused-message-key test can see them. */
  function groupLabel(group: ServiceGroupName): string {
    switch (group) {
      case 'ORIGIN':
        return t('groupOrigin')
      case 'MAIN_TRANSPORT':
        return t('groupMainTransport')
      case 'EXTRAS':
        return t('groupExtras')
    }
  }

  /**
   * Removing a line, in two clicks rather than a browser dialog.
   *
   * This is the only control on the screen that destroys something - the line
   * and the figures typed against it - so it should not fire on a stray
   * click. The first click arms the row and the second one removes it, which
   * keeps the warning where the thing being removed is. Nothing else in this
   * codebase uses `window.confirm`, and a native dialog would be the only one
   * in the product.
   */
  function onRemoveLine(itemId: string) {
    if (armed !== itemId) {
      setArmed(itemId)
      return
    }
    setArmed(null)
    setMessage(null)
    setRemoving(itemId)
    startTransition(async () => {
      const result = await removeRfqLine({ reference, itemId })
      setRemoving(null)
      if (!result.ok) {
        setMessage({ kind: 'error', text: common('errorBody') })
        return
      }
      router.refresh()
    })
  }

  function save() {
    setMessage(null)
    startTransition(async () => {
      const result = await saveRfqPricing({
        reference,
        currency,
        exchangeRateFrom,
        exchangeRate,
        documentLanguage,
        lines: items.map((item) => ({
          itemId: item.id,
          unitPrice: prices[item.id]?.trim() === '' ? '' : (parseAmount(prices[item.id]) ?? ''),
        })),
        freightAmount: parseAmount(freight) ?? '',
        insuranceAmount: parseAmount(insurance) ?? '',
        otherCharges: parseAmount(other) ?? '',
        otherChargesLabel: otherLabel,
        vatRate: parseAmount(vatRate) ?? 0,
        marginRate: parseAmount(marginRate) ?? 0,
        incoterm,
        incotermPlace,
        paymentTerms,
        leadTimeDays: leadTimeDays.trim() === '' ? '' : Number(leadTimeDays),
        quotationScope: scope,
        routeOrigin,
        routeScope,
        portOfLoading,
        equipment,
        // Charges with no name are rows the desk started and abandoned.
        services: services
          .filter((service) => service.name.trim() !== '')
          .map((service) => ({
            group: service.group,
            name: service.name,
            rateBasis: service.rateBasis,
            amount: parseAmount(service.amount) ?? 0,
          })),
      })

      if (result.ok) {
        setMessage({ kind: 'ok', text: t('saved') })
        router.refresh()
        return
      }
      setMessage({
        kind: 'error',
        text:
          result.error === 'closed'
            ? rfqT('errorClosed')
            : result.error === 'validation'
              ? admin('checkFields')
              : common('errorBody'),
      })
    })
  }

  if (items.length === 0) {
    return (
      <section className="border-border-subtle rounded-xl border p-6">
        <h2 className="text-lg font-semibold">{t('title')}</h2>
        <p className="text-foreground-muted mt-2 text-sm">{t('noItems')}</p>
      </section>
    )
  }

  return (
    <section className="border-border-subtle rounded-xl border p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{t('title')}</h2>
          <p className="text-foreground-muted mt-1 text-sm">
            {deliveryOnly ? t('descriptionDelivery') : t('description')}
          </p>
        </div>
        <span className="text-foreground-muted shrink-0 text-xs font-medium">
          {deliveryOnly
            ? t('chargeCount', { count: services.length })
            : t('pricedCount', { priced: totals.pricedLines, total: totals.totalLines })}
        </span>
      </div>

      {/* The table scrolls rather than squeezing the price column to nothing. */}
      <Field className="mt-5 max-w-xs">
        <FieldLabel>{t('scopeLabel')}</FieldLabel>
        <FieldSelect value={scope} onChange={(event) => setScope(event.target.value)}>
          <option value="FULL">{t('scopeFull')}</option>
          <option value="DELIVERY_ONLY">{t('scopeDeliveryOnly')}</option>
        </FieldSelect>
      </Field>

      {!deliveryOnly ? (
        <div className="mt-5 overflow-x-auto">
          <table className="w-full min-w-[46rem] text-sm">
            <caption className="sr-only">{t('title')}</caption>
            <thead>
              <tr className="text-foreground-muted border-border-subtle border-b text-start text-xs uppercase">
                <th scope="col" className="py-2 pe-3 text-start font-semibold">
                  {t('itemCode')}
                </th>
                <th scope="col" className="py-2 pe-3 text-start font-semibold">
                  {rfqT('itemName')}
                </th>
                <th scope="col" className="py-2 pe-3 text-end font-semibold">
                  {rfqT('quantity')}
                </th>
                <th scope="col" className="py-2 pe-3 text-start font-semibold">
                  {rfqT('unit')}
                </th>
                <th scope="col" className="py-2 pe-3 text-end font-semibold">
                  {t('costPrice')}
                </th>
                <th scope="col" className="py-2 pe-3 text-end font-semibold">
                  {t('sellingPrice')}
                </th>
                <th scope="col" className="py-2 text-end font-semibold">
                  {t('lineTotal')}
                </th>
                <th scope="col" className="w-8 py-2">
                  <span className="sr-only">{t('removeLineColumn')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((item, index) => {
                const lineTotal = totals.lineTotals[index]
                const selling = totals.sellingPrices[index]
                const lastCost = lastCosts[item.id]
                const reusable = lastCost?.currency === currency
                return (
                  <tr key={item.id} className="border-border-subtle border-b align-middle">
                    <td className="text-foreground-muted py-3 pe-3 text-xs tabular-nums">
                      {item.itemCode ?? '—'}
                    </td>
                    <td className="py-3 pe-3">
                      <span className="font-medium">{item.name}</span>
                      {item.specification || item.brand ? (
                        <span className="text-foreground-muted block text-xs">
                          {[item.brand, item.specification].filter(Boolean).join(' · ')}
                        </span>
                      ) : null}
                    </td>
                    <td className="py-3 pe-3 text-end tabular-nums">{item.quantity}</td>
                    <td className="py-3 pe-3">{item.unitLabel}</td>
                    <td className="py-3 pe-3 text-end">
                      <input
                        type="text"
                        inputMode="decimal"
                        aria-label={t('unitPriceFor', { item: item.name })}
                        value={prices[item.id] ?? ''}
                        onChange={(event) =>
                          setPrices((current) => ({ ...current, [item.id]: event.target.value }))
                        }
                        className="border-glex-green-700 focus-visible:ring-glex-green-700 bg-surface w-32 rounded-lg border px-2 py-1 text-end tabular-nums focus-visible:ring-2 focus-visible:outline-none"
                      />
                      {lastCost ? (
                        <span className="text-foreground-muted mt-1 flex flex-wrap items-baseline justify-end gap-x-2 text-xs">
                          <span className="tabular-nums">
                            {t('lastCost')} {lastCost.currency}{' '}
                            {formatUnitPrice(Number(lastCost.amount), locale)} ·{' '}
                            {formatDate(lastCost.at, locale, { dateStyle: 'medium' })}
                          </span>
                          {reusable ? (
                            <button
                              type="button"
                              onClick={() =>
                                setPrices((current) => ({ ...current, [item.id]: lastCost.amount }))
                              }
                              aria-label={t('useLastCostFor', { item: item.name })}
                              className="text-glex-green-700 hover:text-glex-green-900 shrink-0 font-medium underline underline-offset-2"
                            >
                              {t('useLastCost')}
                            </button>
                          ) : (
                            /* Dropping a figure from another currency into this
                               offer is the one mistake this feature must not
                               make easy, so the button is withheld and the
                               mismatch is named instead. */
                            <span>{t('lastCostCurrencyMismatch', { currency })}</span>
                          )}
                        </span>
                      ) : null}
                    </td>
                    {/* What the client will actually be charged. Shown beside
                      the cost so the desk can see the margin working rather
                      than trust it, and because this is the only figure that
                      reaches the document. */}
                    <td className="py-3 pe-3 text-end tabular-nums">
                      {selling === null ? (
                        <span className="text-foreground-muted">—</span>
                      ) : (
                        <span className="font-medium">{formatUnitPrice(selling)}</span>
                      )}
                    </td>
                    <td className="py-3 text-end font-medium tabular-nums">
                      {lineTotal === null ? (
                        <span className="text-foreground-muted">—</span>
                      ) : (
                        formatAmount(lineTotal)
                      )}
                    </td>
                    {/* An offer can only be issued when every line carries a
                        price, so a line that should not be on it has to be
                        removable - otherwise the way past the check is to
                        invent a figure for it. */}
                    <td className="py-3 ps-1 text-end">
                      <Button
                        type="button"
                        variant="ghost"
                        size={armed === item.id ? 'sm' : 'icon'}
                        disabled={removing === item.id}
                        onClick={() => onRemoveLine(item.id)}
                        onBlur={() => setArmed((current) => (current === item.id ? null : current))}
                        aria-label={
                          armed === item.id
                            ? t('removeLineConfirm', { item: item.name })
                            : t('removeLine', { item: item.name })
                        }
                      >
                        {removing === item.id ? (
                          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                        ) : armed === item.id ? (
                          <span className="text-xs font-semibold text-red-700">
                            {t('removeLineColumn')}
                          </span>
                        ) : (
                          <Trash2 className="size-4 text-red-600" aria-hidden="true" />
                        )}
                      </Button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="mt-5 space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field>
              <FieldLabel>{t('routeOrigin')}</FieldLabel>
              <FieldInput
                value={routeOrigin}
                onChange={(event) => setRouteOrigin(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel>{t('routeScope')}</FieldLabel>
              <FieldInput
                value={routeScope}
                onChange={(event) => setRouteScope(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel>{t('portOfLoading')}</FieldLabel>
              <FieldInput
                value={portOfLoading}
                onChange={(event) => setPortOfLoading(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel>{t('equipment')}</FieldLabel>
              <FieldInput
                value={equipment}
                onChange={(event) => setEquipment(event.target.value)}
              />
            </Field>
          </div>

          <ul className="space-y-3">
            {services.map((service, index) => (
              <li
                key={index}
                className="border-border-subtle grid items-end gap-3 border-b pb-3 sm:grid-cols-12"
              >
                <Field className="sm:col-span-3">
                  <FieldLabel>{t('chargeGroup')}</FieldLabel>
                  <FieldSelect
                    value={service.group}
                    onChange={(event) =>
                      updateService(index, { group: event.target.value as ServiceGroupName })
                    }
                  >
                    {SERVICE_GROUP_ORDER.map((group) => (
                      <option key={group} value={group}>
                        {groupLabel(group)}
                      </option>
                    ))}
                  </FieldSelect>
                </Field>
                <Field className="sm:col-span-4">
                  <FieldLabel>{t('serviceName')}</FieldLabel>
                  <FieldInput
                    value={service.name}
                    onChange={(event) => updateService(index, { name: event.target.value })}
                  />
                </Field>
                <Field className="sm:col-span-2">
                  <FieldLabel>{t('rateBasis')}</FieldLabel>
                  <FieldInput
                    value={service.rateBasis}
                    onChange={(event) => updateService(index, { rateBasis: event.target.value })}
                  />
                </Field>
                <Field className="sm:col-span-2">
                  <FieldLabel>{t('costPrice')}</FieldLabel>
                  <FieldInput
                    inputMode="decimal"
                    dir="ltr"
                    className="text-end"
                    value={service.amount}
                    onChange={(event) => updateService(index, { amount: event.target.value })}
                  />
                </Field>
                <div className="sm:col-span-1">
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label={t('removeCharge')}
                    onClick={() => setServices((current) => current.filter((_, i) => i !== index))}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                </div>
              </li>
            ))}
          </ul>

          <Button
            type="button"
            variant="outline"
            onClick={() =>
              setServices((current) => [
                ...current,
                { group: 'MAIN_TRANSPORT', name: '', rateBasis: '', amount: '' },
              ])
            }
          >
            <Plus className="size-4" aria-hidden />
            {t('addCharge')}
          </Button>
        </div>
      )}

      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field>
          <FieldLabel>{t('currency')}</FieldLabel>
          <FieldSelect value={currency} onChange={(event) => setCurrency(event.target.value)}>
            {CURRENCIES.map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </FieldSelect>
        </Field>

        {/* The rate this offer converts a foreign cost at.
            Materials arrive in riyals and the freight that moves them in
            dollars, so one side of nearly every offer is in the wrong money.
            The rate is typed here rather than fetched: GLEX converts at
            whatever its bank gives it, and a rate the system invented would
            understate every cost it touched. */}
        <Field>
          <FieldLabel>{t('exchangeRateFrom')}</FieldLabel>
          <FieldSelect
            value={exchangeRateFrom}
            onChange={(event) => setExchangeRateFrom(event.target.value)}
          >
            <option value="">{t('exchangeRateNone')}</option>
            {CURRENCIES.filter((code) => code !== currency).map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </FieldSelect>
        </Field>

        {exchangeRateFrom ? (
          <Field>
            <FieldLabel>
              {t('exchangeRate', { offer: currency, foreign: exchangeRateFrom })}
            </FieldLabel>
            <FieldInput
              value={exchangeRate}
              onChange={(event) => setExchangeRate(event.target.value)}
              inputMode="decimal"
              dir="ltr"
            />
            <FieldDescription>
              {exchangeRateExample ??
                t('exchangeRateHint', { offer: currency, foreign: exchangeRateFrom })}
            </FieldDescription>
          </Field>
        ) : null}

        <Field>
          <FieldLabel>{t('documentLanguage')}</FieldLabel>
          <FieldSelect
            value={documentLanguage}
            onChange={(event) => setDocumentLanguage(event.target.value)}
          >
            {locales.map((code) => (
              <option key={code} value={code}>
                {localeLabels[code]}
              </option>
            ))}
          </FieldSelect>
          <FieldDescription>{t('documentLanguageHint')}</FieldDescription>
        </Field>

        <Field>
          <FieldLabel>{t('freight')}</FieldLabel>
          <FieldInput
            inputMode="decimal"
            value={freight}
            onChange={(event) => setFreight(event.target.value)}
          />
        </Field>

        <Field>
          <FieldLabel>{t('insurance')}</FieldLabel>
          <FieldInput
            inputMode="decimal"
            value={insurance}
            onChange={(event) => setInsurance(event.target.value)}
          />
        </Field>

        <Field>
          <FieldLabel>{t('otherCharges')}</FieldLabel>
          <FieldInput
            inputMode="decimal"
            value={other}
            onChange={(event) => setOther(event.target.value)}
          />
        </Field>

        <Field className="sm:col-span-2 lg:col-span-1">
          <FieldLabel>{t('otherChargesLabel')}</FieldLabel>
          <FieldInput
            value={otherLabel}
            maxLength={80}
            onChange={(event) => setOtherLabel(event.target.value)}
          />
        </Field>

        <Field>
          <FieldLabel>{t('marginRate')}</FieldLabel>
          <FieldInput
            inputMode="decimal"
            value={marginRate}
            onChange={(event) => setMarginRate(event.target.value)}
          />
          <FieldDescription>{t('marginRateHint')}</FieldDescription>
        </Field>

        <Field>
          <FieldLabel>{t('vatRate')}</FieldLabel>
          <FieldInput
            inputMode="decimal"
            value={vatRate}
            onChange={(event) => setVatRate(event.target.value)}
          />
          <FieldDescription>
            {(parseAmount(vatRate) ?? 0) === 0 ? t('vatZeroRated') : t('vatDomestic')}
          </FieldDescription>
        </Field>

        <Field>
          <FieldLabel>{rfqT('incoterm')}</FieldLabel>
          <FieldSelect value={incoterm} onChange={(event) => setIncoterm(event.target.value)}>
            <option value="">{t('incotermUnset')}</option>
            {INCOTERMS.map((code) => (
              <option key={code} value={code}>
                {code} — {incotermT(code)}
              </option>
            ))}
          </FieldSelect>
        </Field>

        <Field>
          <FieldLabel>{t('incotermPlace')}</FieldLabel>
          <FieldInput
            value={incotermPlace}
            maxLength={120}
            onChange={(event) => setIncotermPlace(event.target.value)}
          />
        </Field>

        <Field>
          <FieldLabel>{t('leadTimeDays')}</FieldLabel>
          <FieldInput
            inputMode="numeric"
            value={leadTimeDays}
            onChange={(event) => setLeadTimeDays(event.target.value)}
          />
        </Field>

        <Field className="sm:col-span-2 lg:col-span-3">
          <FieldLabel>{t('paymentTerms')}</FieldLabel>
          <FieldInput
            value={paymentTerms}
            maxLength={300}
            onChange={(event) => setPaymentTerms(event.target.value)}
          />
        </Field>
      </div>

      {/* --- Totals ------------------------------------------------------- */}
      <dl className="border-border-subtle ms-auto mt-6 max-w-sm space-y-1.5 text-sm">
        {/* Cost and margin are shown here and NOWHERE else: this panel is
            internal, and the document built from it carries neither. */}
        {deliveryOnly ? (
          <>
            {deliveryTotals.marginRate > 0 ? (
              <>
                <TotalRow label={t('servicesAtCost')} value={deliveryTotals.baseSubtotal} />
                <TotalRow
                  label={t('marginLine', { rate: deliveryTotals.marginRate })}
                  value={deliveryTotals.marginAmount}
                />
              </>
            ) : null}
            <TotalRow label={t('servicesSubtotal')} value={deliveryTotals.servicesSubtotal} />
          </>
        ) : (
          <>
            {totals.marginRate > 0 ? (
              <>
                <TotalRow label={t('costSubtotal')} value={totals.baseSubtotal} />
                <TotalRow
                  label={t('marginLine', { rate: totals.marginRate })}
                  value={totals.marginAmount}
                />
              </>
            ) : null}
            <TotalRow label={t('goodsSubtotal')} value={totals.goodsSubtotal} />
            {totals.freightAmount > 0 ? (
              <TotalRow label={t('freight')} value={totals.freightAmount} />
            ) : null}
            {totals.insuranceAmount > 0 ? (
              <TotalRow label={t('insurance')} value={totals.insuranceAmount} />
            ) : null}
            {totals.otherCharges > 0 ? (
              <TotalRow label={otherLabel || t('otherCharges')} value={totals.otherCharges} />
            ) : null}
          </>
        )}
        <TotalRow
          label={
            (parseAmount(vatRate) ?? 0) === 0
              ? t('vatZeroRatedLine')
              : t('vatLine', { rate: parseAmount(vatRate) ?? 0 })
          }
          value={shownVat}
        />
        <div className="border-foreground flex items-baseline justify-between gap-4 border-t-2 pt-2">
          <dt className="font-bold">{t('total', { currency })}</dt>
          <dd className="text-base font-bold tabular-nums">{formatAmount(shownTotal)}</dd>
        </div>
      </dl>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <Button type="button" variant="primary" onClick={save} disabled={pending}>
          <Save className="size-4" aria-hidden="true" />
          {pending ? common('loading') : t('save')}
        </Button>

        <p className="text-foreground-muted flex items-center gap-1.5 text-xs">
          <Calculator className="size-3.5 shrink-0" aria-hidden="true" />
          {deliveryOnly
            ? services.length > 0
              ? t('readyToIssueDelivery')
              : t('addChargeHint')
            : totals.isComplete
              ? t('readyToIssue')
              : t('incompleteHint')}
        </p>
      </div>

      {message ? (
        <p
          role={message.kind === 'error' ? 'alert' : 'status'}
          className={
            message.kind === 'error'
              ? 'mt-3 rounded-lg bg-red-50 p-3 text-sm font-medium text-red-800'
              : 'bg-glex-green-50 text-glex-green-800 mt-3 rounded-lg p-3 text-sm font-medium'
          }
        >
          {message.text}
        </p>
      ) : null}
    </section>
  )
}

function TotalRow({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-foreground-muted">{label}</dt>
      <dd className="tabular-nums">{formatAmount(value)}</dd>
    </div>
  )
}
