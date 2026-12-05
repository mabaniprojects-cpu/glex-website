import { describe, expect, it } from 'vitest'

import { LAYOUT } from '@/lib/quotation-pdf'
import { quotationItemCode } from '@/lib/utils'

describe('quotation table columns', () => {
  // The table is laid out by walking x from the left margin, adding each
  // column's width as it goes. Nothing clamps it: if the widths sum to more
  // than the content width the last column runs off the page, and if they
  // sum to less the table stops short of the right rule. Neither fails a
  // build, and neither is obvious until a client has the document.
  it('fill the content width exactly', () => {
    const total = Object.values(LAYOUT.COL).reduce((sum, width) => sum + width, 0)
    expect(total).toBeCloseTo(LAYOUT.CONTENT_WIDTH, 2)
  })

  it('leave the code column wide enough for a catalogue code', () => {
    // CEM425000-OPC, the widest 13-character shape the generator produces,
    // measures 64.5pt at 8pt Helvetica. The cell loses 6pt to padding.
    expect(LAYOUT.COL.code - 6).toBeGreaterThanOrEqual(64.5)
  })
})

describe('quotationItemCode', () => {
  it('prefers a code typed on the line', () => {
    expect(quotationItemCode({ itemCode: 'FC0076', product: { glexCode: 'CAB040350-CUX' } })).toBe(
      'FC0076'
    )
  })

  it('falls back to the catalogue code', () => {
    expect(quotationItemCode({ itemCode: null, product: { glexCode: 'CAB040350-CUX' } })).toBe(
      'CAB040350-CUX'
    )
  })

  it('treats an emptied input as no code', () => {
    expect(quotationItemCode({ itemCode: '', product: { glexCode: 'CAB040350-CUX' } })).toBe(
      'CAB040350-CUX'
    )
  })

  it('returns null for a free-text line with no code', () => {
    expect(quotationItemCode({ itemCode: null, product: null })).toBeNull()
  })

  it('returns the fallback when one is given', () => {
    expect(quotationItemCode({ itemCode: null, product: null }, '—')).toBe('—')
  })
})
