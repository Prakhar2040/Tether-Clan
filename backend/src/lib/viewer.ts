import type { FastifyRequest } from 'fastify'
import { eq } from 'drizzle-orm'
import { createHash, timingSafeEqual } from 'node:crypto'
import { db, schema } from '../db/client'

/* Who is asking.
 *
 * A header, not a session — deliberately. Real auth is its own project and
 * nothing local needs it yet, but every write has to be attributable from the
 * first one or you end up retrofitting an actor through a dozen call sites.
 * A bot sets `x-user-id`; a browser gets the demo viewer. When sessions
 * arrive, only this file changes.
 */

export const DEMO_VIEWER = 'you'

export class ViewerUnknown extends Error {
  constructor(id: string) {
    super(`No such person: ${id}`)
  }
}

/** Acting as a bot person without the server's bot key. Carries a status so the app's
 *  error handler answers 403 wherever a route lets it through. */
export class BotKeyRejected extends Error {
  statusCode = 403
  constructor() {
    super('Bot identity requires a valid bot key')
  }
}

/** Constant-time check of x-bot-key against BOT_API_KEY. No server key means no bot acts. */
export function botKeyOk(req: FastifyRequest): boolean {
  const expected = process.env.BOT_API_KEY
  if (!expected) return false
  const h = req.headers['x-bot-key']
  const given = Array.isArray(h) ? h[0] : h
  if (!given) return false
  const a = createHash('sha256').update(given).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}

export async function viewerOf(req: FastifyRequest): Promise<string> {
  const header = req.headers['x-user-id']
  const id = (Array.isArray(header) ? header[0] : header)?.trim() || DEMO_VIEWER
  const [found] = await db
    .select({ id: schema.people.id, isBot: schema.people.isBot })
    .from(schema.people)
    .where(eq(schema.people.id, id))
    .limit(1)
  if (!found) throw new ViewerUnknown(id)
  if (found.isBot && !botKeyOk(req)) throw new BotKeyRejected()
  return found.id
}
