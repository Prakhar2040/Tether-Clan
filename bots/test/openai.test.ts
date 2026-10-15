import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { Api } from '../src/api.js'
import { Budget, BudgetRefused } from '../src/budget.js'
import { LlmError, OpenAIClient } from '../src/openai.js'
import { redact } from '../src/util.js'
import { cfg, fakeOpenAI, noSleep, tmp } from './helpers.js'

const KEY = 'sk-test-SECRET-1234567890'
const mkBudget = (cap = 9) => {
  const c = cfg()
  return new Budget({ file: join(tmp(), 'b.json'), capUsd: cap, reserveUsd: 0.4, dailyCeilingUsd: 100, prices: c.llm.prices })
}
const req = { role: 'judge' as const, system: 's', user: 'u', schemaName: 'review', schema: { type: 'object' } }

describe('OpenAI client', () => {
  it('sends the verified Responses API parameters', async () => {
    const f = fakeOpenAI()
    const c = new OpenAIClient({ apiKey: KEY, cfg: cfg(), budget: mkBudget(), fetchImpl: f.fetchImpl, sleep: noSleep })
    await c.call(req)
    const b = f.calls[0].body
    expect(b.model).toBe('gpt-5.6-terra')
    expect(b.max_output_tokens).toBe(500)
    expect(b.reasoning).toEqual({ effort: 'low' })
    expect(b.text.format).toMatchObject({ type: 'json_schema', name: 'review', strict: true })
    expect(b.service_tier).toBeUndefined()
    expect(f.calls[0].headers.authorization).toBe('Bearer ' + KEY)
  })
  it('flex tier only when configured', async () => {
    const f = fakeOpenAI()
    const c = new OpenAIClient({ apiKey: KEY, cfg: cfg((x) => (x.llm.flex = true)), budget: mkBudget(), fetchImpl: f.fetchImpl, sleep: noSleep })
    await c.call(req)
    expect(f.calls[0].body.service_tier).toBe('flex')
  })
  it('flex falls back to standard after repeated 429s', async () => {
    const f = fakeOpenAI({ status: [429, 429, 200] })
    const c = new OpenAIClient({ apiKey: KEY, cfg: cfg((x) => (x.llm.flex = true)), budget: mkBudget(), fetchImpl: f.fetchImpl, sleep: noSleep })
    await c.call(req)
    expect(f.calls[2].body.service_tier).toBeUndefined()
  })
  it('records spend from reported usage', async () => {
    const b = mkBudget()
    const f = fakeOpenAI({ usage: { input_tokens: 1000, output_tokens: 200, input_tokens_details: { cached_tokens: 0 } } })
    const r = await new OpenAIClient({ apiKey: KEY, cfg: cfg(), budget: b, fetchImpl: f.fetchImpl, sleep: noSleep }).call(req)
    expect(r.usd).toBeCloseTo((1000 * 2 + 200 * 12) / 1e6, 10)
    expect(b.spentUsd).toBeCloseTo(r.usd, 12)
  })
  it('missing usage in a 200 response charges the worst case', async () => {
    const b = mkBudget()
    const f = fakeOpenAI({ usage: null })
    await new OpenAIClient({ apiKey: KEY, cfg: cfg(), budget: b, fetchImpl: f.fetchImpl, sleep: noSleep }).call(req)
    expect(b.spentUsd).toBeGreaterThan(500 * 12 / 1e6 - 1e-9) // at least the max-output worst case
  })
  it('refuses before sending anything when the cap would be passed', async () => {
    const f = fakeOpenAI()
    const c = new OpenAIClient({ apiKey: KEY, cfg: cfg(), budget: mkBudget(0.4), fetchImpl: f.fetchImpl, sleep: noSleep }) // working cap 0
    await expect(c.call(req)).rejects.toBeInstanceOf(BudgetRefused)
    expect(f.calls.length).toBe(0)
  })
  it('retries 429 and 5xx with backoff, then succeeds; unbilled retries cost nothing', async () => {
    const b = mkBudget()
    const f = fakeOpenAI({ status: [429, 503, 200] })
    const sleeps: number[] = []
    await new OpenAIClient({ apiKey: KEY, cfg: cfg(), budget: b, fetchImpl: f.fetchImpl, sleep: async (ms) => void sleeps.push(ms) }).call(req)
    expect(f.calls.length).toBe(3)
    expect(sleeps[0]).toBe(1000) // honours Retry-After
    expect(b.snapshot().calls).toBe(1)
  })
  it('gives up after max attempts and releases the reservation', async () => {
    const b = mkBudget()
    const f = fakeOpenAI({ status: [500, 500, 500] })
    const c = new OpenAIClient({ apiKey: KEY, cfg: cfg(), budget: b, fetchImpl: f.fetchImpl, sleep: noSleep, maxAttempts: 3 })
    await expect(c.call(req)).rejects.toBeInstanceOf(LlmError)
    expect(b.pendingUsd).toBe(0)
    expect(b.spentUsd).toBe(0)
  })
  it('a 400 error never leaks the key', async () => {
    const f = fakeOpenAI({ status: [400] })
    const c = new OpenAIClient({ apiKey: KEY, cfg: cfg(), budget: mkBudget(), fetchImpl: f.fetchImpl, sleep: noSleep })
    const e = await c.call(req).catch((x) => x)
    expect(String(e.message)).not.toContain('SECRET')
  })
})

describe('redaction', () => {
  it('removes keys and sk- tokens', () => {
    expect(redact(`oops ${KEY} and sk-abcdefghijklmnop`, [KEY])).not.toMatch(/SECRET|abcdefgh/)
  })
})

describe('API client', () => {
  const mkApi = (responses: Response[], seen: any[] = []) =>
    new Api({
      base: 'http://x', sitePassword: 'pw', botKey: 'bk', sleep: noSleep,
      fetchImpl: (async (url: string, init: any) => {
        seen.push({ url, init })
        return responses.shift() ?? new Response('{}', { status: 200 })
      }) as unknown as typeof fetch,
    })
  it('sends basic auth, x-user-id and x-bot-key', async () => {
    const seen: any[] = []
    await mkApi([new Response('{"a":1}')], seen).get('/api/venues', 'bot_1')
    const h = seen[0].init.headers
    expect(h.authorization).toBe('Basic ' + Buffer.from('friends:pw').toString('base64'))
    expect(h['x-user-id']).toBe('bot_1')
    expect(h['x-bot-key']).toBe('bk')
  })
  it('retries 429/5xx honouring Retry-After, returns 4xx without retry', async () => {
    const seen: any[] = []
    const r = await mkApi([new Response('{}', { status: 429, headers: { 'retry-after': '2' } }), new Response('{}', { status: 502 }), new Response('{"ok":1}')], seen).get('/x')
    expect(r.ok).toBe(true)
    expect(seen.length).toBe(3)
    const seen2: any[] = []
    const r2 = await mkApi([new Response('{"error":"Sold out"}', { status: 409 })], seen2).post('/o', 'u')
    expect(r2).toMatchObject({ ok: false, status: 409, error: 'Sold out' })
    expect(seen2.length).toBe(1)
  })
  it('retries timeouts/network errors then reports failure without throwing', async () => {
    let n = 0
    const api = new Api({ base: 'http://x', sleep: noSleep, maxAttempts: 3, fetchImpl: (async () => { n++; throw new Error('timeout') }) as unknown as typeof fetch })
    const r = await api.get('/x')
    expect(r.ok).toBe(false)
    expect(n).toBe(3)
  })
})
