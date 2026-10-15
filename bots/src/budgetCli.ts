import { Budget } from './budget.js'
import { loadConfig, paths } from './config.js'

const cfg = loadConfig()
const p = paths()
const b = new Budget({ file: p.budget, capUsd: cfg.budget.capUsd, reserveUsd: cfg.budget.reserveUsd, dailyCeilingUsd: cfg.budget.dailyCeilingUsd, prices: cfg.llm.prices })
const i = process.argv.indexOf('--cap')
if (i >= 0) {
  const cap = Number(process.argv[i + 1])
  if (!Number.isFinite(cap) || cap <= 0) {
    console.error('Give a positive dollar amount: --cap 12')
    process.exit(1)
  }
  if (!process.argv.includes('--yes-i-understand')) {
    console.error(`Refusing: this changes the hard spending cap to $${cap}. Re-run with --yes-i-understand to confirm.`)
    process.exit(2)
  }
  b.setCap(cap)
  console.log(`Cap set to $${cap}. ${b.stopped ? 'Still stopped: spend is at or above the new working cap.' : 'Runner may start again.'}`)
}
const s = b.snapshot()
console.log(`Spent $${s.spentUsd.toFixed(4)} of $${s.capUsd} (working cap $${s.workingCapUsd.toFixed(2)}, reserve $${s.reserveUsd}); today $${s.spentTodayUsd.toFixed(4)} of $${s.dailyCeilingUsd}/day; ${s.calls} calls; ${b.stopped ? 'STOPPED' : 'ok'}`)
for (const [m, v] of Object.entries(s.byModel)) console.log(`  ${m}: ${v.calls} calls, ${v.inputTokens} in, ${v.outputTokens} out, $${v.usd.toFixed(4)}`)
