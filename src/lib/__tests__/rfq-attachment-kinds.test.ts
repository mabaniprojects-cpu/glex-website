import { describe, expect, it } from 'vitest'

import {
  ATTACHMENT_KINDS,
  DEFAULT_ATTACHMENT_KIND,
  attachmentKind,
  kindApplies,
} from '@/lib/rfq-attachment-kinds'

/**
 * Which box a document belongs in, and whether that box can do anything.
 *
 * Small rules, but they decide where a figure lands. A forwarder's charge
 * applied through the materials box would price a goods line; a unit price
 * applied on a delivery-only offer would sit in the record and show nowhere.
 */

describe('attachmentKind', () => {
  it('reads the two kinds back', () => {
    expect(attachmentKind('MATERIALS')).toBe('MATERIALS')
    expect(attachmentKind('SHIPPING')).toBe('SHIPPING')
  })

  /**
   * Every document attached before the second box existed was a supplier's own
   * quotation. They stay in the materials box rather than appearing somewhere
   * nobody put them.
   */
  it('treats an unlabelled attachment as materials', () => {
    expect(attachmentKind(null)).toBe('MATERIALS')
    expect(attachmentKind(undefined)).toBe('MATERIALS')
    expect(attachmentKind('')).toBe('MATERIALS')
  })

  /**
   * The column it lives in was built for a human caption, and old rows may
   * hold one. Anything that is not exactly SHIPPING stays materials rather
   * than being guessed at.
   */
  it('does not read a caption as a kind', () => {
    expect(attachmentKind('Bahra offer v2')).toBe('MATERIALS')
    expect(attachmentKind('shipping')).toBe('MATERIALS')
    expect(attachmentKind(' SHIPPING ')).toBe('MATERIALS')
  })

  it('has a default that is one of the kinds', () => {
    expect(ATTACHMENT_KINDS).toContain(DEFAULT_ATTACHMENT_KIND)
  })
})

describe('kindApplies', () => {
  it('lets both boxes work on a full offer', () => {
    expect(kindApplies('MATERIALS', false)).toBe(true)
    expect(kindApplies('SHIPPING', false)).toBe(true)
  })

  /**
   * A delivery-only offer prints a rate sheet and has no goods table at all,
   * so a unit price applied to it would land in the record and appear on no
   * screen and no document. The box says so instead of accepting the work.
   */
  it('makes the materials box inert on a delivery-only offer', () => {
    expect(kindApplies('MATERIALS', true)).toBe(false)
    expect(kindApplies('SHIPPING', true)).toBe(true)
  })
})
