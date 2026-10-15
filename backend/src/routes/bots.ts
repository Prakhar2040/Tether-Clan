import type { FastifyInstance } from 'fastify'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { db, schema } from '../db/client'
import { parse } from '../lib/body'
import { botKeyOk } from '../lib/viewer'
import { botResetGuard, resetBotData } from '../lib/botReset'

/* Registering simulated people. Only the bot program holds the key, so this is the one
   route that needs no x-user-id: the person it names does not exist yet. */
const Body = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/, 'a slug: 3-40 chars of a-z, 0-9 and -'),
    name: z.string().trim().min(1).max(60),
    initials: z.string().trim().min(1).max(3),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'a hex colour like #a1b2c3'),
  })
  .strict()

const view = (p: { id: string; name: string; initials: string; color: string }) => ({
  id: p.id,
  name: p.name,
  initials: p.initials,
  color: p.color,
})

export async function botRoutes(app: FastifyInstance) {
  /** Remove every bot and everything they made (see lib/botReset). Needs the bot key and an
   *  explicit confirm, and refuses on a non-local database unless ALLOW_BOT_RESET=1. */
  app.post('/api/bots/reset', async (req, reply) => {
    if (!botKeyOk(req)) return reply.code(403).send({ error: 'Bot identity requires a valid bot key' })
    const b = parse(z.object({ confirm: z.literal(true) }).strict(), req.body, reply)
    if (!b) return
    const guard = botResetGuard(process.env)
    if (!guard.ok) return reply.code(403).send({ error: guard.message })
    return reply.code(200).send({ removed: await resetBotData() })
  })

  app.post('/api/bots/people', async (req, reply) => {
    if (!botKeyOk(req)) return reply.code(403).send({ error: 'Bot identity requires a valid bot key' })
    const b = parse(Body, req.body, reply)
    if (!b) return
    const inserted = await db
      .insert(schema.people)
      .values({ ...b, isBot: true })
      .onConflictDoNothing()
      .returning()
    if (inserted.length > 0) return reply.code(201).send(view(inserted[0]))
    const [existing] = await db.select().from(schema.people).where(eq(schema.people.id, b.id)).limit(1)
    if (!existing.isBot) return reply.code(409).send({ error: 'That id belongs to a real person' })
    return view(existing)
  })
}
