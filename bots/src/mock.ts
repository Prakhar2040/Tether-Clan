import { createServer, type Server } from 'node:http'

/** In-memory stand-in for the Tether API, for tests and free dry runs. Records every request. */
export function startMock(port = 0, opts: { botKey?: string; password?: string } = {}) {
  const hits: { method: string; path: string; user?: string; auth: boolean }[] = []
  const people = new Map<string, any>()
  const communities: any[] = [{ id: 'c_seed', name: 'Indiranagar Running Crew', blurb: 'running', categoryLabel: 'Sports' }, { id: 'c_seed2', name: 'Board Game Folk', blurb: 'board games', categoryLabel: 'Games' }]
  const events: any[] = [
    { id: 'e_free', title: 'Free Sunday run', pricePaise: 0, status: 'on_sale', tags: ['running'], score: 5, venue: { areaName: 'Indiranagar' } },
    { id: 'e_paid', title: 'Pottery workshop', pricePaise: 70000, status: 'on_sale', tags: ['pottery'], score: 3, venue: { areaName: 'HSR Layout' } },
  ]
  const posts = new Map<string, any[]>([['c_seed', [{ id: 'p1', body: 'Welcome!', kind: 'note' }, { id: 'p2', body: 'Vote', kind: 'poll', poll: { options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] } }]]])
  const orders: any[] = []
  const owners = new Map<string, string>() // community -> owner
  const joins = new Set<string>()
  let n = 0
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString()
      const body = raw ? JSON.parse(raw) : {}
      const user = req.headers['x-user-id'] as string | undefined
      const auth = !opts.password || req.headers.authorization === 'Basic ' + Buffer.from(`friends:${opts.password}`).toString('base64')
      hits.push({ method: req.method ?? '', path: url.pathname, user, auth })
      const send = (code: number, data: unknown) => {
        res.writeHead(code, { 'content-type': 'application/json' })
        res.end(JSON.stringify(data))
      }
      if (!auth) return send(401, { error: 'password' })
      if (opts.botKey && req.headers['x-bot-key'] !== opts.botKey) return send(403, { error: 'bad bot key' })
      const p = url.pathname
      const m = req.method
      let g: RegExpExecArray | null
      if (m === 'POST' && p === '/api/bots/people') return people.set(body.id, body), send(200, { ...body })
      if (m === 'GET' && p === '/api/venues') return send(200, { venues: [{ id: 'v1', name: 'Cubbon Park Gate', areaName: 'Indiranagar', address: 'x', lat: 12.97, lng: 77.64 }, { id: 'v2', name: 'Studio 5', areaName: 'HSR Layout', address: 'y', lat: 12.91, lng: 77.64 }] })
      if (m === 'GET' && p === '/api/search') return send(200, { groups: [], events: events.map((e) => ({ id: e.id, score: e.score })), hydrated: events })
      if (m === 'GET' && p === '/api/communities') return send(200, { communities })
      if (m === 'POST' && p === '/api/communities') {
        const c = { id: `c_${++n}`, ...body }
        communities.push(c)
        owners.set(c.id, user ?? '')
        return send(201, c)
      }
      if ((g = /^\/api\/communities\/([^/]+)\/events$/.exec(p)) && m === 'POST') {
        if (owners.get(g[1]) !== user) return send(403, { error: 'host only' })
        if (!body.title || !['v1', 'v2'].includes(body.venueId) || !(Date.parse(body.startsAt) >= Date.now() + 3600000) || !(body.capacity >= 1) || !(body.pricePaise >= 0)) return send(400, { error: 'bad event' })
        const e = { id: `e_${++n}`, status: 'on_sale', score: 2, ...body }
        events.push(e)
        return send(201, e)
      }
      if ((g = /^\/api\/communities\/([^/]+)\/posts$/.exec(p))) {
        if (m === 'GET') return send(200, { posts: posts.get(g[1]) ?? [] })
        if (owners.get(g[1]) !== user) return send(403, { error: 'host only' })
        const post = { id: `p_${++n}`, ...body, poll: body.kind === 'poll' ? { options: body.options.map((l: string, i: number) => ({ id: `o${i}`, label: l })) } : undefined }
        posts.set(g[1], [...(posts.get(g[1]) ?? []), post])
        return send(201, post)
      }
      if ((g = /^\/api\/events\/([^/]+)$/.exec(p)) && m === 'GET') {
        const e = events.find((x) => x.id === g![1])
        return e ? send(200, e) : send(404, { error: 'No such event' })
      }
      if ((g = /^\/api\/communities\/([^/]+)\/join$/.exec(p))) {
        const k = `${g[1]}|${user}`
        if (joins.has(k)) return send(200, { already: true, role: 'member' })
        joins.add(k)
        return send(201, { membershipId: 'm' })
      }
      if ((g = /^\/api\/events\/([^/]+)\/orders$/.exec(p))) {
        const e = events.find((x) => x.id === g![1])
        if (!e) return send(404, { error: 'No such event' })
        const qty = body.qty ?? 1
        if (!Number.isInteger(qty) || qty < 1 || qty > 6) return send(400, { error: 'bad qty' })
        if (e.status && e.status !== 'on_sale') return send(409, { error: `Not on sale (${e.status})` })
        const mine = orders.find((o) => o.eventId === e.id && o.personId === user && (o.state === 'held' || o.state === 'paid'))
        if (mine) return send(200, { already: true, ...mine })
        if (orders.filter((o) => o.eventId === e.id).length >= (e.capacity ?? 1e6)) return send(409, { error: 'Sold out' })
        const o = { id: `ord_${++n}`, eventId: e.id, personId: user, state: e.pricePaise === 0 ? 'paid' : 'held' }
        orders.push(o)
        return send(201, o)
      }
      if (m === 'GET' && p === '/api/orders') return send(200, { orders: orders.filter((o) => o.personId === user) })
      if ((g = /^\/api\/orders\/([^/]+)\/pay$/.exec(p))) {
        const o = orders.find((x) => x.id === g![1])
        if (!o || o.personId !== user) return send(404, { error: 'No such order' })
        if (o.state === 'paid') return send(200, { already: true, ...o })
        if (o.state === 'expired') return send(410, { error: 'That hold has expired' })
        if (o.state === 'seats_gone') return send(409, { error: 'Seats are gone' })
        o.state = 'paid'
        return send(200, { already: false, ...o })
      }
      if (/^\/api\/posts\/[^/]+\/reactions\/.+$/.test(p)) return send(200, { mine: true })
      if (/^\/api\/posts\/[^/]+\/vote\/[^/]+$/.test(p)) return send(200, { votedFor: 'x' })
      send(404, { error: 'not found ' + p })
    })
  })
  return new Promise<{ url: string; server: Server; hits: typeof hits; events: any[]; orders: any[]; people: Map<string, any>; communities: any[]; close: () => Promise<void> }>((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address() as { port: number }
      resolve({ url: `http://127.0.0.1:${addr.port}`, server, hits, events, orders, people, communities, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()) }) })
    })
  })
}
