// Sample data for MOCK MODE. No network.
import type { BotState, ControlCommand, FeedFilter, FeedItem, Mode, Report, ReportMeta, Status } from "./api";

const now = () => Date.now();
const ago = (s: number) => new Date(now() - s * 1000).toISOString();
const wait = <T,>(v: T) => new Promise<T>((r) => setTimeout(() => r(structuredClone(v)), 120));

const members = ["Aarav Sharma", "Meera Iyer", "Ishaan Gupta", "Ananya Reddy", "Kabir Mehta", "Diya Nair", "Vihaan Joshi", "Saanvi Kulkarni", "Arjun Pillai", "Kavya Menon", "Advait Rao", "Priya Banerjee", "Reyansh Kapoor", "Tara Das", "Nikhil Verma"];
const hosts = ["Rohan Malhotra", "Sneha Patil", "Farhan Qureshi"];
const events = ["Sunday Board Game Night", "Bandra Sunrise Run", "Carnatic Jam Session", "Koramangala Book Club", "Pottery for Beginners", "Startup Chai Meetup"];

function buildFeed(): FeedItem[] {
  const items: FeedItem[] = [
    { at: ago(4), bot: "Aarav Sharma", role: "member", action: "opened_event", ok: true, detail: 'Opened "Sunday Board Game Night"' },
    { at: ago(11), bot: "Meera Iyer", role: "member", action: "booked", ok: true, detail: 'Booked 2 tickets for "Carnatic Jam Session"' },
    { at: ago(19), bot: "Rohan Malhotra", role: "host", action: "created_event", ok: true, detail: 'Posted a new event: "Monsoon Photo Walk, Lodhi Garden"' },
    { at: ago(33), bot: "Sneha Patil", role: "host", action: "judge_rejected", ok: false, detail: "Channel post rejected by judge: reads like an advert, no community context" },
    { at: ago(47), bot: "Ishaan Gupta", role: "member", action: "error", ok: false, detail: "429 Too Many Requests from model provider — retrying in 20s" },
    { at: ago(58), bot: "Meera Iyer", role: "member", action: "paid", ok: true, detail: "Paid ₹798 for 2 tickets <script>alert(1)</script>" },
  ];
  const acts: [string, (e: string) => string][] = [
    ["browsed", () => "Browsed the events feed"],
    ["opened_event", (e) => `Opened "${e}"`],
    ["reacted", (e) => `Reacted 🎉 to a post in "${e}" channel`],
    ["voted", () => "Voted in poll: \"Next meetup venue?\""],
    ["joined_community", () => "Joined community \"Pune Weekend Trekkers\""],
    ["booked", (e) => `Booked 1 ticket for "${e}"`],
  ];
  for (let i = 0; i < 34; i++) {
    const isHost = i % 7 === 3;
    const e = events[i % events.length]!;
    if (isHost) {
      const h = hosts[i % hosts.length]!;
      items.push({ at: ago(70 + i * 37), bot: h, role: "host", action: i % 2 ? "posted" : "created_event", ok: true,
        detail: i % 2 ? `Posted an update in "${e}" channel` : `Created event "${e}"` });
    } else {
      const [action, fn] = acts[i % acts.length]!;
      items.push({ at: ago(70 + i * 37), bot: members[i % members.length]!, role: "member", action, ok: true, detail: fn(e) });
    }
  }
  return items;
}

const reports: (ReportMeta & { markdown: string })[] = [
  { file: "report-2026-10-15-0600.md", at: ago(1200), title: "Morning run summary",
    markdown: `# Morning run summary\n\nThe fleet ran for **6 hours** with 50 bots.\n\n## Highlights\n- 3 bookings, all paid\n- Hosts created **4 events**\n- One judge rejection (advert-like post)\n\n## Problems\n1. A burst of \`429\` errors around 05:40\n2. Event page load felt slow on mobile\n\n## Suggestions\n- Add a clearer **Book** button on event cards\n- Retry with backoff on \`gpt-6-luna\`` },
  { file: "report-2026-10-14-1800.md", at: ago(44000), title: "Evening run summary",
    markdown: `# Evening run summary\n\nQuiet evening, mostly browsing.\n\n## Numbers\n- 31 active members\n- 1 booking\n- Spend: **$0.42**\n\n### Notes\nMembers rarely opened community tabs. Consider surfacing them on the home screen.` },
];

let state: BotState = "running";
let mode: Mode = "live";
let spent = 3.42, today = 0.31, updatedAt = now();
const feed = buildFeed();

function status(): Status {
  if (state === "running") updatedAt = now();
  const s = state === "budget_stopped" ? 8.6 : spent;
  return {
    state, mode, updatedAt: new Date(updatedAt).toISOString(), startedAt: ago(21600),
    budget: {
      capUsd: 9, workingCapUsd: 8.6, reserveUsd: 0.4, spentUsd: s, remainingUsd: +(9 - s).toFixed(2),
      dailyCeilingUsd: 0.6, spentTodayUsd: state === "budget_stopped" ? 0.6 : today, calls: 2230,
      byModel: {
        "gpt-6-luna": { calls: 1820, inputTokens: 2_412_300, outputTokens: 318_900, usd: 0.64 },
        "gpt-5.6-terra": { calls: 410, inputTokens: 1_106_400, outputTokens: 241_700, usd: +(s - 0.64).toFixed(2) },
      },
    },
    bots: { members: 45, hosts: 5 },
    funnel: {
      last24h: { active: 38, browsed: 38, openedEvent: 14, joinedCommunity: 5, booked: 3, paid: 3, reacted: 9, voted: 4 },
      total: { active: 45, browsed: 45, openedEvent: 61, joinedCommunity: 22, booked: 11, paid: 10, reacted: 74, voted: 29 },
    },
    hosts: { eventsCreated: 17, postsCreated: 42, communitiesCreated: 3, rejectedByJudge: 1 },
    errors: { last24h: 2, recent: feed.filter((f) => !f.ok).map((f) => ({ at: f.at, bot: f.bot, action: f.action, message: f.detail })) },
    recentActions: feed.slice(0, 10).map(({ at, bot, role, action, detail }) => ({ at, bot, role, action, detail })),
    lastReport: reports[0] ? { file: reports[0].file, at: reports[0].at } : null,
  };
}

export const mockApi = {
  status: () => {
    if (state === "running") { spent = Math.min(8.6, spent + 0.001); today = Math.min(0.6, today + 0.0005); }
    return wait(status());
  },
  feed: (f: FeedFilter) => wait(feed.filter((i) =>
    f === "all" ? true : f === "errors" ? !i.ok : f === "hosts" ? i.role === "host" : ["booked", "paid"].includes(i.action))),
  reports: () => wait(reports.map(({ file, at, title }) => ({ file, at, title }))),
  report: (file: string): Promise<Report> => {
    const r = reports.find((x) => x.file === file);
    return r ? wait({ file: r.file, markdown: r.markdown }) : Promise.reject(new Error("404: report not found"));
  },
  control: (c: ControlCommand) => {
    if (state === "budget_stopped" && c !== "report") return Promise.reject(new Error("409: budget reached, bots cannot run"));
    if (c === "run") state = "running";
    if (c === "pause") state = "paused";
    if (c === "stop") state = "stopped";
    return wait({ ok: true, message: c === "report" ? "Report queued" : `State is now ${state}` });
  },
  start: (m: Mode) => {
    if (state === "budget_stopped") return Promise.reject(new Error("409: budget reached"));
    mode = m; state = "running";
    return wait({ ok: true, message: `Started in ${m} mode` });
  },
  cycle: () => {
    const order: BotState[] = ["running", "paused", "budget_stopped"];
    state = order[(order.indexOf(state) + 1) % order.length] ?? "running";
    return state;
  },
};
