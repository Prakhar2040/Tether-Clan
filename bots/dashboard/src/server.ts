import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as L from "./lib.js";

const here = path.dirname(fileURLToPath(import.meta.url));

export function createServer(botsDir: string) {
  const page = () => fs.readFileSync(path.join(here, "..", "public", "index.html"));
  return http.createServer((req, res) => {
    const send = (code: number, body: unknown, type = "application/json") => {
      res.writeHead(code, {
        "content-type": type + "; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
      });
      res.end(Buffer.isBuffer(body) || typeof body === "string" ? body : JSON.stringify(body));
    };
    try {
      if (!L.hostOk(req.headers.host)) return send(403, { error: "bad host" });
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
          const text = L.readReport(botsDir, name);
          if (text === null) return send(404, { error: "not found" });
          return send(200, { name, html: L.renderMarkdown(text) });
        }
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
            if (p === "/api/control") return send(200, L.writeControl(botsDir, body?.command));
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
