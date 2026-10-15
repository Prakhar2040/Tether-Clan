import { existsSync } from 'node:fs'
import type { Api } from './api.js'
import type { Budget } from './budget.js'
import type { Config, Paths } from './config.js'
import type { Llm } from './openai.js'
import type { Persona } from './personas.js'
import { writeReport, type ReportKind } from './report.js'
import { Sim } from './sim.js'
import { ActionLog, computeStats, funnelOf } from './stats.js'
import { readJson, sleep as realSleep, writeJsonAtomic, makeRng } from './util.js'

export type State = 'running' | 'paused' | 'stopped' | 'budget_stopped' | 'idle'
export interface ControlFile {
  command: 'run' | 'pause' | 'stop' | 'report'
  at: string
  report?: boolean
}
export class SimClock {
  constructor(public t: number) {}
  now() {
    return new Date(this.t)
  }
  advance(ms: number) {
    this.t += ms
  }
}

export interface EngineOpts {
  cfg: Config
  paths: Paths
  mode: 'dry' | 'live'
  api: Api
  llm: Llm | null
  budget: Budget | null
  personas: Persona[]
  /** dry: simulated hours to run (stops after). live: undefined = forever. */
  hours?: number
  speed?: number
  sleep?: (ms: number) => Promise<void>
  controlPollMs?: number
  seed?: string
  /** if given, stop after this many ticks (tests). */
  maxTicks?: number
}

export class Engine {
  state: State = 'idle'
  startedAt: Date | null = null
  log: ActionLog
  sim: Sim
  clock: { now(): Date; advance?(ms: number): void }
  private paused = false
  private stopReq: { report: boolean } | null = null
  private lastControlAt = ''
  private lastReport: { file: string; at: string } | null = null
  private nextReportAt = 0
  private capHit = false
  private sleep: (ms: number) => Promise<void>
  private pendingReport = false

  constructor(private o: EngineOpts) {
    this.sleep = o.sleep ?? realSleep
    this.clock = o.mode === 'dry' || this.liveSpeed() > 1 ? new SimClock(Date.now()) : { now: () => new Date() }
    this.log = new ActionLog(o.paths.log, o.mode === 'live' || existsSync(o.paths.log))
    this.sim = new Sim({
      cfg: o.cfg, api: o.api, llm: o.llm, personas: o.personas, paths: o.paths, clock: this.clock,
      rng: makeRng(o.seed ?? o.cfg.seed + ':run'), mistakeRng: makeRng((o.seed ?? o.cfg.seed + ':run') + ':mistakes'), log: this.log, onBudgetCap: () => (this.capHit = true),
    })
  }

  /** How many times faster than the real clock a LIVE run goes (1 = real time). */
  private liveSpeed(): number {
    const s = this.o.mode === 'live' ? Number(this.o.cfg.live?.speed ?? 1) : 1
    return Number.isFinite(s) && s > 1 ? s : 1
  }

  /** Write status.json (atomic). Called every tick. */
  writeStatus() {
    const o = this.o
    const now = this.clock.now()
    const stats = computeStats(this.log.entries, now)
    const b = o.budget
      ? o.budget.snapshot()
      : { capUsd: o.cfg.budget.capUsd, workingCapUsd: o.cfg.budget.capUsd - o.cfg.budget.reserveUsd, reserveUsd: o.cfg.budget.reserveUsd, spentUsd: 0, remainingUsd: o.cfg.budget.capUsd, dailyCeilingUsd: o.cfg.budget.dailyCeilingUsd, spentTodayUsd: 0, calls: 0, byModel: {} }
    writeJsonAtomic(o.paths.status, {
      state: this.state,
      updatedAt: new Date().toISOString(),
      startedAt: this.startedAt ? this.startedAt.toISOString() : null,
      mode: o.mode,
      budget: b,
      bots: { members: this.sim.members.length, hosts: this.sim.hosts.length },
      funnel: stats.funnel,
      hosts: stats.hosts,
      mistakes: stats.mistakes,
      errors: stats.errors,
      recentActions: stats.recentActions,
      lastReport: this.lastReport,
    })
  }

  /** Read control.json; apply anything newer than what we handled. */
  pollControl(initial = false) {
    const c = readJson<ControlFile | null>(this.o.paths.control, null)
    if (!c || !c.at || c.at === this.lastControlAt) return
    this.lastControlAt = c.at
    if (initial) {
      if (c.command === 'pause') this.paused = true
      return // stale stop/report from an earlier run is ignored
    }
    if (c.command === 'pause') this.paused = true
    else if (c.command === 'run') this.paused = false
    else if (c.command === 'stop') this.stopReq = { report: !!c.report }
    else if (c.command === 'report') this.pendingReport = true
  }

  async makeReport(kind: ReportKind) {
    const r = await writeReport({
      kind, dir: this.o.paths.reports, cfg: this.o.cfg, llm: this.o.llm, entries: this.log.entries,
      now: this.clock.now(), budget: this.o.budget?.snapshot() ?? null,
    })
    this.lastReport = { file: r.file, at: this.clock.now().toISOString() }
    return r
  }

  private async wait(ms: number) {
    const slice = this.o.controlPollMs ?? 1000
    let left = ms
    while (left > 0 && !this.stopReq) {
      const s = Math.min(slice, left)
      await this.sleep(s)
      left -= s
      this.pollControl()
      if (this.pendingReport) break
    }
  }

  /** Returns why it ended. */
  async run(): Promise<'done' | 'stopped' | 'budget_stopped' | 'refused'> {
    const o = this.o
    if (o.budget?.stopped) {
      this.state = 'budget_stopped'
      this.writeStatus()
      return 'refused'
    }
    this.pollControl(true)
    this.startedAt = new Date()
    this.state = this.paused ? 'paused' : 'running'
    this.writeStatus()
    await this.sim.bootstrap()
    const fast = this.liveSpeed() > 1
    const dtMs =
      o.mode === 'dry' ? o.cfg.dry.tickMinutes * 60000
      : fast ? (o.cfg.live?.tickMinutes ?? o.cfg.dry.tickMinutes) * 60000
      : o.cfg.tickSeconds * 1000
    const t0 = this.clock.now().getTime()
    this.nextReportAt = t0 + o.cfg.reports.everyRuntimeHours * 3600000
    let ticks = 0
    let reason: 'done' | 'stopped' | 'budget_stopped' = 'done'
    while (true) {
      this.pollControl()
      if (this.stopReq) {
        reason = 'stopped'
        break
      }
      if (this.pendingReport) {
        this.pendingReport = false
        await this.makeReport('manual')
      }
      if (this.capHit) {
        reason = 'budget_stopped'
        break
      }
      if (this.paused) {
        this.state = 'paused'
        this.writeStatus()
        await this.wait(1000)
        continue
      }
      this.state = 'running'
      await this.sim.step(dtMs)
      ticks++
      if (this.clock.advance) this.clock.advance(dtMs)
      if (this.clock.now().getTime() >= this.nextReportAt) {
        this.nextReportAt += o.cfg.reports.everyRuntimeHours * 3600000
        if (o.llm || o.mode === 'dry') await this.makeReport('periodic')
      }
      this.writeStatus()
      if (o.mode === 'dry' && o.hours !== undefined && this.clock.now().getTime() - t0 >= o.hours * 3600000) break
      if (o.maxTicks !== undefined && ticks >= o.maxTicks) break
      await this.wait(o.mode === 'dry' ? dtMs / (o.speed ?? o.cfg.dry.defaultSpeed) : fast ? dtMs / this.liveSpeed() : dtMs)
    }
    if (reason === 'budget_stopped') {
      // Halt all bot activity; the final report may use the reserve.
      this.state = 'budget_stopped'
      await this.makeReport('final')
      o.budget?.markStopped()
    } else if (reason === 'stopped') {
      if (this.stopReq?.report) await this.makeReport('final')
      this.state = 'stopped'
    } else this.state = 'stopped'
    this.writeStatus()
    return reason
  }
}

export function summary(engine: Engine, hours: number, members: number): string {
  const f = funnelOf(engine.log.entries)
  const days = Math.max(hours / 24, 1e-9)
  const activeDays = Math.max(1, engine.log.entries.filter((e) => e.action === 'browse' && e.ok).length)
  const pct = (n: number) => ((100 * n) / activeDays).toFixed(1) + '%'
  return [
    `Simulated ${hours}h (${days.toFixed(1)} days), ${members} members.`,
    `Sessions (browse): ${f.browsed}  distinct active bots: ${f.active}`,
    `Per session: opened event ${pct(f.openedEvent)}, joined community ${pct(f.joinedCommunity)}, booked ${pct(f.booked)}, paid ${pct(f.paid)}, reacted ${pct(f.reacted)}, voted ${pct(f.voted)}`,
    `Totals: opened ${f.openedEvent}, joined ${f.joinedCommunity}, booked ${f.booked}, paid ${f.paid}, reacted ${f.reacted}, voted ${f.voted}`,
    `Hosts: ${JSON.stringify(computeStats(engine.log.entries, engine.clock.now()).hosts)}`,
  ].join('\n')
}
