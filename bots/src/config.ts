import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export type ModelCfg = { model: string; effort: string; maxOutputTokens: number }
export type Price = { input: number; cachedInput: number; output: number }
export interface Config {
  members: number
  hosts: number
  seed: string
  tickSeconds: number
  dry: { tickMinutes: number; defaultSpeed: number }
  /** Live runs normally follow the real clock (speed 1). A speed above 1 makes a live run
   *  (real AI, real spend) cover that many simulated minutes per real minute, so a short test
   *  shows days of behaviour. Set it in config.local.json, not here. */
  live?: { speed?: number; tickMinutes?: number }
  funnel: {
    browse: number
    openEvent: number
    joinCommunity: number
    bookPerActiveDay: number
    paidMultiplierAt700: number
    freeBoost: number
    interestBoost: number
    payCompletes: number
    react: number
    vote: number
    sessionsPerDay: [number, number]
    qty2Chance: number
  }
  /** Human mistakes: each a probability, `scale` multiplies all (0 = none). */
  mistakes?: {
    scale: number
    abandon_checkout: number
    late_payment: number
    double_tap_book: number
    double_tap_pay: number
    stale_sold_out: number
    typo_quantity: number
    already_member: number
    curious_poke: number
    unknown_event: number
    vote_twice: number
    host_typo: number
  }
  hostRates: {
    eventsPerWeek: number
    postEveryDays: number
    pollShare: number
    newCommunityPerMonth: number
    prices: number[]
    capacities: number[]
  }
  personas: { activityMin: number; activityMax: number }
  llm: {
    writer: ModelCfg
    judge: ModelCfg
    reportMaxOutputTokens: number
    castMaxOutputTokens: number
    flex: boolean
    consideredPerDay: number
    timeoutMs: number
    prices: Record<string, Price>
  }
  budget: { capUsd: number; reserveUsd: number; dailyCeilingUsd: number }
  reports: { everyRuntimeHours: number }
}
/** Objects merge key by key; anything else (numbers, strings, arrays) is replaced. */
function merge(base: any, over: any): any {
  if (over === null || typeof over !== 'object' || Array.isArray(over)) return over
  const out = { ...(base ?? {}) }
  for (const k of Object.keys(over)) out[k] = merge(out[k], over[k])
  return out
}

/** config.json, with config.local.json (gitignored) laid over it when present: the place for
 *  one-off settings such as a fast live test, so the shared file never changes. */
export function loadConfig(file = join(ROOT, 'config.json'), local = join(dirname(file), 'config.local.json')): Config {
  const base = JSON.parse(readFileSync(file, 'utf8'))
  return (existsSync(local) ? merge(base, JSON.parse(readFileSync(local, 'utf8'))) : base) as Config
}
/** Minimal .env loader (no dependency). Never prints values. */
export function loadEnv(file = join(ROOT, '.env')): void {
  if (!existsSync(file)) return
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (line.trim().startsWith('#')) continue
    const m = /^\s*([A-Z_]+)\s*=\s*(.*)\s*$/.exec(line)
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '')
  }
}
export const paths = (root = ROOT) => ({
  state: join(root, 'state'),
  control: join(root, 'state', 'control.json'),
  status: join(root, 'state', 'status.json'),
  budget: join(root, 'state', 'budget.json'),
  personas: join(root, 'state', 'personas.json'),
  runtime: join(root, 'state', 'runtime.json'),
  log: join(root, 'state', 'log.jsonl'),
  reports: join(root, 'reports'),
})
export type Paths = ReturnType<typeof paths>
