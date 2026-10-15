// ALL network calls for the dashboard live in this file.
// No API keys or passwords are ever requested, stored or sent.
import { mockApi } from "./mock";

export type BotState = "running" | "paused" | "stopped" | "budget_stopped" | "idle";
export type Mode = "dry" | "live";
export type Role = "member" | "host";
export type FeedFilter = "all" | "errors" | "hosts" | "bookings";

export interface FunnelCounts {
  active: number; browsed: number; openedEvent: number; joinedCommunity: number;
  booked: number; paid: number; reacted: number; voted: number;
}
export interface ModelSpend { calls: number; inputTokens: number; outputTokens: number; usd: number }
export interface Status {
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
export interface FeedItem { at: string; bot: string; role: Role; action: string; ok: boolean; detail: string }
export interface ReportMeta { file: string; at: string; title: string }
export interface Report { file: string; markdown: string }
export type ControlCommand = "run" | "pause" | "stop" | "report";

export const DEFAULT_BASE_URL = "http://127.0.0.1:8099";

// Real server by default. Turn mock mode on in the header to see sample data with nothing running.
const settings = { baseUrl: DEFAULT_BASE_URL, mock: false };
export function getSettings() { return { ...settings }; }
export function setBaseUrl(url: string) { settings.baseUrl = url.trim().replace(/\/+$/, "") || DEFAULT_BASE_URL; }
export function setMockMode(on: boolean) { settings.mock = on; }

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
  ok?: boolean; level?: string; error?: unknown;
}
async function realFeed(filter: FeedFilter): Promise<FeedItem[]> {
  const r = await request<{ entries: RawEntry[] }>(`/api/feed?filter=${encodeURIComponent(filter)}`);
  return (r.entries ?? []).map((e) => ({
    at: String(e.at ?? ""), bot: String(e.bot ?? ""), role: (e.role === "host" ? "host" : "member") as Role,
    action: String(e.action ?? ""), detail: String(e.detail ?? ""),
    // The runner's log marks failures with ok:false, or a level/error field.
    ok: e.ok !== false && e.level !== "error" && !e.error,
  }));
}
async function realReports(): Promise<ReportMeta[]> {
  const r = await request<{ reports: Array<{ name: string; at: string }> }>("/api/reports");
  return (r.reports ?? []).map((x) => ({ file: x.name, at: x.at, title: x.name.replace(/\.md$/, "") }));
}
async function realReport(file: string): Promise<Report> {
  const r = await request<{ name: string; markdown?: string }>(`/api/reports/${encodeURIComponent(file)}`);
  return { file: r.name ?? file, markdown: r.markdown ?? "" };
}

export const api = {
  status: (): Promise<Status> => settings.mock ? mockApi.status() : realStatus(),
  feed: (filter: FeedFilter): Promise<FeedItem[]> => settings.mock ? mockApi.feed(filter) : realFeed(filter),
  reports: (): Promise<ReportMeta[]> => settings.mock ? mockApi.reports() : realReports(),
  report: (file: string): Promise<Report> => settings.mock ? mockApi.report(file) : realReport(file),
  control: (command: ControlCommand): Promise<unknown> =>
    settings.mock ? mockApi.control(command) : request("/api/control", { command }),
  start: (mode: Mode): Promise<unknown> => settings.mock ? mockApi.start(mode) : request("/api/start", { mode }),
};

export const cycleMockState = () => mockApi.cycle();
