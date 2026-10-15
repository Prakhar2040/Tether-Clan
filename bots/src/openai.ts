import { Budget, BudgetRefused, type Usage } from './budget.js'
import type { Config } from './config.js'
import { redact, sleep as realSleep } from './util.js'

export type Role = 'writer' | 'judge'
export interface LlmRequest {
  role: Role
  system: string
  user: string
  schemaName: string
  schema: Record<string, unknown>
  maxOutputTokens?: number
  /** Use the reserve (final report only). */
  final?: boolean
}
export interface LlmResult<T> {
  data: T
  usd: number
  model: string
}
export interface Llm {
  call<T>(req: LlmRequest): Promise<LlmResult<T>>
}
export class LlmError extends Error {}

/** Conservative token estimate: 1 token per 3 characters plus framing. */
export const estimateTokens = (...texts: string[]) => texts.reduce((n, t) => n + Math.ceil(t.length / 3), 0) + 60

export interface OpenAIOpts {
  apiKey: string
  cfg: Config
  budget: Budget
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  baseUrl?: string
  maxAttempts?: number
}

/** OpenAI Responses API client with structured outputs, retries and the budget meter in front of it. */
export class OpenAIClient implements Llm {
  private f: typeof fetch
  private sleep: (ms: number) => Promise<void>
  constructor(private o: OpenAIOpts) {
    this.f = o.fetchImpl ?? fetch
    this.sleep = o.sleep ?? realSleep
  }

  buildBody(req: LlmRequest, useFlex: boolean) {
    const m = req.role === 'writer' ? this.o.cfg.llm.writer : this.o.cfg.llm.judge
    const body: Record<string, unknown> = {
      model: m.model,
      input: [
        { role: 'system', content: req.system },
        { role: 'user', content: req.user },
      ],
      max_output_tokens: req.maxOutputTokens ?? m.maxOutputTokens,
      reasoning: { effort: m.effort },
      text: { format: { type: 'json_schema', name: req.schemaName, strict: true, schema: req.schema } },
      store: false,
    }
    if (useFlex) body.service_tier = 'flex'
    return { body, model: m.model, maxOut: body.max_output_tokens as number }
  }

  async call<T>(req: LlmRequest): Promise<LlmResult<T>> {
    let useFlex = this.o.cfg.llm.flex
    const { body, model, maxOut } = this.buildBody(req, useFlex)
    const promptTokens = estimateTokens(req.system, req.user, JSON.stringify(req.schema))
    const ticket = this.o.budget.reserve(model, promptTokens, maxOut, !!req.final) // throws BudgetRefused
    const max = this.o.maxAttempts ?? 5
    let uncertain = false
    let lastErr = 'unknown'
    for (let attempt = 1; attempt <= max; attempt++) {
      if (!useFlex) delete body.service_tier
      let res: Response
      try {
        res = await this.f((this.o.baseUrl ?? 'https://api.openai.com') + '/v1/responses', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${this.o.apiKey}` },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(this.o.cfg.llm.timeoutMs),
        })
      } catch (e) {
        // Timeout / network: the request may have been billed. Remember that; retry.
        uncertain = true
        lastErr = redact(String((e as Error).message ?? e), [this.o.apiKey])
        await this.sleep(backoff(attempt))
        continue
      }
      if (res.status === 429 || res.status >= 500 || res.status === 408) {
        lastErr = `HTTP ${res.status}`
        if (useFlex && res.status === 429 && attempt >= 2) useFlex = false // flex lacks capacity: fall back to standard
        const ra = Number(res.headers.get('retry-after'))
        await this.sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 60000) : backoff(attempt))
        continue
      }
      const text = await res.text().catch(() => '')
      if (!res.ok) {
        this.o.budget.release(ticket) // rejected before processing: not billed
        throw new LlmError(redact(`OpenAI HTTP ${res.status}: ${text.slice(0, 300)}`, [this.o.apiKey]))
      }
      let json: any
      try {
        json = JSON.parse(text)
      } catch {
        this.o.budget.commit(ticket, undefined) // 200 but unreadable: assume worst case
        throw new LlmError('OpenAI returned unreadable JSON')
      }
      const usd = this.o.budget.commit(ticket, json.usage as Usage | undefined)
      if (json.status === 'incomplete') throw new LlmError(`incomplete: ${json.incomplete_details?.reason ?? 'unknown'}`)
      const out = extractText(json)
      if (out === null) throw new LlmError('no output text (refusal or empty)')
      try {
        return { data: JSON.parse(out) as T, usd, model }
      } catch {
        throw new LlmError('model output was not valid JSON')
      }
    }
    if (uncertain) this.o.budget.commit(ticket, undefined)
    else this.o.budget.release(ticket)
    throw new LlmError(`OpenAI unavailable after ${max} attempts: ${lastErr}`)
  }
}

export function extractText(json: any): string | null {
  if (typeof json?.output_text === 'string' && json.output_text) return json.output_text
  for (const item of json?.output ?? []) {
    if (item?.type !== 'message') continue
    for (const c of item.content ?? []) {
      if (c?.type === 'refusal') return null
      if (c?.type === 'output_text' && typeof c.text === 'string') return c.text
    }
  }
  return null
}
const backoff = (n: number) => Math.min(30000, 500 * 2 ** (n - 1)) + Math.floor(Math.random() * 250)
export { BudgetRefused }
