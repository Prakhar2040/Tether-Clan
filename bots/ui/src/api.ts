// ALL network calls for the dashboard live in this file.
// No API keys or passwords are ever requested, stored or sent.

export type BotState = "running" | "paused" | "stopped" | "budget_stopped" | "idle";
export type Mode = "dry" | "live";
export type Role = "member" | "host";
export type FeedFilter = "all" | "errors" | "hosts" | "bookings" | "mistakes";

export interface FunnelCounts {
  active: number; browsed: number; openedEvent: number; joinedCommunity: number;
  booked: number; paid: number; reacted: number; voted: number;
}
export interface ModelSpend { calls: number; inputTokens: number; outputTokens: number; usd: number }
export interface MistakeCounts { total: number; handled: number; unexpected: number }
export interface MistakeStats {
  total: number; handledCorrectly: number; unexpected: number;
  byType: Record<string, MistakeCounts>; last24h: MistakeCounts;
}
export interface Status {
  mistakes?: MistakeStats;
  state: BotState; updatedAt: string; startedAt: string | null; mode: Mode;
  budget: {
    capUsd: number; workingCapUsd: number; reserveUsd: number; spentUsd: number; remainingUsd: number;
    dailyCeilingUsd: number; spentTodayUsd: number; calls: number; byModel: Record<string, ModelSpend>;
  };
  bots: { members: number; hosts: number };
  funnel: { last24h: FunnelCounts; total: FunnelCounts };
  hosts: { eventsCreated: number; postsCreated: number; communitiesCreated: number; rejectedByJudge: number };
  errors: { last24h: number; recent: { at: string; bot: string; action: string; message: string }[] };
  recentActions: { at: string; bot: string; role: Role; action: string; detail: string }[];
  lastReport: { file: string; at: string } | null;
}
export interface FeedItem {
  at: string; bot: string; role: Role; action: string; ok: boolean; detail: string;
  mistake?: { type: string; handled: boolean; expected: number[] | null; status: number | null };
}
export interface ReportMeta { file: string; at: string; title: string }
export interface Report { file: string; markdown: string }
export type ControlCommand = "run" | "pause" | "stop" | "report";

/** What the NEXT run will use. `locked` is true while the bots are running or paused: the budget
 *  can only be changed when they are stopped. */
export interface BudgetSettings {
  capUsd: number; dailyCeilingUsd: number; reserveUsd: number; workingCapUsd: number;
  spentUsd: number; stopped: boolean; locked: boolean;
}

export const DEFAULT_BASE_URL = "http://127.0.0.1:8099";

// There is no sample-data mode: everything on the page comes from the real control server, so
// what you see is always what the bots are actually doing.
const settings = { baseUrl: DEFAULT_BASE_URL };
export function getSettings() { return { ...settings }; }
export function setBaseUrl(url: string) { settings.baseUrl = url.trim().replace(/\/+$/, "") || DEFAULT_BASE_URL; }

async function request<T>(path: string, body?: unknown): Promise<T> {
  const init: RequestInit = body === undefined
    ? { method: "GET" }
    : { method: "POST", headers: { "x-dashboard": "1", "Content-Type": "application/json" }, body: JSON.stringify(body) };
  const res = await fetch(settings.baseUrl + path, init);
  const text = await res.text();
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
  if (!res.ok) {
    const msg = (data && typeof data === "object" && "error" in data && String((data as { error: unknown }).error)) || text || res.statusText;
    throw new Error(`${res.status}: ${msg}`);
  }
  return data as T;
}

// What the page shows before the runner has ever written a status file.
const zero: FunnelCounts = {
  active: 0, browsed: 0, openedEvent: 0, joinedCommunity: 0, booked: 0, paid: 0, reacted: 0, voted: 0,
};
function idleStatus(): Status {
  return {
    state: "idle", updatedAt: new Date().toISOString(), startedAt: null, mode: "dry",
    budget: {
      capUsd: 9, workingCapUsd: 8.6, reserveUsd: 0.4, spentUsd: 0, remainingUsd: 9,
      dailyCeilingUsd: 0.6, spentTodayUsd: 0, calls: 0, byModel: {},
    },
    bots: { members: 0, hosts: 0 },
    funnel: { last24h: { ...zero }, total: { ...zero } },
    hosts: { eventsCreated: 0, postsCreated: 0, communitiesCreated: 0, rejectedByJudge: 0 },
    errors: { last24h: 0, recent: [] }, recentActions: [], lastReport: null,
  };
}

// The control server wraps its answers: { status, ... }, { entries }, { reports },
// { name, html, markdown }. This is the one place that knows, so the components stay simple.
async function realStatus(): Promise<Status> {
  const r = await request<{ status: Status | null }>("/api/status");
  return r.status ?? idleStatus();
}
interface RawEntry {
  at?: string; bot?: string; role?: string; action?: string; detail?: string;
  ok?: boolean; level?: string; error?: unknown; expected?: unknown; status?: unknown;
}
async function realFeed(filter: FeedFilter): Promise<FeedItem[]> {
  const r = await request<{ entries: RawEntry[] }>(`/api/feed?filter=${encodeURIComponent(filter)}`);
  return (r.entries ?? []).map((e) => {
    const action = String(e.action ?? "");
    const ok = e.ok !== false && e.level !== "error" && !e.error;
    const item: FeedItem = {
    at: String(e.at ?? ""), bot: String(e.bot ?? ""), role: (e.role === "host" ? "host" : "member") as Role,
    action, detail: String(e.detail ?? ""),
    // The runner's log marks failures with ok:false, or a level/error field.
    ok,
    };
    if (action.startsWith("mistake:")) {
      item.mistake = {
        type: action.slice(8), handled: ok,
        expected: Array.isArray(e.expected) ? e.expected.filter((n): n is number => typeof n === "number") : null,
        status: typeof e.status === "number" ? e.status : null,
      };
    }
    return item;
  });
}
async function realReports(): Promise<ReportMeta[]> {
  const r = await request<{ reports: Array<{ name: string; at: string }> }>("/api/reports");
  return (r.reports ?? []).map((x) => ({ file: x.name, at: x.at, title: x.name.replace(/\.md$/, "") }));
}
async function realReport(file: string): Promise<Report> {
  // The runner's status gives the path as "reports/<name>.md"; the server wants just the name.
  const name = file.split("/").pop() ?? file;
  const r = await request<{ name: string; markdown?: string }>(`/api/reports/${encodeURIComponent(name)}`);
  return { file: r.name ?? name, markdown: r.markdown ?? "" };
}

export const api = {
  status: (): Promise<Status> => realStatus(),
  feed: (filter: FeedFilter): Promise<FeedItem[]> => realFeed(filter),
  reports: (): Promise<ReportMeta[]> => realReports(),
  report: (file: string): Promise<Report> => realReport(file),
  // `report` only matters for "stop": write a final report on the way out.
  control: (command: ControlCommand, opts?: { report?: boolean }): Promise<unknown> =>
    request("/api/control", opts?.report ? { command, report: true } : { command }),
  budget: (): Promise<BudgetSettings> => request("/api/budget"),
  setBudget: (input: { capUsd?: number; dailyCeilingUsd?: number }): Promise<BudgetSettings & { message: string }> =>
    request("/api/budget", input),
  start: (mode: Mode): Promise<unknown> => request("/api/start", { mode }),
  // Only while the bots are stopped. Each part succeeds or fails on its own.
  reset: (o: ResetOptions): Promise<ResetResult> => request("/api/reset", o),
};

export interface ResetOptions { history?: boolean; spend?: boolean; appData?: boolean }
export type ResetPart = { ok: true; detail: string } | { ok: false; error: string };
export interface ResetResult { history?: ResetPart; spend?: ResetPart; appData?: ResetPart }
