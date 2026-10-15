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
export function loadConfig(file = join(ROOT, 'config.json')): Config {
  return JSON.parse(readFileSync(file, 'utf8')) as Config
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
