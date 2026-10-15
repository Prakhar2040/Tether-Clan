import { join } from 'node:path'
import { Api } from './api.js'
import { Budget } from './budget.js'
import { loadConfig, loadEnv, paths, ROOT } from './config.js'
import { Engine, summary } from './engine.js'
import { startMock } from './mock.js'
import { OpenAIClient } from './openai.js'
import { dryCast, loadOrCreatePersonas } from './personas.js'
import { redact } from './util.js'

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const flag = (n: string) => process.argv.includes(`--${n}`)

async function main() {
  loadEnv()
  const cfg = loadConfig()
  const dry = flag('dry')
  const p = paths()
  if (dry) {
    // Dry runs keep their log and runtime separate from a live run's.
    const d = join(ROOT, 'state', 'dry')
    p.log = join(d, 'log.jsonl')
    p.runtime = join(d, 'runtime.json')
  }
  let mock: Awaited<ReturnType<typeof startMock>> | null = null
  let base = arg('api') ?? process.env.API_BASE ?? 'http://localhost:8085'
  if (flag('mock')) {
    mock = await startMock()
    base = mock.url
    console.log(`Mock API at ${base}`)
  }
  const api = new Api({ base, sitePassword: process.env.SITE_PASSWORD, botKey: process.env.BOT_API_KEY })

  let llm = null as OpenAIClient | null
  let budget: Budget | null = null
  if (!dry) {
    const key = process.env.OPENAI_API_KEY
    if (!key) throw new Error('OPENAI_API_KEY is not set in bots/.env (use `npm run dry` for a free run)')
    budget = new Budget({ file: p.budget, capUsd: cfg.budget.capUsd, reserveUsd: cfg.budget.reserveUsd, dailyCeilingUsd: cfg.budget.dailyCeilingUsd, prices: cfg.llm.prices })
    if (budget.stopped) {
      console.error(`Budget stopped (spent $${budget.spentUsd.toFixed(2)} of cap $${budget.capUsd}). Raise it with: npm run budget -- --cap <usd> --yes-i-understand`)
      process.exit(3)
    }
    llm = new OpenAIClient({ apiKey: key, cfg, budget })
  }
  const personas = dry ? dryCast(cfg) : (await loadOrCreatePersonas(p.personas, cfg, llm)).personas
  const hours = dry ? Number(arg('hours') ?? 72) : undefined
  const speed = dry ? Number(arg('speed') ?? cfg.dry.defaultSpeed) : undefined
  const engine = new Engine({ cfg, paths: p, mode: dry ? 'dry' : 'live', api, llm, budget, personas, hours, speed })
  process.on('SIGINT', () => {
    console.log('\nStopping after the current tick (writing control stop)...')
    import('node:fs').then(({ writeFileSync, mkdirSync }) => {
      mkdirSync(p.state, { recursive: true })
      writeFileSync(p.control, JSON.stringify({ command: 'stop', at: new Date().toISOString() }))
    })
  })
  console.log(`Starting ${dry ? 'DRY' : 'LIVE'} run against ${base} with ${cfg.members} members and ${cfg.hosts} hosts`)
  const why = await engine.run()
  if (dry) console.log('\n' + summary(engine, hours!, cfg.members))
  console.log(`Ended: ${why}`)
  if (mock) await mock.close()
  process.exit(why === 'refused' ? 3 : 0)
}
main().catch((e) => {
  console.error(redact(String(e?.message ?? e)))
  process.exit(1)
})
