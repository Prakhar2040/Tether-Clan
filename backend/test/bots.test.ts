import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { eq, inArray, like, sql } from 'drizzle-orm'
import { buildApp } from '../src/app'
import { db, pool, schema } from '../src/db/client'
import { seedGuard } from '../src/lib/seedGuard'

/* Bot identity and the host write side, against the real local Postgres. Everything is
   created under one prefix and only that prefix is removed. */

const T = 'bottest'
const KEY = 'test-bot-key-0123456789'
const P = { bot: `${T}-bot`, human: `${T}-human`, host: `${T}-host`, member: `${T}-member`, newbie: `${T}-newbie` }
const COMM = `${T}-comm`
const VENUE = `${T}-venue`
let app: Awaited<ReturnType<typeof buildApp>>

const inject = (method: 'GET' | 'POST', url: string, who?: string, payload?: unknown) =>
  app.inject({ method, url, headers: who ? { 'x-user-id': who } : {}, payload: payload as never })
const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString()
const eventBody = (o: Record<string, unknown> = {}) => ({
  title: 'Zorblax tournament night',
  description: 'Bring friends',
  venueId: VENUE,
  startsAt: inDays(3),
  capacity: 10,
  pricePaise: 25000,
  ...o,
})

beforeAll(async () => {
  process.env.LOG_LEVEL = 'silent'
  process.env.BOT_API_KEY = KEY
  app = await buildApp()
  await db.insert(schema.people).values([
    { id: P.bot, name: 'Bot', initials: 'B', color: '#000000', isBot: true },
    { id: P.human, name: 'Human', initials: 'H', color: '#000000' },
    { id: P.host, name: 'Host', initials: 'H', color: '#000000' },
    { id: P.member, name: 'Member', initials: 'M', color: '#000000' },
    { id: P.newbie, name: 'Newbie', initials: 'N', color: '#000000' },
  ])
  await db.insert(schema.venues).values({ id: VENUE, name: 'Bottest Hall', areaName: 'Indiranagar', address: '1 Test Rd', lat: 12.97, lng: 77.64 })
  await db.insert(schema.communities).values({ id: COMM, name: COMM, blurb: 'x', description: 'x', areaName: 'x', categoryLabel: 'x', color: '#000000' })
  const m = (personId: string, role: 'owner' | 'member') => ({ id: `${COMM}:${personId}`, personId, communityId: COMM, role, joinedAt: new Date() })
  await db.insert(schema.memberships).values([m(P.host, 'owner'), m(P.member, 'member')])
})

afterAll(async () => {
  // Communities made through the API have slugs of their own; find them by their owners.
  const owned = (
    await db.select({ c: schema.memberships.communityId }).from(schema.memberships).where(inArray(schema.memberships.personId, Object.values(P)))
  ).map((r) => r.c)
  const all = [...new Set([COMM, ...owned])]
  const list = sql.join(all.map((c) => sql`${c}`), sql`, `)
  await db.execute(sql`delete from poll_votes where post_id in (select id from posts where community_id in (${list}))`)
  await db.execute(sql`delete from poll_options where post_id in (select id from posts where community_id in (${list}))`)
  await db.delete(schema.posts).where(inArray(schema.posts.communityId, all))
  await db.delete(schema.events).where(inArray(schema.events.communityId, all))
  await db.delete(schema.memberships).where(inArray(schema.memberships.communityId, all))
  await db.delete(schema.communities).where(inArray(schema.communities.id, all))
  await db.delete(schema.venues).where(eq(schema.venues.id, VENUE))
  await db.delete(schema.people).where(like(schema.people.id, `${T}-%`))
  await app.close()
  await pool.end()
})

describe('bot identity', () => {
  const ping = (headers: Record<string, string>) =>
    app.inject({ method: 'GET', url: '/api/memberships', headers: { 'x-user-id': P.bot, ...headers } })

  it('refuses a bot with no key, a wrong key, and any bot when the server has no key', async () => {
    const none = await ping({})
    expect(none.statusCode).toBe(403)
    expect(none.json().error).toBe('Bot identity requires a valid bot key')
    expect((await ping({ 'x-bot-key': 'nope' })).statusCode).toBe(403)
    delete process.env.BOT_API_KEY
    expect((await ping({ 'x-bot-key': KEY })).statusCode).toBe(403)
    expect((await ping({ 'x-bot-key': '' })).statusCode).toBe(403)
    process.env.BOT_API_KEY = KEY
  })

  it('lets a bot with the right key act', async () => {
    expect((await ping({ 'x-bot-key': KEY })).statusCode).toBe(200)
  })

  it('leaves non-bot people and the demo viewer alone, key or no key', async () => {
    expect((await inject('GET', '/api/memberships', P.human)).statusCode).toBe(200)
    expect((await inject('GET', '/api/memberships')).statusCode).toBe(200)
    delete process.env.BOT_API_KEY
    expect((await inject('GET', '/api/memberships', P.human)).statusCode).toBe(200)
    process.env.BOT_API_KEY = KEY
  })
})

describe('POST /api/bots/people', () => {
  const reg = (body: unknown, key: string | null = KEY) =>
    app.inject({ method: 'POST', url: '/api/bots/people', headers: key ? { 'x-bot-key': key } : {}, payload: body as never })
  const person = { id: `${T}-reg1`, name: 'Reg One', initials: 'RO', color: '#a1b2c3' }

  it('needs the key', async () => {
    expect((await reg(person, null)).statusCode).toBe(403)
    expect((await reg(person, 'bad')).statusCode).toBe(403)
  })

  it('is idempotent, and never exposes is_bot', async () => {
    const a = await reg(person)
    expect(a.statusCode).toBe(201)
    expect(a.json()).toEqual(person)
    const b = await reg({ ...person, name: 'Changed' })
    expect(b.statusCode).toBe(200)
    expect(b.json()).toEqual(person)
    const [row] = await db.select().from(schema.people).where(eq(schema.people.id, person.id))
    expect(row.isBot).toBe(true)
  })

  it('refuses to overwrite a human, and validates the slug', async () => {
    expect((await reg({ ...person, id: P.human })).statusCode).toBe(409)
    const [h] = await db.select().from(schema.people).where(eq(schema.people.id, P.human))
    expect(h.isBot).toBe(false)
    expect(h.name).toBe('Human')
    expect((await reg({ ...person, id: 'Bad Id!' })).statusCode).toBe(400)
    expect((await reg({ ...person, extra: 1 })).statusCode).toBe(400)
  })
})

describe('host-only writes', () => {
  it('refuses members, outsiders and unknown viewers on events and posts', async () => {
    for (const who of [P.member, P.human, `${T}-nobody`]) {
      const want = who.endsWith('nobody') ? 401 : 403
      expect((await inject('POST', `/api/communities/${COMM}/events`, who, eventBody())).statusCode).toBe(want)
      expect((await inject('POST', `/api/communities/${COMM}/posts`, who, { kind: 'note', body: 'hi' })).statusCode).toBe(want)
    }
    expect((await inject('POST', `/api/communities/nope-${T}/events`, P.host, eventBody())).statusCode).toBe(404)
  })

  it('lets a host post a note and a poll that members can then vote on', async () => {
    const note = await inject('POST', `/api/communities/${COMM}/posts`, P.host, { kind: 'note', body: 'Hello all', emoji: '🎲' })
    expect(note.statusCode).toBe(201)
    const poll = await inject('POST', `/api/communities/${COMM}/posts`, P.host, { kind: 'poll', body: 'Which night?', options: ['Fri', 'Sat'] })
    expect(poll.statusCode).toBe(201)
    expect(poll.json().options).toEqual([{ id: 'o1', label: 'Fri' }, { id: 'o2', label: 'Sat' }])
    expect((await inject('POST', `/api/posts/${poll.json().id}/vote/o2`, P.member)).statusCode).toBe(200)
    const list = await inject('GET', `/api/communities/${COMM}/posts`, P.member)
    expect(list.json().posts.find((p: { id: string }) => p.id === poll.json().id).poll.votedFor).toBe('o2')
  })

  it('validates posts', async () => {
    const post = (b: unknown) => inject('POST', `/api/communities/${COMM}/posts`, P.host, b)
    expect((await post({ kind: 'poll', body: 'q' })).statusCode).toBe(400)
    expect((await post({ kind: 'poll', body: 'q', options: ['one'] })).statusCode).toBe(400)
    expect((await post({ kind: 'note', body: 'q', options: ['a', 'b'] })).statusCode).toBe(400)
    expect((await post({ kind: 'note', body: 'q', replyTo: 'x' })).statusCode).toBe(400)
    expect((await post({ kind: 'note', body: '' })).statusCode).toBe(400)
  })
})

describe('creating events', () => {
  const make = (b: unknown) => inject('POST', `/api/communities/${COMM}/events`, P.host, b)

  it('rejects bad input with a clear 400', async () => {
    const bad = async (o: Record<string, unknown>, field: string) => {
      const r = await make(eventBody(o))
      expect(r.statusCode).toBe(400)
      expect(JSON.stringify(r.json().problems)).toContain(field)
    }
    await bad({ startsAt: inDays(-1) }, 'startsAt')
    await bad({ startsAt: new Date(Date.now() + 1_800_000).toISOString() }, 'startsAt')
    await bad({ startsAt: inDays(200) }, 'startsAt')
    await bad({ endsAt: inDays(2) }, 'endsAt')
    await bad({ venueId: 'no-such-venue' }, 'venueId')
    await bad({ capacity: 0 }, 'capacity')
    await bad({ capacity: 501 }, 'capacity')
    await bad({ pricePaise: -1 }, 'pricePaise')
    await bad({ pricePaise: 5_000_001 }, 'pricePaise')
    await bad({ tags: Array.from({ length: 9 }, (_, i) => `t${i}`) }, 'tags')
    await bad({ currency: 'USD' }, 'currency')
  })

  it('creates an on-sale event that search finds straight away', async () => {
    const res = await make(eventBody({ tags: ['zorblax'], beginnerFriendly: true, endsAt: inDays(3.1) }))
    expect(res.statusCode).toBe(201)
    const ev = res.json()
    expect(ev.status).toBe('on_sale')
    const found = await inject('GET', '/api/search?q=zorblax')
    expect(found.statusCode).toBe(200)
    expect(found.json().events.map((e: { id: string }) => e.id)).toContain(ev.id)
  })
})

describe('GET /api/events/:id', () => {
  it('has the documented shape, no counts, and flips to sold_out', async () => {
    const created = (await inject('POST', `/api/communities/${COMM}/events`, P.host, eventBody({ capacity: 1, title: 'Tiny table night' }))).json()
    const res = await inject('GET', `/api/events/${created.id}`)
    expect(res.statusCode).toBe(200)
    const e = res.json()
    expect(Object.keys(e).sort()).toEqual(
      ['beginnerFriendly', 'category', 'categoryLabel', 'community', 'currency', 'dateLabel', 'dayLabel', 'description', 'endsAt', 'id', 'levelLabel', 'pricePaise', 'startsAt', 'startsInLabel', 'status', 'tags', 'timeLabel', 'title', 'venue'].sort(),
    )
    expect(e.community).toEqual({ id: COMM, name: COMM })
    expect(e.venue).toEqual({ id: VENUE, name: 'Bottest Hall', areaName: 'Indiranagar', address: '1 Test Rd', lat: 12.97, lng: 77.64 })
    expect(e.currency).toBe('INR')
    expect(e.status).toBe('on_sale')
    expect(JSON.stringify(e)).not.toMatch(/capacity|seats|attend|taken/i)

    await db.insert(schema.orders).values({ id: `${T}-o1`, eventId: created.id, personId: P.member, ref: `${T}-REF`, qty: 1, pricePaise: 25000, state: 'paid' })
    expect((await inject('GET', `/api/events/${created.id}`)).json().status).toBe('sold_out')
    await db.delete(schema.orders).where(eq(schema.orders.id, `${T}-o1`))
  })

  it('404s for a missing event', async () => {
    expect((await inject('GET', `/api/events/${T}-missing`)).statusCode).toBe(404)
  })
})

describe('communities and venues', () => {
  it('lists venues', async () => {
    const res = await inject('GET', '/api/venues')
    expect(res.json().venues.find((v: { id: string }) => v.id === VENUE)).toEqual({ id: VENUE, name: 'Bottest Hall', areaName: 'Indiranagar', address: '1 Test Rd', lat: 12.97, lng: 77.64 })
  })

  it('makes the creator an owner who can then post an event; ids stay unique', async () => {
    const body = { name: `${T} Chess Circle`, blurb: 'Blitz', description: 'Weekly chess', areaName: 'Koramangala', categoryLabel: 'Chess' }
    const a = await inject('POST', '/api/communities', P.newbie, body)
    expect(a.statusCode).toBe(201)
    expect(a.json().id).toBe(`${T}-chess-circle`)
    expect(a.json().ownerIds).toEqual([P.newbie])
    const b = await inject('POST', '/api/communities', P.human, body)
    expect(b.json().id).toBe(`${T}-chess-circle-2`)
    expect((await inject('POST', '/api/communities', P.newbie, { ...body, nope: 1 })).statusCode).toBe(400)

    const ev = await inject('POST', `/api/communities/${a.json().id}/events`, P.newbie, eventBody({ title: 'First blitz' }))
    expect(ev.statusCode).toBe(201)
    expect((await inject('GET', `/api/communities/${a.json().id}`)).json().ownerIds).toEqual([P.newbie])
  })
})

describe('rate limiting', () => {
  it('answers 429 JSON past the limit, per person, and never limits health', async () => {
    process.env.RATE_LIMIT_PER_MIN = '3'
    const small = await buildApp()
    delete process.env.RATE_LIMIT_PER_MIN
    try {
      const hit = (who: string) => small.inject({ method: 'GET', url: '/api/venues', headers: { 'x-user-id': who } })
      for (let i = 0; i < 3; i++) expect((await hit('a')).statusCode).toBe(200)
      const blocked = await hit('a')
      expect(blocked.statusCode).toBe(429)
      expect(typeof blocked.json().error).toBe('string')
      expect((await hit('b')).statusCode).toBe(200)
      for (let i = 0; i < 6; i++) expect((await small.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200)
    } finally {
      await small.close()
    }
  })
})

describe('seed guard', () => {
  const url = (host: string) => ({ DATABASE_URL: `postgres://u:p@${host}:5433/db` }) as NodeJS.ProcessEnv
  it('allows local hosts only', () => {
    expect(seedGuard(url('localhost')).ok).toBe(true)
    expect(seedGuard(url('127.0.0.1')).ok).toBe(true)
    expect(seedGuard(url('[::1]')).ok).toBe(true)
    expect(seedGuard(url('prod.cluster.amazonaws.com')).ok).toBe(false)
    expect(seedGuard({ DB_HOST: 'x.rds.amazonaws.com', DATABASE_URL: 'postgres://localhost/db' } as NodeJS.ProcessEnv).ok).toBe(false)
    expect(seedGuard({} as NodeJS.ProcessEnv).ok).toBe(false)
  })
  it('can be overridden on purpose', () => {
    expect(seedGuard({ ...url('prod.example.com'), ALLOW_REMOTE_SEED: '1' }).ok).toBe(true)
    expect(seedGuard({ ...url('prod.example.com'), ALLOW_REMOTE_SEED: 'yes' }).ok).toBe(false)
  })
})
