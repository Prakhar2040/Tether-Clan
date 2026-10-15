import { redact, sleep as realSleep } from './util.js'

export interface ApiResult<T = any> {
  ok: boolean
  status: number
  data: T
  error?: string
}
export interface ApiOpts {
  base: string
  sitePassword?: string
  botKey?: string
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  timeoutMs?: number
  maxAttempts?: number
}

/** HTTP client for the Tether API. Never throws: failures come back as {ok:false}. */
export class Api {
  private f: typeof fetch
  private sleep: (ms: number) => Promise<void>
  constructor(private o: ApiOpts) {
    this.f = o.fetchImpl ?? fetch
    this.sleep = o.sleep ?? realSleep
  }
  private headers(botId?: string, hasBody = false): Record<string, string> {
    // Only label a request as JSON when it has a body: the server rejects an empty body that
    // claims to be JSON ("Body cannot be empty when content-type is set to application/json").
    const h: Record<string, string> = hasBody ? { 'content-type': 'application/json' } : {}
    if (this.o.sitePassword) h.authorization = 'Basic ' + Buffer.from(`friends:${this.o.sitePassword}`).toString('base64')
    if (this.o.botKey) h['x-bot-key'] = this.o.botKey
    if (botId) h['x-user-id'] = botId
    return h
  }
  async request<T = any>(method: string, path: string, opts: { as?: string; body?: unknown } = {}): Promise<ApiResult<T>> {
    const max = this.o.maxAttempts ?? 5
    let last: ApiResult<T> = { ok: false, status: 0, data: undefined as T, error: 'not attempted' }
    for (let attempt = 1; attempt <= max; attempt++) {
      try {
        const res = await this.f(this.o.base.replace(/\/$/, '') + path, {
          method,
          headers: this.headers(opts.as, opts.body !== undefined),
          body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
          signal: AbortSignal.timeout(this.o.timeoutMs ?? 60000),
        })
        const text = await res.text()
        let data: any = undefined
        try {
          data = text ? JSON.parse(text) : undefined
        } catch {
          data = undefined
        }
        if (res.ok) return { ok: true, status: res.status, data }
        last = { ok: false, status: res.status, data, error: redact(String(data?.error ?? text.slice(0, 200) ?? res.status)) }
        if (res.status === 429 || res.status >= 500) {
          const ra = Number(res.headers.get('retry-after'))
          await this.sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 60000) : backoff(attempt))
          continue
        }
        return last
      } catch (e) {
        last = { ok: false, status: 0, data: undefined as T, error: redact(String((e as Error).message ?? e)) }
        await this.sleep(backoff(attempt))
      }
    }
    return last
  }
  get = <T = any>(path: string, as?: string) => this.request<T>('GET', path, { as })
  post = <T = any>(path: string, as?: string, body?: unknown) => this.request<T>('POST', path, { as, body })
}
const backoff = (n: number) => Math.min(30000, 500 * 2 ** (n - 1)) + Math.floor(Math.random() * 250)
