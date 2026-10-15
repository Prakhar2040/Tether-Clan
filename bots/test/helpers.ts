import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig, paths, ROOT, type Config } from '../src/config.js'

export const tmp = () => mkdtempSync(join(tmpdir(), 'bots-'))
export const testPaths = () => paths(tmp())
export const cfg = (over: (c: Config) => void = () => {}): Config => {
  // The shared config only. A developer's config.local.json (a fast live test, a low cap) must
  // never change what the tests see, so point the "local" overlay at a file that does not exist.
  const c = loadConfig(join(ROOT, 'config.json'), join(tmpdir(), 'no-such-config.local.json'))
  over(c)
  return c
}
export const noSleep = async () => {}

export interface FakeOpts {
  /** per schema name: JSON the "model" returns */
  replies?: Record<string, (body: any) => unknown>
  usage?: { input_tokens: number; output_tokens: number; input_tokens_details?: { cached_tokens: number } } | null
  status?: number[]
}
/** A fake OpenAI /v1/responses endpoint. Never touches the network. */
export function fakeOpenAI(o: FakeOpts = {}) {
  const calls: { body: any; headers: Record<string, string> }[] = []
  const statuses = [...(o.status ?? [])]
  const fetchImpl = (async (_url: string, init: any) => {
    const body = JSON.parse(init.body)
    calls.push({ body, headers: init.headers })
    const st = statuses.shift() ?? 200
    if (st !== 200) return new Response(JSON.stringify({ error: { message: 'nope ' + init.headers.authorization } }), { status: st, headers: st === 429 ? { 'retry-after': '1' } : {} })
    const name = body.text.format.name as string
    const reply = o.replies?.[name]?.(body) ?? defaultReply(name)
    const usage = o.usage === undefined ? { input_tokens: 800, output_tokens: 150, input_tokens_details: { cached_tokens: 0 } } : o.usage
    return new Response(
      JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(reply) }] }], ...(usage ? { usage } : {}) }),
      { status: 200 },
    )
  }) as unknown as typeof fetch
  return { fetchImpl, calls }
}
function defaultReply(name: string): unknown {
  if (name === 'event_draft') return { title: 'Sunday sunrise run in Indiranagar', description: 'An easy paced group run, all levels welcome, chai after.' }
  if (name === 'note_draft') return { emoji: '👋', body: 'See you all at the next session, bring water.' }
  if (name === 'poll_draft') return { emoji: '🗳️', body: 'Which slot suits you?', options: ['Morning', 'Evening'] }
  if (name === 'community_draft') return { name: 'Indiranagar Runners', blurb: 'Easy runs around Indiranagar.', description: 'A friendly running group for everyone.' }
  if (name === 'review') return { verdict: 'approve', reason: 'fine', revisedJson: '' }
  if (name === 'booking_decision') return { book: true, reason: 'Sounds fun and close to home.' }
  if (name === 'report') return { markdown: '# Report\n\nAll fine.' }
  if (name === 'cast') return { people: [] }
  return {}
}
