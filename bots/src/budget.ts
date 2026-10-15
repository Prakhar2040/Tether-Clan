import { readJson, writeJsonAtomic, day } from './util.js'
import type { Price } from './config.js'

export interface Usage {
  input_tokens?: number
  output_tokens?: number
  input_tokens_details?: { cached_tokens?: number }
}
export class BudgetRefused extends Error {
  constructor(
    public reason: 'cap' | 'daily' | 'stopped',
    msg: string,
  ) {
    super(msg)
  }
}
interface ModelTotals {
  calls: number
  inputTokens: number
  outputTokens: number
  usd: number
}
interface Saved {
  capUsd: number
  /** Chosen on the control page; wins over config.json when present. */
  dailyCeilingUsd?: number
  spentUsd: number
  calls: number
  stopped: boolean
  byModel: Record<string, ModelTotals>
  daily: { date: string; usd: number }
}
export interface Ticket {
  id: number
  model: string
  worstUsd: number
  final: boolean
}
export interface BudgetOpts {
  file: string
  capUsd: number
  reserveUsd: number
  dailyCeilingUsd: number
  prices: Record<string, Price>
  now?: () => Date
}

/** Pure cost of one response's usage at STANDARD prices. Output includes reasoning tokens. */
export function costUsd(p: Price, u: { input: number; cached: number; output: number }): number {
  const fresh = Math.max(0, u.input - u.cached)
  return (fresh * p.input + u.cached * p.cachedInput + u.output * p.output) / 1e6
}

const round = (n: number) => Math.round(n * 1e6) / 1e6

/** Sanity limits for what the owner may type. The OpenAI key is a $10 prepaid one; this stops a
 *  typo (an extra zero) turning into a large budget. Raise it deliberately if you need more. */
export const MAX_CAP_USD = 50
export const MIN_WORKING_USD = 0.1

export class Budget {
  private s: Saved
  private pending = new Map<number, Ticket>()
  private seq = 0
  private now: () => Date
  constructor(private o: BudgetOpts) {
    this.now = o.now ?? (() => new Date())
    const saved = readJson<Partial<Saved>>(o.file, {})
    this.s = {
      capUsd: saved.capUsd ?? o.capUsd,
      ...(saved.dailyCeilingUsd !== undefined ? { dailyCeilingUsd: saved.dailyCeilingUsd } : {}),
      spentUsd: saved.spentUsd ?? 0,
      calls: saved.calls ?? 0,
      stopped: saved.stopped ?? false,
      byModel: saved.byModel ?? {},
      daily: saved.daily ?? { date: day(this.now()), usd: 0 },
    }
  }
  get capUsd() {
    return this.s.capUsd
  }
  get workingCapUsd() {
    return this.s.capUsd - this.o.reserveUsd
  }
  /** The most that may be spent on one calendar day. */
  get dailyCeilingUsd() {
    return this.s.dailyCeilingUsd ?? this.o.dailyCeilingUsd
  }
  get spentUsd() {
    return this.s.spentUsd
  }
  get stopped() {
    return this.s.stopped
  }
  get pendingUsd() {
    let t = 0
    for (const p of this.pending.values()) t += p.worstUsd
    return t
  }
  spentToday() {
    this.roll()
    return this.s.daily.usd
  }
  private roll() {
    const d = day(this.now())
    if (this.s.daily.date !== d) this.s.daily = { date: d, usd: 0 }
  }
  private save() {
    writeJsonAtomic(this.o.file, this.s)
  }
  price(model: string): Price {
    const p = this.o.prices[model]
    if (!p) throw new Error(`No price configured for model ${model}`)
    return p
  }
  /** Worst case: whole prompt uncached plus every allowed output token. */
  worstCase(model: string, promptTokens: number, maxOut: number) {
    return costUsd(this.price(model), { input: promptTokens, cached: 0, output: maxOut })
  }
  /** Reserve BEFORE a call. Throws BudgetRefused. `final` calls may use the reserve (up to the hard cap). */
  reserve(model: string, promptTokens: number, maxOut: number, final = false): Ticket {
    this.roll()
    if (this.s.stopped && !final) throw new BudgetRefused('stopped', 'budget stopped')
    const worst = this.worstCase(model, promptTokens, maxOut)
    const limit = final ? this.s.capUsd : this.workingCapUsd
    if (this.s.spentUsd + this.pendingUsd + worst > limit + 1e-12) {
      throw new BudgetRefused('cap', `call could pass the ${final ? 'hard' : 'working'} cap`)
    }
    if (!final && this.s.daily.usd + this.pendingUsd + worst > this.dailyCeilingUsd + 1e-12) {
      throw new BudgetRefused('daily', 'daily LLM ceiling reached')
    }
    const t: Ticket = { id: ++this.seq, model, worstUsd: worst, final }
    this.pending.set(t.id, t)
    return t
  }
  /** Settle a call. Missing usage means we cannot know: charge the worst case. */
  commit(t: Ticket, usage?: Usage | null): number {
    if (!this.pending.delete(t.id)) return 0
    const known = !!usage && typeof usage.input_tokens === 'number' && typeof usage.output_tokens === 'number'
    const input = known ? usage!.input_tokens! : 0
    const output = known ? usage!.output_tokens! : 0
    const cached = known ? Math.min(input, usage!.input_tokens_details?.cached_tokens ?? 0) : 0
    const usd = known ? costUsd(this.price(t.model), { input, cached, output }) : t.worstUsd
    this.roll()
    this.s.spentUsd += usd
    this.s.daily.usd += usd
    this.s.calls += 1
    const m = (this.s.byModel[t.model] ??= { calls: 0, inputTokens: 0, outputTokens: 0, usd: 0 })
    m.calls++
    m.inputTokens += input
    m.outputTokens += output
    m.usd += usd
    this.save()
    return usd
  }
  /** The request definitely never ran (rejected before processing): costs nothing. */
  release(t: Ticket) {
    this.pending.delete(t.id)
  }
  markStopped() {
    this.s.stopped = true
    this.save()
  }
  /** Owner sets the cap. The stop clears only if there is room under the working cap again. */
  setCap(usd: number) {
    this.s.capUsd = usd
    this.s.stopped = this.s.spentUsd >= this.workingCapUsd
    this.save()
  }
  /** Owner sets the hard cap and/or the daily ceiling (the control page, or `npm run budget`).
   *  Checked here, once, so every way in follows the same rules:
   *  - the cap must leave room for the reserved final report plus a little to work with;
   *  - the daily ceiling must be positive and no more than the working cap. */
  setLimits(l: { capUsd?: number; dailyCeilingUsd?: number }) {
    const cap = l.capUsd ?? this.s.capUsd
    const daily = l.dailyCeilingUsd ?? this.dailyCeilingUsd
    // Rounded: 0.5 - 0.4 is 0.09999999999999998 in floating point, which would wrongly fail the minimum.
    const working = round(cap - this.o.reserveUsd)
    if (!Number.isFinite(cap) || cap > MAX_CAP_USD) throw new Error(`The cap must be a number up to $${MAX_CAP_USD}.`)
    if (working < MIN_WORKING_USD) {
      throw new Error(`The cap must be at least $${(this.o.reserveUsd + MIN_WORKING_USD).toFixed(2)}: $${this.o.reserveUsd.toFixed(2)} is kept for the final report and at least $${MIN_WORKING_USD.toFixed(2)} is needed to work with.`)
    }
    if (!Number.isFinite(daily) || daily < 0.01) throw new Error('The daily ceiling must be at least $0.01.')
    if (daily > working + 1e-9) throw new Error(`The daily ceiling ($${daily}) cannot be more than the working budget ($${working.toFixed(2)}).`)
    this.s.capUsd = cap
    this.s.dailyCeilingUsd = daily
    this.s.stopped = this.s.spentUsd >= this.workingCapUsd
    this.save()
  }
  snapshot() {
    this.roll()
    return {
      capUsd: this.s.capUsd,
      workingCapUsd: this.workingCapUsd,
      reserveUsd: this.o.reserveUsd,
      spentUsd: round(this.s.spentUsd),
      remainingUsd: round(Math.max(0, this.s.capUsd - this.s.spentUsd)),
      dailyCeilingUsd: this.dailyCeilingUsd,
      spentTodayUsd: round(this.s.daily.usd),
      calls: this.s.calls,
      byModel: Object.fromEntries(Object.entries(this.s.byModel).map(([k, v]) => [k, { ...v, usd: round(v.usd) }])),
    }
  }
}
