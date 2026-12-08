'use client'

import { Download, FileText, Trash2 } from 'lucide-react'
import { useTranslations } from 'next-intl'
import * as React from 'react'
import { Button } from '@/components/ui/button'
import { FileUpload, type UploadedFile } from '@/components/ui/file-upload'
import { ExtractionReview } from '@/components/admin/extraction-review'
import { useRouter } from '@/i18n/navigation'
import type { ExchangeRate, RequestLine } from '@/lib/ai/document-extraction'
import { attachRfqDocument, removeRfqDocument } from '@/lib/actions/rfq-document-actions'
import { kindApplies, type AttachmentKind } from '@/lib/rfq-attachment-kinds'
import { RFQ_DOCUMENTS_PURPOSE } from '@/lib/storage/purposes'
import { formatDate } from '@/lib/utils'

/**
 * The supplier's own paperwork, beside the figures taken from it.
 *
 * The desk prices an offer by reading a quotation somebody sent them - Bahra's
 * offer, a forwarder's rate sheet - and retyping it. Keeping that document on
 * the same screen means the typed figure can be checked against its source
 * without leaving the page, and means the source survives after the offer is
 * issued, which is what anyone asks for months later.
 *
 * Internal only. These are a supplier's prices; nothing here is attached to
 * the document the client receives.
 */

export type AttachedDocument = {
  id: string
  label: string | null
  createdAt: Date
  file: { id: string; originalName: string; size: number; mimeType: string }
}

/** Bytes as the desk reads them, not as the disk counts them. */
function readableSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function SupplierDocumentsPanel({
  reference,
  kind,
  deliveryOnly,
  documents,
  locale,
  offerCurrency,
  exchange,
  requestLines,
  canExtract,
}: {
  reference: string
  /**
   * Which half of the offer this box feeds.
   *
   * MATERIALS reads a supplier's own quotation and fills the item prices;
   * SHIPPING reads a forwarder's rate sheet and fills the delivery charges.
   * The desk says which at the moment they upload, because that is the one
   * moment anybody knows for certain.
   */
  kind: AttachmentKind
  /** Decides which box can do anything here; see `kindApplies`. */
  deliveryOnly: boolean
  documents: AttachedDocument[]
  locale: string
  /**
   * The currency the draft is priced in, or null when the desk has not saved
   * one yet. Null is not USD: nothing has been decided, so the first document
   * may decide it.
   */
  offerCurrency: string | null
  /** Passed through to the review, which shows the conversion. */
  exchange: ExchangeRate | null
  /** The client's own lines, which extracted prices are matched onto. */
  requestLines: RequestLine[]
  /**
   * Whether reading a document is possible at all.
   *
   * False without an API key, and then the control is not rendered rather than
   * rendered and failing. A button that always errors is worse than no button:
   * it gets reported as a fault and costs confidence in the rest of the screen.
   * Attaching documents stays useful on its own.
   */
  canExtract: boolean
}) {
  const t = useTranslations('pricing')
  const common = useTranslations('common')
  const router = useRouter()

  const [pending, startTransition] = React.useTransition()
  const [error, setError] = React.useState<string | null>(null)

  const shipping = kind === 'SHIPPING'

  /**
   * Whether anything read here could be shown afterwards.
   *
   * A delivery-only offer has no goods table, so a unit price applied to it
   * would sit in the record and appear nowhere. Rather than let the desk do
   * work that silently evaporates, the box stays but says what it is for.
   */
  const applies = kindApplies(kind, deliveryOnly)

  /** Two of these render side by side, so the heading id cannot be a constant. */
  const headingId = `supplier-documents-${kind.toLowerCase()}`

  /**
   * The uploader's list is transient.
   *
   * A file is persisted as an attachment the moment it lands, so nothing is
   * lost if the desk navigates away mid-pricing. The list rendered below is
   * the server's, not this one's.
   */
  async function onUploaded(files: UploadedFile[]) {
    if (files.length === 0) return
    setError(null)

    for (const file of files) {
      const result = await attachRfqDocument({ reference, fileId: file.id, kind })
      if (!result.ok) {
        setError(t('documentsError'))
        return
      }
    }
    startTransition(() => router.refresh())
  }

  function onRemove(attachmentId: string) {
    setError(null)
    startTransition(async () => {
      const result = await removeRfqDocument({ reference, attachmentId })
      if (!result.ok) {
        setError(t('documentsError'))
        return
      }
      router.refresh()
    })
  }

  return (
    <section
      aria-labelledby={headingId}
      className="border-border-subtle bg-surface flex min-w-0 flex-col rounded-2xl border p-6"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={headingId} className="text-lg font-bold">
          {shipping ? t('documentsTitleShipping') : t('documentsTitleMaterials')}
        </h2>
        <span className="text-foreground-muted shrink-0 text-xs font-medium">
          {t('documentsCount', { count: documents.length })}
        </span>
      </div>
      <p className="text-foreground-muted mt-1 text-sm">
        {shipping ? t('documentsHintShipping') : t('documentsHintMaterials')}
      </p>

      {!applies ? (
        <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800">
          {t('documentsNotApplicable')}
        </p>
      ) : null}

      <div className="mt-4">
        <FileUpload
          value={[]}
          onChange={onUploaded}
          purpose={RFQ_DOCUMENTS_PURPOSE}
          accept=".pdf,.xlsx,.xls,.csv"
          maxFiles={10}
        />
      </div>

      {error ? (
        <p role="alert" className="mt-3 text-sm font-medium text-red-700">
          {error}
        </p>
      ) : null}

      {documents.length > 0 ? (
        <ul className="mt-5 space-y-2">
          {documents.map((document) => (
            <li
              key={document.id}
              className="border-border-subtle flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2.5"
            >
              <FileText className="text-glex-green-700 size-4 shrink-0" aria-hidden="true" />

              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">
                  {document.file.originalName}
                </span>
                <span className="text-foreground-muted block text-xs">
                  {readableSize(document.file.size)} ·{' '}
                  {formatDate(document.createdAt, locale, { dateStyle: 'medium' })}
                </span>
              </span>

              <a
                href={`/api/files/${document.file.id}`}
                className="text-glex-green-700 hover:text-glex-green-900 shrink-0 text-sm font-medium"
                aria-label={t('documentsDownload', { file: document.file.originalName })}
              >
                <Download className="size-4" aria-hidden="true" />
              </a>

              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={pending}
                onClick={() => onRemove(document.id)}
                aria-label={t('documentsRemove', { file: document.file.originalName })}
              >
                <Trash2 className="size-4 text-red-600" aria-hidden="true" />
              </Button>

              {canExtract && applies ? (
                <div className="w-full">
                  <ExtractionReview
                    reference={reference}
                    attachmentId={document.id}
                    kind={kind}
                    deliveryOnly={deliveryOnly}
                    offerCurrency={offerCurrency}
                    exchange={exchange}
                    requestLines={requestLines}
                  />
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-foreground-muted mt-5 text-sm">{t('documentsEmpty')}</p>
      )}

      <p className="sr-only" aria-live="polite">
        {pending ? common('loading') : ''}
      </p>
    </section>
  )
}
