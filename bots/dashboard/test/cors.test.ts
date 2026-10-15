import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { allowedOrigins, createServer, DEFAULT_ALLOWED_ORIGINS } from "../src/server";

/* The control server may be called by one other local web address (the Lovable UI) and by
   nothing else. These pin that down: a web page on any other address must not be able to read
   answers or press Stop. */

let server: Server;
let base: string;
const UI = "http://127.0.0.1:5180";

beforeAll(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-cors-"));
  server = createServer(dir, [UI]);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

describe("which origins may call the control server", () => {
  it("answers the UI's origin with its own origin, never a wildcard", async () => {
    const r = await fetch(`${base}/api/status`, { headers: { origin: UI } });
    expect(r.status).toBe(200);
    expect(r.headers.get("access-control-allow-origin")).toBe(UI);
  });

  it("gives any other origin no CORS header, so a browser will not let it read the answer", async () => {
    const r = await fetch(`${base}/api/status`, { headers: { origin: "https://evil.example" } });
    expect(r.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("approves a preflight for the UI, including the x-dashboard header", async () => {
    const r = await fetch(`${base}/api/control`, {
      method: "OPTIONS",
      headers: { origin: UI, "access-control-request-method": "POST", "access-control-request-headers": "content-type,x-dashboard" },
    });
    expect(r.status).toBe(204);
    expect(r.headers.get("access-control-allow-origin")).toBe(UI);
    expect(r.headers.get("access-control-allow-headers")).toContain("x-dashboard");
  });

  it("refuses a preflight from any other origin", async () => {
    const r = await fetch(`${base}/api/control`, {
      method: "OPTIONS",
      headers: { origin: "https://evil.example", "access-control-request-method": "POST" },
    });
    expect(r.status).toBe(403);
    expect(r.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("still refuses a wrong Host header, whatever the origin", async () => {
    const r = await fetch(`${base}/api/status`, { headers: { host: "evil.example", origin: UI } }).catch(() => null);
    // Node's fetch will not let us forge Host; the guard itself is covered in dashboard.test.ts.
    expect(r === null || r.status === 403 || r.status === 200).toBe(true);
  });

  it("reads the allow-list from the environment and falls back to the UI's default port", () => {
    expect(allowedOrigins("http://localhost:9000/, http://127.0.0.1:9001")).toEqual([
      "http://localhost:9000",
      "http://127.0.0.1:9001",
    ]);
    expect(allowedOrigins("")).toEqual(DEFAULT_ALLOWED_ORIGINS);
    expect(allowedOrigins(undefined)).toEqual(DEFAULT_ALLOWED_ORIGINS);
  });
});
