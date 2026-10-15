import type { Api, ApiResult } from './api.js'
import type { Config, Paths } from './config.js'
import { BudgetRefused } from './budget.js'
import { categoryFor, decideBooking, generateReviewed, levelFor, tagsFor, templated, type Content, type Ctx, type Kind } from './content.js'
import type { Llm } from './openai.js'
import type { Persona } from './personas.js'
import { ActionLog } from './stats.js'
import { day, makeRng, readJson, redact, writeJsonAtomic, type Rng } from './util.js'

export interface Clock {
  now(): Date
}
interface Venue {
  id: string
  name: string
  areaName?: string
}
interface Runtime {
  hostCommunities: Record<string, string[]>
  joined: Record<string, string[]>
  booked: Record<string, string[]>
  titles: string[]
  registered: string[]
  /** orders a bot booked and never paid; `late` = it will try to pay at its next session */
  abandoned?: Record<string, { orderId: string; eventId: string; late: boolean }[]>
  /** events a bot knows are sold out */
  soldOut?: Record<string, string[]>
}
export interface SimDeps {
  cfg: Config
  api: Api
  llm: Llm | null
  personas: Persona[]
  paths: Paths | null
  clock: Clock
  rng: Rng
  log: ActionLog
  /** Separate seeded stream for mistakes, so scale 0 leaves the main stream untouched. */
  mistakeRng?: Rng
  /** Called when the budget refuses everything for good (working cap hit). */
  onBudgetCap?: () => void
}

const EMOJI = ['👍', '❤️', '🔥', '🙌', '😂', '🎉']
const DAY = 86400000

export class Sim {
  rt: Runtime
  venues: Venue[] = []
  communities: any[] = []
  private plan = new Map<string, number[]>() // bot id -> session times (ms)
  private planDay = ''
  private consideredDay = ''
  private considered = 0
  private ordersLoaded = new Set<string>()
  private dryRng: Rng
  private mrng: Rng
  constructor(private d: SimDeps) {
    this.rt = (d.paths && readJson<Runtime | null>(d.paths.runtime, null)) || { hostCommunities: {}, joined: {}, booked: {}, titles: [], registered: [] }
    this.dryRng = d.rng
    this.mrng = d.mistakeRng ?? makeRng(d.cfg.seed + ':run:mistakes')
  }
  get members() {
    return this.d.personas.filter((p) => p.role === 'member')
  }
  get hosts() {
    return this.d.personas.filter((p) => p.role === 'host')
  }
  private save() {
    if (this.d.paths) writeJsonAtomic(this.d.paths.runtime, this.rt)
  }
  private rec(p: Persona, action: string, ok: boolean, detail: string, usd?: number, extra: { expected?: number[]; status?: number | null } = {}) {
    this.d.log.add({ at: this.d.clock.now().toISOString(), bot: p.name, role: p.role, action, ok, detail: redact(detail).slice(0, 300), ...(usd ? { usd: Math.round(usd * 1e6) / 1e6 } : {}), ...extra })
  }

  /* ---------- mistakes ---------- */
  private mchance(name: string): boolean {
    const m = this.d.cfg.mistakes as Record<string, number> | undefined
    const p = Math.min(1, (Number(m?.[name]) || 0) * (Number(m?.scale) || 0))
    return p > 0 && this.mrng.chance(p)
  }
  /** Do something a person might get wrong. ok = the server answered as expected (a handled mistake). */
  private async mistake(p: Persona, type: string, expected: number[], call: () => Promise<ApiResult>, check?: (r: ApiResult) => string | null): Promise<ApiResult> {
    const r = await call()
    const bad = check && expected.includes(r.status) ? check(r) : null
    const ok = expected.includes(r.status) && !bad
    const text = r.error ?? (r.data !== undefined ? JSON.stringify(r.data) : '')
    const detail = ok ? `${type}: got ${r.status} as expected` : `expected ${expected.join('/')}, got ${r.status}${bad ? ` (${bad})` : ''} ${text}`.trim()
    this.rec(p, `mistake:${type}`, ok, detail, undefined, { expected, status: r.status || null })
    return r
  }
  private knownSoldOut(m: Persona, id: string) {
    const l = ((this.rt.soldOut ??= {})[m.id] ??= [])
    if (!l.includes(id)) l.push(id)
    if (l.length > 20) l.shift()
  }

  /** Register bot people, load venues and make sure every host runs at least one community. */
  async bootstrap() {
    for (const p of this.d.personas) {
      if (this.rt.registered.includes(p.id)) continue
      const r = await this.d.api.post('/api/bots/people', undefined, { id: p.id, name: p.name, initials: p.initials, color: p.color })
      this.rec(p, 'register', r.ok, r.ok ? 'registered' : `HTTP ${r.status} ${r.error}`)
      if (r.ok) this.rt.registered.push(p.id)
    }
    await this.refreshVenues()
    await this.refreshCommunities()
    for (const h of this.hosts) if (!(this.rt.hostCommunities[h.id]?.length)) await this.createCommunity(h)
    this.save()
  }
  async refreshVenues() {
    const r = await this.d.api.get('/api/venues')
    if (r.ok) this.venues = r.data?.venues ?? []
  }
  async refreshCommunities() {
    const r = await this.d.api.get('/api/communities')
    if (r.ok) this.communities = r.data?.communities ?? []
  }

  private async content(kind: Kind, h: Persona, ctx: Omit<Ctx, 'hostName' | 'recentTitles'>): Promise<{ content: Content } | { skip: string }> {
    const full: Ctx = { ...ctx, hostName: h.name, recentTitles: this.rt.titles.slice(-30) }
    if (!this.d.llm) return { content: templated(kind, full, this.dryRng) }
    const o = await generateReviewed(kind, full, this.d.llm)
    if (o.status === 'ok') return { content: o.content }
    if (o.status === 'rejected') {
      this.rec(h, 'judge_reject', true, `${kind}: ${o.reason}`, o.usd)
      return { skip: 'rejected' }
    }
    if (o.reason === 'cap' || o.reason === 'stopped') this.d.onBudgetCap?.()
    return { skip: `unavailable: ${o.reason}` }
  }

  async createCommunity(h: Persona) {
    const r0 = await this.content('community', h, { interest: h.interests[0], area: h.area.name })
    if ('skip' in r0) return
    const c = r0.content
    const r = await this.d.api.post('/api/communities', h.id, {
      name: c.name, blurb: c.blurb, description: c.description, areaName: h.area.name, categoryLabel: categoryFor(h.interests[0]),
    })
    this.rec(h, 'community_create', r.ok, r.ok ? String(c.name) : `HTTP ${r.status} ${r.error}`)
    if (r.ok && r.data?.id) {
      ;(this.rt.hostCommunities[h.id] ??= []).push(r.data.id)
      this.save()
      await this.refreshCommunities()
    }
  }

  async createEvent(h: Persona) {
    const comms = this.rt.hostCommunities[h.id] ?? []
    if (!comms.length || !this.venues.length) return
    const rng = this.d.rng
    const sameArea = this.venues.filter((v) => v.areaName === h.area.name)
    const venue = sameArea.length && rng.chance(0.6) ? rng.pick(sameArea) : rng.pick(this.venues)
    const interest = rng.pick(h.interests)
    const price = rng.pick(this.d.cfg.hostRates.prices)
    const r0 = await this.content('event', h, { interest, area: venue.areaName ?? h.area.name, venueName: venue.name, priceRupees: price })
    if ('skip' in r0) return
    const e = r0.content
    const start = new Date(this.d.clock.now().getTime() + rng.int(2, 21) * DAY)
    start.setUTCHours(rng.int(1, 14), rng.pick([0, 30]), 0, 0) // 07:00-20:30 IST
    const body = {
      title: e.title, description: e.description, venueId: venue.id, startsAt: start.toISOString(),
      capacity: rng.pick(this.d.cfg.hostRates.capacities), pricePaise: price * 100, levelLabel: levelFor(rng),
      category: undefined, categoryLabel: categoryFor(interest), tags: tagsFor(interest).slice(0, 8), beginnerFriendly: rng.chance(0.6),
    }
    const commId = rng.pick(comms)
    if (this.mchance('host_typo')) {
      const flaw = this.mrng.pick(['capacity_0', 'negative_price', 'past_start', 'unknown_venue'])
      const bad: any = { ...body }
      if (flaw === 'capacity_0') bad.capacity = 0
      else if (flaw === 'negative_price') bad.pricePaise = -10000
      else if (flaw === 'past_start') bad.startsAt = new Date(Math.min(this.d.clock.now().getTime(), Date.now()) - 3 * DAY).toISOString()
      else bad.venueId = 'v_no_such_venue'
      await this.mistake(h, 'host_typo', [400], () => this.d.api.post(`/api/communities/${commId}/events`, h.id, bad))
    }
    const r = await this.d.api.post(`/api/communities/${commId}/events`, h.id, body)
    this.rec(h, 'event_create', r.ok, r.ok ? `${e.title} (Rs ${price})` : `HTTP ${r.status} ${r.error}`)
    if (r.ok) {
      this.rt.titles.push(String(e.title))
      this.save()
    }
  }

  async createPost(h: Persona) {
    const comms = this.rt.hostCommunities[h.id] ?? []
    if (!comms.length) return
    const poll = this.d.rng.chance(this.d.cfg.hostRates.pollShare)
    const r0 = await this.content(poll ? 'poll' : 'note', h, { interest: h.interests[0], area: h.area.name })
    if ('skip' in r0) return
    const c = r0.content
    const r = await this.d.api.post(`/api/communities/${this.d.rng.pick(comms)}/posts`, h.id, {
      kind: poll ? 'poll' : 'note', body: c.body, ...(c.emoji ? { emoji: c.emoji } : {}), ...(poll ? { options: c.options } : {}),
    })
    this.rec(h, 'post_create', r.ok, r.ok ? `${poll ? 'poll' : 'note'}: ${String(c.body).slice(0, 60)}` : `HTTP ${r.status} ${r.error}`)
    if (r.ok) this.rt.titles.push(String(c.body).slice(0, 80))
  }

  /* ---------- members ---------- */
  private replan(now: Date) {
    const d = day(now)
    if (d === this.planDay) return
    this.planDay = d
    this.plan.clear()
    const t0 = Date.parse(d + 'T00:00:00Z')
    const [lo, hi] = this.d.cfg.funnel.sessionsPerDay
    for (const m of this.members) {
      if (!this.d.rng.chance(m.activity)) continue
      const n = this.d.rng.int(lo, hi)
      const times: number[] = []
      for (let i = 0; i < n; i++) times.push(t0 + (1.5 + this.d.rng() * 16) * 3600000) // 07:00-23:00 IST
      this.plan.set(m.id, times.sort((a, b) => a - b))
    }
    // Never silent: a failed refresh leaves bots with a stale list of communities, so say so in the feed.
    this.refreshCommunities().catch((e) =>
      this.d.log.add({ at: this.d.clock.now().toISOString(), bot: 'system', role: 'host', action: 'refresh_communities', ok: false, detail: redact(String(e?.message ?? e)).slice(0, 300) }),
    )
  }

  /** Advance simulated time: run due member sessions and roll host actions for the step. */
  async step(dtMs: number) {
    const now = this.d.clock.now()
    this.replan(now)
    const due: Persona[] = []
    for (const m of this.members) {
      const t = this.plan.get(m.id)
      while (t && t.length && t[0] <= now.getTime()) {
        t.shift()
        due.push(m)
      }
    }
    // One at a time: sessions share the seeded rng, so running them concurrently made a seed non-reproducible.
    for (const m of due) await this.session(m).catch((e) => this.rec(m, 'session', false, String(e?.message ?? e)))
    const r = this.d.cfg.hostRates
    for (const h of this.hosts) {
      try {
        if (this.d.rng.chance((r.eventsPerWeek / (7 * DAY)) * dtMs)) await this.createEvent(h)
        if (this.d.rng.chance((1 / r.postEveryDays / DAY) * dtMs)) await this.createPost(h)
        if (this.d.rng.chance((r.newCommunityPerMonth / (30 * DAY)) * dtMs)) await this.createCommunity(h)
      } catch (e) {
        this.rec(h, 'host_action', false, String((e as Error).message ?? e))
      }
    }
    this.save()
  }

  private meanSessions() {
    const [a, b] = this.d.cfg.funnel.sessionsPerDay
    return (a + b) / 2
  }

  async session(m: Persona) {
    const f = this.d.cfg.funnel
    const rng = this.d.rng
    const s = this.meanSessions()
    // 0. a late payment on an order it walked away from
    await this.latePayments(m)
    // 1. browse (always)
    const q = rng.chance(0.4) ? rng.pick(m.interests) : ''
    const params = new URLSearchParams({ lat: String(m.area.lat), lng: String(m.area.lng) })
    if (q) params.set('q', q)
    if (m.priceSensitivity > 0.8 && rng.chance(0.3)) params.set('free', '1')
    const r = await this.d.api.get(`/api/search?${params}`, m.id)
    const results: any[] = r.ok ? (r.data?.hydrated ?? r.data?.events ?? []) : []
    this.rec(m, 'browse', r.ok, r.ok ? `${results.length} events${q ? ` for "${q}"` : ''} near ${m.area.name}` : `HTTP ${r.status} ${r.error}`)
    if (!r.ok) return
    for (const e of results) if (e?.id && e.status === 'sold_out') this.knownSoldOut(m, e.id)
    await this.sessionMistakes(m)

    // 2. open an event
    let opened: any = null
    const booked = this.rt.booked[m.id] ?? []
    const pool = results.filter((e) => e?.id && !booked.includes(e.id))
    if (pool.length && rng.chance(f.openEvent / s)) {
      const weights = pool.map((e) => (1 + Math.max(0, Number(e.score) || 0)) * (this.matches(m, e) ? f.interestBoost : 1))
      const ev = pool[pickWeighted(weights, rng())]
      const o = await this.d.api.get(`/api/events/${ev.id}`, m.id)
      this.rec(m, 'open_event', o.ok, o.ok ? String(o.data?.title ?? ev.title ?? ev.id) : `HTTP ${o.status} ${o.error}`)
      if (o.ok) opened = { ...ev, ...o.data }
    }

    // 3. join a community
    if (this.communities.length && rng.chance(f.joinCommunity / s)) {
      const mine = this.rt.joined[m.id] ?? []
      const options = this.communities.filter((c) => c?.id && !mine.includes(c.id))
      if (options.length) {
        const c = options[pickWeighted(options.map((o) => (this.matches(m, o) ? f.interestBoost * 2 : 1)), rng())]
        const j = await this.d.api.post(`/api/communities/${c.id}/join`, m.id)
        this.rec(m, 'join_community', j.ok, j.ok ? String(c.name ?? c.id) : `HTTP ${j.status} ${j.error}`)
        if (j.ok) {
          ;(this.rt.joined[m.id] ??= []).push(c.id)
          if (this.mchance('already_member')) await this.mistake(m, 'already_member', [200], () => this.d.api.post(`/api/communities/${c.id}/join`, m.id))
        }
      }
    }

    // 4. book
    if (opened && opened.status !== 'sold_out') await this.maybeBook(m, opened, s)

    // 5. react / vote in joined communities
    const joined = this.rt.joined[m.id] ?? []
    if (joined.length) {
      const doReact = rng.chance(f.react / s)
      const doVote = rng.chance(f.vote / s)
      if (doReact || doVote) {
        const cid = rng.pick(joined)
        const pr = await this.d.api.get(`/api/communities/${cid}/posts`, m.id)
        const posts: any[] = pr.ok ? (pr.data?.posts ?? []).slice(0, 8) : []
        if (doReact && posts.length) {
          const post = rng.pick(posts)
          const emo = rng.pick(EMOJI)
          const x = await this.d.api.post(`/api/posts/${post.id}/reactions/${encodeURIComponent(emo)}`, m.id)
          this.rec(m, 'react', x.ok, x.ok ? `${emo} on ${String(post.body ?? '').slice(0, 40)}` : `HTTP ${x.status} ${x.error}`)
        }
        const polls = posts.filter((p) => p.poll?.options?.length && !p.poll.votedFor)
        if (doVote && polls.length) {
          const p = rng.pick(polls)
          const opt = rng.pick(p.poll.options as any[])
          const x = await this.d.api.post(`/api/posts/${p.id}/vote/${opt.id}`, m.id)
          this.rec(m, 'vote', x.ok, x.ok ? `${opt.label}` : `HTTP ${x.status} ${x.error}`)
          if (x.ok && this.mchance('vote_twice')) {
            const other = this.mrng.pick(p.poll.options as any[])
            await this.mistake(m, 'vote_twice', [200, 201], () => this.d.api.post(`/api/posts/${p.id}/vote/${other.id}`, m.id))
          }
        }
      }
    }
  }

  private async latePayments(m: Persona) {
    const l = this.rt.abandoned?.[m.id]
    if (!l?.length) return
    const due = l.filter((a) => a.late)
    this.rt.abandoned![m.id] = l.filter((a) => !a.late)
    for (const a of due) await this.mistake(m, 'late_payment', [200, 409, 410], () => this.d.api.post(`/api/orders/${a.orderId}/pay`, m.id))
  }

  private async sessionMistakes(m: Persona) {
    if (this.mchance('stale_sold_out')) {
      const known = (this.rt.soldOut?.[m.id] ?? []).filter((id) => !(this.rt.booked[m.id] ?? []).includes(id))
      if (known.length) {
        const id = this.mrng.pick(known)
        const r = await this.mistake(m, 'stale_sold_out', [409, 201], () => this.d.api.post(`/api/events/${id}/orders`, m.id, { qty: 1 }))
        if (r.status === 201) (this.rt.booked[m.id] ??= []).push(id)
      }
    }
    if (this.mchance('curious_poke') && this.communities.length && this.venues.length) {
      const opts = this.communities.filter((x) => x?.id && !(this.rt.hostCommunities[m.id] ?? []).includes(x.id))
      if (opts.length) {
        const c = this.mrng.pick(opts)
        const body = { title: 'Saturday evening meetup', description: 'Casual get together, all welcome.', venueId: this.venues[0].id, startsAt: new Date(this.d.clock.now().getTime() + 5 * DAY).toISOString(), capacity: 20, pricePaise: 0, levelLabel: 'All levels', categoryLabel: 'Social', tags: [], beginnerFriendly: true }
        await this.mistake(m, 'curious_poke', [403], () => this.d.api.post(`/api/communities/${c.id}/events`, m.id, body))
      }
    }
    if (this.mchance('unknown_event')) await this.mistake(m, 'unknown_event', [404], () => this.d.api.get(`/api/events/evt_nope_${this.mrng.int(1000, 9999)}`, m.id))
  }

  private matches(m: Persona, thing: any): boolean {
    const hay = JSON.stringify([thing.title, thing.name, thing.tags, thing.category, thing.categoryLabel, thing.blurb]).toLowerCase()
    return m.interests.some((i) => hay.includes(i.toLowerCase()) || hay.includes(i.split(' ')[0].toLowerCase()))
  }

  /** Probability that this member books this event, by the rules. */
  bookProbability(m: Persona, ev: { pricePaise?: number; [k: string]: any }): number {
    const f = this.d.cfg.funnel
    const price = Number(ev.pricePaise) || 0
    let mult: number
    if (price === 0) mult = f.freeBoost
    else mult = Math.max(0.05, 1 - m.priceSensitivity * (1 - f.paidMultiplierAt700) * Math.min(1.5, price / 70000))
    if (this.matches(m, ev)) mult *= f.interestBoost
    return Math.min(1, (f.bookPerActiveDay / f.openEvent) * mult)
  }

  private async maybeBook(m: Persona, ev: any, _s: number) {
    const rng = this.d.rng
    const p = this.bookProbability(m, ev)
    let book: boolean
    let reason = ''
    const today = day(this.d.clock.now())
    if (this.consideredDay !== today) {
      this.consideredDay = today
      this.considered = 0
    }
    if (this.d.llm && this.considered < this.d.cfg.llm.consideredPerDay) {
      if (!rng.chance(Math.min(1, p * 2))) return // rules did not pick this one as a candidate
      this.considered++
      try {
        const dec = await decideBooking(this.d.llm, { name: m.name, interests: m.interests, area: m.area.name, sensitivity: m.priceSensitivity }, { title: String(ev.title ?? ''), pricePaise: Number(ev.pricePaise) || 0, area: ev.venue?.areaName, description: ev.description })
        book = dec.book
        reason = dec.reason
        this.rec(m, 'consider', true, `${book ? 'book' : 'skip'}: ${reason} [${ev.title}]`, dec.usd)
      } catch (e) {
        if (e instanceof BudgetRefused && (e.reason === 'cap' || e.reason === 'stopped')) this.d.onBudgetCap?.()
        book = rng.chance(p)
      }
    } else book = rng.chance(p)
    if (!book) return
    if (!this.ordersLoaded.has(m.id)) {
      this.ordersLoaded.add(m.id)
      const o = await this.d.api.get('/api/orders', m.id)
      if (o.ok) {
        const ids = (o.data?.orders ?? []).map((x: any) => x.eventId).filter(Boolean)
        this.rt.booked[m.id] = [...new Set([...(this.rt.booked[m.id] ?? []), ...ids])]
      }
    }
    if ((this.rt.booked[m.id] ?? []).includes(ev.id)) return
    const qty = rng.chance(this.d.cfg.funnel.qty2Chance) ? 2 : 1
    if (this.mchance('typo_quantity')) await this.mistake(m, 'typo_quantity', [400], () => this.d.api.post(`/api/events/${ev.id}/orders`, m.id, { qty: 7 }))
    const r = await this.d.api.post(`/api/events/${ev.id}/orders`, m.id, { qty })
    if (r.status === 409) {
      this.knownSoldOut(m, ev.id)
      return void this.rec(m, 'book_soldout', true, String(ev.title ?? ev.id))
    }
    this.rec(m, 'book', r.ok, r.ok ? `${ev.title} x${qty}${reason ? ` - ${reason}` : ''}` : `HTTP ${r.status} ${r.error}`)
    if (!r.ok) return
    ;(this.rt.booked[m.id] ??= []).push(ev.id)
    const orderId = r.data?.id ?? r.data?.orderId
    if (orderId && this.mchance('double_tap_book')) {
      await this.mistake(m, 'double_tap_book', [200], () => this.d.api.post(`/api/events/${ev.id}/orders`, m.id, { qty }), (x) =>
        x.data?.already !== true ? 'already is not true' : (x.data?.id ?? x.data?.orderId) !== orderId ? `different order ${x.data?.id ?? x.data?.orderId}` : null)
    }
    if (r.data?.state === 'held' && orderId && this.mchance('abandon_checkout')) {
      const late = this.mchance('late_payment')
      const l = ((this.rt.abandoned ??= {})[m.id] ??= [])
      l.push({ orderId, eventId: ev.id, late })
      if (l.length > 20) l.shift()
      this.rec(m, 'mistake:abandon_checkout', true, `${ev.title ?? ev.id}: booked, never paid`, undefined, { expected: [], status: null })
    } else if (r.data?.state === 'held' && orderId) {
      if (rng.chance(this.d.cfg.funnel.payCompletes)) {
        const pay = await this.d.api.post(`/api/orders/${orderId}/pay`, m.id)
        this.rec(m, 'pay', pay.ok, pay.ok ? String(ev.title ?? ev.id) : `HTTP ${pay.status} ${pay.error}`)
        if (pay.ok && this.mchance('double_tap_pay')) await this.mistake(m, 'double_tap_pay', [200], () => this.d.api.post(`/api/orders/${orderId}/pay`, m.id), (x) => (x.data?.already !== true ? 'already is not true' : null))
      } else this.rec(m, 'abandon_checkout', true, String(ev.title ?? ev.id))
    } else if (r.data?.state === 'paid') this.rec(m, 'pay', true, `free: ${ev.title ?? ev.id}`)
  }
}

export function pickWeighted(weights: number[], u: number): number {
  const total = weights.reduce((a, b) => a + b, 0)
  let x = u * total
  for (let i = 0; i < weights.length; i++) {
    x -= weights[i]
    if (x < 0) return i
  }
  return weights.length - 1
}
