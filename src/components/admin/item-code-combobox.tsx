'use client'

import { useTranslations } from 'next-intl'
import * as React from 'react'
import type { UseFormRegisterReturn } from 'react-hook-form'
import { useFieldControlProps } from '@/components/ui/field'
import { lookupItems } from '@/lib/actions/item-lookup-actions'
import { MIN_LOOKUP_QUERY, type ItemSuggestion } from '@/lib/item-lookup'
import { cn } from '@/lib/utils'

/**
 * The ITEM CODE field, with the desk's own history behind it.
 *
 * Typing two characters searches the published catalogue and every line staff
 * have entered before; choosing one fills the code, description and unit.
 * Everything stays editable afterwards — a suggestion is a starting point, not
 * a lock, because the same code is quoted at different specifications.
 *
 * Built as a plain input with a listbox rather than reached for from a library:
 * it has to compose with the `register()` the form already uses, and the
 * popup is eight rows of text.
 *
 * Must be rendered inside a `<Field>`, which supplies the id its label points
 * at and the ids of its hint and error.
 */

/** Long enough that a code is finished being typed, short enough not to be felt. */
const DEBOUNCE_MS = 250

export function ItemCodeCombobox({
  registration,
  onSelect,
  className,
}: {
  registration: UseFormRegisterReturn
  onSelect: (suggestion: ItemSuggestion) => void
  className?: string
}) {
  const t = useTranslations('pricing')
  const controlProps = useFieldControlProps()

  const listId = React.useId()
  const [open, setOpen] = React.useState(false)
  const [suggestions, setSuggestions] = React.useState<ItemSuggestion[]>([])
  const [active, setActive] = React.useState(-1)
  const [loading, setLoading] = React.useState(false)
  const [query, setQuery] = React.useState('')

  const wrapper = React.useRef<HTMLDivElement>(null)
  /**
   * Replies can arrive out of order — a short query is answered faster than
   * the longer one typed after it. Only the newest request may paint.
   */
  const latest = React.useRef(0)

  /**
   * A keystroke, handled here rather than in the effect below.
   *
   * Clearing a too-short query and showing the spinner are both decisions this
   * event already has the answer to, and making them in the effect body would
   * set state during render and cascade.
   */
  function onType(value: string) {
    setQuery(value)
    setOpen(true)
    if (value.trim().length < MIN_LOOKUP_QUERY) {
      setSuggestions([])
      setActive(-1)
      setLoading(false)
    } else {
      setLoading(true)
    }
  }

  React.useEffect(() => {
    const term = query.trim()
    if (term.length < MIN_LOOKUP_QUERY) return

    const sequence = ++latest.current
    const timer = setTimeout(async () => {
      const result = await lookupItems({ query: term })
      if (sequence !== latest.current) return
      setLoading(false)
      setSuggestions(result.ok ? result.suggestions : [])
      setActive(-1)
    }, DEBOUNCE_MS)

    return () => clearTimeout(timer)
  }, [query])

  // A click anywhere else dismisses the popup. Pointer-down rather than click,
  // so the field does not keep a list open over whatever was just pressed.
  React.useEffect(() => {
    if (!open) return
    function onPointerDown(event: PointerEvent) {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  function choose(suggestion: ItemSuggestion) {
    onSelect(suggestion)
    setOpen(false)
    setActive(-1)
    setQuery('')
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      setOpen(false)
      return
    }
    if (!open || suggestions.length === 0) {
      if (event.key === 'ArrowDown' && suggestions.length > 0) {
        setOpen(true)
        setActive(0)
        event.preventDefault()
      }
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActive((current) => (current + 1) % suggestions.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive((current) => (current <= 0 ? suggestions.length - 1 : current - 1))
    } else if (event.key === 'Enter' && active >= 0) {
      // Only swallowed when a row is highlighted, so Enter still submits the
      // form when the desk is simply typing a code the list does not have.
      event.preventDefault()
      choose(suggestions[active])
    }
  }

  const expanded =
    open && (suggestions.length > 0 || loading || query.trim().length >= MIN_LOOKUP_QUERY)

  return (
    <div ref={wrapper} className="relative">
      <input
        {...registration}
        {...controlProps}
        dir="ltr"
        role="combobox"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
        autoComplete="off"
        onChange={(event) => {
          void registration.onChange(event)
          onType(event.target.value)
        }}
        onKeyDown={onKeyDown}
        className={cn(
          'text-glex-green-900 w-full rounded-lg border bg-white px-3 py-2.5 text-sm',
          'border-border-subtle placeholder:text-glex-green-900/40',
          'focus:border-glex-green-600 transition-colors',
          className
        )}
      />

      {expanded ? (
        <ul
          id={listId}
          role="listbox"
          aria-label={t('lookupLabel')}
          className="border-border-subtle absolute z-20 mt-1 max-h-72 w-full min-w-[18rem] overflow-y-auto rounded-lg border bg-white py-1 shadow-lg"
        >
          {loading && suggestions.length === 0 ? (
            <li className="text-foreground-muted px-3 py-2 text-xs">{t('lookupSearching')}</li>
          ) : null}

          {!loading && suggestions.length === 0 ? (
            <li className="text-foreground-muted px-3 py-2 text-xs">{t('lookupEmpty')}</li>
          ) : null}

          {suggestions.map((suggestion, index) => (
            <li
              key={`${suggestion.source}-${suggestion.code ?? suggestion.name}-${index}`}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              // Pressing a row must not blur the input first, or the popup
              // would close before the click lands.
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActive(index)}
              onClick={() => choose(suggestion)}
              className={cn(
                'cursor-pointer px-3 py-2',
                index === active ? 'bg-glex-green-50' : 'bg-white'
              )}
            >
              <span className="flex items-baseline justify-between gap-3">
                <span className="text-glex-green-900 text-sm font-medium">{suggestion.name}</span>
                <span className="text-foreground-muted shrink-0 text-[0.6875rem] uppercase">
                  {suggestion.source === 'catalogue' ? t('lookupCatalogue') : t('lookupHistory')}
                </span>
              </span>
              {suggestion.code ? (
                <span className="text-foreground-muted mt-0.5 block text-xs tabular-nums" dir="ltr">
                  {suggestion.code}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
