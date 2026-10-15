import { describe, expect, it } from 'vitest'
import { Api } from '../src/api'
import { dryCast } from '../src/personas'
import { loadConfig } from '../src/config'

/* Things the real server insists on that the built-in mock server never noticed. Both of
   these made a full dry run against the real API do nothing at all: every registration was
   rejected and every join failed. */

describe('what the real server requires', () => {
  it('registers bots under ids it accepts (slug: 3-40 characters of a-z, 0-9, hyphen)', async () => {
    const people = dryCast(loadConfig())
    expect(people.length).toBeGreaterThan(0)
    for (const p of people) expect(p.id).toMatch(/^[a-z0-9-]{3,40}$/)
    expect(new Set(people.map((p) => p.id)).size).toBe(people.length)
  })

  it('does not call a request without a body JSON (the server answers 400 to that)', async () => {
    const seen: Record<string, string>[] = []
    const api = new Api({
      base: 'http://x',
      botKey: 'k',
      fetchImpl: (async (_u: unknown, init: { headers: Record<string, string> }) => {
        seen.push(init.headers)
        return new Response('{}', { status: 200 })
      }) as unknown as typeof fetch,
    })
    await api.request('POST', '/api/communities/c/join', { as: 'bot-m01' })
    await api.request('POST', '/api/events/e/orders', { as: 'bot-m01', body: { qty: 1 } })
    expect(seen[0]['content-type']).toBeUndefined()
    expect(seen[1]['content-type']).toBe('application/json')
  })
})
