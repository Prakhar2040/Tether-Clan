import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createServer } from "../src/server";
import { applyBudget, getBudgetSettings, writeControl, type BudgetRun } from "../src/lib";

/* The budget is chosen on the page BEFORE a run. The page runs the runner's own `npm run budget`
   (so its rules apply); these tests use a stand-in for it so they can never touch a real budget file. */

let dir: string;
let server: Server;
let base: string;
const calls: string[][] = [];
let fake: BudgetRun = (_d, args) => {
  calls.push(args);
  return { status: 0, output: "> bots@1 budget\n> tsx src/budgetCli.ts\nLimits saved: cap $3, daily ceiling $0.25. Runner may start.\nSpent $0.0000 of $3\n" };
};
const w = (rel: string, s: string) => {
  const f = path.join(dir, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, s);
};
const post = (p: string, body: unknown) =>
  fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json", "x-dashboard": "1" }, body: JSON.stringify(body) });

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-budget-"));
  server = createServer(dir, [], { budgetRun: (d, a) => fake(d, a) });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());
beforeEach(() => {
  calls.length = 0;
  fs.rmSync(path.join(dir, "state"), { recursive: true, force: true });
  fs.rmSync(path.join(dir, "config.local.json"), { force: true });
  w("config.json", JSON.stringify({ budget: { capUsd: 9, reserveUsd: 0.4, dailyCeilingUsd: 0.6 } }));
});

describe("what the next run will use", () => {
  it("comes from config.json when nothing has been saved", () => {
    expect(getBudgetSettings(dir)).toMatchObject({ capUsd: 9, reserveUsd: 0.4, dailyCeilingUsd: 0.6, workingCapUsd: 8.6, spentUsd: 0, stopped: false });
  });
  it("lets config.local.json override config.json, and a saved choice override both", () => {
    w("config.local.json", JSON.stringify({ budget: { capUsd: 1 } }));
    expect(getBudgetSettings(dir).capUsd).toBe(1);
    w("state/budget.json", JSON.stringify({ capUsd: 3, dailyCeilingUsd: 0.25, spentUsd: 0.04, stopped: true }));
    expect(getBudgetSettings(dir)).toMatchObject({ capUsd: 3, dailyCeilingUsd: 0.25, spentUsd: 0.04, stopped: true, workingCapUsd: 2.6 });
  });
  it("is served by GET /api/budget, with locked=false when the bots are stopped", async () => {
    const j = await (await fetch(`${base}/api/budget`)).json();
    expect(j).toMatchObject({ capUsd: 9, locked: false });
  });
  it("reports locked=true while a runner is live", async () => {
    w("state/status.json", JSON.stringify({ state: "running", updatedAt: new Date().toISOString() }));
    expect((await (await fetch(`${base}/api/budget`)).json()).locked).toBe(true);
  });
});

describe("saving the budget", () => {
  it("runs the runner's own budget command with the numbers and the confirmation flag", async () => {
    const r = await post("/api/budget", { capUsd: 3, dailyCeilingUsd: 0.25 });
    expect(r.status).toBe(200);
    expect(calls).toEqual([["--cap", "3", "--daily", "0.25", "--yes-i-understand"]]);
    expect((await r.json()).message).toMatch(/Limits saved/);
  });

  it("can change just one of the two", async () => {
    await post("/api/budget", { dailyCeilingUsd: 0.5 });
    expect(calls[0]).toEqual(["--daily", "0.5", "--yes-i-understand"]);
  });

  it("is refused, and nothing is run, while the bots are running or paused", async () => {
    for (const state of ["running", "paused"]) {
      w("state/status.json", JSON.stringify({ state, updatedAt: new Date().toISOString() }));
      const r = await post("/api/budget", { capUsd: 3 });
      expect(r.status, state).toBe(409);
      expect((await r.json()).error).toMatch(/stop the bots/i);
    }
    expect(calls).toEqual([]);
  });

  it("rejects nonsense before running anything: strings, zero, negatives, huge, empty", async () => {
    for (const body of [{ capUsd: "3; rm -rf /" }, { capUsd: 0 }, { capUsd: -1 }, { capUsd: 5000 }, { dailyCeilingUsd: Number.NaN }, {}, { capUsd: null }]) {
      const r = await post("/api/budget", body);
      expect(r.status, JSON.stringify(body)).toBe(400);
    }
    expect(calls).toEqual([]);
  });

  it("passes the runner's refusal back as a readable message", async () => {
    fake = () => ({ status: 1, output: "> x\n> y\nThe daily ceiling ($0.6) cannot be more than the working budget ($0.10).\n" });
    const r = await post("/api/budget", { capUsd: 0.5 });
    expect(r.status).toBe(400);
    expect((await r.json()).error).toMatch(/cannot be more than the working budget/);
  });
});

describe("stopping with a final report", () => {
  it("writes report:true only for stop, and only when asked", () => {
    const read = () => JSON.parse(fs.readFileSync(path.join(dir, "state", "control.json"), "utf8"));
    writeControl(dir, "stop", new Date(), { report: true });
    expect(read()).toMatchObject({ command: "stop", report: true });
    writeControl(dir, "stop");
    expect(read().report).toBeUndefined();
    writeControl(dir, "pause", new Date(), { report: true });
    expect(read().report).toBeUndefined();
  });

  it("is passed through by the server", async () => {
    w("state/status.json", JSON.stringify({ state: "running", updatedAt: new Date().toISOString() }));
    await post("/api/control", { command: "stop", report: true });
    expect(JSON.parse(fs.readFileSync(path.join(dir, "state", "control.json"), "utf8"))).toMatchObject({ command: "stop", report: true });
  });
});

describe("applyBudget on its own", () => {
  it("refuses an empty request", () => {
    expect(applyBudget(dir, {}, fake)).toEqual({ ok: false, error: "nothing to change" });
  });
});
