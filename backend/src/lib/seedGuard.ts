/* db:seed truncates everything. Refuse unless the database is on this machine, or the
   caller said ALLOW_REMOTE_SEED=1 on purpose. Pure, so it can be tested without a database. */
export function seedGuard(env: NodeJS.ProcessEnv): { ok: true } | { ok: false; message: string } {
  if (env.ALLOW_REMOTE_SEED === '1') return { ok: true }
  let host = env.DB_HOST?.trim()
  if (!host && env.DATABASE_URL) {
    try {
      host = new URL(env.DATABASE_URL).hostname
    } catch {
      host = undefined
    }
  }
  const h = (host ?? '').replace(/^\[|\]$/g, '').toLowerCase()
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1') return { ok: true }
  return {
    ok: false,
    message: `Refusing to seed: the database host is "${host ?? 'unknown'}", not localhost. The seed truncates every table. Set ALLOW_REMOTE_SEED=1 if you really mean it.`,
  }
}
