import path from 'node:path'
import bidiFactory from 'bidi-js'
import type PDFDocument from 'pdfkit'

/**
 * Script-aware, bidirectional text drawing for the generated documents.
 *
 * pdfkit on its own cannot produce an Arabic document. Three separate things
 * are missing and each fails silently:
 *
 *   1. The standard 14 fonts are Latin-only. Arabic and Chinese handed to
 *      Helvetica come out as plausible Latin nonsense, never as an error.
 *   2. Arabic needs contextual shaping — the same letter has four forms
 *      depending on its neighbours. fontkit DOES do this, but only for an
 *      embedded TrueType face, not for the built-in fonts.
 *   3. Mixed direction needs the Unicode bidirectional algorithm. fontkit
 *      reverses each script run on its own but never reorders the runs
 *      against each other, so "حديد 70 طن" comes out with its words in the
 *      wrong sequence. Product descriptions nearly always carry a number, so
 *      this is the common case, not the edge case.
 *
 * This module fixes all three. Text is split into runs by script, each run is
 * drawn in the font that can actually render it, and the runs are ordered by
 * UAX#9 before anything is drawn. Line breaking is done here rather than by
 * pdfkit, because pdfkit would re-wrap the runs independently and undo the
 * ordering.
 *
 * Latin-script documents take a fast path that behaves exactly as before, so
 * English, German and French cannot regress through this code.
 */

const bidi = bidiFactory()

/** Registered inside each document by `registerDocumentFonts`. */
export const FONT = {
  latin: 'Helvetica',
  latinBold: 'Helvetica-Bold',
  arabic: 'NotoArabic',
  cjk: 'NotoCJK',
} as const

const FONT_FILES = {
  arabic: 'NotoNaskhArabic-Variable.ttf',
  cjk: 'NotoSansSC-Regular.otf',
} as const

export type Script = 'latin' | 'arabic' | 'cjk'

type Doc = InstanceType<typeof PDFDocument>

/**
 * Loads the embedded faces into a document.
 *
 * Both are open-licence (SIL OFL) and live beside their licence files in
 * `public/fonts`. `public/` is chosen because the deployment runs `next start`,
 * so that directory is guaranteed present at runtime — unlike anything under
 * `src/`, which only survives if the tracer happens to notice it.
 *
 * A missing face is logged and skipped rather than thrown: an English offer
 * must still generate on a box where the Arabic file failed to deploy.
 */
export function registerDocumentFonts(doc: Doc): void {
  for (const [script, file] of Object.entries(FONT_FILES) as [Script, string][]) {
    try {
      doc.registerFont(
        script === 'arabic' ? FONT.arabic : FONT.cjk,
        path.join(process.cwd(), 'public', 'fonts', file)
      )
    } catch (error) {
      console.error('[pdf-text] Font unavailable, falling back to Latin:', file, error)
    }
  }
}

/**
 * Which face can draw this character.
 *
 * Only the ranges that actually appear in a quotation are classified. Anything
 * unrecognised is treated as Latin, where `printable` below is the backstop.
 */
export function scriptOf(codePoint: number): Script {
  // Arabic, Arabic Supplement, Extended-A, Presentation Forms A and B.
  if (
    (codePoint >= 0x0600 && codePoint <= 0x06ff) ||
    (codePoint >= 0x0750 && codePoint <= 0x077f) ||
    (codePoint >= 0x08a0 && codePoint <= 0x08ff) ||
    (codePoint >= 0xfb50 && codePoint <= 0xfdff) ||
    (codePoint >= 0xfe70 && codePoint <= 0xfeff)
  ) {
    return 'arabic'
  }

  // CJK ideographs, the common extension A, compatibility forms, kana, and
  // the fullwidth punctuation a Chinese document is full of.
  if (
    (codePoint >= 0x3000 && codePoint <= 0x30ff) ||
    (codePoint >= 0x3400 && codePoint <= 0x4dbf) ||
    (codePoint >= 0x4e00 && codePoint <= 0x9fff) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xff00 && codePoint <= 0xffef)
  ) {
    return 'cjk'
  }

  return 'latin'
}

/**
 * The characters the standard PDF fonts can print.
 *
 * pdfkit encodes Helvetica as WinAnsi: Latin-1 plus a named set between 0x80
 * and 0x9F. Anything else is not rejected, it is silently mis-encoded. This
 * now applies only to text that stayed on the Latin face — Arabic and Chinese
 * are routed to a face that can render them — so it is the backstop for the
 * genuinely unrenderable rather than the first line of defence it used to be.
 */
const WINANSI_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ'.split(''))

export function printable(text: string): string {
  let out = ''
  let lastWasPlaceholder = false

  for (const character of text) {
    const code = character.codePointAt(0)!
    const ok =
      character === '\n' ||
      (code >= 0x20 && code <= 0x7e) ||
      (code >= 0xa0 && code <= 0xff) ||
      WINANSI_EXTRA.has(character)

    if (ok) {
      out += character
      lastWasPlaceholder = false
    } else if (!lastWasPlaceholder) {
      // One marker per run, so a whole phrase is not a wall of "?".
      out += '?'
      lastWasPlaceholder = true
    }
  }

  return out
}

/** Does this string need the slow path at all? */
export function isLatinOnly(text: string): boolean {
  for (const character of text) {
    if (scriptOf(character.codePointAt(0)!) !== 'latin') return false
  }
  return true
}

type Run = { text: string; script: Script; rtl: boolean }

/**
 * Splits a single line into runs that are uniform in script AND direction,
 * already ordered the way they must be drawn, left to right.
 *
 * The levels come from UAX#9. Runs of equal level are reversed from the
 * highest level downwards, which is rule L2 — the step fontkit does not do
 * and the reason mixed Arabic and digits came out in the wrong sequence.
 */
export function visualRuns(input: string, baseRtl: boolean): Run[] {
  let line = input
  if (line === '') return []

  const { levels } = bidi.getEmbeddingLevels(line, baseRtl ? 'rtl' : 'ltr')

  /**
   * Bracket mirroring, UAX#9 rule L4.
   *
   * A bracket inside right-to-left text has to be drawn as its opposite: the
   * "(" in "(0%)" is reordered to the right-hand end of the run, so printing
   * the same glyph there leaves ")0%(" on the page. Arabic VAT lines read
   * "...‎(0%)" and would have gone out looking broken.
   *
   * Takes the raw level array rather than the wrapper object — handed the
   * wrapper, the function reads undefined levels and silently mirrors
   * nothing, which is how this was missed the first time.
   */
  const mirrored = bidi.getMirroredCharactersMap(line, levels)
  if (mirrored.size > 0) {
    let rebuilt = ''
    for (let i = 0; i < line.length; i += 1) rebuilt += mirrored.get(i) ?? line[i]
    line = rebuilt
  }

  // 1. Maximal spans of identical level AND script.
  const spans: { start: number; end: number; level: number; script: Script }[] = []
  const characters = [...line]
  let index = 0

  for (const character of characters) {
    const script = scriptOf(character.codePointAt(0)!)
    const level = levels[index]!
    const previous = spans[spans.length - 1]

    if (previous && previous.level === level && previous.script === script) {
      previous.end = index + character.length
    } else {
      spans.push({ start: index, end: index + character.length, level, script })
    }
    index += character.length
  }

  // 2. Rule L2. Reverse contiguous groups at each level, highest first.
  const maxLevel = Math.max(...spans.map((span) => span.level))
  const minOdd = Math.min(...spans.filter((span) => span.level % 2 === 1).map((s) => s.level), 99)

  for (let level = maxLevel; level >= minOdd; level -= 1) {
    let from = -1
    for (let i = 0; i <= spans.length; i += 1) {
      const inRange = i < spans.length && spans[i]!.level >= level
      if (inRange && from === -1) from = i
      if (!inRange && from !== -1) {
        const slice = spans.splice(from, i - from).reverse()
        spans.splice(from, 0, ...slice)
        from = -1
      }
    }
  }

  return spans.map((span) => ({
    text: line.slice(span.start, span.end),
    script: span.script,
    rtl: span.level % 2 === 1,
  }))
}

/**
 * The base direction a piece of text should be laid out in, from its own
 * first strong character — UAX#9 rules P2 and P3, the same thing a browser
 * does for `dir="auto"`.
 *
 * Forcing the document's direction onto every field gets English wrong inside
 * an Arabic document: "30% advance, 70% against bill of lading" is a wholly
 * English sentence, and in a right-to-left paragraph the leading number is
 * correctly — and uselessly — moved to the far end, giving "advance, 70%
 * against bill of 30%". Judging each field on its own content keeps English
 * reading as English and Arabic as Arabic.
 *
 * Alignment is NOT decided here. A block stays aligned to the document's
 * edge, the way an English quotation sits right-aligned in an Arabic
 * newspaper; only the order of the words inside it follows the text.
 */
export function baseDirectionOf(text: string, fallbackRtl: boolean): boolean {
  for (const character of text) {
    const type = bidi.getBidiCharTypeName(character)
    if (type === 'L') return false
    if (type === 'R' || type === 'AL') return true
  }
  // No strong character at all — a bare reference or a row of digits — so the
  // document decides.
  return fallbackRtl
}

export type DrawStyle = {
  size: number
  bold?: boolean
  color: string
  characterSpacing?: number
  lineGap?: number
}

function applyFont(doc: Doc, script: Script, style: DrawStyle): boolean {
  if (script === 'arabic' || script === 'cjk') {
    const name = script === 'arabic' ? FONT.arabic : FONT.cjk
    try {
      doc.font(name)
      // Neither embedded face ships a bold weight, so a heading is thickened
      // by stroking the glyph outline rather than left indistinguishable from
      // body text. Returns true so the caller knows to stroke.
      return Boolean(style.bold)
    } catch {
      // Face failed to register; fall through to Latin so something prints.
    }
  }
  doc.font(style.bold ? FONT.latinBold : FONT.latin)
  return false
}

/**
 * The characters actually handed to pdfkit for a run.
 *
 * A right-to-left run has to end up reversed on the page, and WHO reverses it
 * depends on the face. An embedded face goes through fontkit, which reverses
 * a right-to-left run itself. A standard face does not go through fontkit at
 * all, so a right-to-left run of neutrals — the ". " in "ص.ب. 442", a bracket,
 * a percent sign — would be drawn in logical order and come out backwards.
 * Those are reversed here instead.
 */
export function drawnText(run: Run): string {
  if (run.script !== 'latin') return run.text
  const ordered = run.rtl ? [...run.text].reverse().join('') : run.text
  return printable(ordered)
}

function runWidth(doc: Doc, run: Run, style: DrawStyle): number {
  applyFont(doc, run.script, style)
  doc.fontSize(style.size)
  // Width is invariant under reordering, so measuring is safe either way.
  return doc.widthOfString(drawnText(run), {
    characterSpacing: style.characterSpacing ?? 0,
  })
}

/**
 * Greedy word wrap.
 *
 * Measured on the logical string, which is safe: reordering changes where
 * glyphs sit, never how wide they are, so the width of a line is the same
 * before and after the bidi pass. A single word longer than the column is
 * broken by character, which is also how Chinese has to break, having no
 * spaces to break on.
 */
function wrap(doc: Doc, text: string, width: number, style: DrawStyle): string[] {
  const lines: string[] = []

  for (const paragraph of text.split('\n')) {
    if (paragraph === '') {
      lines.push('')
      continue
    }

    const hasSpaces = paragraph.includes(' ')
    const pieces = hasSpaces ? paragraph.split(' ') : [...paragraph]
    const joiner = hasSpaces ? ' ' : ''
    let current = ''

    const widthOf = (candidate: string) => {
      let total = 0
      for (const run of visualRuns(candidate, false)) total += runWidth(doc, run, style)
      return total
    }

    for (const piece of pieces) {
      const candidate = current === '' ? piece : current + joiner + piece
      if (current !== '' && widthOf(candidate) > width) {
        lines.push(current)
        current = piece
      } else {
        current = candidate
      }
    }
    lines.push(current)
  }

  return lines
}

export type DrawOptions = DrawStyle & {
  x: number
  y: number
  width: number
  /** Logical alignment: 'start' is the right edge in a right-to-left document. */
  align?: 'start' | 'end' | 'center'
  rtl?: boolean
}

type LineMetrics = {
  /** Distance from the top of the line box down to the shared baseline. */
  ascent: number
  height: number
}

/**
 * Vertical metrics for one line, taken from the faces that line actually uses.
 *
 * The three faces disagree sharply — Helvetica's ascender is 718 units, Noto
 * Naskh Arabic's is 1069 and Noto Sans SC's is 1160. pdfkit positions text by
 * the top of the line box and drops to the baseline by the font's own
 * ascender, so handing every run the same top y puts them on three different
 * baselines: "订单确认后 35 天" came out with the number floating above the
 * Chinese. Each run is therefore offset to a baseline shared by the line.
 *
 * The height comes from the same metrics rather than a fixed multiple of the
 * point size. For Latin alone that works out at 1.156 — the figure that was
 * hard-coded before — so Latin documents keep exactly the spacing they had,
 * while Arabic gets the room its descenders need instead of colliding with
 * the line beneath.
 */
function lineMetrics(doc: Doc, runs: Run[], style: DrawStyle): LineMetrics {
  let ascender = 0
  let descender = 0
  let gap = 0

  for (const run of runs.length > 0 ? runs : [{ text: '', script: 'latin' as Script, rtl: false }]) {
    applyFont(doc, run.script, style)
    const font = (doc as unknown as { _font: { ascender: number; descender: number; lineGap: number } })._font
    ascender = Math.max(ascender, font.ascender)
    descender = Math.min(descender, font.descender)
    gap = Math.max(gap, font.lineGap)
  }

  return {
    ascent: (ascender / 1000) * style.size,
    height: ((ascender - descender + gap) / 1000) * style.size,
  }
}

/** The ascent of one run, for offsetting it onto the shared baseline. */
function runAscent(doc: Doc, run: Run, style: DrawStyle): number {
  applyFont(doc, run.script, style)
  const font = (doc as unknown as { _font: { ascender: number } })._font
  return (font.ascender / 1000) * style.size
}

/**
 * Draws text and returns the y it ended at.
 *
 * Every caller uses the returned value rather than assuming a height, because
 * a wrapped cell is taller than an unwrapped one and guessing is how the
 * totals block once overprinted itself.
 */
export function drawText(doc: Doc, text: string, options: DrawOptions): number {
  const { x, y, width, align = 'start', rtl = false } = options
  const extraGap = options.lineGap ?? 0

  if (text === '') return y

  const lines = wrap(doc, text, width, options)
  // Decided once for the whole field, not per line: wrapping a sentence must
  // not change which way it reads.
  const base = baseDirectionOf(text, rtl)
  let cursor = y

  for (const line of lines) {
    const runs = visualRuns(line, base)
    const widths = runs.map((run) => runWidth(doc, run, options))
    const lineWidth = widths.reduce((total, value) => total + value, 0)
    const metrics = lineMetrics(doc, runs, options)

    // 'start' is the right edge when the document reads right to left.
    const physical = align === 'center' ? 'center' : align === 'start' === !rtl ? 'left' : 'right'
    let cursorX =
      physical === 'left'
        ? x
        : physical === 'right'
          ? x + width - lineWidth
          : x + (width - lineWidth) / 2

    for (const [index, run] of runs.entries()) {
      const stroke = applyFont(doc, run.script, options)
      doc.fontSize(options.size).fillColor(options.color)
      if (stroke) doc.lineWidth(options.size * 0.022).strokeColor(options.color)

      // Shifted down by the difference between this face's ascent and the
      // line's, so every run sits on the same baseline.
      const top = cursor + (metrics.ascent - runAscent(doc, run, options))
      applyFont(doc, run.script, options)
      doc.fontSize(options.size)

      doc.text(drawnText(run), cursorX, top, {
        lineBreak: false,
        characterSpacing: options.characterSpacing ?? 0,
        ...(stroke ? { fill: true, stroke: true } : {}),
      })
      cursorX += widths[index]!
    }

    cursor += metrics.height + extraGap
  }

  return cursor - extraGap
}

/** The height `drawText` would take, without drawing anything. */
export function measureText(doc: Doc, text: string, options: DrawOptions): number {
  if (text === '') return 0
  const extraGap = options.lineGap ?? 0

  const base = baseDirectionOf(text, options.rtl ?? false)
  let total = 0
  for (const line of wrap(doc, text, options.width, options)) {
    total += lineMetrics(doc, visualRuns(line, base), options).height + extraGap
  }
  return total - extraGap
}
