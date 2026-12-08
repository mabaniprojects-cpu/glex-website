import { describe, expect, it, vi } from 'vitest'

/**
 * The assistant must never answer a visitor and record nothing.
 *
 * Three conversations in production show somebody typing "hi" and GLEX
 * apparently saying nothing back. They were answered - the widget showed
 * "I couldn't find an answer to that. Would you like to contact the GLEX
 * team?" - but that sentence lived only in the browser, so the server stored
 * an empty string and the transcript recorded silence.
 *
 * A transcript is the account of what was said in GLEX's name. It cannot be
 * allowed to show less than what was said.
 */

vi.mock('@/lib/db', () => ({ db: {} }))
vi.mock('@/lib/env', () => ({
  env: () => ({ ANTHROPIC_MODEL: 'test-model' }),
  isAiConfigured: () => false,
}))
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => `localised:${key}`,
}))

const NOT_FOUND = {
  found: false,
  answer: '',
  suggestions: ['How do I submit an RFQ?'],
}

const FOUND = {
  found: true,
  answer: 'GLEX ships to Africa, Asia and Europe.',
  source: { kind: 'faq' as const, title: 'Which countries do you export to?' },
  suggestions: [],
}

const knowledge = vi.fn(async () => NOT_FOUND as unknown as typeof FOUND)
vi.mock('@/lib/ai/fallback', () => ({
  answerFromKnowledge: (...a: unknown[]) => knowledge(...(a as [])),
}))

const { askAssistant } = await import('@/lib/ai/provider')

const ask = (message = 'hi') => askAssistant({ message, history: [], locale: 'en', user: null })

describe('a reply the knowledge base could not give', () => {
  it('still carries the words the visitor was shown', async () => {
    knowledge.mockResolvedValueOnce(NOT_FOUND as unknown as typeof FOUND)
    const reply = await ask()

    expect(reply.answer).not.toBe('')
    expect(reply.answer).toBe('localised:noAnswer')
    expect(reply.usedFallback).toBe(true)
  })

  /**
   * The suggestions are what make the dead end useful, and they are shown
   * alongside the sentence rather than instead of it.
   */
  it('keeps offering somewhere to go next', async () => {
    knowledge.mockResolvedValueOnce(NOT_FOUND as unknown as typeof FOUND)
    const reply = await ask()
    expect(reply.suggestions).toEqual(['How do I submit an RFQ?'])
    expect(reply.sourceTitle).toBeNull()
  })

  it('takes the sentence from the conversation’s own language', async () => {
    knowledge.mockResolvedValueOnce(NOT_FOUND as unknown as typeof FOUND)
    const arabic = await askAssistant({ message: 'مرحبا', history: [], locale: 'ar', user: null })
    // The mock returns the key rather than the text; what matters is that the
    // reply is looked up, not hard-coded in one language.
    expect(arabic.answer).toBe('localised:noAnswer')
  })
})

describe('a reply the knowledge base could give', () => {
  it('is recorded as the answer itself, with its source', async () => {
    knowledge.mockResolvedValueOnce(FOUND)
    const reply = await ask('which countries do you export to?')

    expect(reply.answer).toBe('GLEX ships to Africa, Asia and Europe.')
    expect(reply.sourceTitle).toBe('Which countries do you export to?')
    expect(reply.usedFallback).toBe(true)
  })
})
