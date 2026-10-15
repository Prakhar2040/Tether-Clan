import { BudgetRefused } from './budget.js'
import type { Llm } from './openai.js'
import type { Rng } from './util.js'

export type Kind = 'event' | 'note' | 'poll' | 'community'
export interface Ctx {
  hostName: string
  interest: string
  area: string
  venueName?: string
  communityName?: string
  priceRupees?: number
  recentTitles: string[]
}
export type Content = Record<string, any>
export type Outcome =
  | { status: 'ok'; content: Content; usd: number }
  | { status: 'rejected'; reason: string; usd: number }
  | { status: 'unavailable'; reason: string }

const ACTIVITY: Record<string, { noun: string[]; tags: string[]; cat: string }> = {
  running: { noun: ['easy 5K run', 'sunrise long run', 'tempo intervals'], tags: ['running', 'outdoors'], cat: 'Sports' },
  'board games': { noun: ['board game night', 'strategy games evening', 'party games and chai'], tags: ['games', 'social'], cat: 'Games' },
  photography: { noun: ['street photo walk', 'golden hour shoot', 'phone photography meetup'], tags: ['photography', 'walk'], cat: 'Creative' },
  cooking: { noun: ['dosa masterclass', 'home cooks potluck', 'pasta from scratch'], tags: ['cooking', 'food'], cat: 'Food' },
  trekking: { noun: ['weekend trek', 'sunrise hill hike', 'night trail walk'], tags: ['trek', 'outdoors'], cat: 'Outdoors' },
  badminton: { noun: ['doubles badminton session', 'beginner badminton clinic', 'badminton round robin'], tags: ['badminton', 'sports'], cat: 'Sports' },
  'book club': { noun: ['book club evening', 'silent reading hour', 'short story swap'], tags: ['books', 'social'], cat: 'Reading' },
  'live music': { noun: ['open mic night', 'acoustic jam session', 'unplugged evening'], tags: ['music', 'live'], cat: 'Music' },
  yoga: { noun: ['morning yoga flow', 'yoga and breathwork', 'sunset stretch class'], tags: ['yoga', 'wellness'], cat: 'Wellness' },
  cycling: { noun: ['sunday group ride', 'city heritage cycle', 'dawn ride'], tags: ['cycling', 'outdoors'], cat: 'Sports' },
  painting: { noun: ['watercolour workshop', 'paint and sip', 'sketching session'], tags: ['art', 'workshop'], cat: 'Creative' },
  pottery: { noun: ['wheel throwing intro', 'hand-building pottery', 'clay and chill'], tags: ['pottery', 'workshop'], cat: 'Creative' },
  languages: { noun: ['Kannada for beginners', 'language exchange cafe', 'conversation circle'], tags: ['language', 'social'], cat: 'Learning' },
  startups: { noun: ['founder coffee morning', 'demo and feedback night', 'side project show and tell'], tags: ['startups', 'networking'], cat: 'Networking' },
  dance: { noun: ['salsa social', 'beginner dance class', 'freestyle dance jam'], tags: ['dance', 'social'], cat: 'Dance' },
  film: { noun: ['indie film screening', 'short film night', 'classic cinema and discussion'], tags: ['film', 'social'], cat: 'Film' },
  football: { noun: ['5-a-side football', 'sunday kickabout', 'turf football night'], tags: ['football', 'sports'], cat: 'Sports' },
  coffee: { noun: ['coffee tasting', 'cupping session', 'coffee and conversation'], tags: ['coffee', 'social'], cat: 'Food' },
}
const act = (i: string) => ACTIVITY[i] ?? ACTIVITY.coffee
const WHEN = ['Saturday', 'Sunday', 'Friday', 'Wednesday', 'Thursday', 'Weekend']
const LEVELS = ['Beginner friendly', 'All levels', 'Intermediate']
export const levelFor = (rng: Rng) => rng.pick(LEVELS)
export const categoryFor = (interest: string) => act(interest).cat
export const tagsFor = (interest: string) => act(interest).tags

/** Templated text for dry runs. No AI, no cost. */
export function templated(kind: Kind, ctx: Ctx, rng: Rng): Content {
  const a = act(ctx.interest)
  if (kind === 'event') {
    let title = `${rng.pick(WHEN)} ${rng.pick(a.noun)} in ${ctx.area}`
    let n = 2
    while (ctx.recentTitles.includes(title)) title = `${rng.pick(WHEN)} ${rng.pick(a.noun)} in ${ctx.area} #${n++}`
    return {
      title,
      description: `Join us for a relaxed ${rng.pick(a.noun)} around ${ctx.area}${ctx.venueName ? ` at ${ctx.venueName}` : ''}. ${rng.pick(['Newcomers are very welcome.', 'Bring a friend if you like.', 'We keep it small and friendly.'])} Hosted by ${ctx.hostName}.`,
      category: a.cat,
      tags: a.tags,
    }
  }
  if (kind === 'note') {
    return {
      emoji: rng.pick(['👋', '📣', '🙌', '☕']),
      body: rng.pick([
        `Hello everyone! A new session is coming up soon. Keep an eye on the events tab.`,
        `Thanks to everybody who came last time. Photos and notes coming this week.`,
        `Quick reminder: bring water and wear something comfortable. See you there!`,
        `Anyone have a favourite spot in ${ctx.area} for a post-session chai? Drop it below.`,
      ]) + ` (${rng.int(100, 999)})`,
    }
  }
  if (kind === 'poll') {
    return {
      emoji: '🗳️',
      body: `Which ${ctx.interest} slot works best for you next time?`,
      options: ['Weekday evening', 'Saturday morning', 'Sunday morning'],
    }
  }
  const name = `${ctx.area} ${ctx.interest.replace(/^\w/, (c) => c.toUpperCase())} ${rng.pick(['Crew', 'Collective', 'Circle', 'Club', 'Folks'])}`
  return {
    name,
    blurb: `${ctx.interest} for people in and around ${ctx.area}.`,
    description: `A friendly group for ${ctx.interest} lovers near ${ctx.area}. Casual meetups, no pressure, all levels welcome.`,
  }
}

const str = (max: number) => ({ type: 'string', maxLength: max })
const SCHEMAS: Record<Kind, Record<string, unknown>> = {
  event: {
    type: 'object', additionalProperties: false, required: ['title', 'description'],
    properties: { title: str(100), description: str(700) },
  },
  note: {
    type: 'object', additionalProperties: false, required: ['emoji', 'body'],
    properties: { emoji: str(8), body: str(400) },
  },
  poll: {
    type: 'object', additionalProperties: false, required: ['emoji', 'body', 'options'],
    properties: { emoji: str(8), body: str(200), options: { type: 'array', items: str(40) } },
  },
  community: {
    type: 'object', additionalProperties: false, required: ['name', 'blurb', 'description'],
    properties: { name: str(50), blurb: str(120), description: str(500) },
  },
}
const JUDGE_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['verdict', 'reason', 'revisedJson'],
  properties: { verdict: { type: 'string', enum: ['approve', 'reject', 'revise'] }, reason: str(200), revisedJson: str(1500) },
}

/** Sanity limits applied to whatever the model returns, before and after the judge. */
export function sanitize(kind: Kind, c: Content): Content | null {
  const s = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
  if (kind === 'event') {
    const title = s(c.title, 100), description = s(c.description, 700)
    return title.length >= 4 && description.length >= 10 ? { ...c, title, description } : null
  }
  if (kind === 'note') {
    const body = s(c.body, 400)
    return body.length >= 4 ? { emoji: s(c.emoji, 8) || undefined, body } : null
  }
  if (kind === 'poll') {
    const options = (Array.isArray(c.options) ? c.options : []).map((o: unknown) => s(o, 40)).filter(Boolean).slice(0, 6)
    const body = s(c.body, 200)
    return body.length >= 4 && options.length >= 2 ? { emoji: s(c.emoji, 8) || undefined, body, options } : null
  }
  const name = s(c.name, 50), blurb = s(c.blurb, 120), description = s(c.description, 500)
  return name.length >= 3 && blurb && description ? { ...c, name, blurb, description } : null
}

/** Writer drafts, judge reviews. Rejected text is returned as 'rejected' and must not be posted. */
export async function generateReviewed(kind: Kind, ctx: Ctx, llm: Llm): Promise<Outcome> {
  let usd = 0
  try {
    const draft = await llm.call<Content>({
      role: 'writer',
      system:
        'You write short, warm, concrete listings for a Bengaluru community-activities app, as the named host. No hype, no emoji spam, no real people or brands, no claims you cannot know. Output only JSON.',
      user: `Write a ${kind} as host ${ctx.hostName}. Interest: ${ctx.interest}. Area: ${ctx.area}.${ctx.venueName ? ` Venue: ${ctx.venueName}.` : ''}${ctx.communityName ? ` Community: ${ctx.communityName}.` : ''}${ctx.priceRupees !== undefined ? ` Price: ${ctx.priceRupees === 0 ? 'free' : 'Rs ' + ctx.priceRupees}.` : ''} Do not repeat these titles: ${ctx.recentTitles.slice(-8).join(' | ') || 'none'}.`,
      schemaName: `${kind}_draft`,
      schema: SCHEMAS[kind],
    })
    usd += draft.usd
    const clean = sanitize(kind, draft.data)
    if (!clean) return { status: 'rejected', reason: 'draft failed validation', usd }
    const verdict = await llm.call<{ verdict: 'approve' | 'reject' | 'revise'; reason: string; revisedJson: string }>({
      role: 'judge',
      system:
        'You review text a host wants to post on a community app. Approve only if it is clear, plausible, polite, specific, not spammy, not a copy of a recent title, and safe. Reject with a reason, or revise by returning the corrected object as JSON in revisedJson (same fields as the draft). Output only JSON.',
      user: `Kind: ${kind}\nRecent titles: ${ctx.recentTitles.slice(-8).join(' | ') || 'none'}\nDraft: ${JSON.stringify(clean)}`,
      schemaName: 'review',
      schema: JUDGE_SCHEMA,
    })
    usd += verdict.usd
    if (verdict.data.verdict === 'approve') return { status: 'ok', content: clean, usd }
    if (verdict.data.verdict === 'revise') {
      try {
        const rev = sanitize(kind, JSON.parse(verdict.data.revisedJson))
        if (rev) return { status: 'ok', content: rev, usd }
      } catch {
        /* fall through to reject */
      }
      return { status: 'rejected', reason: `revision unusable: ${verdict.data.reason}`, usd }
    }
    return { status: 'rejected', reason: verdict.data.reason || 'rejected', usd }
  } catch (e) {
    if (e instanceof BudgetRefused) return { status: 'unavailable', reason: e.reason }
    return { status: 'unavailable', reason: String((e as Error).message).slice(0, 200) }
  }
}

const DECIDE_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['book', 'reason'],
  properties: { book: { type: 'boolean' }, reason: str(160) },
}
/** Writer decides book/skip for one 'considered' booking. Throws BudgetRefused/LlmError to the caller. */
export async function decideBooking(
  llm: Llm,
  p: { name: string; interests: string[]; area: string; sensitivity: number },
  e: { title: string; pricePaise: number; area?: string; description?: string },
): Promise<{ book: boolean; reason: string; usd: number }> {
  const r = await llm.call<{ book: boolean; reason: string }>({
    role: 'writer',
    system: 'You play one fictional member of a Bengaluru community app deciding whether to book an event. Be realistic: many people skip. Answer with a one-sentence reason in first person.',
    user: `You are ${p.name}, lives in ${p.area}, likes ${p.interests.join(', ')}; price sensitivity ${p.sensitivity.toFixed(1)} of 1. Event: "${e.title}"${e.area ? ` in ${e.area}` : ''}, ${e.pricePaise === 0 ? 'free' : 'Rs ' + e.pricePaise / 100}. ${(e.description ?? '').slice(0, 300)} Book?`,
    schemaName: 'booking_decision',
    schema: DECIDE_SCHEMA,
    maxOutputTokens: 120,
  })
  return { book: !!r.data.book, reason: String(r.data.reason ?? '').slice(0, 160), usd: r.usd }
}
