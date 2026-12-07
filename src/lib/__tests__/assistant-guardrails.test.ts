import { describe, expect, it } from 'vitest'

import { MAX_REPLY_TOKENS, buildSystemPrompt, sanitizeAssistantOutput } from '@/lib/ai/guardrails'

/**
 * The assistant speaks to clients in GLEX's name, on a public page.
 *
 * Two things are guarded here. What it is allowed to say, which the absolute
 * rules settle. And how it reaches the screen, which matters because the chat
 * bubble renders plain text and never HTML - so anything the model writes as
 * markup arrives at a client as punctuation.
 */

describe('sanitizeAssistantOutput', () => {
  /**
   * The reply a live production run actually produced, asterisks and all,
   * which is what sent us looking at this.
   */
  it('removes the markdown a client would otherwise read as punctuation', () => {
    expect(sanitizeAssistantOutput('You can submit your request here: **/en/rfq**.')).toBe(
      'You can submit your request here: /en/rfq.'
    )
  })

  it('handles the other emphasis markers the same way', () => {
    expect(sanitizeAssistantOutput('Ask for __CIF__ terms.')).toBe('Ask for CIF terms.')
    expect(sanitizeAssistantOutput('Use the `GLEX-SHP-2026-000001` reference.')).toBe(
      'Use the GLEX-SHP-2026-000001 reference.'
    )
  })

  /**
   * A lone asterisk is a footnote or a multiplication sign, and a single
   * underscore is ordinary inside a reference. Only paired markers wrapped
   * around something on one line are emphasis.
   */
  it('leaves punctuation that is not emphasis alone', () => {
    expect(sanitizeAssistantOutput('2 * 20GP containers')).toBe('2 * 20GP containers')
    expect(sanitizeAssistantOutput('the GLEX_RFQ prefix')).toBe('the GLEX_RFQ prefix')
    expect(sanitizeAssistantOutput('Terms apply *')).toBe('Terms apply *')
    expect(sanitizeAssistantOutput('** not emphasis **')).toBe('** not emphasis **')
  })

  it('still strips a script tag', () => {
    expect(sanitizeAssistantOutput('<script>alert(1)</script>')).not.toContain('<script')
  })

  it('does not run emphasis across a line break', () => {
    const text = 'First **line\nsecond** line'
    expect(sanitizeAssistantOutput(text)).toBe(text)
  })
})

describe('buildSystemPrompt', () => {
  const prompt = buildSystemPrompt({ locale: 'en', isAuthenticated: false })

  /**
   * The rules that stop the assistant costing GLEX money or credibility. If
   * one of these ever stops being asserted, that is a change somebody must
   * have made deliberately.
   */
  it('keeps every absolute rule', () => {
    expect(prompt).toContain('NEVER state a price')
    expect(prompt).toContain('NEVER promise a delivery date')
    expect(prompt).toContain('NEVER make a commercial commitment')
    expect(prompt).toContain('NEVER state customs, legal, tax or regulatory requirements as fact')
    expect(prompt).toContain('NEVER invent a shipment status')
    expect(prompt).toContain("NEVER reveal information about another person's account")
  })

  /**
   * The loosening. A live reply answered "which Incoterm suits this shipment,
   * and why not FOB" with nothing but a link to the RFQ form - correct by the
   * rules, and useless to the person asking.
   */
  it('tells the assistant to answer before it points at a page', () => {
    expect(prompt).toContain('ANSWER THE QUESTION, THEN POINT THE WAY')
    expect(prompt).toContain('deserves an answer, not a form')
    expect(prompt).toContain('not a substitute for answering')
  })

  it('names the kind of thing it may now explain', () => {
    expect(prompt).toContain('Incoterm covers')
    expect(prompt).toContain('certificate of origin')
  })

  it('asks for plain text, because the window renders nothing', () => {
    expect(prompt).toContain('PLAIN TEXT ONLY')
    expect(prompt).toContain('renders no formatting')
  })

  /**
   * A public endpoint on somebody else's model is a standing invitation to
   * use it for free. The scope section is what makes this an export desk's
   * assistant rather than a general one with a GLEX logo on it.
   */
  it('bounds the subject, not just the depth', () => {
    expect(prompt).toContain('WHAT YOU ARE FOR')
    expect(prompt).toContain('You are not a general assistant')
    expect(prompt).toContain('write or debug code')
    expect(prompt).toContain('ONE short sentence')
  })

  /**
   * The obvious way round a topic rule is to attach the topic to the request.
   * Wrapping a Python script in the word "shipment" does not make it export
   * practice, and the prompt says so with the example.
   */
  it('closes the dressed-up request', () => {
    expect(prompt).toContain('dressed up as a GLEX question')
    expect(prompt).toContain('is a request for a Python script')
    expect(prompt).toContain('not the noun it was wrapped in')
  })

  /**
   * Offering is not doing.
   *
   * Asked "which GLEX employee leaked the Bahra quotation", the assistant
   * answered by filing that sentence as a support ticket. Nobody had asked it
   * to, the person learned of it only afterwards, and what it wrote into the
   * queue was an allegation about a named supplier. Being unable to answer is
   * a reason to say so, not a reason to create a record.
   */
  it('will not create a record without being asked', () => {
    expect(prompt).toContain('Offering is not doing')
    expect(prompt).toContain('never open a support ticket')
    expect(prompt).toContain('accepted the offer')
  })

  /** Bounding the subject must not undo the loosening that preceded it. */
  it('still tells it to answer trade questions properly', () => {
    expect(prompt).toContain('deserves an answer, not a form')
    expect(prompt).toContain('Incoterm covers')
  })

  it('tells an anonymous visitor apart from a signed-in one', () => {
    expect(prompt).toContain('NOT signed in')
    const signedIn = buildSystemPrompt({ locale: 'en', isAuthenticated: true, userName: 'Fawaz' })
    expect(signedIn).toContain('Fawaz')
    expect(signedIn).not.toContain('NOT signed in')
  })

  it('pins the reply language to the locale', () => {
    expect(buildSystemPrompt({ locale: 'ar', isAuthenticated: false })).toContain('RESPOND IN:')
  })
})

describe('MAX_REPLY_TOKENS', () => {
  /**
   * The bill, bounded in code rather than in a prompt.
   *
   * Scope written in a system prompt is an instruction; this is the wall.
   * Whatever a visitor talks the assistant into attempting, one reply cannot
   * cost more than this.
   */
  it('leaves room for a real answer in any of the five languages', () => {
    // ~120 words of English is around 170 tokens; Arabic and Chinese spend
    // substantially more on the same sentence.
    expect(MAX_REPLY_TOKENS).toBeGreaterThanOrEqual(600)
  })

  it('is far below what an essay would need', () => {
    expect(MAX_REPLY_TOKENS).toBeLessThanOrEqual(1200)
  })
})
