import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'node:fs'
import { dirname } from 'node:path'

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export function writeJsonAtomic(file: string, data: unknown): void {
  writeTextAtomic(file, JSON.stringify(data, null, 2))
}
export function writeTextAtomic(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  writeFileSync(tmp, text)
  renameSync(tmp, file)
}
export function readJson<T>(file: string, fallback: T): T {
  try {
    if (!existsSync(file)) return fallback
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

/** Deterministic PRNG (mulberry32) seeded from a string. */
export function hashSeed(s: string): number {
  let h = 1779033703 ^ s.length
  for (let i = 0; i < s.length; i++) {
    h = Math.imul(h ^ s.charCodeAt(i), 3432918353)
    h = (h << 13) | (h >>> 19)
  }
  return h >>> 0
}
export type Rng = {
  (): number
  pick<T>(a: readonly T[]): T
  chance(p: number): boolean
  int(lo: number, hi: number): number
}
export function makeRng(seed: string | number): Rng {
  let a = typeof seed === 'string' ? hashSeed(seed) : seed >>> 0
  const f = (() => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }) as Rng
  f.pick = (arr) => arr[Math.floor(f() * arr.length)]
  f.chance = (p) => f() < p
  f.int = (lo, hi) => lo + Math.floor(f() * (hi - lo + 1))
  return f
}

/** Remove any secret from a string before it is logged or stored. */
export function redact(
  text: string,
  secrets: (string | undefined)[] = [process.env.OPENAI_API_KEY, process.env.BOT_API_KEY, process.env.SITE_PASSWORD],
): string {
  let out = text
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join('[redacted]')
  return out.replace(/sk-[A-Za-z0-9_-]{8,}/g, '[redacted]')
}

export const day = (d: Date) => d.toISOString().slice(0, 10)
