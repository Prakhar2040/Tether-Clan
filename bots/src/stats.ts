import { appendFileSync, existsSync, readFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

export interface LogEntry {
  at: string
  bot: string
  role: 'member' | 'host'
  action: string
  ok: boolean
  detail: string
  usd?: number
  /** mistakes only: statuses that count as handled, and what the server answered */
  expected?: number[]
  status?: number | null
}

export class ActionLog {
  entries: LogEntry[] = []
  constructor(private file: string | null, load = true) {
    if (file) mkdirSync(dirname(file), { recursive: true })
    if (file && load && existsSync(file)) {
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (!line.trim()) continue
        try {
          this.entries.push(JSON.parse(line))
        } catch {
          /* skip a torn line */
        }
      }
    }
  }
  add(e: LogEntry) {
    this.entries.push(e)
    if (this.file) appendFileSync(this.file, JSON.stringify(e) + '\n')
  }
}

const FUNNEL_ACTIONS: Record<string, string> = {
  browse: 'browsed',
  open_event: 'openedEvent',
  join_community: 'joinedCommunity',
  book: 'booked',
  pay: 'paid',
  react: 'reacted',
  vote: 'voted',
}
export const FUNNEL_KEYS = ['active', 'browsed', 'openedEvent', 'joinedCommunity', 'booked', 'paid', 'reacted', 'voted'] as const
export type Funnel = Record<(typeof FUNNEL_KEYS)[number], number>

export function funnelOf(entries: LogEntry[]): Funnel {
  const f = Object.fromEntries(FUNNEL_KEYS.map((k) => [k, 0])) as Funnel
  const active = new Set<string>()
  for (const e of entries) {
    if (e.role !== 'member' || !e.ok) continue
    const k = FUNNEL_ACTIONS[e.action]
    if (!k) continue
    ;(f as Record<string, number>)[k]++
    active.add(e.bot)
  }
  f.active = active.size
  return f
}

export interface MistakeCount {
  total: number
  handled: number
  unexpected: number
}
export function mistakesOf(entries: LogEntry[], now: Date) {
  const since = now.getTime() - 86400000
  const byType: Record<string, MistakeCount> = {}
  const last24h: MistakeCount = { total: 0, handled: 0, unexpected: 0 }
  let total = 0
  let handled = 0
  for (const e of entries) {
    if (!e.action.startsWith('mistake:')) continue
    const t = (byType[e.action.slice(8)] ??= { total: 0, handled: 0, unexpected: 0 })
    t.total++
    total++
    if (e.ok) {
      t.handled++
      handled++
    } else t.unexpected++
    if (Date.parse(e.at) > since) {
      last24h.total++
      if (e.ok) last24h.handled++
      else last24h.unexpected++
    }
  }
  return { total, handledCorrectly: handled, unexpected: total - handled, byType, last24h }
}

export function computeStats(entries: LogEntry[], now: Date) {
  const since = now.getTime() - 86400000
  const recent = entries.filter((e) => Date.parse(e.at) > since)
  const count = (a: string) => entries.filter((e) => e.action === a && e.ok).length
  const errs = entries.filter((e) => !e.ok)
  return {
    mistakes: mistakesOf(entries, now),
    funnel: { last24h: funnelOf(recent), total: funnelOf(entries) },
    hosts: {
      eventsCreated: count('event_create'),
      postsCreated: count('post_create'),
      communitiesCreated: count('community_create'),
      rejectedByJudge: count('judge_reject'),
    },
    errors: {
      last24h: recent.filter((e) => !e.ok).length,
      recent: errs.slice(-10).reverse().map((e) => ({ at: e.at, bot: e.bot, action: e.action, message: e.detail })),
    },
    recentActions: entries
      .filter((e) => e.ok)
      .slice(-50)
      .reverse()
      .map((e) => ({ at: e.at, bot: e.bot, role: e.role, action: e.action, detail: e.detail })),
  }
}

/** Compact aggregates for the judge's report: counts and a few anomalies, never raw logs. */
export function compactForReport(entries: LogEntry[], now: Date) {
  const s = computeStats(entries, now)
  const byAction: Record<string, { ok: number; fail: number }> = {}
  const failByMsg = new Map<string, number>()
  const perBot = new Map<string, number>()
  const titles = new Map<string, number>()
  const rejects: string[] = []
  for (const e of entries) {
    const a = (byAction[e.action] ??= { ok: 0, fail: 0 })
    e.ok ? a.ok++ : a.fail++
    if (!e.ok) failByMsg.set(`${e.action}: ${e.detail.slice(0, 80)}`, (failByMsg.get(`${e.action}: ${e.detail.slice(0, 80)}`) ?? 0) + 1)
    perBot.set(e.bot, (perBot.get(e.bot) ?? 0) + 1)
    if (e.action === 'event_create' || e.action === 'post_create') titles.set(e.detail.slice(0, 80), (titles.get(e.detail.slice(0, 80)) ?? 0) + 1)
    if (e.action === 'judge_reject' && rejects.length < 5) rejects.push(e.detail.slice(0, 160))
  }
  const win = (d: number) => entries.filter((e) => Date.parse(e.at) > now.getTime() - d * 86400000)
  const idle = [...perBot.entries()].filter(([, n]) => n <= 1).map(([b]) => b)
  return {
    funnel: s.funnel,
    hosts: s.hosts,
    actionsByType: byAction,
    topErrors: [...failByMsg.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([m, n]) => ({ message: m, count: n })),
    repeatedContent: [...titles.entries()].filter(([, n]) => n > 1).slice(0, 5).map(([t, n]) => ({ text: t, count: n })),
    judgeRejectionSamples: rejects,
    botsWithAlmostNoActivity: idle.slice(0, 10),
    actionsLast24h: win(1).length,
  }
}
