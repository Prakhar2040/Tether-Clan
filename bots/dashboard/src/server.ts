import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as L from "./lib.js";

const here = path.dirname(fileURLToPath(import.meta.url));

/* The one other web address allowed to call this server: the Lovable-built control UI, which
   runs on its own local port. Exact origins only (never '*'), taken from
   DASHBOARD_ALLOWED_ORIGINS (comma separated). Any other web page still gets no CORS headers,
   so a browser will not let it read an answer, and its POSTs need the x-dashboard header,
   which forces a preflight this server refuses for origins that are not on the list. */
export const DEFAULT_ALLOWED_ORIGINS = ["http://127.0.0.1:5180", "http://localhost:5180"];
export function allowedOrigins(env = process.env.DASHBOARD_ALLOWED_ORIGINS): string[] {
  const list = (env ?? "").split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
  return list.length ? list : DEFAULT_ALLOWED_ORIGINS;
}

export function createServer(botsDir: string, origins: string[] = allowedOrigins(), opts: { budgetRun?: L.BudgetRun; fetchImpl?: typeof fetch } = {}) {
  const page = () => fs.readFileSync(path.join(here, "..", "public", "index.html"));
  return http.createServer((req, res) => {
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    const originAllowed = origin !== undefined && origins.includes(origin);
    const send = (code: number, body: unknown, type = "application/json") => {
      res.writeHead(code, {
        "content-type": type + "; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
        ...(originAllowed ? { "access-control-allow-origin": origin!, vary: "Origin" } : {}),
      });
      res.end(Buffer.isBuffer(body) || typeof body === "string" ? body : JSON.stringify(body));
    };
    try {
      if (!L.hostOk(req.headers.host)) return send(403, { error: "bad host" });
      if (req.method === "OPTIONS") {
        if (!originAllowed) return send(403, { error: "origin not allowed" });
        res.writeHead(204, {
          "access-control-allow-origin": origin!,
          "access-control-allow-methods": "GET, POST, OPTIONS",
          "access-control-allow-headers": "content-type, x-dashboard",
          "access-control-max-age": "600",
          vary: "Origin",
        });
        return res.end();
      }
      const url = new URL(req.url ?? "/", "http://localhost");
      const p = url.pathname;
      if (req.method === "GET") {
        if (p === "/") return send(200, page(), "text/html");
        if (p === "/api/status") return send(200, L.getStatus(botsDir));
        if (p === "/api/feed") return send(200, { entries: L.getFeed(botsDir, url.searchParams.get("filter") ?? "all") });
        if (p === "/api/reports") return send(200, { reports: L.listReports(botsDir) });
        const m = /^\/api\/reports\/([^/]+)$/.exec(p);
        if (m) {
          let name = "";
          try {
            name = decodeURIComponent(m[1]);
          } catch {
            return send(400, { error: "bad name" });
          }
          // The runner records a report as "reports/<name>.md"; accept that form as well as the bare name.
          const text = L.readReport(botsDir, name.replace(/^reports\//, ""));
          if (text === null) return send(404, { error: "not found" });
          // `markdown` is the raw text for UIs that render it themselves (the Lovable page).
          return send(200, { name, html: L.renderMarkdown(text), markdown: text });
        }
        // What the NEXT run will use, and whether it can be changed right now.
        if (p === "/api/budget") return send(200, { ...L.getBudgetSettings(botsDir), locked: L.runnerListening(L.getStatus(botsDir)) });
        return send(404, { error: "not found" });
      }
      if (req.method === "POST") {
        const bad = L.postOk(req.headers);
        if (bad) return send(400, { error: bad });
        let data = "";
        req.on("data", (c) => {
          data += c;
          if (data.length > 10_000) req.destroy();
        });
        req.on("end", () => {
          try {
            let body: any;
            try {
              body = JSON.parse(data || "{}");
            } catch {
              return send(400, { error: "bad json" });
            }
            if (p === "/api/control") {
              if (!L.isCommand(body?.command)) return send(400, { error: "invalid command" });
              if (!L.runnerListening(L.getStatus(botsDir))) {
                return send(409, { error: "The bots are not running, so nothing would read that. Press Start first." });
              }
              return send(200, L.writeControl(botsDir, body?.command, new Date(), { report: body?.report === true }));
            }
            if (p === "/api/budget") {
              // Never while the bots are running or paused: the running program holds its own copy
              // of the limits and would overwrite a change, so a "saved" value would be a lie.
              if (L.runnerListening(L.getStatus(botsDir))) {
                return send(409, { error: "Stop the bots before changing the budget." });
              }
              const r = L.applyBudget(botsDir, { capUsd: body?.capUsd, dailyCeilingUsd: body?.dailyCeilingUsd }, opts.budgetRun);
              return r.ok ? send(200, { message: r.message, ...L.getBudgetSettings(botsDir), locked: false }) : send(400, { error: r.error });
            }
            if (p === "/api/reset") {
              // Same rule as the budget: never while the bots are running or paused.
              if (L.runnerListening(L.getStatus(botsDir))) return send(409, { error: "Stop the bots before resetting." });
              const o = { history: body?.history === true, spend: body?.spend === true, appData: body?.appData === true };
              if (!o.history && !o.spend && !o.appData) return send(400, { error: "Choose what to reset." });
              L.resetAll(botsDir, o, opts.fetchImpl)
                .then((r) => send(200, r))
                .catch((e) => send(500, { error: String(e?.message ?? e) }));
              return;
            }
            if (p === "/api/start") return send(200, L.startRunner(botsDir, body?.mode));
            return send(404, { error: "not found" });
          } catch (e: any) {
            return send(400, { error: String(e?.message ?? e) });
          }
        });
        return;
      }
      send(405, { error: "method not allowed" });
    } catch {
      send(500, { error: "server error" });
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const botsDir = path.resolve(process.env.BOTS_DIR ?? path.join(here, "..", ".."));
  const port = Number(process.env.PORT ?? 8099);
  createServer(botsDir).listen(port, "127.0.0.1", () =>
    console.log(`Bot dashboard: http://127.0.0.1:${port}  (bots folder: ${botsDir})`),
  );
}
