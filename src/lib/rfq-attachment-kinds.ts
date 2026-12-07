/**
 * What a document attached to a request is for.
 *
 * The desk gets two boxes rather than one: the materials quotation a supplier
 * sent, and the rate sheet a forwarder sent. Splitting them at the point of
 * upload is worth doing because that is the one moment somebody knows the
 * answer for certain - afterwards the figures have to be guessed into place,
 * and a forwarder's charge guessed onto a goods line is money in the wrong
 * column with nothing on screen to show it.
 *
 * Stored in `RFQAttachment.label`, which already existed and was being used
 * for nothing. A dedicated column would read better and would cost a migration
 * against production before any of this could ship; the names here are fixed,
 * and the column is treated as the code it holds rather than as a caption. If
 * a human-written caption is ever wanted as well, that is the migration to
 * make, and this moves to the new column with it.
 *
 * Pure and client-safe: no database, so both the screen and the server can
 * read the same rules.
 */

export const ATTACHMENT_KINDS = ['MATERIALS', 'SHIPPING'] as const
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number]

/**
 * How an attachment with no kind on it is read.
 *
 * Everything attached before the second box existed was a supplier's own
 * quotation, so those stay where the desk left them rather than appearing in
 * a box nobody put them in.
 */
export const DEFAULT_ATTACHMENT_KIND: AttachmentKind = 'MATERIALS'

export function attachmentKind(label: string | null | undefined): AttachmentKind {
  return label === 'SHIPPING' ? 'SHIPPING' : DEFAULT_ATTACHMENT_KIND
}

/**
 * Whether a box can do anything on this offer.
 *
 * A full offer prices goods and their delivery, so both boxes apply. A
 * delivery-only offer has no goods table at all - prices applied to its lines
 * would land in the record and show nowhere, which is the exact failure this
 * split exists to stop. So the materials box is inert there, and says so
 * rather than accepting work it cannot show.
 */
export function kindApplies(kind: AttachmentKind, deliveryOnly: boolean): boolean {
  return kind === 'SHIPPING' || !deliveryOnly
}
