import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { Budget, BudgetRefused, MAX_CAP_USD } from '../src/budget.js'
import { cfg, tmp } from './helpers.js'

/* Setting the cap and the daily ceiling from the control page (or `npm run budget`) goes through
   setLimits, so these are the rules for every way in. */

const C = cfg()
const mk = (file: string, o: { cap?: number; daily?: number } = {}) =>
  new Budget({ file, capUsd: o.cap ?? 9, reserveUsd: 0.4, dailyCeilingUsd: o.daily ?? 0.6, prices: C.llm.prices })
const f = () => join(tmp(), 'budget.json')

describe('setLimits', () => {
  it('saves a cap and a daily ceiling, and a fresh Budget (the next run) reads them back', () => {
    const file = f()
    mk(file).setLimits({ capUsd: 3, dailyCeilingUsd: 0.25 })
    const next = mk(file) // config says 9 and 0.6; the saved choice wins
    expect(next.capUsd).toBe(3)
    expect(next.dailyCeilingUsd).toBe(0.25)
    expect(next.workingCapUsd).toBeCloseTo(2.6)
  })

  it('changes one without disturbing the other', () => {
    const file = f()
    const b = mk(file)
    b.setLimits({ dailyCeilingUsd: 0.3 })
    expect(b.capUsd).toBe(9)
    b.setLimits({ capUsd: 2 })
    expect(b.dailyCeilingUsd).toBe(0.3)
  })

  it('applies the saved daily ceiling to real spending decisions, not just the display', () => {
    const file = f()
    const b = mk(file, { daily: 100 })
    b.setLimits({ dailyCeilingUsd: 0.01 })
    // a call whose worst case is well over a cent is refused for the day, while the cap has plenty of room
    expect(() => b.reserve('gpt-5.6-terra', 5000, 1000)).toThrow(BudgetRefused)
    try {
      b.reserve('gpt-5.6-terra', 5000, 1000)
    } catch (e) {
      expect((e as BudgetRefused).reason).toBe('daily')
    }
  })

  it('refuses a cap that leaves nothing to work with after the reserved $0.40', () => {
    const b = mk(f())
    expect(() => b.setLimits({ capUsd: 0.4 })).toThrow(/at least/)
    expect(() => b.setLimits({ capUsd: 0.45 })).toThrow(/at least/)
    // $0.50 is the smallest cap that works: $0.10 to spend after the reserve (floating-point safe)
    expect(() => b.setLimits({ capUsd: 0.5, dailyCeilingUsd: 0.1 })).not.toThrow()
  })

  it('will not lower the cap beneath the daily ceiling already in force', () => {
    const b = mk(f()) // daily ceiling 0.6
    expect(() => b.setLimits({ capUsd: 0.5 })).toThrow(/daily ceiling .* cannot be more than/)
    expect(b.capUsd).toBe(9)
  })

  it('refuses typos: absurd caps, non-numbers, and a daily ceiling above the working budget', () => {
    const b = mk(f())
    expect(() => b.setLimits({ capUsd: MAX_CAP_USD + 1 })).toThrow(/up to/)
    expect(() => b.setLimits({ capUsd: Number.NaN })).toThrow()
    expect(() => b.setLimits({ capUsd: 3, dailyCeilingUsd: 5 })).toThrow(/cannot be more than/)
    expect(() => b.setLimits({ dailyCeilingUsd: 0 })).toThrow(/at least \$0\.01/)
    expect(b.capUsd).toBe(9) // nothing was half-applied
    expect(b.dailyCeilingUsd).toBe(0.6)
  })

  // 300,000 Luna output tokens cost $0.15 at $0.50 per million.
  const spendFifteenCents = (b: Budget) => {
    const t = b.reserve('gpt-6-luna', 100, 300_000)
    b.commit(t, { input_tokens: 100, output_tokens: 300_000 })
    expect(b.spentUsd).toBeCloseTo(0.15, 3)
  }

  it('stays stopped when the new cap still leaves less working budget than has been spent', () => {
    const b = mk(f())
    spendFifteenCents(b)
    b.markStopped()
    b.setLimits({ capUsd: 0.5, dailyCeilingUsd: 0.05 }) // working budget $0.10, spent $0.15
    expect(b.stopped).toBe(true)
  })

  it('clears the stop when the new cap gives room again', () => {
    const b = mk(f())
    spendFifteenCents(b)
    b.markStopped()
    b.setLimits({ capUsd: 3 })
    expect(b.stopped).toBe(false)
  })
})
