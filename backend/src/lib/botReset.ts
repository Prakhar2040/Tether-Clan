import { sql } from 'drizzle-orm'
import { db } from '../db/client'
import { seedGuard } from './seedGuard'

/* Remove everything the bots made, and nothing else.
 *
 * "Everything the bots made" is: the bot people; whatever they hold (memberships, orders and tickets,
 * attendance, reactions, votes, posts, photos, results); and the communities they started, with
 * those communities' events, posts, polls, photos, competitions and series. A community counts as
 * the bots' own when a bot owns it and no real person is an owner or admin of it, so a seeded or
 * human-run community is never touched, however many bots joined it.
 *
 * It is a deliberate, destructive action, so it is guarded like the seed: it refuses on a database
 * that is not local unless ALLOW_BOT_RESET=1.
 */

export function botResetGuard(env: NodeJS.ProcessEnv): { ok: true } | { ok: false; message: string } {
  const g = seedGuard({ ...env, ALLOW_REMOTE_SEED: env.ALLOW_BOT_RESET })
  return g.ok
    ? g
    : { ok: false, message: g.message.replace('Refusing to seed', 'Refusing to remove the bots\' data').replace('The seed truncates every table. Set ALLOW_REMOTE_SEED=1', 'This deletes the bots and everything they made. Set ALLOW_BOT_RESET=1') }
}

export interface BotResetCounts {
  botPeople: number
  communities: number
  events: number
  orders: number
  tickets: number
  posts: number
  memberships: number
  other: number
}

/** `idPrefix` limits the reset to bots whose id starts with it. The tests use it so they can never
 *  remove a real run's data from a shared database; the HTTP route never passes one. */
export async function resetBotData(opts: { idPrefix?: string } = {}): Promise<BotResetCounts> {
  const prefix = opts.idPrefix ? `${opts.idPrefix}%` : null
  return db.transaction(async (tx) => {
    const n = async (q: ReturnType<typeof sql>) => Number((await tx.execute(q)).rowCount ?? 0)

    await tx.execute(sql`create temp table _bp on commit drop as select id from people where is_bot and (${prefix}::text is null or id like ${prefix})`)
    await tx.execute(sql`
      create temp table _bc on commit drop as
      select c.id from communities c
      where exists (select 1 from memberships m where m.community_id = c.id and m.role = 'owner' and m.person_id in (select id from _bp))
        and not exists (select 1 from memberships m join people p on p.id = m.person_id
                        where m.community_id = c.id and m.role in ('owner', 'admin') and not p.is_bot)`)
    await tx.execute(sql`create temp table _be on commit drop as select id from events where community_id in (select id from _bc)`)
    await tx.execute(sql`create temp table _bo on commit drop as select id from orders where event_id in (select id from _be) or person_id in (select id from _bp)`)
    await tx.execute(sql`create temp table _bpost on commit drop as select id from posts where community_id in (select id from _bc) or author_id in (select id from _bp)`)

    let other = 0
    const tickets = await n(sql`delete from tickets where order_id in (select id from _bo) or event_id in (select id from _be)`)
    const orders = await n(sql`delete from orders where id in (select id from _bo)`)
    other += await n(sql`delete from attendance where event_id in (select id from _be) or person_id in (select id from _bp)`)
    other += await n(sql`delete from poll_votes where post_id in (select id from _bpost) or person_id in (select id from _bp)`)
    other += await n(sql`delete from poll_options where post_id in (select id from _bpost)`)
    other += await n(sql`delete from reactions where post_id in (select id from _bpost) or person_id in (select id from _bp)`)
    const posts = await n(sql`delete from posts where id in (select id from _bpost)`)
    other += await n(sql`delete from photos where community_id in (select id from _bc) or by_id in (select id from _bp)`)
    other += await n(sql`delete from results where person_id in (select id from _bp) or competition_id in (select id from competitions where community_id in (select id from _bc))`)
    other += await n(sql`delete from competitions where community_id in (select id from _bc)`)
    const events = await n(sql`delete from events where id in (select id from _be)`)
    other += await n(sql`delete from series where community_id in (select id from _bc)`)
    const memberships = await n(sql`delete from memberships where community_id in (select id from _bc) or person_id in (select id from _bp)`)
    const communities = await n(sql`delete from communities where id in (select id from _bc)`)
    const botPeople = await n(sql`delete from people where id in (select id from _bp)`)

    return { botPeople, communities, events, orders, tickets, posts, memberships, other }
  })
}
