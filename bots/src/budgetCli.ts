import { Budget } from './budget.js'
import { loadConfig, paths } from './config.js'

/* npm run budget                                     show spend
   npm run budget -- --cap 3 --yes-i-understand       set the hard cap
   npm run budget -- --daily 0.5 --yes-i-understand   set the daily ceiling
   Both may be given together. The control page runs exactly this, so the rules are in one place. */

const cfg = loadConfig()
const p = paths()
const b = new Budget({ file: p.budget, capUsd: cfg.budget.capUsd, reserveUsd: cfg.budget.reserveUsd, dailyCeilingUsd: cfg.budget.dailyCeilingUsd, prices: cfg.llm.prices })

function numberAfter(flag: string): number | undefined {
  const i = process.argv.indexOf(flag)
  if (i < 0) return undefined
  const n = Number(process.argv[i + 1])
  if (!Number.isFinite(n) || n <= 0) {
    console.error(`Give a positive dollar amount: ${flag} 3`)
    process.exit(1)
  }
  return n
}

const cap = numberAfter('--cap')
const daily = numberAfter('--daily')
if (cap !== undefined || daily !== undefined) {
  if (!process.argv.includes('--yes-i-understand')) {
    const what = [cap !== undefined ? `the hard spending cap to $${cap}` : '', daily !== undefined ? `the daily ceiling to $${daily}` : ''].filter(Boolean).join(' and ')
    console.error(`Refusing: this changes ${what}. Re-run with --yes-i-understand to confirm.`)
    process.exit(2)
  }
  try {
    b.setLimits({ ...(cap !== undefined ? { capUsd: cap } : {}), ...(daily !== undefined ? { dailyCeilingUsd: daily } : {}) })
  } catch (e) {
    console.error(String((e as Error).message))
    process.exit(1)
  }
  console.log(`Limits saved: cap $${b.capUsd}, daily ceiling $${b.dailyCeilingUsd}. ${b.stopped ? 'Still stopped: spend is at or above the new working cap.' : 'Runner may start.'}`)
}
const s = b.snapshot()
console.log(`Spent $${s.spentUsd.toFixed(4)} of $${s.capUsd} (working cap $${s.workingCapUsd.toFixed(2)}, reserve $${s.reserveUsd}); today $${s.spentTodayUsd.toFixed(4)} of $${s.dailyCeilingUsd}/day; ${s.calls} calls; ${b.stopped ? 'STOPPED' : 'ok'}`)
for (const [m, v] of Object.entries(s.byModel)) console.log(`  ${m}: ${v.calls} calls, ${v.inputTokens} in, ${v.outputTokens} out, $${v.usd.toFixed(4)}`)
