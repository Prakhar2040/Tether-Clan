import { existsSync } from 'node:fs'
import type { Config } from './config.js'
import type { Llm } from './openai.js'
import { makeRng, readJson, writeJsonAtomic } from './util.js'

export const AREAS = [
  { name: 'Indiranagar', lat: 12.9719, lng: 77.6412 },
  { name: 'Koramangala', lat: 12.9352, lng: 77.6245 },
  { name: 'HSR Layout', lat: 12.9116, lng: 77.6474 },
  { name: 'Jayanagar', lat: 12.9299, lng: 77.5838 },
  { name: 'Whitefield', lat: 12.9698, lng: 77.7499 },
  { name: 'Malleshwaram', lat: 13.0035, lng: 77.5647 },
  { name: 'JP Nagar', lat: 12.9063, lng: 77.5857 },
  { name: 'Hebbal', lat: 13.0358, lng: 77.597 },
  { name: 'Basavanagudi', lat: 12.9422, lng: 77.5751 },
  { name: 'Bellandur', lat: 12.9257, lng: 77.6762 },
] as const
export const INTERESTS = [
  'running', 'board games', 'photography', 'cooking', 'trekking', 'badminton', 'book club', 'live music',
  'yoga', 'cycling', 'painting', 'pottery', 'languages', 'startups', 'dance', 'film', 'football', 'coffee',
] as const
const FIRST = ['Aarav', 'Meera', 'Kabir', 'Ananya', 'Rohan', 'Divya', 'Karthik', 'Sneha', 'Vikram', 'Nisha', 'Arjun', 'Pooja', 'Imran', 'Farah', 'Siddharth', 'Lakshmi', 'Tanvi', 'Harsh', 'Ishaan', 'Kavya', 'Rahul', 'Deepa', 'Varun', 'Aditi', 'Joel', 'Priya', 'Naveen', 'Shruti', 'Zoya', 'Manoj', 'Revathi', 'Dev', 'Anjali', 'Girish', 'Maya', 'Tarun', 'Sana', 'Neha', 'Akash', 'Ritu']
const LAST = ['Rao', 'Nair', 'Gowda', 'Iyer', 'Menon', 'Kulkarni', 'Shetty', 'Reddy', 'Bhat', 'Pillai', 'Naidu', 'Hegde', 'Khan', 'Joseph', 'Sen', 'Bose', 'Murthy', 'Patel', 'Desai', 'Kamath', 'Prabhu', 'Dsouza', 'Varma', 'Mehta', 'Krishnan', 'Das', 'Shenoy', 'Fernandes']
const COLORS = ['#E86A4A', '#4A8FE8', '#3FA77A', '#B565D9', '#E8B04A', '#D9568A', '#4AB8C4', '#7A8C3A', '#8470E0', '#C9743C']

export interface Persona {
  id: string
  name: string
  initials: string
  color: string
  role: 'member' | 'host'
  interests: string[]
  area: { name: string; lat: number; lng: number }
  /** 0 = money no object, 1 = very price sensitive */
  priceSensitivity: number
  /** chance of being around on a given day */
  activity: number
}
export interface PersonaFile {
  source: 'dry' | 'luna'
  createdAt: string
  personas: Persona[]
}

const initialsOf = (n: string) =>
  n
    .split(/\s+/)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('')
    .slice(0, 2)

function finish(raw: { name: string; interests: string[]; area: string; priceSensitivity: number; activity: number }[], cfg: Config): Persona[] {
  const rng = makeRng(cfg.seed + ':finish')
  const seen = new Set<string>()
  const out: Persona[] = []
  const total = cfg.members + cfg.hosts
  for (const r of raw) {
    if (out.length >= total) break
    const name = r.name.trim()
    if (!name || seen.has(name.toLowerCase())) continue
    seen.add(name.toLowerCase())
    const i = out.length
    const area = AREAS.find((a) => a.name === r.area) ?? AREAS[i % AREAS.length]
    const interests = [...new Set(r.interests.filter((x) => (INTERESTS as readonly string[]).includes(x)))].slice(0, 4)
    out.push({
      // Hyphens, not underscores: the server only accepts lowercase letters, digits and '-'.
      id: i < cfg.hosts ? `bot-h${String(i + 1).padStart(2, '0')}` : `bot-m${String(i - cfg.hosts + 1).padStart(2, '0')}`,
      name,
      initials: initialsOf(name),
      color: COLORS[i % COLORS.length],
      role: i < cfg.hosts ? 'host' : 'member',
      interests: interests.length ? interests : [rng.pick(INTERESTS)],
      area: { name: area.name, lat: area.lat, lng: area.lng },
      priceSensitivity: clamp(r.priceSensitivity, 0, 1),
      activity: clamp(r.activity, cfg.personas.activityMin, cfg.personas.activityMax),
    })
  }
  return out
}
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : lo))

/** Deterministic cast, no AI. Same config seed gives the same people. */
export function dryCast(cfg: Config, count = cfg.members + cfg.hosts): Persona[] {
  const rng = makeRng(cfg.seed + ':cast')
  const raw: Parameters<typeof finish>[0] = []
  const tried = new Set<string>()
  while (raw.length < count && tried.size < FIRST.length * LAST.length) {
    const name = `${rng.pick(FIRST)} ${rng.pick(LAST)}`
    if (tried.has(name)) continue
    tried.add(name)
    const n = rng.int(1, 3)
    const interests: string[] = []
    for (let k = 0; k < n; k++) interests.push(rng.pick(INTERESTS))
    raw.push({
      name,
      interests,
      area: rng.pick(AREAS).name,
      priceSensitivity: Math.round(rng() * 100) / 100,
      activity: Math.round((cfg.personas.activityMin + rng() * (cfg.personas.activityMax - cfg.personas.activityMin)) * 100) / 100,
    })
  }
  return finish(raw, cfg)
}

const CAST_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['people'],
  properties: {
    people: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'interests', 'area', 'priceSensitivity', 'activity'],
        properties: {
          name: { type: 'string' },
          interests: { type: 'array', items: { type: 'string', enum: [...INTERESTS] } },
          area: { type: 'string', enum: AREAS.map((a) => a.name) },
          priceSensitivity: { type: 'number' },
          activity: { type: 'number' },
        },
      },
    },
  },
} as const

/** Ask Luna for a cast; top up deterministically if it returns too few. */
export async function lunaCast(cfg: Config, llm: Llm): Promise<Persona[]> {
  const total = cfg.members + cfg.hosts
  const r = await llm.call<{ people: Parameters<typeof finish>[0] }>({
    role: 'writer',
    system:
      'You invent fictional residents of Bengaluru for a community-activities app. Names must be plausible, diverse and invented, never real public figures. Output only the requested JSON.',
    user: `Invent ${total} distinct people. Each: full name, 1-3 interests from the allowed list, the Bengaluru area they live in, priceSensitivity 0..1 (1 = counts every rupee), activity 0..1 (how often they are around the app). Mix ages and backgrounds.`,
    schemaName: 'cast',
    schema: CAST_SCHEMA as unknown as Record<string, unknown>,
    maxOutputTokens: cfg.llm.castMaxOutputTokens,
  })
  const raw = [...(r.data.people ?? [])]
  const have = new Set(raw.map((p) => p.name.toLowerCase()))
  for (const p of dryCast(cfg, total * 2)) if (raw.length < total && !have.has(p.name.toLowerCase())) raw.push({ name: p.name, interests: p.interests, area: p.area.name, priceSensitivity: p.priceSensitivity, activity: p.activity })
  return finish(raw, cfg)
}

/** Load the cached cast, or build and cache it. */
export async function loadOrCreatePersonas(file: string, cfg: Config, llm: Llm | null, now = new Date()): Promise<PersonaFile> {
  if (existsSync(file)) {
    const f = readJson<PersonaFile | null>(file, null)
    if (f && f.personas?.length === cfg.members + cfg.hosts) return f
  }
  let personas: Persona[]
  let source: PersonaFile['source'] = 'dry'
  if (llm) {
    try {
      personas = await lunaCast(cfg, llm)
      source = 'luna'
    } catch {
      personas = dryCast(cfg)
    }
  } else personas = dryCast(cfg)
  const f: PersonaFile = { source, createdAt: now.toISOString(), personas }
  writeJsonAtomic(file, f)
  return f
}
