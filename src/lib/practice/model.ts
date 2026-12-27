// The Daily Practice model service (FOR-424). Server only: the key never reaches
// the client. Every call is logged per dad with tokens, latency and outcome,
// and every output is schema-checked. The model only proposes; callers apply.
import { anthropic } from '@ai-sdk/anthropic'
import { generateObject, NoObjectGeneratedError } from 'ai'
import type { z } from 'zod'
import { createAdminClient } from '../../utils/supabase/admin'
import { PRACTICE_MODEL } from './prompts'

export type Step = 'distill' | 'merge_judge' | 'plan_write' | 'review_write' | 'read_image'

/** Estimated USD per million tokens, from env; null when unset (tokens are still logged). */
function price(): { input: number; output: number } | null {
  const i = Number(process.env.PRACTICE_PRICE_IN_PER_MTOK), o = Number(process.env.PRACTICE_PRICE_OUT_PER_MTOK)
  return Number.isFinite(i) && i > 0 && Number.isFinite(o) && o > 0 ? { input: i, output: o } : null
}

export async function logCall(row: { userId: string; step: Step; model: string; tokensIn: number; tokensOut: number; latencyMs: number; outcome: 'ok' | 'invalid' | 'error' }) {
  const p = price()
  const cost = p ? (row.tokensIn * p.input + row.tokensOut * p.output) / 1_000_000 : null
  try {
    await createAdminClient().from('practice_model_calls').insert({
      user_id: row.userId, step: row.step, model: row.model, tokens_in: row.tokensIn, tokens_out: row.tokensOut,
      est_cost_usd: cost, latency_ms: row.latencyMs, outcome: row.outcome,
    })
  } catch (e) {
    console.error('practice_model_calls insert failed', e)
  }
}

/**
 * One model call. Returns the parsed object, or null when the call failed or
 * the output did not match the schema. `check` is the code validator; a call
 * that fails it is retried once, then null. Callers fall back on null.
 */
export async function runStep<T>(opts: {
  userId: string
  step: Step
  schema: z.ZodType<T>
  system: string
  prompt: string
  /** A picture to read alongside the prompt (FOR-417). */
  image?: { bytes: Uint8Array; mediaType: string }
  maxOutputTokens?: number
  check?: (out: T) => string[]
}): Promise<T | null> {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error('Missing ANTHROPIC_API_KEY')
    return null
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const t0 = Date.now()
    try {
      const res = await generateObject({
        model: anthropic(PRACTICE_MODEL),
        abortSignal: AbortSignal.timeout(25_000),
        // Room for a full answer inside the 25 s limit. At 1200, long sources were
        // cut off mid-answer and the read failed (FOR-424).
        maxOutputTokens: opts.maxOutputTokens ?? 3000,
        system: opts.system,
        ...(opts.image
          ? { messages: [{ role: 'user' as const, content: [{ type: 'image' as const, image: opts.image.bytes, mediaType: opts.image.mediaType }, { type: 'text' as const, text: opts.prompt }] }] }
          : { prompt: opts.prompt }),
        schema: opts.schema,
      })
      const problems = opts.check ? opts.check(res.object) : []
      await logCall({
        userId: opts.userId, step: opts.step, model: PRACTICE_MODEL,
        tokensIn: res.usage?.inputTokens ?? 0, tokensOut: res.usage?.outputTokens ?? 0,
        latencyMs: Date.now() - t0, outcome: problems.length ? 'invalid' : 'ok',
      })
      if (!problems.length) return res.object
      console.warn(`practice ${opts.step}: output failed checks`, problems)
    } catch (e) {
      // A schema failure still spent tokens: log what the call used, as invalid.
      const bad = NoObjectGeneratedError.isInstance(e)
      await logCall({
        userId: opts.userId, step: opts.step, model: PRACTICE_MODEL,
        tokensIn: bad ? e.usage?.inputTokens ?? 0 : 0, tokensOut: bad ? e.usage?.outputTokens ?? 0 : 0,
        latencyMs: Date.now() - t0, outcome: bad ? 'invalid' : 'error',
      })
      console.error(`practice ${opts.step} failed`, e)
    }
  }
  return null
}
