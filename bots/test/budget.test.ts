import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { Budget, BudgetRefused, costUsd } from '../src/budget.js'
import { cfg, tmp } from './helpers.js'

const C = cfg()
const mk = (file: string, o: Partial<{ cap: number; reserve: number; daily: number; now: () => Date }> = {}) =>
  new Budget({ file, capUsd: o.cap ?? 9, reserveUsd: o.reserve ?? 0.4, dailyCeilingUsd: o.daily ?? 100, prices: C.llm.prices, now: o.now })
const f = () => join(tmp(), 'budget.json')

describe('cost computation', () => {
  it('luna: input, cached input and output at the configured prices', () => {
    // 1M fresh in $0.10, 1M cached $0.01, 1M out $0.50
    expect(costUsd(C.llm.prices['gpt-6-luna'], { input: 2_000_000, cached: 1_000_000, output: 1_000_000 })).toBeCloseTo(0.1 + 0.01 + 0.5, 9)
  })
  it('terra: input, cached input and output at the configured prices', () => {
    expect(costUsd(C.llm.prices['gpt-5.6-terra'], { input: 2_000_000, cached: 1_000_000, output: 1_000_000 })).toBeCloseTo(2 + 0.2 + 12, 9)
  })
  it('commit computes from usage, output includes reasoning tokens as reported', () => {
    const b = mk(f())
    const t = b.reserve('gpt-5.6-terra', 1000, 500)
    const usd = b.commit(t, { input_tokens: 1000, output_tokens: 500, input_tokens_details: { cached_tokens: 400 } })
    expect(usd).toBeCloseTo((600 * 2 + 400 * 0.2 + 500 * 12) / 1e6, 12)
    expect(b.spentUsd).toBeCloseTo(usd, 12)
    expect(b.snapshot().byModel['gpt-5.6-terra'].calls).toBe(1)
  })
})

describe('pre-call refusal and boundaries', () => {
  it('refuses a call whose worst case would pass the working cap', () => {
    const b = mk(f(), { cap: 1, reserve: 0.4 }) // working 0.6
    // terra: 0.6/12e-6 = 50,000 output tokens exactly uses 0.6 (prompt 0)
    expect(() => b.reserve('gpt-5.6-terra', 0, 50_001)).toThrow(BudgetRefused)
    expect(() => b.reserve('gpt-5.6-terra', 0, 50_000)).not.toThrow() // exactly at the cap is allowed
  })
  it('counts in-flight calls (concurrency): two calls cannot both fit', () => {
    const b = mk(f(), { cap: 1, reserve: 0.4 })
    b.reserve('gpt-5.6-terra', 0, 30_000) // 0.36
    expect(() => b.reserve('gpt-5.6-terra', 0, 30_000)).toThrow(BudgetRefused) // 0.72 > 0.6
  })
  it('release frees the reservation; failed calls that still cost are charged', () => {
    const b = mk(f(), { cap: 1, reserve: 0.4 })
    const t = b.reserve('gpt-5.6-terra', 0, 30_000)
    b.release(t)
    expect(b.pendingUsd).toBe(0)
    const t2 = b.reserve('gpt-5.6-terra', 0, 30_000)
    b.commit(t2, { input_tokens: 100, output_tokens: 30_000 }) // truncated output still costs
    expect(b.spentUsd).toBeCloseTo((100 * 2 + 30_000 * 12) / 1e6, 9)
  })
  it('missing usage assumes the worst case', () => {
    const b = mk(f())
    const t = b.reserve('gpt-5.6-terra', 1000, 500)
    const worst = t.worstUsd
    expect(b.commit(t, undefined)).toBeCloseTo(worst, 12)
    const t2 = b.reserve('gpt-6-luna', 1000, 500)
    expect(b.commit(t2, {})).toBeCloseTo(t2.worstUsd, 12)
  })
  it('the final report may use the reserve but never pass the hard cap', () => {
    const b = mk(f(), { cap: 1, reserve: 0.4 })
    const t = b.reserve('gpt-5.6-terra', 0, 40_000) // 0.48
    b.commit(t, { input_tokens: 0, output_tokens: 40_000 })
    expect(() => b.reserve('gpt-5.6-terra', 0, 40_000)).toThrow() // normal: passes 0.6
    expect(() => b.reserve('gpt-5.6-terra', 0, 40_000, true)).not.toThrow() // 0.96 <= 1
    expect(() => b.reserve('gpt-5.6-terra', 0, 10_000, true)).toThrow() // 0.96+0.12 > 1
  })
})

describe('daily ceiling', () => {
  it('refuses past the daily ceiling and resets the next day', () => {
    let t = new Date('2026-10-15T10:00:00Z')
    const b = mk(f(), { daily: 0.1, now: () => t })
    const k = b.reserve('gpt-5.6-terra', 0, 8000) // 0.096
    b.commit(k, { input_tokens: 0, output_tokens: 8000 })
    try {
      b.reserve('gpt-5.6-terra', 0, 1000)
      throw new Error('should refuse')
    } catch (e) {
      expect((e as BudgetRefused).reason).toBe('daily')
    }
    t = new Date('2026-10-16T00:00:01Z')
    expect(() => b.reserve('gpt-5.6-terra', 0, 1000)).not.toThrow()
    expect(b.spentToday()).toBe(0)
  })
})

describe('persistence and hard stop', () => {
  it('survives a restart', () => {
    const file = f()
    const a = mk(file)
    a.commit(a.reserve('gpt-6-luna', 100, 100), { input_tokens: 100, output_tokens: 100 })
    const spent = a.spentUsd
    const b = mk(file)
    expect(b.spentUsd).toBe(spent)
    expect(b.snapshot().calls).toBe(1)
  })
  it('stopped state persists, refuses normal calls, and clears only when the cap is raised', () => {
    const file = f()
    const a = mk(file, { cap: 1, reserve: 0.4 })
    a.commit(a.reserve('gpt-5.6-terra', 0, 50_000), { input_tokens: 0, output_tokens: 50_000 }) // 0.6 = working cap
    a.markStopped()
    const b = mk(file, { cap: 1, reserve: 0.4 })
    expect(b.stopped).toBe(true)
    expect(() => b.reserve('gpt-6-luna', 1, 1)).toThrow(BudgetRefused)
    b.setCap(1) // same cap: still stopped
    expect(b.stopped).toBe(true)
    b.setCap(2)
    expect(b.stopped).toBe(false)
    expect(() => b.reserve('gpt-6-luna', 10, 10)).not.toThrow()
  })
  it('never exceeds the cap under many concurrent reservations', () => {
    const b = mk(f(), { cap: 1, reserve: 0.4 })
    let granted = 0
    for (let i = 0; i < 100; i++) {
      try {
        b.reserve('gpt-5.6-terra', 0, 5000) // 0.06 each -> at most 10
        granted++
      } catch {
        /* refused */
      }
    }
    expect(granted).toBe(10)
    expect(b.pendingUsd).toBeLessThanOrEqual(0.6 + 1e-9)
  })
})
