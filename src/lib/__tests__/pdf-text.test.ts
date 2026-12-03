import bidiFactory from 'bidi-js'
import { describe, expect, it } from 'vitest'
import {
  baseDirectionOf,
  drawnText,
  isLatinOnly,
  printable,
  scriptOf,
  visualRuns,
} from '@/lib/pdf-text'

const bidi = bidiFactory()

/**
 * The order the characters must end up in, from the reference implementation.
 *
 * `visualRuns` does the same job a different way — it keeps each run in
 * logical order so the shaper can join Arabic letters correctly, and leaves
 * the reversing to whoever draws the run. Flattening the runs back out has to
 * land on the same answer as the library's own reordering, or the page is
 * wrong. Checking against a reference beats checking against a screenshot:
 * the first time round the brackets in "(0%)" came out backwards and reading
 * it off a rendered page did not settle it either way.
 */
function reference(text: string, rtl: boolean): string {
  // `getReorderedString` applies bracket mirroring itself, so the text goes
  // in untouched. Mirroring it first and then reordering flips the brackets
  // twice and leaves ")0%(" — which is how this helper first managed to call
  // correct output wrong.
  return bidi.getReorderedString(text, bidi.getEmbeddingLevels(text, rtl ? 'rtl' : 'ltr'))
}

/** The characters as they land on the page, left to right. */
function flatten(text: string, rtl: boolean): string {
  return visualRuns(text, rtl)
    .map((run) => (run.rtl ? [...run.text].reverse().join('') : run.text))
    .join('')
}

const ARABIC_CASES = [
  ['حديد 70 طن', 'Arabic with a quantity'],
  ['الصفر (0%)', 'Arabic with a bracketed percentage'],
  ['حي الشاطئ، ص.ب. 442', 'an Arabic postal address'],
  ['حديد تسليح B500B 12 مم', 'Arabic with a Latin product code'],
  ['GLEX-QUO-2026-000101', 'a pure reference inside an Arabic document'],
  ['طن — المملكة (KSA)', 'Arabic with a dash and Latin in brackets'],
] as const

describe('visualRuns orders text the way the Unicode algorithm says', () => {
  for (const [text, label] of ARABIC_CASES) {
    it('matches the reference for ' + label, () => {
      expect(flatten(text, true)).toBe(reference(text, true))
    })
  }

  it('matches the reference for mixed text in a left-to-right document', () => {
    const text = 'Rebar حديد 12 mm'
    expect(flatten(text, false)).toBe(reference(text, false))
  })

  it('swaps the words of an Arabic phrase that carries a number', () => {
    // The fault this whole module exists for: the shaper reverses each word
    // but never reorders the words against each other.
    const runs = visualRuns('حديد 70 طن', true)
    expect(runs.map((run) => run.text.trim()).filter(Boolean)).toEqual([
      'طن',
      '70',
      'حديد',
    ])
  })

  it('mirrors brackets inside right-to-left text', () => {
    const runs = visualRuns('الصفر (0%)', true)
    const drawn = runs.map((run) => run.text).join('')
    // The opening bracket is redrawn as a closing one and vice versa; without
    // this the line reads ")0%(".
    expect(drawn).toContain('(')
    expect(drawn).toContain(')')
    expect(flatten('الصفر (0%)', true)).toBe(
      reference('الصفر (0%)', true)
    )
  })
})

describe('left-to-right text is left exactly as it was', () => {
  for (const text of [
    'Porcelain Floor Tile 600×600, polished',
    'Documentation and certificate of origin',
    'Angebot für Stahl — Devis d’acier, établi à Djeddah',
    'CFR Port Sudan (Incoterms 2020)',
  ]) {
    it('passes through ' + text.slice(0, 28), () => {
      const runs = visualRuns(text, false)
      expect(runs).toHaveLength(1)
      expect(runs[0]!.text).toBe(text)
      expect(runs[0]!.rtl).toBe(false)
      expect(drawnText(runs[0]!)).toBe(text)
    })
  }
})

describe('scriptOf picks a face that can draw the character', () => {
  it('routes Arabic to the Arabic face', () => {
    expect(scriptOf('ح'.codePointAt(0)!)).toBe('arabic')
  })

  it('routes Chinese to the CJK face', () => {
    expect(scriptOf('钢'.codePointAt(0)!)).toBe('cjk')
  })

  it('leaves Latin, digits and punctuation on the standard face', () => {
    for (const character of 'A1,. %—üé') {
      expect(scriptOf(character.codePointAt(0)!)).toBe('latin')
    }
  })

  it('keeps an Arabic product name on the Arabic face inside an English document', () => {
    // The old renderer turned this into Latin nonsense with no error at all.
    const runs = visualRuns('Rebar حديد', false)
    expect(runs.some((run) => run.script === 'arabic')).toBe(true)
    expect(runs.find((run) => run.script === 'arabic')!.text).toContain('ح')
  })
})

describe('printable', () => {
  it('is no longer reached for scripts that now have a face', () => {
    expect(isLatinOnly('حديد')).toBe(false)
    expect(isLatinOnly('钢筋')).toBe(false)
    expect(isLatinOnly('Rebar 12 mm')).toBe(true)
  })

  it('still guards whatever no shipped face covers', () => {
    // A Devanagari name has no face in this document; it must show a visible
    // marker rather than silently becoming something else.
    expect(printable('हिन्दी')).toBe('?')
  })

  it('leaves Latin-1 and the WinAnsi extras alone', () => {
    const text = 'für — d’acier établi à · 600×600'
    expect(printable(text)).toBe(text)
  })
})

describe('each field reads in its own direction', () => {
  it('keeps an English sentence English inside an Arabic document', () => {
    // Forced right-to-left, this produced "advance, 70% against bill of 30%"
    // on a real Arabic offer: correct per the algorithm, useless to a reader.
    const terms = '30% advance, 70% against bill of lading'
    expect(baseDirectionOf(terms, true)).toBe(false)
    expect(flatten(terms, baseDirectionOf(terms, true))).toBe(terms)
  })

  it('keeps an Arabic sentence right-to-left inside an English document', () => {
    const arabic = '\u062F\u0641\u0639\u0629 \u0645\u0642\u062F\u0645\u0629 30%'
    expect(baseDirectionOf(arabic, false)).toBe(true)
  })

  it('falls back to the document when nothing in the text is strong', () => {
    expect(baseDirectionOf('GLEX-QUO-2026-000101', true)).toBe(false)
    expect(baseDirectionOf('77,090.00', true)).toBe(true)
    expect(baseDirectionOf('77,090.00', false)).toBe(false)
  })

  it('treats Chinese as left-to-right', () => {
    expect(baseDirectionOf('\u94A2\u7B4B 12 \u6BEB\u7C73', true)).toBe(false)
  })
})
