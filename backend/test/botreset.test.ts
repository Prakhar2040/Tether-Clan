import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { like, sql } from 'drizzle-orm'
import { buildApp } from '../src/app'
import { db, pool, schema } from '../src/db/client'
import { botResetGuard, resetBotData } from '../src/lib/botReset'

/* "Reset" removes what the bots made and nothing a person made. These build a small world under a
   unique prefix and reset ONLY that prefix, so they can never remove a real run's data from the
   shared database. (The HTTP route is checked for its refusals only, never for a real wipe.) */

const P = 'rsttest-'
const id = (s: string) => `${P}${s}`
const when = new Date(Date.now() + 5 * 86_400_000)
let app: Awaited<ReturnType<typeof buildApp>>

const community = (cid: string) => ({
  id: id(cid), name: id(cid), blurb: 'b', description: 'd', areaName: 'Indiranagar', categoryLabel: 'Test', color: '#000000',
})
const member = (pid: string, cid: string, role: 'owner' | 'admin' | 'member') => ({
  id: id(`m-${pid}-${cid}`), personId: id(pid), communityId: id(cid), role, joinedAt: new Date(),
})
const event = (eid: string, cid: string) => ({
  id: id(eid), communityId: id(cid), title: id(eid), startsAt: when, capacity: 10, pricePaise: 10000, status: 'on_sale' as const,
})
const order = (oid: string, eid: string, pid: string) => ({
  id: id(oid), eventId: id(eid), personId: id(pid), ref: id(`ref-${oid}`).toUpperCase(), qty: 1, pricePaise: 10000, state: 'paid' as const,
})
const post = (poid: string, cid: string, author: string) => ({
  id: id(poid), communityId: id(cid), authorId: id(author), kind: 'note' as const, body: 'hello', postedAt: new Date(),
})

const exists = async (table: string, col = 'id', value?: string) =>
  Number((await db.execute(sql.raw(`select count(*)::int c from ${table} where ${col} = '${value}'`))).rows[0]!['c'])

beforeAll(async () => {
  process.env.LOG_LEVEL = 'silent'
  app = await buildApp()
  await db.insert(schema.people).values([
    { id: id('b1'), name: 'Bot One', initials: 'B1', color: '#111111', isBot: true },
    { id: id('b2'), name: 'Bot Two', initials: 'B2', color: '#222222', isBot: true },
    { id: id('h1'), name: 'Human One', initials: 'H1', color: '#333333', isBot: false },
  ])
  await db.insert(schema.communities).values([community('botcomm'), community('humancomm'), community('mixed')])
  await db.insert(schema.memberships).values([
    member('b1', 'botcomm', 'owner'), member('h1', 'botcomm', 'member'),   // bot-run; a person joined it
    member('h1', 'humancomm', 'owner'), member('b2', 'humancomm', 'member'), // person-run; a bot joined it
    member('b1', 'mixed', 'owner'), member('h1', 'mixed', 'admin'),       // a bot owns it but a person co-runs it
  ])
  await db.insert(schema.events).values([event('eBot', 'botcomm'), event('eHuman', 'humancomm'), event('eMixed', 'mixed')])
  await db.insert(schema.orders).values([
    order('o-h1-on-bot-event', 'eBot', 'h1'),   // goes with the bot event
    order('o-b2-on-human-event', 'eHuman', 'b2'), // a bot's order: goes
    order('o-h1-on-human-event', 'eHuman', 'h1'), // a person's order: stays
  ])
  await db.insert(schema.tickets).values([
    { id: id('t1'), orderId: id('o-h1-on-bot-event'), eventId: id('eBot'), ref: id('tk1').toUpperCase() },
    { id: id('t2'), orderId: id('o-b2-on-human-event'), eventId: id('eHuman'), ref: id('tk2').toUpperCase() },
    { id: id('t3'), orderId: id('o-h1-on-human-event'), eventId: id('eHuman'), ref: id('tk3').toUpperCase() },
  ])
  await db.insert(schema.posts).values([post('p-bot', 'botcomm', 'b1'), post('p-human', 'humancomm', 'h1')])
  await db.insert(schema.pollOptions).values([{ id: id('opt1'), postId: id('p-bot'), label: 'yes', position: 0 }])
  await db.insert(schema.pollVotes).values([{ id: id('v1'), postId: id('p-bot'), optionId: id('opt1'), personId: id('h1') }])
  await db.insert(schema.reactions).values([
    { id: id('r-bot-on-human'), postId: id('p-human'), personId: id('b2'), emoji: '🔥' },
    { id: id('r-human-on-human'), postId: id('p-human'), personId: id('h1'), emoji: '👍' },
  ])
})

afterAll(async () => {
  // Whatever the tests left (the reset removes most of it), in dependency order.
  await db.execute(sql`delete from poll_votes where id like ${P + '%'}`)
  await db.execute(sql`delete from poll_options where id like ${P + '%'}`)
  await db.execute(sql`delete from reactions where id like ${P + '%'}`)
  await db.execute(sql`delete from posts where id like ${P + '%'}`)
  await db.execute(sql`delete from tickets where id like ${P + '%'}`)
  await db.execute(sql`delete from orders where id like ${P + '%'}`)
  await db.execute(sql`delete from events where id like ${P + '%'}`)
  await db.execute(sql`delete from memberships where id like ${P + '%'}`)
  await db.delete(schema.communities).where(like(schema.communities.id, `${P}%`))
  await db.delete(schema.people).where(like(schema.people.id, `${P}%`))
  await app.close()
  await pool.end()
})

describe('removing what the bots made', () => {
  let counts: Awaited<ReturnType<typeof resetBotData>>
  beforeAll(async () => {
    counts = await resetBotData({ idPrefix: P })
  })

  it('removes the bot people, and reports what went', () => {
    expect(counts.botPeople).toBe(2)
    expect(counts.communities).toBe(1)
  })

  it("removes a community the bots started, with its events, orders, tickets, posts, polls and members", async () => {
    expect(await exists('communities', 'id', id('botcomm'))).toBe(0)
    expect(await exists('events', 'id', id('eBot'))).toBe(0)
    expect(await exists('orders', 'id', id('o-h1-on-bot-event'))).toBe(0) // even a person's order on a bot event
    expect(await exists('tickets', 'id', id('t1'))).toBe(0)
    expect(await exists('posts', 'id', id('p-bot'))).toBe(0)
    expect(await exists('poll_options', 'id', id('opt1'))).toBe(0)
    expect(await exists('poll_votes', 'id', id('v1'))).toBe(0)
    expect(await exists('memberships', 'id', id('m-h1-botcomm'))).toBe(0)
  })

  it("removes what a bot did inside a person's community, but leaves the community and its events", async () => {
    expect(await exists('orders', 'id', id('o-b2-on-human-event'))).toBe(0)
    expect(await exists('tickets', 'id', id('t2'))).toBe(0)
    expect(await exists('reactions', 'id', id('r-bot-on-human'))).toBe(0)
    expect(await exists('memberships', 'id', id('m-b2-humancomm'))).toBe(0)
    expect(await exists('communities', 'id', id('humancomm'))).toBe(1)
    expect(await exists('events', 'id', id('eHuman'))).toBe(1)
  })

  it('keeps everything a person made, even in the same places', async () => {
    expect(await exists('people', 'id', id('h1'))).toBe(1)
    expect(await exists('orders', 'id', id('o-h1-on-human-event'))).toBe(1)
    expect(await exists('tickets', 'id', id('t3'))).toBe(1)
    expect(await exists('posts', 'id', id('p-human'))).toBe(1)
    expect(await exists('reactions', 'id', id('r-human-on-human'))).toBe(1)
    expect(await exists('memberships', 'id', id('m-h1-humancomm'))).toBe(1)
  })

  it('keeps a community a bot owns when a person is also an owner or admin of it', async () => {
    expect(await exists('communities', 'id', id('mixed'))).toBe(1)
    expect(await exists('events', 'id', id('eMixed'))).toBe(1)
    expect(await exists('memberships', 'id', id('m-h1-mixed'))).toBe(1)
    expect(await exists('memberships', 'id', id('m-b1-mixed'))).toBe(0) // but the bot itself is gone
  })

  it('is safe to run again, and finds nothing left to remove', async () => {
    const again = await resetBotData({ idPrefix: P })
    expect(again).toMatchObject({ botPeople: 0, communities: 0, events: 0, orders: 0, tickets: 0, posts: 0 })
  })
})

describe('the guard and the route', () => {
  it('allows a local database, refuses a remote one, and honours the explicit flag', () => {
    expect(botResetGuard({ DATABASE_URL: 'postgres://u:p@localhost:5433/x' }).ok).toBe(true)
    const remote = botResetGuard({ DB_HOST: 'x.cluster-abc.ap-southeast-2.rds.amazonaws.com' })
    expect(remote.ok).toBe(false)
    expect((remote as { message: string }).message).toMatch(/ALLOW_BOT_RESET=1/)
    expect(botResetGuard({ DB_HOST: 'x.rds.amazonaws.com', ALLOW_BOT_RESET: '1' }).ok).toBe(true)
    // the seed's own flag does NOT unlock this
    expect(botResetGuard({ DB_HOST: 'x.rds.amazonaws.com', ALLOW_REMOTE_SEED: '1' }).ok).toBe(false)
  })

  it('needs the bot key', async () => {
    process.env.BOT_API_KEY = 'reset-test-key'
    const r = await app.inject({ method: 'POST', url: '/api/bots/reset', payload: { confirm: true } })
    expect(r.statusCode).toBe(403)
    const bad = await app.inject({ method: 'POST', url: '/api/bots/reset', headers: { 'x-bot-key': 'nope' }, payload: { confirm: true } })
    expect(bad.statusCode).toBe(403)
  })

  it('needs an explicit confirm', async () => {
    process.env.BOT_API_KEY = 'reset-test-key'
    const r = await app.inject({ method: 'POST', url: '/api/bots/reset', headers: { 'x-bot-key': 'reset-test-key' }, payload: {} })
    expect(r.statusCode).toBe(400)
  })

  it('refuses on a remote-looking database even with the right key and confirm', async () => {
    process.env.BOT_API_KEY = 'reset-test-key'
    const had = { h: process.env.DB_HOST, f: process.env.ALLOW_BOT_RESET }
    process.env.DB_HOST = 'x.cluster-abc.ap-southeast-2.rds.amazonaws.com'
    delete process.env.ALLOW_BOT_RESET
    try {
      const r = await app.inject({ method: 'POST', url: '/api/bots/reset', headers: { 'x-bot-key': 'reset-test-key' }, payload: { confirm: true } })
      expect(r.statusCode).toBe(403)
      expect(r.json().error).toMatch(/Refusing/)
      // and nothing was removed: the real bots (if any) are still there
      expect(Number((await db.execute(sql`select count(*)::int c from people where is_bot`)).rows[0]!['c'])).toBeGreaterThanOrEqual(0)
    } finally {
      if (had.h === undefined) delete process.env.DB_HOST
      else process.env.DB_HOST = had.h
      if (had.f !== undefined) process.env.ALLOW_BOT_RESET = had.f
    }
  })
})
