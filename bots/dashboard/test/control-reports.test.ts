import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createServer } from "../src/server";
import { runnerListening } from "../src/lib";

/* Found while using the page: the runner records a report as "reports/<name>.md" and opening it
   that way was a 404, and pressing "Write a report now" with no runner said it worked. */

let server: Server;
let base: string;
let dir: string;
const NAME = "2026-10-15T07-11-16-717Z-periodic.md";
const post = (p: string, body: unknown) =>
  fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json", "x-dashboard": "1" }, body: JSON.stringify(body) });
const setStatus = (s: object) => fs.writeFileSync(path.join(dir, "state", "status.json"), JSON.stringify(s));

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-ctl-"));
  fs.mkdirSync(path.join(dir, "state"), { recursive: true });
  fs.mkdirSync(path.join(dir, "reports"), { recursive: true });
  fs.writeFileSync(path.join(dir, "reports", NAME), "## What happened\n- all good\n");
  server = createServer(dir, []);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

describe("opening a report", () => {
  it("works by bare name", async () => {
    const r = await fetch(`${base}/api/reports/${NAME}`);
    expect(r.status).toBe(200);
    expect((await r.json()).markdown).toContain("all good");
  });
  it('works as the runner records it, "reports/<name>"', async () => {
    const r = await fetch(`${base}/api/reports/${encodeURIComponent("reports/" + NAME)}`);
    expect(r.status).toBe(200);
  });
  it("still refuses to leave the reports folder", async () => {
    for (const bad of ["../state/status.json", "reports/../state/status.json", "reports/../../x.md"]) {
      const r = await fetch(`${base}/api/reports/${encodeURIComponent(bad)}`);
      expect(r.status, bad).toBe(404);
    }
  });
});

describe("control commands need a runner to read them", () => {
  it("are refused, with a clear message, when no runner is listening", async () => {
    setStatus({ state: "stopped", updatedAt: new Date().toISOString() });
    const r = await post("/api/control", { command: "report" });
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatch(/not running/i);
    expect(fs.existsSync(path.join(dir, "state", "control.json"))).toBe(false); // nothing was left behind to surprise the next run
  });
  it("are accepted when the status file shows a recently updated running runner", async () => {
    setStatus({ state: "running", updatedAt: new Date().toISOString() });
    const r = await post("/api/control", { command: "pause" });
    expect(r.status).toBe(200);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "state", "control.json"), "utf8")).command).toBe("pause");
  });
  it("are refused when the status says running but has gone quiet", async () => {
    setStatus({ state: "running", updatedAt: new Date(Date.now() - 5 * 60_000).toISOString() });
    expect((await post("/api/control", { command: "stop" })).status).toBe(409);
  });
});

describe("runnerListening", () => {
  const fresh = 1000;
  it("is true for a live process whatever the status", () => {
    expect(runnerListening({ status: null, runnerAlive: true, ageMs: null })).toBe(true);
  });
  it("is true for a fresh running or paused status without a pid", () => {
    expect(runnerListening({ status: { state: "running" }, runnerAlive: false, ageMs: fresh })).toBe(true);
    expect(runnerListening({ status: { state: "paused" }, runnerAlive: false, ageMs: fresh })).toBe(true);
  });
  it("is false for stopped, budget_stopped, idle, stale or missing status", () => {
    for (const state of ["stopped", "budget_stopped", "idle"]) {
      expect(runnerListening({ status: { state }, runnerAlive: false, ageMs: fresh })).toBe(false);
    }
    expect(runnerListening({ status: { state: "running" }, runnerAlive: false, ageMs: 120_000 })).toBe(false);
    expect(runnerListening({ status: null, runnerAlive: false, ageMs: null })).toBe(false);
  });
});
