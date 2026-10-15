import { describe, it, expect, beforeEach, afterAll } from "vitest";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import * as L from "../src/lib.js";
import { createServer } from "../src/server.js";

let dir: string;
const dirs: string[] = [];
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "botdash-"));
  dirs.push(dir);
});
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const w = (rel: string, s: string) => {
  const f = path.join(dir, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, s);
};

describe("status and liveness", () => {
  it("handles missing and corrupt status", () => {
    expect(L.getStatus(dir).status).toBeNull();
    w("state/status.json", '{"state":"run');
    expect(L.getStatus(dir).status).toBeNull();
  });
  it("flags stale running status only", () => {
    const now = Date.now();
    const old = new Date(now - 60_000).toISOString();
    expect(L.liveness({ state: "running", updatedAt: old }, now, true).notResponding).toBe(true);
    expect(L.liveness({ state: "running", updatedAt: new Date(now - 5000).toISOString() }, now, true).notResponding).toBe(false);
    expect(L.liveness({ state: "paused", updatedAt: old }, now, true).notResponding).toBe(false);
    expect(L.liveness({ state: "running" }, now, true).notResponding).toBe(true);
  });
  it("pid liveness", () => {
    expect(L.pidAlive(process.pid)).toBe(true);
    expect(L.pidAlive(-1)).toBe(false);
    expect(L.pidAlive(2 ** 22 + 12345)).toBe(false);
    w("state/runner.pid", String(process.pid));
    expect(L.getStatus(dir).runnerAlive).toBe(true);
  });
});

describe("control", () => {
  it("validates commands", () => {
    for (const c of ["run", "pause", "stop", "report"]) expect(L.isCommand(c)).toBe(true);
    for (const c of ["rm", "", null, 5, "RUN"]) expect(L.isCommand(c)).toBe(false);
    expect(() => L.writeControl(dir, "nope")).toThrow();
  });
  it("writes atomically with no temp leftovers", () => {
    L.writeControl(dir, "pause", new Date("2026-10-15T00:00:00Z"));
    L.writeControl(dir, "run");
    const files = fs.readdirSync(path.join(dir, "state"));
    expect(files).toEqual(["control.json"]);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "state/control.json"), "utf8")).command).toBe("run");
  });
  it("rejects bad start mode", () => {
    expect(() => L.startRunner(dir, "turbo")).toThrow();
  });
});

describe("feed", () => {
  it("empty when missing", () => expect(L.getFeed(dir, "all")).toEqual([]));
  it("skips corrupt lines, newest first, filters", () => {
    w("state/log.jsonl", [
      JSON.stringify({ action: "browse", role: "member" }),
      "{broken",
      JSON.stringify({ action: "create_event", role: "host" }),
      JSON.stringify({ action: "book_event", role: "member" }),
      JSON.stringify({ action: "x", level: "error" }),
    ].join("\n"));
    expect(L.getFeed(dir, "all").map((e) => e.action)).toEqual(["x", "book_event", "create_event", "browse"]);
    expect(L.getFeed(dir, "hosts")).toHaveLength(1);
    expect(L.getFeed(dir, "bookings")).toHaveLength(1);
    expect(L.getFeed(dir, "errors")).toHaveLength(1);
    expect(L.getFeed(dir, "bogus")).toHaveLength(4);
  });
  it("mistakes filter: handled only under mistakes, unexpected under both, passes expected/status", () => {
    w("state/log.jsonl", [
      JSON.stringify({ action: "mistake:stale_sold_out", ok: true, expected: [409], status: 409, detail: "d" }),
      "{broken",
      JSON.stringify({ action: "mistake:vote_twice", ok: false, expected: [200], status: 500, detail: "d" }),
      JSON.stringify({ action: "browse", ok: true }),
    ].join("\n"));
    const mk = L.getFeed(dir, "mistakes");
    expect(mk.map((e) => e.action)).toEqual(["mistake:vote_twice", "mistake:stale_sold_out"]);
    expect(mk[1]).toMatchObject({ expected: [409], status: 409 });
    expect(L.getFeed(dir, "errors").map((e) => e.action)).toEqual(["mistake:vote_twice"]);
  });
  it("tails a huge log", () => {
    const line = JSON.stringify({ action: "a", detail: "x".repeat(200) });
    const f = path.join(dir, "state");
    fs.mkdirSync(f, { recursive: true });
    const lines = Array.from({ length: 50_000 }, (_, i) => line.replace('"a"', `"a${i}"`));
    fs.writeFileSync(path.join(f, "log.jsonl"), lines.join("\n") + "\n");
    const t0 = Date.now();
    const feed = L.getFeed(dir, "all", 200);
    expect(feed).toHaveLength(200);
    expect(feed[0].action).toBe("a49999");
    expect(feed[199].action).toBe("a49800");
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});

describe("reports and markdown", () => {
  it("lists newest first and blocks traversal", () => {
    w("reports/a.md", "# A");
    w("reports/b.md", "# B");
    fs.utimesSync(path.join(dir, "reports/a.md"), new Date(2000, 1, 1), new Date(2000, 1, 1));
    w("reports/notes.txt", "x");
    w("secret.md", "top secret");
    expect(L.listReports(dir).map((r) => r.name)).toEqual(["b.md", "a.md"]);
    expect(L.readReport(dir, "a.md")).toBe("# A");
    for (const bad of ["../secret.md", "..\\secret.md", "a/../a.md", "/etc/passwd", "..", "x.txt", "", "a.md\0"])
      expect(L.readReport(dir, bad)).toBeNull();
  });
  it("escapes html in markdown", () => {
    const html = L.renderMarkdown("# <img src=x onerror=1>\n- **b** <script>alert(1)</script>\n```\n<b>raw</b>\n```\n`<i>`");
    expect(html).not.toMatch(/<script|<img|<b>raw|<i>/);
    expect(html).toContain("<h2>");
    expect(html).toContain("<li>");
    expect(html).toContain("<strong>b</strong>");
    expect(html).toContain("&lt;script&gt;");
  });
});

function rawGet(base: string, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const u = new URL(base);
    http.get({ host: u.hostname, port: u.port, path: "/api/status", headers: { host } }, (r) => { r.resume(); resolve(r.statusCode ?? 0); }).on("error", reject);
  });
}

describe("guards and http", () => {
  it("host check", () => {
    expect(L.hostOk("127.0.0.1:8099")).toBe(true);
    expect(L.hostOk("localhost")).toBe(true);
    expect(L.hostOk("evil.com")).toBe(false);
    expect(L.hostOk("127.0.0.1.evil.com")).toBe(false);
    expect(L.hostOk(undefined)).toBe(false);
  });
  it("post check", () => {
    expect(L.postOk({ "content-type": "application/json", "x-dashboard": "1" })).toBeNull();
    expect(L.postOk({ "content-type": "text/plain", "x-dashboard": "1" })).not.toBeNull();
    expect(L.postOk({ "content-type": "application/json" })).not.toBeNull();
  });
  it("serves endpoints end to end", async () => {
    w("reports/r.md", "# Hi");
    const srv = createServer(dir);
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    try {
      expect((await fetch(base + "/api/status")).status).toBe(200);
      expect(await rawGet(base, "evil.com")).toBe(403);
      expect((await fetch(base + "/api/reports/r.md")).status).toBe(200);
      expect((await fetch(base + "/api/reports/..%2Fsecret.md")).status).toBe(404);
      const j = { "content-type": "application/json", "x-dashboard": "1" };
      expect((await fetch(base + "/api/control", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(400);
      expect((await fetch(base + "/api/control", { method: "POST", headers: j, body: '{"command":"bad"}' })).status).toBe(400);
      // With no runner listening a valid command is refused rather than silently "succeeding"...
      expect((await fetch(base + "/api/control", { method: "POST", headers: j, body: '{"command":"pause"}' })).status).toBe(409);
      // ...and with a live one it is written for it to read.
      w("state/status.json", JSON.stringify({ state: "running", updatedAt: new Date().toISOString() }));
      expect((await fetch(base + "/api/control", { method: "POST", headers: j, body: '{"command":"pause"}' })).status).toBe(200);
      expect(JSON.parse(fs.readFileSync(path.join(dir, "state/control.json"), "utf8")).command).toBe("pause");
    } finally {
      srv.close();
    }
  });
});
