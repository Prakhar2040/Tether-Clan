import { describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Api } from '../src/api.js'
import { Budget } from '../src/budget.js'
import { loadConfig } from '../src/config.js'
import { Engine } from '../src/engine.js'
import { startMock } from '../src/mock.js'
import { OpenAIClient } from '../src/openai.js'
import { dryCast } from '../src/personas.js'
import { cfg, fakeOpenAI, noSleep, testPaths } from './helpers.js'

/* A live run can be sped up (config.local.json: live.speed) so a few real minutes show days of
   behaviour. By default it must stay on the real clock, and the local file must never change
   the shared config. */

describe('config.local.json', () => {
  it('is laid over config.json key by key, and ignored when absent', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cfg-'))
    const base = join(dir, 'config.json')
    writeFileSync(base, JSON.stringify({ members: 45, reports: { everyRuntimeHours: 6 }, budget: { capUsd: 9, reserveUsd: 0.4 } }))
    expect(loadConfig(base).reports.everyRuntimeHours).toBe(6)
    writeFileSync(join(dir, 'config.local.json'), JSON.stringify({ live: { speed: 864 }, reports: { everyRuntimeHours: 24 } }))
    const c = loadConfig(base)
    expect(c.live?.speed).toBe(864)
    expect(c.reports.everyRuntimeHours).toBe(24)
    expect(c.members).toBe(45)
    expect(c.budget).toEqual({ capUsd: 9, reserveUsd: 0.4 }) // untouched keys survive
  })
})

describe('live speed', () => {
  async function engineWith(speed: number | undefined) {
    const mock = await startMock(0, { botKey: 'bk', password: 'pw' })
    const c = cfg((x) => {
      if (speed !== undefined) x.live = { speed, tickMinutes: 30 }
    })
    const paths = testPaths()
    const api = new Api({ base: mock.url, sitePassword: 'pw', botKey: 'bk', sleep: noSleep })
    const budget = new Budget({ file: paths.budget, capUsd: 9, reserveUsd: c.budget.reserveUsd, dailyCeilingUsd: 100, prices: c.llm.prices })
    const fake = fakeOpenAI({})
    const llm = new OpenAIClient({ apiKey: 'sk-test-1234567890', cfg: c, budget, fetchImpl: fake.fetchImpl, sleep: noSleep })
    const waits: number[] = []
    const eng = new Engine({
      cfg: c, paths, mode: 'live', api, llm, budget, personas: dryCast(c), maxTicks: 3,
      sleep: async (ms) => { waits.push(ms) },
    })
    return { eng, mock, waits, c }
  }

  it('stays on the real clock by default', async () => {
    const { eng, mock } = await engineWith(undefined)
    expect(eng.clock.advance).toBeUndefined()
    await mock.close()
  })

  it('uses a simulated clock that advances in simulated minutes when speed > 1', async () => {
    const { eng, mock, waits } = await engineWith(600)
    expect(eng.clock.advance).toBeTypeOf('function')
    const t0 = eng.clock.now().getTime()
    await eng.run()
    // three ticks of 30 simulated minutes
    expect(eng.clock.now().getTime() - t0).toBe(3 * 30 * 60000)
    // and each tick waited 30 min / 600 = 3 real seconds, not 30 minutes
    expect(waits.filter((w) => w >= 1000 && w <= 5000).length).toBeGreaterThan(0)
    expect(Math.max(...waits)).toBeLessThan(30 * 60000)
    await mock.close()
  })
})
