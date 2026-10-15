import Fastify from 'fastify'
import cors from '@fastify/cors'
import rateLimit from '@fastify/rate-limit'
import { botRoutes } from './routes/bots'
import { hostingRoutes } from './routes/hosting'
import { searchRoutes } from './routes/search'
import { orderRoutes } from './routes/orders'
import { membershipRoutes } from './routes/membership'
import { doorRoutes } from './routes/door'
import { communityRoutes } from './routes/communities'
import { postRoutes } from './routes/posts'
import { leaderboardRoutes } from './routes/leaderboard'
import { paymentRoutes } from './routes/payments'

/* The server without a socket on it. The local entry point listens on a port;
   the Lambda entry point hands requests to it directly. Both need the same
   routes, so they are registered once, here. */
export async function buildApp() {
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info' } })

  /* Behind CloudFront the Lambda's own URL is public, so anyone who found it could
     skip the password CloudFront asks for. CloudFront stamps every request it forwards
     with a secret header; when a secret is configured, anything without it is refused.
     Locally there is no secret and no check. */
  const originSecret = process.env.ORIGIN_SECRET
  if (originSecret) {
    app.addHook('onRequest', async (req, reply) => {
      if (req.headers['x-origin-verify'] !== originSecret) {
        return reply.code(403).send({ error: 'forbidden' })
      }
    })
  }

  await app.register(cors, { origin: true })

  /* Errors that carry their own 4xx status (a bot without its key, a 429) answer as
     { error }; anything else is a 500 that does not leak internals. */
  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    const code = err.statusCode ?? 500
    if (code >= 500) {
      req.log.error(err)
      return reply.code(500).send({ error: 'Something went wrong' })
    }
    return reply.code(code).send({ error: err.message })
  })

  /* One bucket per person (x-user-id) or, with none, per client address. In memory, so on
     Lambda it is per warm instance: a brake against a runaway bot, not a quota. */
  await app.register(rateLimit, {
    max: Number(process.env.RATE_LIMIT_PER_MIN) || 120,
    timeWindow: '1 minute',
    allowList: (req) => req.url.split('?')[0] === '/api/health',
    keyGenerator: (req) => {
      const u = req.headers['x-user-id']
      const id = (Array.isArray(u) ? u[0] : u)?.trim()
      if (id) return 'u:' + id
      const f = req.headers['x-forwarded-for']
      const first = (Array.isArray(f) ? f[0] : f)?.split(',')[0]?.trim()
      return 'ip:' + (first || req.ip)
    },
    errorResponseBuilder: (_req, ctx) => {
      const e = new Error('Too many requests, slow down (retry in ' + ctx.after + ')') as Error & { statusCode: number }
      e.statusCode = 429
      return e
    },
  })
  await app.register(searchRoutes)
  await app.register(orderRoutes)
  await app.register(paymentRoutes)
  await app.register(membershipRoutes)
  await app.register(doorRoutes)
  await app.register(communityRoutes)
  await app.register(postRoutes)
  await app.register(leaderboardRoutes)
  await app.register(botRoutes)
  await app.register(hostingRoutes)

  return app
}
