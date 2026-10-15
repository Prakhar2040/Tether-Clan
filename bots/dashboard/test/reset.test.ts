import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createServer } from "../src/server";
import { readBotsEnv, resetHistory, resetSpend } from "../src/lib";

/* Reset is destructive, so: never while the bots run, only what was asked for, and the app's
   data only through the app's own server (stubbed here, so no test can touch a real database). */

let dir: string;
let server: Server;
let base: string;
let backend: { url: string; init: RequestInit }[] = [];
let backendReply: () => Response = () => new Response(JSON.stringify({ removed: { botPeople: 50, communities: 5, events: 3, orders: 5, posts: 9 } }), { status: 200 });
const fakeFetch = (async (url: string, init: RequestInit) => {
  backend.push({ url, init });
  return backendReply();
}) as unknown as typeof fetch;

const w = (rel: string, s: string) => {
  const f = path.join(dir, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, s);
};
const has = (rel: string) => fs.existsSync(path.join(dir, rel));
const post = (body: unknown) =>
  fetch(`${base}/api/reset`, { method: "POST", headers: { "content-type": "application/json", "x-dashboard": "1" }, body: JSON.stringify(body) });

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-reset-"));
  server = createServer(dir, [], { fetchImpl: fakeFetch });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());
beforeEach(() => {
  backend = [];
  backendReply = () => new Response(JSON.stringify({ removed: { botPeople: 50, communities: 5, events: 3, orders: 5, posts: 9 } }), { status: 200 });
  fs.rmSync(path.join(dir, "state"), { recursive: true, force: true });
  fs.rmSync(path.join(dir, "reports"), { recursive: true, force: true });
  w(".env", "OPENAI_API_KEY=sk-secret-do-not-read\nAPI_BASE=http://localhost:8085/\nBOT_API_KEY=botkey123\n");
  w("state/status.json", JSON.stringify({ state: "stopped", updatedAt: new Date().toISOString() }));
  w("state/log.jsonl", '{"at":"x"}\n');
  w("state/dry/log.jsonl", '{"at":"y"}\n');
  w("state/runtime.json", "{}");
  w("state/personas.json", '{"personas":[]}');
  w("state/budget.json", JSON.stringify({ capUsd: 3, dailyCeilingUsd: 0.25, spentUsd: 0.5, calls: 40, stopped: true, byModel: { m: { calls: 1 } }, daily: { date: "2026-10-15", usd: 0.2 } }));
  w("reports/2026-10-15T07-11-16-717Z-periodic.md", "# r");
  w("reports/notes.txt", "keep me (not a report)");
});

describe("what a reset may clear", () => {
  it("history: log, status, reports and run state go; the cast, the budget and other files stay", () => {
    expect(resetHistory(dir).ok).toBe(true);
    for (const f of ["state/status.json", "state/log.jsonl", "state/dry", "state/runtime.json", "reports/2026-10-15T07-11-16-717Z-periodic.md"]) expect(has(f), f).toBe(false);
    expect(has("state/personas.json")).toBe(true);
    expect(has("state/budget.json")).toBe(true);
    expect(has("reports/notes.txt")).toBe(true);
  });

  it("spend: back to zero and no longer stopped, but the cap and daily ceiling are exactly as chosen", () => {
    resetSpend(dir);
    const b = JSON.parse(fs.readFileSync(path.join(dir, "state", "budget.json"), "utf8"));
    expect(b).toMatchObject({ capUsd: 3, dailyCeilingUsd: 0.25, spentUsd: 0, calls: 0, stopped: false, byModel: {} });
    expect(b.daily.usd).toBe(0);
  });

  it("reads only what it needs from .env, and never the OpenAI key", () => {
    const e = readBotsEnv(dir);
    expect(e).toEqual({ apiBase: "http://localhost:8085", botKey: "botkey123" });
    expect(JSON.stringify(e)).not.toContain("sk-secret");
  });
});

describe("POST /api/reset", () => {
  it("is refused while the bots are running or paused, and changes nothing", async () => {
    for (const state of ["running", "paused"]) {
      w("state/status.json", JSON.stringify({ state, updatedAt: new Date().toISOString() }));
      const r = await post({ history: true, spend: true, appData: true });
      expect(r.status, state).toBe(409);
    }
    expect(has("state/log.jsonl")).toBe(true);
    expect(backend).toEqual([]);
  });

  it("needs at least one thing chosen", async () => {
    expect((await post({})).status).toBe(400);
    expect((await post({ history: "yes" })).status).toBe(400);
  });

  it("does only what was asked: history alone leaves the spend and never calls the app's server", async () => {
    const r = await post({ history: true });
    expect(r.status).toBe(200);
    expect(has("state/log.jsonl")).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "state", "budget.json"), "utf8")).spentUsd).toBe(0.5);
    expect(backend).toEqual([]);
  });

  it("asks the app's server to remove the bots, with the bot key and an explicit confirm", async () => {
    const r = await post({ appData: true });
    const j = await r.json();
    expect(j.appData.ok).toBe(true);
    expect(j.appData.detail).toMatch(/50 bots, 5 communities, 3 events, 5 orders and 9 posts/);
    expect(backend).toHaveLength(1);
    expect(backend[0]!.url).toBe("http://localhost:8085/api/bots/reset");
    expect((backend[0]!.init.headers as Record<string, string>)["x-bot-key"]).toBe("botkey123");
    expect(JSON.parse(String(backend[0]!.init.body))).toEqual({ confirm: true });
    expect(has("state/log.jsonl")).toBe(true); // history was not asked for
  });

  it("reports the app server's refusal plainly, and still clears the rest that was asked for", async () => {
    backendReply = () => new Response(JSON.stringify({ error: "Refusing to remove the bots' data: the database host is not localhost." }), { status: 403 });
    const j = await (await post({ appData: true, history: true })).json();
    expect(j.appData).toEqual({ ok: false, error: expect.stringMatching(/Refusing to remove/) });
    expect(j.history.ok).toBe(true);
    expect(has("state/log.jsonl")).toBe(false);
  });

  it("tells you to restart the app's server when it answers 404 (older code, no reset route)", async () => {
    backendReply = () => new Response(JSON.stringify({ message: "Route POST:/api/bots/reset not found", error: "Not Found", statusCode: 404 }), { status: 404 });
    const j = await (await post({ appData: true })).json();
    expect(j.appData.ok).toBe(false);
    expect(j.appData.error).toMatch(/older code/);
    expect(j.appData.error).toMatch(/restart it/);
    expect(j.appData.error).not.toBe("Not Found");
  });

  it("explains when the app's server cannot be reached", async () => {
    backendReply = () => {
      throw new Error("connect ECONNREFUSED");
    };
    const j = await (await post({ appData: true })).json();
    expect(j.appData.ok).toBe(false);
    expect(j.appData.error).toMatch(/Could not reach the app's server/);
  });

  it("will not ask the app's server without a bot key", async () => {
    w(".env", "API_BASE=http://localhost:8085\n");
    const j = await (await post({ appData: true })).json();
    expect(j.appData.ok).toBe(false);
    expect(j.appData.error).toMatch(/BOT_API_KEY/);
    expect(backend).toEqual([]);
  });
});
