import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.resolve(process.argv[2] ?? path.join(here, "..", ".scratch", "bots"));
fs.mkdirSync(path.join(dir, "state"), { recursive: true });
fs.mkdirSync(path.join(dir, "reports"), { recursive: true });
const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
const f = (a: number, b: number, o: number, j: number, k: number, p: number, r: number, v: number) => ({
  active: a, browsed: b, openedEvent: o, joinedCommunity: j, booked: k, paid: p, reacted: r, voted: v,
});
const actions = ["browse", "open_event", "join_community", "book_event", "pay", "react", "vote"];
const status = {
  state: "running", updatedAt: ago(1), startedAt: ago(5400), mode: "dry",
  budget: {
    capUsd: 9, workingCapUsd: 8.6, reserveUsd: 0.4, spentUsd: 2.37, remainingUsd: 6.23, dailyCeilingUsd: 3, spentTodayUsd: 1.1, calls: 812,
    byModel: {
      "gpt-5.6-luna": { calls: 780, inputTokens: 900000, outputTokens: 210000, usd: 0.43 },
      "gpt-5.6-terra": { calls: 32, inputTokens: 300000, outputTokens: 120000, usd: 2.04 },
    },
  },
  bots: { members: 45, hosts: 5 },
  funnel: { last24h: f(44, 40, 22, 14, 6, 5, 18, 9), total: f(45, 45, 60, 31, 14, 11, 40, 20) },
  hosts: { eventsCreated: 7, postsCreated: 19, communitiesCreated: 2, rejectedByJudge: 3 },
  errors: { last24h: 2, recent: [{ at: ago(300), bot: "Mira", action: "book_event", message: "event full <script>alert(1)</script>" }] },
  recentActions: [] as any[],
  lastReport: { file: "reports/2026-10-15-daily.md", at: ago(3600) },
};
const log: string[] = [];
for (let i = 0; i < 300; i++) {
  const host = i % 10 === 0;
  const e = {
    at: ago((300 - i) * 20), bot: (host ? "Host " : "Member ") + (i % 45), role: host ? "host" : "member",
    action: host ? ["create_event", "post"][i % 2] : actions[i % actions.length], detail: `sample detail ${i} <b>untrusted</b>`,
  };
  log.push(JSON.stringify(e));
  if (i >= 250) status.recentActions.unshift(e);
}
fs.writeFileSync(path.join(dir, "state", "status.json"), JSON.stringify(status, null, 2));
fs.writeFileSync(path.join(dir, "state", "log.jsonl"), log.join("\n") + "\n");
fs.writeFileSync(
  path.join(dir, "reports", "2026-10-15-daily.md"),
  "# Daily report\n\n## Summary\n- 45 members active\n- **6** bookings, `5` paid\n\n```\nraw <html> block\n```\n\nNothing alarming.\n",
);
fs.writeFileSync(path.join(dir, "reports", "2026-10-14-daily.md"), "# Yesterday\n\nQuiet day.\n");
console.log(`Fixtures written to ${dir}`);
console.log(`Run (PowerShell): $env:BOTS_DIR="${dir}"; npm start`);
