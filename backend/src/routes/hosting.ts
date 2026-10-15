import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { asc, eq, like } from 'drizzle-orm'
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { db, schema } from '../db/client'
import { parse } from '../lib/body'
import { isHostOf } from '../lib/host'
import { seatsTaken } from '../lib/orders'
import { viewerOf, ViewerUnknown } from '../lib/viewer'
import { when } from '../lib/when'
import { now } from '../world'

/* The host's write side, plus the two reads a bot needs to act on it.
 *
 * Search reads Postgres on every request (db/repo.ts loadWorld has no cache), so an
 * event written here is searchable at once; there is nothing to invalidate. */

const slugOf = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'x'
const suffix = () => randomBytes(3).toString('hex')

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'a hex colour like #a1b2c3')

const CommunityBody = z
  .object({
    name: z.string().trim().min(3).max(60),
    blurb: z.string().trim().min(1).max(140),
    description: z.string().trim().min(1).max(2000),
    areaName: z.string().trim().min(1).max(60),
    categoryLabel: z.string().trim().min(1).max(40),
    color: hex.optional(),
  })
  .strict()

const HOUR = 3_600_000
const EventBody = z
  .object({
    title: z.string().trim().min(3).max(100),
    description: z.string().trim().min(1).max(2000),
    venueId: z.string().min(1).max(100),
    startsAt: z.iso.datetime({ offset: true }),
    endsAt: z.iso.datetime({ offset: true }).optional(),
    capacity: z.number().int().min(1).max(500),
    pricePaise: z.number().int().min(0).max(5_000_000),
    levelLabel: z.string().trim().min(1).max(40).optional(),
    category: z.string().trim().min(1).max(40).optional(),
    categoryLabel: z.string().trim().min(1).max(40).optional(),
    tags: z.array(z.string().trim().min(1).max(30)).max(8).optional(),
    beginnerFriendly: z.boolean().optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    const t = Date.parse(b.startsAt)
    const at = now().getTime()
    if (t < at + HOUR) ctx.addIssue({ code: 'custom', path: ['startsAt'], message: 'must be at least 1 hour from now' })
    if (t > at + 180 * 24 * HOUR) ctx.addIssue({ code: 'custom', path: ['startsAt'], message: 'must be within 180 days' })
    if (b.endsAt && Date.parse(b.endsAt) <= t) ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'must be after startsAt' })
  })

const PostBody = z
  .object({
    kind: z.enum(['note', 'poll']),
    body: z.string().trim().min(1).max(2000),
    emoji: z.string().trim().min(1).max(8).optional(),
    options: z.array(z.string().trim().min(1).max(80)).min(2).max(6).optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.kind === 'poll' && !b.options) ctx.addIssue({ code: 'custom', path: ['options'], message: 'a poll needs 2 to 6 options' })
    if (b.kind === 'note' && b.options) ctx.addIssue({ code: 'custom', path: ['options'], message: 'only a poll has options' })
  })

/** Viewer must be a live owner/admin of the community. Replies and returns null otherwise. */
async function hostOfCommunity(
  req: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
): Promise<string | null> {
  let caller: string
  try {
    caller = await viewerOf(req)
  } catch (e) {
    if (e instanceof ViewerUnknown) {
      reply.code(401).send({ error: e.message })
      return null
    }
    throw e
  }
  const [c] = await db
    .select({ id: schema.communities.id })
    .from(schema.communities)
    .where(eq(schema.communities.id, req.params.id))
    .limit(1)
  if (!c) {
    reply.code(404).send({ error: 'No such community' })
    return null
  }
  if (!(await isHostOf(caller, c.id))) {
    reply.code(403).send({ error: 'Only a host of this community can do that' })
    return null
  }
  return caller
}

const venueView = (v: typeof schema.venues.$inferSelect) => ({
  id: v.id,
  name: v.name,
  areaName: v.areaName,
  address: v.address,
  lat: v.lat,
  lng: v.lng,
})

export async function hostingRoutes(app: FastifyInstance) {
  app.get('/api/venues', async () => {
    const rows = await db.select().from(schema.venues).orderBy(asc(schema.venues.name))
    return { venues: rows.map(venueView) }
  })

  app.post('/api/communities', async (req, reply) => {
    let caller: string
    try {
      caller = await viewerOf(req)
    } catch (e) {
      if (e instanceof ViewerUnknown) return reply.code(401).send({ error: e.message })
      throw e
    }
    const b = parse(CommunityBody, req.body, reply)
    if (!b) return

    const base = slugOf(b.name)
    const taken = new Set(
      (
        await db
          .select({ id: schema.communities.id })
          .from(schema.communities)
          .where(like(schema.communities.id, `${base}%`))
      ).map((r) => r.id),
    )
    let id = base
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`

    const at = now()
    const color = b.color ?? '#6b7280'
    try {
      await db.transaction(async (tx) => {
        await tx.insert(schema.communities).values({
          id,
          name: b.name,
          blurb: b.blurb,
          description: b.description,
          areaName: b.areaName,
          categoryLabel: b.categoryLabel,
          color,
          startedAt: at,
        })
        await tx.insert(schema.memberships).values({
          id: `${id}:${caller}`,
          personId: caller,
          communityId: id,
          role: 'owner',
          joinedAt: at,
        })
      })
    } catch (e) {
      if ((e as { code?: string }).code === '23505') return reply.code(409).send({ error: 'That name was just taken, try again' })
      throw e
    }
    return reply.code(201).send({
      id,
      name: b.name,
      blurb: b.blurb,
      description: b.description,
      areaName: b.areaName,
      categoryLabel: b.categoryLabel,
      color,
      ownerIds: [caller],
      adminIds: [],
      memberCount: 1,
    })
  })

  app.post<{ Params: { id: string } }>('/api/communities/:id/events', async (req, reply) => {
    const caller = await hostOfCommunity(req, reply)
    if (!caller) return
    const b = parse(EventBody, req.body, reply)
    if (!b) return
    const [venue] = await db.select().from(schema.venues).where(eq(schema.venues.id, b.venueId)).limit(1)
    if (!venue) {
      return reply
        .code(400)
        .send({ error: 'That request did not make sense', problems: [{ field: 'venueId', says: 'no such venue' }] })
    }

    const id = `${req.params.id}-${slugOf(b.title)}-${suffix()}`
    await db.insert(schema.events).values({
      id,
      communityId: req.params.id,
      title: b.title,
      description: b.description,
      venueId: b.venueId,
      startsAt: new Date(b.startsAt),
      endsAt: b.endsAt ? new Date(b.endsAt) : null,
      capacity: b.capacity,
      pricePaise: b.pricePaise,
      status: 'on_sale',
      levelLabel: b.levelLabel ?? null,
      category: b.category ?? null,
      categoryLabel: b.categoryLabel ?? null,
      tags: b.tags ?? [],
      beginnerFriendly: b.beginnerFriendly ?? false,
    })
    return reply.code(201).send(await eventView(id))
  })

  app.post<{ Params: { id: string } }>('/api/communities/:id/posts', async (req, reply) => {
    const caller = await hostOfCommunity(req, reply)
    if (!caller) return
    const b = parse(PostBody, req.body, reply)
    if (!b) return
    const id = `${req.params.id}-p-${suffix()}${suffix()}`
    const options = (b.options ?? []).map((label, i) => ({ id: `o${i + 1}`, label }))
    await db.transaction(async (tx) => {
      await tx.insert(schema.posts).values({
        id,
        communityId: req.params.id,
        authorId: caller,
        kind: b.kind,
        emoji: b.emoji ?? null,
        body: b.body,
        postedAt: now(),
        pollQuestion: b.kind === 'poll' ? b.body : null,
      })
      if (options.length) {
        await tx
          .insert(schema.pollOptions)
          .values(options.map((o, i) => ({ id: `${id}:${o.id}`, postId: id, label: o.label, position: i })))
      }
    })
    return reply.code(201).send({
      id,
      communityId: req.params.id,
      kind: b.kind,
      body: b.body,
      emoji: b.emoji,
      options: b.kind === 'poll' ? options : undefined,
    })
  })

  app.get<{ Params: { id: string } }>('/api/events/:id', async (req, reply) => {
    const v = await eventView(req.params.id)
    if (!v) return reply.code(404).send({ error: 'No such event' })
    return v
  })
}

/* What a member may know about a night: no seat counts, no attendees. Sold out is
   derived from live seats (paid plus unexpired holds) and only the verdict leaves. */
async function eventView(id: string) {
  const [e] = await db.select().from(schema.events).where(eq(schema.events.id, id)).limit(1)
  if (!e || e.status === 'draft') return null
  const [community] = e.communityId
    ? await db
        .select({ id: schema.communities.id, name: schema.communities.name })
        .from(schema.communities)
        .where(eq(schema.communities.id, e.communityId))
        .limit(1)
    : []
  const [venue] = e.venueId ? await db.select().from(schema.venues).where(eq(schema.venues.id, e.venueId)).limit(1) : []
  let status: string = e.status
  if (e.status === 'on_sale') {
    const taken = await db.transaction((tx) => seatsTaken(tx, e.id))
    status = taken >= e.capacity ? 'sold_out' : 'on_sale'
  }
  const { startsAt, ...labels } = when(e.startsAt, now())
  return {
    id: e.id,
    title: e.title,
    description: e.description,
    community: community ?? null,
    venue: venue ? venueView(venue) : null,
    startsAt,
    endsAt: e.endsAt ? e.endsAt.toISOString() : null,
    ...labels,
    startsInLabel: labels.startsInLabel ?? null,
    pricePaise: e.pricePaise,
    currency: 'INR' as const,
    status,
    levelLabel: e.levelLabel,
    category: e.category,
    categoryLabel: e.categoryLabel,
    tags: e.tags ?? [],
    beginnerFriendly: e.beginnerFriendly,
  }
}
