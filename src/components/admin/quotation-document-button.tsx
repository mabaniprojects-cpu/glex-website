'use client'

import { RefreshCw } from 'lucide-react'
import { useTranslations } from 'next-intl'
import * as React from 'react'
import { Button } from '@/components/ui/button'
import { useRouter } from '@/i18n/navigation'
import { regenerateQuotationDocument } from '@/lib/actions/quotation-actions'

/**
 * Builds the PDF for a quotation that has none.
 *
 * Two cases reach this: rendering or storage failed when the offer was issued,
 * and an older offer that predates generated documents but has figures on it.
 * It re-prints the same offer — it never re-prices anything — so it is safe to
 * press twice.
 */
export function QuotationDocumentButton({ reference }: { reference: string }) {
  const t = useTranslations('pricing')
  const common = useTranslations('common')

  const router = useRouter()
  const [pending, startTransition] = React.useTransition()
  const [message, setMessage] = React.useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  return (
    <div className="mt-2">
      <Button
        type="button"
        variant="outline"
        className="text-xs"
        disabled={pending}
        onClick={() => {
          setMessage(null)
          startTransition(async () => {
            const result = await regenerateQuotationDocument({ reference })
            if (result.ok) {
              setMessage({ kind: 'ok', text: t('regenerated') })
              router.refresh()
              return
            }
            setMessage({ kind: 'error', text: common('errorBody') })
          })
        }}
      >
        <RefreshCw className="size-3.5" aria-hidden="true" />
        {pending ? common('loading') : t('regenerate')}
      </Button>

      {message ? (
        <p
          role={message.kind === 'error' ? 'alert' : 'status'}
          className={
            message.kind === 'error'
              ? 'mt-2 text-xs font-medium text-red-800'
              : 'text-glex-green-800 mt-2 text-xs font-medium'
          }
        >
          {message.text}
        </p>
      ) : null}
    </div>
  )
}
