import { generateText, stepCountIs } from 'ai'
import type { AppLocale } from '@/i18n/routing'
import type { SessionUser } from '@/lib/auth-guards'
import { env, isAiConfigured } from '@/lib/env'
import { answerFromKnowledge } from './fallback'
import {
  buildSystemPrompt,
  MAX_HISTORY_TURNS,
  MAX_REPLY_TOKENS,
  sanitizeAssistantOutput,
} from './guardrails'
import { buildPrivateTools, buildPublicTools, extractToolNames } from './tools'

/**
 * Assistant provider.
 *
 * With `ANTHROPIC_API_KEY` set, the request goes to Claude with the guardrail
 * prompt and the authorized tools. Without a key, it degrades to deterministic
 * knowledge search — the application must build and run either way.
 */

export type ChatTurn = { role: 'user' | 'assistant'; content: string }

export type AssistantReply = {
  answer: string
  /** True when the deterministic fallback produced the answer. */
  usedFallback: boolean
  /** Follow-up questions to offer. Fallback mode only. */
  suggestions: string[]
  /**
   * Title of the FAQ entry or knowledge document the answer was taken from.
   * Fallback mode only — shown so the visitor can see which question was
   * matched rather than mistaking a near-miss for a direct reply.
   */
  sourceTitle: string | null
  /** Tool NAMES only — never arguments or retrieved content. */
  toolsUsed: string[]
}

export async function askAssistant({
  message,
  history,
  locale,
  user,
}: {
  message: string
  history: ChatTurn[]
  locale: AppLocale
  user: SessionUser | null
}): Promise<AssistantReply> {
  if (!isAiConfigured()) {
    return runFallback(message, locale)
  }

  try {
    const { anthropic } = await import('@ai-sdk/anthropic')
    const context = { user, locale }

    const tools = {
      ...buildPublicTools(context),
      // Private tools are registered ONLY for a signed-in person. An anonymous
      // visitor has no account tool available at all, so no prompt can reach
      // account data.
      ...(user ? buildPrivateTools(user, context) : {}),
    }

    const result = await generateText({
      model: anthropic(env().ANTHROPIC_MODEL),
      system: buildSystemPrompt({
        locale,
        isAuthenticated: Boolean(user),
        userName: user?.name,
      }),
      messages: [
        ...history.slice(-MAX_HISTORY_TURNS).map((turn) => ({
          role: turn.role,
          content: turn.content,
        })),
        { role: 'user' as const, content: message },
      ],
      tools,
      // Allow a few tool round-trips, then stop.
      stopWhen: stepCountIs(5),
      /**
       * A ceiling the prompt cannot be talked past.
       *
       * Scope lives in the system prompt, and a system prompt is an
       * instruction rather than a wall - a determined visitor will eventually
       * phrase something that gets a long answer out of a public endpoint
       * nobody is paying attention to. This is the part that is not up for
       * negotiation: whatever is asked, one reply cannot cost more than this.
       *
       * Generous against the ~120 words the prompt asks for, because Arabic
       * and Chinese spend far more tokens on the same answer, and tight
       * against the request that wants an essay. A legitimate reply never
       * comes near it; the one that does is the one we wanted to stop.
       */
      maxOutputTokens: MAX_REPLY_TOKENS,
    })

    const answer = sanitizeAssistantOutput(result.text)
    if (!answer) return runFallback(message, locale)

    return {
      answer,
      usedFallback: false,
      suggestions: [],
      sourceTitle: null,
      toolsUsed: extractToolNames(result.steps ?? []),
    }
  } catch (error) {
    // A provider outage must not take the assistant down — fall back to search.
    console.error('[ai] Provider call failed; using knowledge fallback:', error)
    return runFallback(message, locale)
  }
}

/**
 * What the visitor reads when nothing in the knowledge base matched.
 *
 * This sentence used to exist only in the widget: the server returned an
 * empty string and `glex-assistant.tsx` substituted its own localised text.
 * The visitor saw a reply; the transcript recorded silence. Three
 * conversations in production show somebody typing "hi" and GLEX apparently
 * saying nothing back, which is not what happened.
 *
 * A transcript is the account of what was said in GLEX's name, so the words
 * have to come from the same place that records them. The widget keeps its
 * own copy as a last resort, and should now never need it.
 */
async function noAnswerReply(locale: AppLocale): Promise<string> {
  try {
    const { getTranslations } = await import('next-intl/server')
    const t = await getTranslations({ locale, namespace: 'chatbot' })
    return t('noAnswer')
  } catch (error) {
    // A missing translation must never cost the visitor their reply. English
    // recorded is better than silence recorded.
    console.error('[ai] Could not localise the no-answer reply:', error)
    return "I couldn't find an answer to that. Would you like to contact the GLEX team?"
  }
}

async function runFallback(message: string, locale: AppLocale): Promise<AssistantReply> {
  const result = await answerFromKnowledge(message, locale)

  return {
    answer: result.found ? result.answer : await noAnswerReply(locale),
    usedFallback: true,
    suggestions: result.suggestions,
    sourceTitle: result.found ? (result.source?.title ?? null) : null,
    toolsUsed: [],
  }
}
