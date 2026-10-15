import { describe, expect, it } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { Api } from '../src/api.js'
import { Budget } from '../src/budget.js'
import { Engine } from '../src/engine.js'
import { startMock } from '../src/mock.js'
import { OpenAIClient } from '../src/openai.js'
import { dryCast, loadOrCreatePersonas } from '../src/personas.js'
import { funnelOf } from '../src/stats.js'
import { readJson, redact, writeJsonAtomic } from '../src/util.js'
import { cfg, fakeOpenAI, noSleep, testPaths } from './helpers.js'

describe('personas', () => {
  it('are deterministic, unique, well formed, and ~90/10', () => {
    const c = cfg()
    const a = dryCast(c)
    const b = dryCast(c)
    expect(a).toEqual(b)
    expect(a.length).toBe(50)
    expect(new Set(a.map((p) => p.name)).size).toBe(50)
    expect(a.filter((p) => p.role === 'host').length).toBe(5)
    for (const p of a) {
      expect(p.initials).toMatch(/^[A-Z]{1,2}$/)
      expect(p.color).toMatch(/^#[0-9A-F]{6}$/)
      expect(p.interests.length).toBeGreaterThan(0)
    }
    expect(dryCast(cfg((x) => (x.seed = 'other'))).map((p) => p.name)).not.toEqual(a.map((p) => p.name))
  })
  it('are cached in the personas file and reused', async () => {
    const p = testPaths()
    const f1 = await loadOrCreatePersonas(p.personas, cfg(), null)
    expect(existsSync(p.personas)).toBe(true)
    const f2 = await loadOrCreatePersonas(p.personas, cfg((x) => (x.seed = 'changed')), null)
    expect(f2.personas).toEqual(f1.personas)
  })
  it('Luna cast is requested as structured output and topped up', async () => {
    const f = fakeOpenAI({ replies: { cast: () => ({ people: [{ name: 'Test Person', interests: ['yoga'], area: 'HSR Layout', priceSensitivity: 0.4, activity: 0.7 }] }) } })
    const c = cfg()
    const p = testPaths()
    const llm = new OpenAIClient({ apiKey: 'sk-x-1234567890', cfg: c, budget: new Budget({ file: p.budget, capUsd: 9, reserveUsd: 0.4, dailyCeilingUsd: 5, prices: c.llm.prices }), fetchImpl: f.fetchImpl, sleep: noSleep })
    const file = await loadOrCreatePersonas(p.personas, c, llm)
    expect(file.source).toBe('luna')
    expect(file.personas.length).toBe(50)
    expect(file.personas[0].name).toBe('Test Person')
    expect(f.calls[0].body.model).toBe('gpt-6-luna')
  })
})

async function setup(over: (c: ReturnType<typeof cfg>) => void = () => {}, opts: { llm?: boolean; budgetCap?: number; botKey?: string } = {}) {
  const mock = await startMock(0, { botKey: 'bk', password: 'pw' })
  const c = cfg(over)
  const paths = testPaths()
  const api = new Api({ base: mock.url, sitePassword: 'pw', botKey: 'bk', sleep: noSleep })
  const budget = new Budget({ file: paths.budget, capUsd: opts.budgetCap ?? 9, reserveUsd: c.budget.reserveUsd, dailyCeilingUsd: 100, prices: c.llm.prices })
  const fake = fakeOpenAI({ replies: opts.llm ? undefined : undefined })
  const llm = opts.llm ? new OpenAIClient({ apiKey: 'sk-test-1234567890', cfg: c, budget, fetchImpl: fake.fetchImpl, sleep: noSleep }) : null
  return { mock, c, paths, api, budget, llm, fake }
}

describe('dry run end to end against the mock server', () => {
  it('touches every endpoint, with bot headers, and matches the funnel within tolerance', async () => {
    const { mock, c, paths, api } = await setup()
    const eng = new Engine({ cfg: c, paths, mode: 'dry', api, llm: null, budget: null, personas: dryCast(c), hours: 24 * 21, speed: 1e12, sleep: noSleep })
    await eng.run()
    const seen = new Set(mock.hits.map((h) => `${h.method} ${h.path}`))
    const has = (s: string) => expect([...seen].some((x) => x.includes(s)), s).toBe(true)
    for (const s of ['POST /api/bots/people', 'GET /api/venues', 'GET /api/search', 'GET /api/communities', 'POST /api/communities', '/events', '/posts', '/join', '/orders', '/pay', '/reactions/', '/vote/', 'GET /api/orders']) has(s)
    expect(mock.hits.every((h) => h.auth)).toBe(true)
    expect(mock.people.size).toBe(50)
    // members act as themselves
    expect(mock.hits.filter((h) => h.path === '/api/search').every((h) => h.user?.startsWith('bot-m'))).toBe(true)
    // hosts created things the server accepted
    expect(mock.events.length).toBeGreaterThan(2)
    // funnel: per browse session (sessions/day ~1.5 -> per-session rates are rate/1.5)
    const f = funnelOf(eng.log.entries)
    const per = (n: number) => n / f.browsed
    expect(per(f.openedEvent)).toBeGreaterThan(0.12)
    expect(per(f.openedEvent)).toBeLessThan(0.27)
    const bookedPerDay = f.booked / f.browsed * 1.5
    expect(bookedPerDay).toBeGreaterThan(0.03)
    expect(bookedPerDay).toBeLessThan(0.13)
    expect(f.booked).toBeLessThan(f.openedEvent) // not everyone books
    expect(f.joinedCommunity).toBeGreaterThan(0)
    expect(f.reacted + f.voted).toBeGreaterThan(0)
    // free events convert better than the Rs 700 one
    const booked = eng.log.entries.filter((e) => e.action === 'book').map((e) => e.detail)
    const opened = eng.log.entries.filter((e) => e.action === 'open_event').map((e) => e.detail)
    const rate = (name: string) => booked.filter((d) => d.startsWith(name)).length / Math.max(1, opened.filter((d) => d === name).length)
    expect(rate('Free Sunday run')).toBeGreaterThan(rate('Pottery workshop'))
    await mock.close()
  }, 60000)

  it('is deterministic', async () => {
    const run = async () => {
      const { mock, c, paths, api } = await setup()
      const eng = new Engine({ cfg: c, paths, mode: 'dry', api, llm: null, budget: null, personas: dryCast(c), hours: 48, speed: 1e12, sleep: noSleep })
      await eng.run()
      await mock.close()
      return JSON.stringify(funnelOf(eng.log.entries))
    }
    expect(await run()).toBe(await run())
  })
})

describe('live mode with the (mocked) models', () => {
  const boost = (c: ReturnType<typeof cfg>) => {
    c.tickSeconds = 1
    c.hostRates.eventsPerWeek = 1e8
    c.hostRates.postEveryDays = 1e-8
    c.hostRates.newCommunityPerMonth = 0
    c.reports.everyRuntimeHours = 1e6
  }
  it('writer then judge; approved text is posted, spend is metered, considered decisions are logged', async () => {
    const { mock, c, paths, api, llm, budget } = await setup(boost, { llm: true })
    const eng = new Engine({ cfg: c, paths, mode: 'live', api, llm, budget, personas: dryCast(c), maxTicks: 3, sleep: noSleep })
    await eng.run()
    expect(mock.events.some((e) => e.title === 'Sunday sunrise run in Indiranagar')).toBe(true)
    expect(budget.spentUsd).toBeGreaterThan(0)
    expect(eng.log.entries.some((e) => e.action === 'consider' && /book|skip/.test(e.detail))).toBe(true)
    const st = readJson<any>(paths.status, null)
    expect(st.mode).toBe('live')
    expect(st.budget.calls).toBeGreaterThan(0)
    expect(JSON.stringify(st)).not.toContain('sk-test')
    await mock.close()
  }, 30000)

  it('judge rejection is not posted and is counted', async () => {
    const { mock, c, paths, api, budget } = await setup(boost)
    const fake = fakeOpenAI({ replies: { review: () => ({ verdict: 'reject', reason: 'too spammy', revisedJson: '' }) } })
    const llm = new OpenAIClient({ apiKey: 'sk-test-1234567890', cfg: c, budget, fetchImpl: fake.fetchImpl, sleep: noSleep })
    const eng = new Engine({ cfg: c, paths, mode: 'live', api, llm, budget, personas: dryCast(c), maxTicks: 3, sleep: noSleep })
    await eng.run()
    expect(mock.events.length).toBe(2) // only the seeded events
    const st = readJson<any>(paths.status, null)
    expect(st.hosts.rejectedByJudge).toBeGreaterThan(0)
    await mock.close()
  }, 30000)

  it('hard stop: refuses at the working cap, writes the final report from the reserve, halts and refuses restart', async () => {
    const { mock, c, paths, api, budget, llm } = await setup(boost, { llm: true, budgetCap: 0.4 + 0.012 })
    const eng = new Engine({ cfg: c, paths, mode: 'live', api, llm, budget, personas: dryCast(c), maxTicks: 50, sleep: noSleep })
    const why = await eng.run()
    expect(why).toBe('budget_stopped')
    expect(budget.stopped).toBe(true)
    expect(budget.spentUsd).toBeLessThanOrEqual(budget.capUsd)
    expect(readJson<any>(paths.status, null).state).toBe('budget_stopped')
    expect(readdirSync(paths.reports).some((f) => f.endsWith('-final.md'))).toBe(true)
    const hitsAtStop = mock.hits.length
    const again = new Engine({ cfg: c, paths, mode: 'live', api, llm, budget: new Budget({ file: paths.budget, capUsd: 9, reserveUsd: 0.4, dailyCeilingUsd: 9, prices: c.llm.prices }), personas: dryCast(c), sleep: noSleep })
    expect(await again.run()).toBe('refused')
    expect(mock.hits.length).toBe(hitsAtStop) // no bot activity after the stop
    await mock.close()
  }, 30000)
})

describe('control file', () => {
  const quiet = (c: ReturnType<typeof cfg>) => {
    c.tickSeconds = 1
    c.reports.everyRuntimeHours = 1e6
  }
  let seq = 0
  const send = (file: string, command: string, extra: object = {}) => writeJsonAtomic(file, { command, at: new Date(Date.now() + ++seq * 1000).toISOString(), ...extra })

  it('pause -> run -> stop, with status states written atomically', async () => {
    const { mock, c, paths, api } = await setup(quiet)
    const states: string[] = []
    let n = 0
    const sleep = async () => {
      n++
      states.push(readJson<any>(paths.status, { state: '?' }).state)
      if (n === 1) send(paths.control, 'pause')
      if (n === 4) send(paths.control, 'run')
      if (n === 7) send(paths.control, 'stop')
    }
    const eng = new Engine({ cfg: c, paths, mode: 'live', api, llm: null, budget: null, personas: dryCast(c), sleep, maxTicks: 200 })
    const hitsBefore = () => mock.hits.length
    await eng.run()
    expect(states).toContain('paused')
    expect(states).toContain('running')
    expect(readJson<any>(paths.status, null).state).toBe('stopped')
    expect(hitsBefore()).toBeGreaterThan(0)
    await mock.close()
  }, 30000)

  it('paused takes no new actions', async () => {
    const { mock, c, paths, api } = await setup(quiet)
    send(paths.control, 'pause')
    let n = 0
    const eng = new Engine({ cfg: c, paths, mode: 'live', api, llm: null, budget: null, personas: dryCast(c), sleep: async () => { if (++n === 5) send(paths.control, 'stop') } })
    await eng.run()
    expect(eng.log.entries.filter((e) => e.action === 'browse').length).toBe(0)
    await mock.close()
  })

  it('report command writes a report and sets lastReport; stale stop at startup is ignored', async () => {
    const { mock, c, paths, api } = await setup(quiet)
    send(paths.control, 'stop') // stale, from a previous run
    let n = 0
    const eng = new Engine({ cfg: c, paths, mode: 'live', api, llm: null, budget: null, personas: dryCast(c), maxTicks: 4, sleep: async () => { if (++n === 2) send(paths.control, 'report') } })
    expect(await eng.run()).toBe('done')
    const st = readJson<any>(paths.status, null)
    expect(st.lastReport.file).toMatch(/^reports\/.*-manual\.md$/)
    expect(readFileSync(paths.reports + '/' + st.lastReport.file.split('/')[1], 'utf8')).toContain('# Bot report')
    await mock.close()
  })

  it('stop with report writes the final report', async () => {
    const { mock, c, paths, api } = await setup(quiet)
    let n = 0
    const eng = new Engine({ cfg: c, paths, mode: 'live', api, llm: null, budget: null, personas: dryCast(c), sleep: async () => { if (++n === 2) send(paths.control, 'stop', { report: true }) } })
    expect(await eng.run()).toBe('stopped')
    expect(readdirSync(paths.reports).some((f) => f.endsWith('-final.md'))).toBe(true)
    await mock.close()
  })
})

describe('status file shape', () => {
  it('has the contract fields', async () => {
    const { mock, c, paths, api } = await setup()
    const eng = new Engine({ cfg: c, paths, mode: 'dry', api, llm: null, budget: null, personas: dryCast(c), hours: 12, speed: 1e12, sleep: noSleep })
    await eng.run()
    const s = readJson<any>(paths.status, null)
    expect(Object.keys(s).sort()).toEqual(['bots', 'budget', 'errors', 'funnel', 'hosts', 'lastReport', 'mistakes', 'mode', 'recentActions', 'startedAt', 'state', 'updatedAt'].sort())
    expect(Object.keys(s.funnel.total).sort()).toEqual(['active', 'booked', 'browsed', 'joinedCommunity', 'openedEvent', 'paid', 'reacted', 'voted'].sort())
    expect(Object.keys(s.budget)).toEqual(expect.arrayContaining(['capUsd', 'workingCapUsd', 'reserveUsd', 'spentUsd', 'remainingUsd', 'dailyCeilingUsd', 'spentTodayUsd', 'calls', 'byModel']))
    expect(s.recentActions.length).toBeLessThanOrEqual(50)
    expect(redact('x')).toBe('x')
    await mock.close()
  })
})
