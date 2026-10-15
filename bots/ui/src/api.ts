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

const settings = { baseUrl: DEFAULT_BASE_URL, mock: true };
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

export const api = {
  status: (): Promise<Status> => settings.mock ? mockApi.status() : request("/api/status"),
  feed: (filter: FeedFilter): Promise<FeedItem[]> =>
    settings.mock ? mockApi.feed(filter) : request(`/api/feed?filter=${encodeURIComponent(filter)}`),
  reports: (): Promise<ReportMeta[]> => settings.mock ? mockApi.reports() : request("/api/reports"),
  report: (file: string): Promise<Report> =>
    settings.mock ? mockApi.report(file) : request(`/api/reports/${encodeURIComponent(file)}`),
  control: (command: ControlCommand): Promise<unknown> =>
    settings.mock ? mockApi.control(command) : request("/api/control", { command }),
  start: (mode: Mode): Promise<unknown> => settings.mock ? mockApi.start(mode) : request("/api/start", { mode }),
};

export const cycleMockState = () => mockApi.cycle();
