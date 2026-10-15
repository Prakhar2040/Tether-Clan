import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

export const COMMANDS = ["run", "pause", "stop", "report"] as const;
export type Command = (typeof COMMANDS)[number];
export const STALE_MS = 30_000;

export function isCommand(c: unknown): c is Command {
  return typeof c === "string" && (COMMANDS as readonly string[]).includes(c);
}

export const paths = (botsDir: string) => ({
  status: path.join(botsDir, "state", "status.json"),
  control: path.join(botsDir, "state", "control.json"),
  log: path.join(botsDir, "state", "log.jsonl"),
  // A dry run (no AI, no cost) keeps its own log so it never mixes with a live one.
  logDry: path.join(botsDir, "state", "dry", "log.jsonl"),
  pid: path.join(botsDir, "state", "runner.pid"),
  out: path.join(botsDir, "state", "runner.out.log"),
  reports: path.join(botsDir, "reports"),
});

export function readJson(file: string): any | null {
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf8"));
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e?.code === "EPERM";
  }
}

export function readPid(botsDir: string): number | null {
  try {
    const n = parseInt(fs.readFileSync(paths(botsDir).pid, "utf8").trim(), 10);
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

export interface Liveness {
  runnerAlive: boolean; // a process with the remembered pid exists
  notResponding: boolean; // says running but status is stale
  ageMs: number | null;
}

export function liveness(status: any | null, now: number, alive: boolean): Liveness {
  const t = status?.updatedAt ? Date.parse(status.updatedAt) : NaN;
  const ageMs = Number.isFinite(t) ? Math.max(0, now - t) : null;
  const notResponding = status?.state === "running" && (ageMs === null || ageMs > STALE_MS);
  return { runnerAlive: alive, notResponding, ageMs };
}

export function getStatus(botsDir: string, now = Date.now(), alive?: boolean) {
  const status = readJson(paths(botsDir).status);
  const pid = readPid(botsDir);
  const isAlive = alive ?? (pid !== null && pidAlive(pid));
  return { status, ...liveness(status, now, isAlive), pid };
}

/** `report: true` only means something for "stop": the runner writes a final report on its way out. */
export function writeControl(botsDir: string, command: unknown, now = new Date(), opts: { report?: boolean } = {}): { command: Command; at: string; report?: true } {
  if (!isCommand(command)) throw new Error("invalid command");
  const p = paths(botsDir).control;
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const body = { command, at: now.toISOString(), ...(command === "stop" && opts.report === true ? { report: true as const } : {}) };
  const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(body));
  fs.renameSync(tmp, p);
  return body;
}

/** Last n non-empty lines, reading backwards in chunks. */
export function tailLines(file: string, n: number, maxBytes = 4 * 1024 * 1024): string[] {
  let fd: number;
  try {
    fd = fs.openSync(file, "r");
  } catch {
    return [];
  }
  try {
    const size = fs.fstatSync(fd).size;
    let pos = size;
    let buf = Buffer.alloc(0);
    const chunk = 64 * 1024;
    while (pos > 0 && buf.length < maxBytes) {
      const len = Math.min(chunk, pos);
      pos -= len;
      const b = Buffer.alloc(len);
      fs.readSync(fd, b, 0, len, pos);
      buf = Buffer.concat([b, buf]);
      let nl = 0;
      for (const byte of buf) if (byte === 10) nl++;
      if (nl > n + 1) break;
    }
    let lines = buf.toString("utf8").split("\n");
    if (pos > 0) lines = lines.slice(1); // first line may be partial
    return lines.filter((l) => l.trim()).slice(-n);
  } finally {
    fs.closeSync(fd);
  }
}

export type Filter = "all" | "errors" | "hosts" | "bookings";
export const FILTERS: Filter[] = ["all", "errors", "hosts", "bookings"];

export function matchesFilter(e: any, f: Filter): boolean {
  if (f === "all") return true;
  const action = String(e.action ?? "").toLowerCase();
  if (f === "errors") return e.level === "error" || !!e.error || /error|fail/.test(action);
  if (f === "hosts") return e.role === "host";
  return /book|pay|order|ticket/.test(action);
}

export function getFeed(botsDir: string, filter: string, limit = 200) {
  const f: Filter = (FILTERS as string[]).includes(filter) ? (filter as Filter) : "all";
  const out: any[] = [];
  const p = paths(botsDir);
  // Follow the mode the runner says it is in, so the feed shows what is actually running.
  const logFile = readJson(p.status)?.mode === "dry" ? p.logDry : p.log;
  for (const line of tailLines(logFile, limit)) {
    try {
      const e = JSON.parse(line);
      if (e && typeof e === "object" && matchesFilter(e, f)) out.push(e);
    } catch {
      /* skip corrupt line */
    }
  }
  return out.reverse(); // newest first
}

const REPORT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/;
export function safeReportName(name: string): boolean {
  return REPORT_RE.test(name) && !name.includes("..");
}

export function listReports(botsDir: string) {
  const dir = paths(botsDir).reports;
  try {
    return fs
      .readdirSync(dir)
      .filter(safeReportName)
      .map((name) => ({ name, mtime: fs.statSync(path.join(dir, name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)
      .map((r) => ({ name: r.name, at: new Date(r.mtime).toISOString() }));
  } catch {
    return [];
  }
}

export function readReport(botsDir: string, name: string): string | null {
  if (!safeReportName(name)) return null;
  const dir = path.resolve(paths(botsDir).reports);
  const full = path.resolve(dir, name);
  if (path.dirname(full) !== dir) return null;
  try {
    return fs.readFileSync(full, "utf8").slice(0, 500_000);
  } catch {
    return null;
  }
}

export function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Escapes everything first, then adds a small set of tags. Output contains no raw input markup. */
export function renderMarkdown(src: string): string {
  const inline = (t: string) =>
    esc(t).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  const out: string[] = [];
  let list = false;
  let code = false;
  const closeList = () => {
    if (list) {
      out.push("</ul>");
      list = false;
    }
  };
  for (const line of src.split(/\r?\n/)) {
    if (line.startsWith("```")) {
      closeList();
      out.push(code ? "</pre>" : "<pre>");
      code = !code;
      continue;
    }
    if (code) {
      out.push(esc(line) + "\n");
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    const li = /^\s*[-*]\s+(.*)$/.exec(line);
    if (h) {
      closeList();
      out.push(`<h${h[1].length + 1}>${inline(h[2])}</h${h[1].length + 1}>`);
    } else if (li) {
      if (!list) {
        out.push("<ul>");
        list = true;
      }
      out.push(`<li>${inline(li[1])}</li>`);
    } else if (!line.trim()) closeList();
    else {
      closeList();
      out.push(`<p>${inline(line)}</p>`);
    }
  }
  closeList();
  if (code) out.push("</pre>");
  return out.join("\n");
}

// ---- request guards ----
export function hostOk(host: string | undefined): boolean {
  if (!host) return false;
  return /^(localhost|127\.0\.0\.1)(:\d{1,5})?$/i.test(host);
}

export function postOk(headers: Record<string, string | string[] | undefined>): string | null {
  const ct = String(headers["content-type"] ?? "").toLowerCase();
  if (!ct.startsWith("application/json")) return "content-type must be application/json";
  if (headers["x-dashboard"] !== "1") return "missing x-dashboard header";
  return null;
}

// ---- budget (set before a run, never during one) ----
export interface BudgetSettings {
  capUsd: number;
  dailyCeilingUsd: number;
  reserveUsd: number;
  workingCapUsd: number;
  spentUsd: number;
  stopped: boolean;
}

/** What the NEXT run will use: the saved choice if there is one, else the config files. This is
 *  what the page shows before the runner has ever written a status. */
export function getBudgetSettings(botsDir: string): BudgetSettings {
  const cfgBudget = (file: string) => (readJson(file)?.budget ?? {}) as Record<string, number | undefined>;
  const base = cfgBudget(path.join(botsDir, "config.json"));
  const local = cfgBudget(path.join(botsDir, "config.local.json"));
  const saved = readJson(path.join(botsDir, "state", "budget.json")) ?? {};
  const num = (...v: unknown[]) => v.find((x): x is number => typeof x === "number" && Number.isFinite(x));
  const capUsd = num(saved.capUsd, local.capUsd, base.capUsd) ?? 9;
  const reserveUsd = num(local.reserveUsd, base.reserveUsd) ?? 0.4;
  const dailyCeilingUsd = num(saved.dailyCeilingUsd, local.dailyCeilingUsd, base.dailyCeilingUsd) ?? 0.6;
  const spentUsd = num(saved.spentUsd) ?? 0;
  const workingCapUsd = Math.round((capUsd - reserveUsd) * 1e6) / 1e6;
  return { capUsd, dailyCeilingUsd, reserveUsd, workingCapUsd, spentUsd, stopped: saved.stopped === true };
}

export type BudgetRun = (botsDir: string, args: string[]) => { status: number | null; output: string };

const defaultBudgetRun: BudgetRun = (botsDir, args) => {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  // Only numbers and fixed flags are ever passed, so running through a shell (needed for npm.cmd) is safe.
  const r = spawnSync(npm, ["run", "budget", "--", ...args], { cwd: botsDir, shell: process.platform === "win32", encoding: "utf8", timeout: 60_000, windowsHide: true });
  return { status: r.status, output: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};

/** Save a cap and/or daily ceiling by running the runner's own `npm run budget`, so its rules
 *  (reserve, minimums, "stopped" bookkeeping) are the only ones. The caller must already have
 *  refused this while the bots are running. */
export function applyBudget(botsDir: string, input: { capUsd?: unknown; dailyCeilingUsd?: unknown }, run: BudgetRun = defaultBudgetRun): { ok: true; message: string } | { ok: false; error: string } {
  const args: string[] = [];
  for (const [flag, v] of [["--cap", input.capUsd], ["--daily", input.dailyCeilingUsd]] as const) {
    if (v === undefined) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || v > 1000) return { ok: false, error: `${flag.slice(2)} must be a positive number of dollars` };
    args.push(flag, String(Math.round(v * 100) / 100));
  }
  if (args.length === 0) return { ok: false, error: "nothing to change" };
  const r = run(botsDir, [...args, "--yes-i-understand"]);
  const lines = r.output.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith(">") && !/^npm (warn|notice)/i.test(l));
  if (r.status !== 0) return { ok: false, error: lines.find((l) => !l.startsWith("Spent")) ?? "could not save" };
  return { ok: true, message: lines.find((l) => l.startsWith("Limits saved")) ?? "Saved" };
}

/** Is anything there to read a control command? True if the process we started is alive, or the
 *  status file says running/paused and was updated recently (a runner started by hand has no pid
 *  file here). Without this, Stop or "write a report" would report success while nothing listens. */
export function runnerListening(s: { status: any | null; runnerAlive: boolean; ageMs: number | null }): boolean {
  if (s.runnerAlive) return true;
  const live = s.status?.state === "running" || s.status?.state === "paused";
  return !!live && s.ageMs !== null && s.ageMs < STALE_MS;
}

// ---- runner start ----
export function startRunner(botsDir: string, mode: unknown): { pid: number } {
  if (mode !== "live" && mode !== "dry") throw new Error("invalid mode");
  const existing = readPid(botsDir);
  if (existing && pidAlive(existing)) throw new Error("runner already running");
  const p = paths(botsDir);
  fs.mkdirSync(path.dirname(p.out), { recursive: true });
  // A "stop" or "report" left over from the last session must not greet the new runner.
  writeControl(botsDir, "run");
  const out = fs.openSync(p.out, "a");
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const args = mode === "live" ? ["start"] : ["run", "dry"];
  const child = spawn(npm, args, {
    cwd: botsDir,
    detached: true,
    stdio: ["ignore", out, out],
    shell: process.platform === "win32", // npm.cmd needs a shell on modern Node
    windowsHide: true,
  });
  child.on("error", () => {});
  child.unref();
  if (!child.pid) throw new Error("could not start runner");
  fs.writeFileSync(p.pid, String(child.pid));
  return { pid: child.pid };
}
