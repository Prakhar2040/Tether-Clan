import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Config } from './config.js'
import type { Llm } from './openai.js'
import { compactForReport, type LogEntry } from './stats.js'
import { writeTextAtomic } from './util.js'

export type ReportKind = 'periodic' | 'final' | 'manual'

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['markdown'],
  properties: { markdown: { type: 'string' } },
}

export function templateReport(kind: ReportKind, data: ReturnType<typeof compactForReport>, budget: unknown, note: string): string {
  const f = data.funnel.total
  return [
    `# Bot report (${kind})`,
    '',
    note ? `> ${note}` : '',
    '',
    '## What happened',
    `- Active bots: ${f.active}; browsed ${f.browsed}, opened events ${f.openedEvent}, joined communities ${f.joinedCommunity}, booked ${f.booked}, paid ${f.paid}, reacted ${f.reacted}, voted ${f.voted}.`,
    `- Hosts created ${data.hosts.eventsCreated} events, ${data.hosts.postsCreated} posts, ${data.hosts.communitiesCreated} communities; the judge rejected ${data.hosts.rejectedByJudge} drafts.`,
    '',
    '## What looks wrong',
    ...(data.topErrors.length ? data.topErrors.map((e) => `- ${e.count}x ${e.message}`) : ['- No errors recorded.']),
    ...data.repeatedContent.map((r) => `- Repeated content (${r.count}x): ${r.text}`),
    ...(data.botsWithAlmostNoActivity.length ? [`- Bots with almost no activity: ${data.botsWithAlmostNoActivity.join(', ')}`] : []),
    '',
    '## Budget',
    '```json',
    JSON.stringify(budget, null, 2),
    '```',
    '',
  ].join('\n')
}

/** Write a report file. Uses the judge when available; otherwise (dry, refused, failed) a plain template. */
export async function writeReport(opts: {
  kind: ReportKind
  dir: string
  cfg: Config
  llm: Llm | null
  entries: LogEntry[]
  now: Date
  budget: unknown
}): Promise<{ file: string; usedAi: boolean; usd: number }> {
  const data = compactForReport(opts.entries, opts.now)
  let md = ''
  let usd = 0
  let note = ''
  if (opts.llm) {
    try {
      const r = await opts.llm.call<{ markdown: string }>({
        role: 'judge',
        system:
          'You are the QA reviewer of a simulated-user system for a community-activities app. Write a concise Markdown report for the owner with sections: What happened, What looks wrong (errors, repeated content, stuck bots, unrealistic funnel, rejected content), Suggestions. Use only the numbers given. Be specific and short.',
        user: JSON.stringify({ kind: opts.kind, aggregates: data, budget: opts.budget }),
        schemaName: 'report',
        schema: SCHEMA,
        maxOutputTokens: opts.cfg.llm.reportMaxOutputTokens,
        final: opts.kind === 'final',
      })
      md = r.data.markdown
      usd = r.usd
    } catch (e) {
      note = `AI report unavailable (${String((e as Error).message).slice(0, 80)}); plain summary instead.`
    }
  } else note = 'Written without AI.'
  const usedAi = !!md
  if (!md) md = templateReport(opts.kind, data, opts.budget, note)
  mkdirSync(opts.dir, { recursive: true })
  // Named by the REAL time it was written. `opts.now` is the bots' clock, which in a fast test
  // runs days ahead and gave files dated in the future; the report text still uses that clock.
  const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${opts.kind}.md`
  writeTextAtomic(join(opts.dir, name), md)
  return { file: `reports/${name}`, usedAi, usd }
}
