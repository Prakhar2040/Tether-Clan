import { describe, expect, it, vi } from 'vitest'
import { Api } from '../src/api.js'
import { Engine } from '../src/engine.js'
import { startMock } from '../src/mock.js'
import { dryCast } from '../src/personas.js'
import { funnelOf, mistakesOf, type LogEntry } from '../src/stats.js'
import { readJson } from '../src/util.js'
import { cfg, noSleep, testPaths } from './helpers.js'

const TYPES = [
  'abandon_checkout', 'late_payment', 'double_tap_book', 'double_tap_pay', 'stale_sold_out', 'typo_quantity',
  'already_member', 'curious_poke', 'unknown_event', 'vote_twice', 'host_typo',
] as const
type T = (typeof TYPES)[number]

/** Only `only` is switched on (probability 1); everything else off. late_payment needs abandon_checkout. */
const only = (...on: T[]) => (c: ReturnType<typeof cfg>) => {
  const m: any = { scale: 1 }
  for (const t of TYPES) m[t] = on.includes(t) ? 1 : 0
  c.mistakes = m
  c.hostRates.eventsPerWeek = 14
  c.funnel.payCompletes = 1
}

type Rewrite = (url: URL, init: any, res: Response, state: Map<string, number>) => Promise<Response | null> | Response | null
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

async function run(over: (c: ReturnType<typeof cfg>) => void, opts: { rewrite?: Rewrite; hours?: number; soldOut?: boolean; seed?: string } = {}) {
  // A fixed wall clock: the dry clock starts at Date.now(), and a few seconds of drift can move a session across a tick.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-15T03:00:00Z'))
  const mock = await startMock(0, { botKey: 'bk', password: 'pw' })
  if (opts.soldOut) mock.events.push({ id: 'e_full', title: 'Full pottery night', pricePaise: 0, status: 'sold_out', tags: ['pottery'], score: 4, venue: { areaName: 'Indiranagar' } })
  const c = cfg(over)
  const paths = testPaths()
  const state = new Map<string, number>()
  const fetchImpl = (async (url: string, init: any) => {
    const res = await fetch(url, init)
    const alt = opts.rewrite ? await opts.rewrite(new URL(url), init, res, state) : null
    return alt ?? res
  }) as unknown as typeof fetch
  const api = new Api({ base: mock.url, sitePassword: 'pw', botKey: 'bk', sleep: noSleep, fetchImpl })
  const eng = new Engine({ cfg: c, paths, mode: 'dry', api, llm: null, budget: null, personas: dryCast(c), hours: 24 * 14, speed: 1e12, sleep: noSleep, seed: opts.seed })
  await eng.run()
  await mock.close()
  vi.useRealTimers()
  return { eng, paths, mock, entries: eng.log.entries }
}
const of = (entries: LogEntry[], t: string) => entries.filter((e) => e.action === `mistake:${t}`)

const HANDLED: Record<T, { on: T[]; soldOut?: boolean }> = {
  abandon_checkout: { on: ['abandon_checkout'] },
  late_payment: { on: ['abandon_checkout', 'late_payment'] },
  double_tap_book: { on: ['double_tap_book'] },
  double_tap_pay: { on: ['double_tap_pay'] },
  stale_sold_out: { on: ['stale_sold_out'], soldOut: true },
  typo_quantity: { on: ['typo_quantity'] },
  already_member: { on: ['already_member'] },
  curious_poke: { on: ['curious_poke'] },
  unknown_event: { on: ['unknown_event'] },
  vote_twice: { on: ['vote_twice'] },
  host_typo: { on: ['host_typo'] },
}

describe('mistakes handled by the mock', () => {
  for (const t of TYPES) {
    it(`${t} occurs and the server's answer is the expected one`, async () => {
      const { entries } = await run(only(...HANDLED[t].on), { soldOut: HANDLED[t].soldOut })
      const es = of(entries, t)
      expect(es.length, t).toBeGreaterThan(0)
      expect(es.every((e) => e.ok), JSON.stringify(es.filter((e) => !e.ok).slice(0, 2))).toBe(true)
      for (const e of es) {
        expect(Array.isArray(e.expected)).toBe(true)
        expect(e.status === null || typeof e.status === 'number').toBe(true)
      }
      if (t === 'abandon_checkout') expect(es.every((e) => e.expected!.length === 0 && e.status === null)).toBe(true)
      else expect(es.every((e) => e.expected!.includes(e.status as number))).toBe(true)
    }, 60000)
  }
})

describe('unexpected server answers are real errors', () => {
  const cases: [T, Rewrite][] = [
    ['typo_quantity', (_u, _i, res) => (res.status === 400 ? json(500, { error: 'boom' }) : null)],
    ['host_typo', (_u, _i, res) => (res.status === 400 ? json(201, { id: 'e_oops' }) : null)],
    ['already_member', (u, _i, res) => (u.pathname.endsWith('/join') && res.status === 200 ? json(500, { error: 'boom' }) : null)],
    ['double_tap_book', (u, _i, res) => (/\/orders$/.test(u.pathname) && res.status === 200 ? json(201, { id: 'ord_different', state: 'held' }) : null)],
    ['double_tap_pay', async (u, _i, res) => (/\/pay$/.test(u.pathname) && res.status === 200 && (await res.clone().json()).already === true ? json(200, { already: false }) : null)],
    ['curious_poke', (u, i, res) => (res.status === 403 && /\/events$/.test(u.pathname) ? json(201, { id: 'e_x' }) : null)],
    ['unknown_event', (u, _i, res) => (res.status === 404 && u.pathname.includes('evt_nope_') ? json(500, { error: 'kaboom' }) : null)],
    ['stale_sold_out', (u, i, res) => (res.status === 409 && /\/orders$/.test(u.pathname) ? json(500, { error: 'boom' }) : null)],
    ['late_payment', (u, _i, res) => (/\/pay$/.test(u.pathname) ? json(404, { error: 'nothing' }) : null)],
    ['vote_twice', (u, i, res, st) => {
      if (!/\/vote\//.test(u.pathname)) return null
      const k = `${i.headers['x-user-id']}${u.pathname.split('/vote/')[0]}`
      st.set(k, (st.get(k) ?? 0) + 1)
      return st.get(k)! > 1 ? json(500, { error: 'boom' }) : null
    }],
  ]
  for (const [t, rewrite] of cases) {
    it(`${t}: a wrong answer is ok=false, detail says expected/got, and counts into errors`, async () => {
      const on = HANDLED[t].on
      const { entries, eng, paths } = await run(only(...on), { rewrite, soldOut: HANDLED[t].soldOut })
      const bad = of(entries, t).filter((e) => !e.ok)
      expect(bad.length, t).toBeGreaterThan(0)
      expect(bad[0].detail).toMatch(/^expected [\d/]+, got \d+/)
      expect(bad[0].status).not.toBeNull()
      const s = readJson<any>(paths.status, null)
      expect(s.mistakes.unexpected).toBeGreaterThanOrEqual(bad.length)
      expect(s.mistakes.byType[t].unexpected).toBe(bad.length)
      expect(s.errors.recent.some((e: any) => e.action === `mistake:${t}`)).toBe(true)
      expect(eng.log.entries.filter((e) => !e.ok).length).toBeGreaterThanOrEqual(bad.length)
    }, 60000)
  }
  it('a 500 detail carries the server error text', async () => {
    const { entries } = await run(only('unknown_event'), { rewrite: (u, _i, res) => (res.status === 404 && u.pathname.includes('evt_nope_') ? json(500, { error: 'kaboom db down' }) : null) })
    const bad = of(entries, 'unknown_event').find((e) => !e.ok)!
    expect(bad.detail).toContain('expected 404, got 500')
    expect(bad.detail).toContain('kaboom db down')
  }, 60000)
})

describe('scale, determinism and status', () => {
  const seq = (es: LogEntry[]) => es.map((e) => `${e.bot}|${e.action}|${e.ok}|${e.detail}|${e.status ?? ''}`)
  it('scale 0 means no mistakes and the same funnel as before the feature', async () => {
    const a = await run((c) => (c.mistakes!.scale = 0))
    const b = await run((c) => delete c.mistakes)
    expect(a.entries.some((e) => e.action.startsWith('mistake:'))).toBe(false)
    expect(funnelOf(a.entries)).toEqual(funnelOf(b.entries))
    expect(seq(a.entries)).toEqual(seq(b.entries))
    expect(a.mock.hits.length).toBe(b.mock.hits.length)
    expect(readJson<any>(a.paths.status, null).mistakes).toEqual({ total: 0, handledCorrectly: 0, unexpected: 0, byType: {}, last24h: { total: 0, handled: 0, unexpected: 0 } })
  }, 60000)
  it('the default rates produce mistakes, reproducibly for a seed', async () => {
    const a = await run(() => {}, { seed: 's1' })
    const b = await run(() => {}, { seed: 's1' })
    const n = a.entries.filter((e) => e.action.startsWith('mistake:')).length
    expect(n).toBeGreaterThan(0)
    expect(seq(a.entries)).toEqual(seq(b.entries))
    const c2 = await run(() => {}, { seed: 's2' })
    expect(seq(c2.entries)).not.toEqual(seq(a.entries))
  }, 60000)
  it('status.mistakes has the exact shape and counts match the log', async () => {
    const { entries, paths } = await run(() => {})
    const s = readJson<any>(paths.status, null)
    const ms = entries.filter((e) => e.action.startsWith('mistake:'))
    expect(Object.keys(s.mistakes).sort()).toEqual(['byType', 'handledCorrectly', 'last24h', 'total', 'unexpected'])
    expect(s.mistakes.total).toBe(ms.length)
    expect(s.mistakes.handledCorrectly).toBe(ms.filter((e) => e.ok).length)
    expect(s.mistakes.unexpected).toBe(ms.filter((e) => !e.ok).length)
    expect(s.mistakes.handledCorrectly + s.mistakes.unexpected).toBe(s.mistakes.total)
    for (const [k, v] of Object.entries<any>(s.mistakes.byType)) {
      expect(Object.keys(v).sort()).toEqual(['handled', 'total', 'unexpected'])
      expect(v.total).toBe(ms.filter((e) => e.action === `mistake:${k}`).length)
    }
    expect(Object.keys(s.mistakes.last24h).sort()).toEqual(['handled', 'total', 'unexpected'])
  }, 60000)
  it('mistakesOf splits handled/unexpected and a 24h window', () => {
    const now = new Date('2026-01-10T00:00:00Z')
    const e = (action: string, ok: boolean, at: string): LogEntry => ({ at, bot: 'b', role: 'member', action, ok, detail: '' })
    const r = mistakesOf(
      [e('mistake:vote_twice', true, '2026-01-09T12:00:00Z'), e('mistake:vote_twice', false, '2026-01-09T13:00:00Z'), e('mistake:host_typo', true, '2026-01-01T00:00:00Z'), e('book', false, '2026-01-09T13:00:00Z')],
      now,
    )
    expect(r).toEqual({
      total: 3, handledCorrectly: 2, unexpected: 1,
      byType: { vote_twice: { total: 2, handled: 1, unexpected: 1 }, host_typo: { total: 1, handled: 1, unexpected: 0 } },
      last24h: { total: 2, handled: 1, unexpected: 1 },
    })
  })
})
