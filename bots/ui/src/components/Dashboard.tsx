import { useCallback, useEffect, useRef, useState } from "react";
import { Moon, Sun, Play, Pause, Square, FileText, AlertTriangle, Settings2, RotateCcw } from "lucide-react";
import {
  api, getSettings, setBaseUrl, DEFAULT_BASE_URL,
  type BotState, type BudgetSettings, type FeedFilter, type FeedItem, type FunnelCounts, type Mode, type ReportMeta, type ResetResult, type Status,
} from "@/api";
import { validateBudget } from "@/lib/budget";
import { Checkbox } from "@/components/ui/checkbox";
import { Markdown } from "@/lib/markdown";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

const usd = (n: number) => `$${n.toFixed(2)}`;
const num = (n: number) => n.toLocaleString("en-IN");
const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const dateTime = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

const STATE_STYLE: Record<BotState, string> = {
  running: "bg-success text-success-foreground",
  paused: "bg-warning text-warning-foreground",
  stopped: "bg-neutral text-primary-foreground",
  idle: "bg-neutral text-primary-foreground",
  budget_stopped: "bg-destructive text-destructive-foreground",
};
const STATE_LABEL: Record<BotState, string> = {
  running: "Running", paused: "Paused", stopped: "Stopped", idle: "Idle", budget_stopped: "Budget stopped",
};

function Section({ title, children, aside, className }: { title: string; children: React.ReactNode; aside?: React.ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-lg border bg-card p-4 sm:p-5", className)}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Stat({ label, value, tone }: { label: string; value: number | string; tone?: "danger" | undefined }) {
  return (
    <div className="rounded-md border bg-background px-3 py-2.5">
      <div className={cn("font-mono text-2xl font-medium tabular-nums", tone === "danger" && "text-destructive")}>{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
    </div>
  );
}

export function Dashboard() {
  const [baseUrl, setUrl] = useState(getSettings().baseUrl);
  const [dark, setDark] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [feed, setFeed] = useState<FeedItem[]>([]);
  const [filter, setFilter] = useState<FeedFilter>("all");
  const [reports, setReports] = useState<ReportMeta[]>([]);
  const [latestReport, setLatestReport] = useState<string | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<null | "choose" | "live" | "report" | "stop" | "budget" | "reset">(null);
  // The budget chosen inside the "Start live" dialog (prefilled from what the next run will use).
  const [liveCap, setLiveCap] = useState("");
  const [liveDaily, setLiveDaily] = useState("");
  // What to clear on Reset. The spend counter is off by default: it is the only part that can make
  // the page forget real money already spent at OpenAI.
  const [resetWhat, setResetWhat] = useState({ history: true, appData: true, spend: false });
  const [stopReport, setStopReport] = useState(true);
  const [budget, setBudget] = useState<BudgetSettings | null>(null);
  const [pendingBudget, setPendingBudget] = useState<{ capUsd: number; dailyCeilingUsd: number } | null>(null);
  const [reportsError, setReportsError] = useState<string | null>(null);
  const [openReport, setOpenReport] = useState<{ file: string; markdown: string } | null>(null);
  const filterRef = useRef(filter);
  filterRef.current = filter;

  useEffect(() => {
    const d = window.matchMedia("(prefers-color-scheme: dark)").matches;
    setDark(d);
  }, []);
  useEffect(() => { document.documentElement.classList.toggle("dark", dark); }, [dark]);

  const poll = useCallback(async () => {
    try {
      const [s, f] = await Promise.all([api.status(), api.feed(filterRef.current)]);
      setStatus(s); setFeed(f); setUnreachable(false);
      // What the next run will use. Kept separate so an old server without it never breaks the page.
      api.budget().then(setBudget).catch(() => {});
    } catch { setUnreachable(true); }
    setNow(Date.now());
  }, []);

  const loadReports = useCallback(async () => {
    try {
      const list = await api.reports();
      setReports(list);
      setReportsError(null);
      if (list[0]) setLatestReport((await api.report(list[0].file)).markdown);
      else setLatestReport(null);
    } catch (e) {
      // Say so on the page. This used to be swallowed, which left an empty box and no clue why.
      setReportsError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    poll(); loadReports();
    const id = setInterval(poll, 3000);
    return () => clearInterval(id);
  }, [poll, loadReports, baseUrl]);
  useEffect(() => { poll(); }, [filter, poll]);
  useEffect(() => { if (status?.lastReport?.file) loadReports(); }, [status?.lastReport?.file, loadReports]);

  const act = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(true); setResult(null);
    try {
      const r = await fn();
      const msg = r && typeof r === "object" && "message" in r ? String((r as { message: unknown }).message) : "Done";
      setResult({ ok: true, text: `${label}: ${msg}` });
      await poll();
    } catch (e) {
      setResult({ ok: false, text: `${label} failed — ${e instanceof Error ? e.message : String(e)}` });
    } finally { setBusy(false); }
  };

  const start = (m: Mode) => act(`Start (${m})`, () => api.start(m));
  useEffect(() => {
    if (dialog === "live" && budget) { setLiveCap(String(budget.capUsd)); setLiveDaily(String(budget.dailyCeilingUsd)); }
  }, [dialog, budget]);
  const liveCheck = budget ? validateBudget(liveCap, liveDaily, budget.reserveUsd) : null;
  // Save the budget first if it was changed here, then start. If saving fails nothing starts.
  const startLive = () => act("Start (live)", async () => {
    if (budget && liveCheck && !liveCheck.problem && (liveCheck.capN !== budget.capUsd || liveCheck.dailyN !== budget.dailyCeilingUsd)) {
      setBudget(await api.setBudget({ capUsd: liveCheck.capN, dailyCeilingUsd: liveCheck.dailyN }));
    }
    return api.start("live");
  });
  const doReset = () => act("Reset", async () => {
    const r: ResetResult = await api.reset(resetWhat);
    const parts = [r.appData, r.history, r.spend].filter((p): p is NonNullable<typeof p> => !!p);
    const failed = parts.filter((p) => !p.ok);
    const text = parts.map((p) => (p.ok ? p.detail : `Not done: ${p.error}`)).join(" ");
    if (failed.length) throw new Error(text);
    setReports([]); setLatestReport(null); setFeed([]);
    return { message: text };
  });
  const state = status?.state;
  const stale = status && state === "running" && now - new Date(status.updatedAt).getTime() > 30_000;
  const dim = unreachable ? "opacity-50 grayscale pointer-events-none" : "";
  const remaining = status?.budget.remainingUsd ?? 0;

  return (
    <div className="min-h-screen bg-background font-sans text-foreground">
      {/* Header */}
      <header className="sticky top-0 z-20 border-b bg-card/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="grid h-7 w-7 place-items-center rounded-md bg-primary font-mono text-xs font-bold text-primary-foreground">TC</span>
            <h1 className="text-base font-semibold tracking-tight">Tether Clan Bots</h1>
          </div>
          {status && (
            <>
              <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-semibold", STATE_STYLE[status.state])}>{STATE_LABEL[status.state]}</span>
              <span className={cn("rounded border px-2 py-0.5 font-mono text-[11px] font-medium",
                status.mode === "live" ? "border-highlight text-highlight" : "text-muted-foreground")}
                title={status.mode === "live" ? "Uses AI — spends money" : "No AI — free"}>
                {status.mode === "live" ? "LIVE · spends money" : "DRY · no AI, free"}
              </span>
            </>
          )}
          <div className="ml-auto flex items-center gap-2">
            <Popover>
              <PopoverTrigger asChild><Button size="icon" variant="ghost" aria-label="Server address"><Settings2 /></Button></PopoverTrigger>
              <PopoverContent align="end" className="w-72">
                <form onSubmit={(e) => { e.preventDefault(); const v = new FormData(e.currentTarget).get("u") as string; setBaseUrl(v); setUrl(getSettings().baseUrl); }} className="space-y-2">
                  <label className="text-xs font-medium">Bot server address</label>
                  <Input name="u" defaultValue={baseUrl} placeholder={DEFAULT_BASE_URL} className="font-mono text-xs" />
                  <Button size="sm" type="submit" className="w-full">Save</Button>
                </form>
              </PopoverContent>
            </Popover>
            <Button size="icon" variant="ghost" aria-label="Toggle theme" onClick={() => setDark(!dark)}>{dark ? <Sun /> : <Moon />}</Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-4 px-4 py-5">
        {unreachable && (
          <div className="flex items-center gap-2 rounded-lg border border-destructive bg-destructive/10 px-4 py-3 text-sm font-medium text-destructive">
            <AlertTriangle className="h-4 w-4 shrink-0" /> Can't reach the bot server at <span className="font-mono">{baseUrl}</span>
          </div>
        )}
        {stale && (
          <div className="flex items-center gap-2 rounded-lg border border-warning bg-warning/15 px-4 py-3 text-sm font-medium">
            <AlertTriangle className="h-4 w-4 shrink-0" /> Runner not responding — last update {time(status!.updatedAt)}
          </div>
        )}

        {!status ? (
          <div className="rounded-lg border bg-card p-10 text-center text-sm text-muted-foreground">Loading…</div>
        ) : (
          <div className={cn("space-y-4 transition", dim)}>
            {/* Controls */}
            <Section title="Controls">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                <Button size="lg" disabled={busy || state === "running" || state === "paused" || state === "budget_stopped"} onClick={() => setDialog("choose")}><Play /> Start</Button>
                <Button size="lg" variant="secondary" disabled={busy || state !== "running"} onClick={() => act("Pause", () => api.control("pause"))}><Pause /> Pause</Button>
                <Button size="lg" variant="secondary" disabled={busy || state !== "paused"} onClick={() => act("Resume", () => api.control("run"))}><Play /> Resume</Button>
                <Button size="lg" variant="secondary" disabled={busy || !(state === "running" || state === "paused")} onClick={() => setDialog("stop")}><Square /> Stop</Button>
                <Button size="lg" variant="outline" className="col-span-2 sm:col-span-1" disabled={busy || !(state === "running" || state === "paused")} title={state === "running" || state === "paused" ? undefined : "The bots must be running (or paused) to write a report"} onClick={() => setDialog("report")}><FileText /> Write a report now</Button>
              </div>
              {result && (
                <p className={cn("mt-3 text-sm", result.ok ? "text-success" : "text-destructive")}>{result.text}</p>
              )}
            </Section>

            <LatestReportCard reports={reports} error={reportsError}
              onOpen={async (file) => { try { setOpenReport(await api.report(file)); } catch (e) { setResult({ ok: false, text: `Couldn't open the report — ${e instanceof Error ? e.message : String(e)}` }); } }} />

            <BudgetCard budget={budget} locked={state === "running" || state === "paused"} busy={busy}
              onSave={(v) => { setPendingBudget(v); setDialog("budget"); }} />

            <Section title="Reset" aside={<span className="text-xs text-muted-foreground">{state === "running" || state === "paused" ? "Locked while the bots are running" : "Start again from a clean slate"}</span>}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="max-w-xl text-sm text-muted-foreground">Clear the activity log and reports, and remove the bots and everything they made from the app, so the next run starts fresh. You choose what to clear.</p>
                <Button variant="outline" disabled={busy || state === "running" || state === "paused"} onClick={() => setDialog("reset")}><RotateCcw /> Reset…</Button>
              </div>
            </Section>

            {state === "budget_stopped" && (
              <div className="rounded-lg border-2 border-destructive bg-destructive/10 p-5">
                <h2 className="text-lg font-semibold text-destructive">Budget reached — bots stopped</h2>
                <p className="mt-1 text-sm text-muted-foreground">All {usd(status.budget.workingCapUsd)} of working budget is used. The reserve paid for the final report.</p>
                {status.lastReport && (
                  <Button className="mt-3" variant="destructive" onClick={async () => setOpenReport(await api.report(status.lastReport!.file))}>Open final report</Button>
                )}
              </div>
            )}

            <SpendMeter status={status} />

            <div className="grid gap-4 lg:grid-cols-2">
              <Funnel title="Funnel · last 24h" f={status.funnel.last24h} />
              <Funnel title="Funnel · all time" f={status.funnel.total} />
            </div>

            <Section title="Hosts">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Stat label="Events created" value={num(status.hosts.eventsCreated)} />
                <Stat label="Channel posts" value={num(status.hosts.postsCreated)} />
                <Stat label="Communities started" value={num(status.hosts.communitiesCreated)} />
                <Stat label="Rejected by judge" value={num(status.hosts.rejectedByJudge)} tone={status.hosts.rejectedByJudge ? "danger" : undefined} />
              </div>
              <p className="mt-2 text-xs text-muted-foreground">{status.bots.members} members · {status.bots.hosts} hosts in the fleet</p>
            </Section>

            <div className="grid gap-4 lg:grid-cols-5">
              <Section title="Live feed" className="lg:col-span-3"
                aside={
                  <Tabs value={filter} onValueChange={(v) => setFilter(v as FeedFilter)}>
                    <TabsList className="h-8">
                      {(["all", "errors", "hosts", "bookings"] as const).map((f) => (
                        <TabsTrigger key={f} value={f} className="px-2 text-xs capitalize">{f}</TabsTrigger>
                      ))}
                    </TabsList>
                  </Tabs>
                }>
                <ul className="max-h-[480px] divide-y overflow-y-auto">
                  {feed.length === 0 && <li className="py-6 text-center text-sm text-muted-foreground">Nothing here yet</li>}
                  {feed.map((i, idx) => (
                    <li key={`${i.at}-${idx}`} className={cn("grid grid-cols-[auto_1fr] gap-x-3 py-2 text-sm", !i.ok && "text-destructive")}>
                      <span className="pt-0.5 font-mono text-xs text-muted-foreground">{time(i.at)}</span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium">{i.bot}</span>
                          <span className={cn("rounded px-1.5 text-[10px] font-semibold uppercase",
                            i.role === "host" ? "bg-highlight/15 text-highlight" : "bg-primary/10 text-primary")}>{i.role}</span>
                          <span className="font-mono text-xs opacity-75">{i.action}</span>
                        </div>
                        <p className="break-words text-muted-foreground">{i.detail}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              </Section>

              <div className="space-y-4 lg:col-span-2">
                <Section title="Reports">
                  {reportsError && (
                    <p className="mb-3 rounded-md border border-destructive bg-destructive/10 px-3 py-2 text-sm text-destructive">
                      Couldn't load reports: {reportsError}
                    </p>
                  )}
                  {latestReport && (
                    <div className="mb-3 max-h-48 overflow-hidden rounded-md border bg-background p-3 [mask-image:linear-gradient(to_bottom,black_70%,transparent)]">
                      <Markdown source={latestReport} />
                    </div>
                  )}
                  <ul className="divide-y">
                    {reports.length === 0 && <li className="py-3 text-sm text-muted-foreground">No reports yet</li>}
                    {reports.map((r) => (
                      <li key={r.file}>
                        <button className="flex w-full items-center justify-between gap-2 py-2 text-left text-sm hover:text-primary"
                          onClick={async () => { try { setOpenReport(await api.report(r.file)); } catch (e) { setResult({ ok: false, text: String(e) }); } }}>
                          <span className="font-medium">{r.title}</span>
                          <span className="shrink-0 text-xs text-muted-foreground">{dateTime(r.at)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </Section>

                <Section title="Errors" aside={<span className={cn("font-mono text-sm", status.errors.last24h > 0 && "text-destructive")}>{status.errors.last24h} in 24h</span>}>
                  <ul className="space-y-2">
                    {status.errors.recent.length === 0 && <li className="text-sm text-muted-foreground">No errors</li>}
                    {status.errors.recent.slice(0, 10).map((e, idx) => (
                      <li key={idx} className="rounded-md border-l-2 border-destructive bg-destructive/5 px-3 py-2 text-sm">
                        <div className="flex justify-between gap-2 text-xs text-muted-foreground">
                          <span>{e.bot} · <span className="font-mono">{e.action}</span></span><span className="font-mono">{time(e.at)}</span>
                        </div>
                        <p className="break-words">{e.message}</p>
                      </li>
                    ))}
                  </ul>
                </Section>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Dialogs */}
      <AlertDialog open={dialog === "choose"} onOpenChange={(o) => !o && setDialog(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Start the bots</AlertDialogTitle>
            <AlertDialogDescription>Dry runs use no AI and cost nothing. Live runs use AI and spend from the budget.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button variant="secondary" onClick={() => { setDialog(null); start("dry"); }}>Dry (free)</Button>
            <Button onClick={() => setDialog("live")}>Live…</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={dialog === "live"} onOpenChange={(o) => !o && setDialog(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Start a LIVE run?</AlertDialogTitle>
            <AlertDialogDescription>
              This spends real money from your OpenAI credit. Choose the budget for this run; the bots stop on their own when it runs out.
              {budget && budget.spentUsd > 0 && <> So far {usd(budget.spentUsd)} has been spent in total.</>}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {budget && liveCheck && (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-sm">
                  <span className="font-medium">Hard cap (total)</span>
                  <div className="flex items-center gap-1"><span className="text-muted-foreground">$</span>
                    <Input inputMode="decimal" className="font-mono" aria-label="Hard cap for this run" value={liveCap} onChange={(e) => setLiveCap(e.target.value)} /></div>
                </label>
                <label className="space-y-1 text-sm">
                  <span className="font-medium">Most per day</span>
                  <div className="flex items-center gap-1"><span className="text-muted-foreground">$</span>
                    <Input inputMode="decimal" className="font-mono" aria-label="Most per day for this run" value={liveDaily} onChange={(e) => setLiveDaily(e.target.value)} /></div>
                </label>
              </div>
              {liveCheck.problem
                ? <p className="text-sm text-destructive">{liveCheck.problem}</p>
                : <p className="text-xs text-muted-foreground">Working budget {usd(liveCheck.working)} ({usd(budget.reserveUsd)} is kept back for the final report).</p>}
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={!!liveCheck?.problem} onClick={startLive}>Start live</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={dialog === "report"} onOpenChange={(o) => !o && setDialog(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Write a report now?</AlertDialogTitle>
            <AlertDialogDescription>Writing a report uses a little of the budget ({usd(remaining)} remaining).</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => act("Report", () => api.control("report"))}>Write report</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={dialog === "stop"} onOpenChange={(o) => !o && setDialog(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Stop the bots?</AlertDialogTitle>
            <AlertDialogDescription>They finish what they are doing and then stop. You can start them again later.</AlertDialogDescription>
          </AlertDialogHeader>
          <label className="flex items-start gap-2 text-sm">
            <Checkbox checked={stopReport} onCheckedChange={(v) => setStopReport(v === true)} className="mt-0.5" />
            <span>Write a final report as they stop<span className="block text-xs text-muted-foreground">Uses a little of the budget (a few cents). It appears under Reports.</span></span>
          </label>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => act("Stop", () => api.control("stop", { report: stopReport }))}>Stop</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={dialog === "reset"} onOpenChange={(o) => !o && setDialog(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reset the bots?</AlertDialogTitle>
            <AlertDialogDescription>Choose what to clear. This can't be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-3 text-sm">
            <label className="flex items-start gap-2">
              <Checkbox aria-label="Clear the activity log and reports" checked={resetWhat.history} onCheckedChange={(v) => setResetWhat({ ...resetWhat, history: v === true })} className="mt-0.5" />
              <span>Clear the activity log and reports<span className="block text-xs text-muted-foreground">The cast of bots (names and interests) is kept.</span></span>
            </label>
            <label className="flex items-start gap-2">
              <Checkbox aria-label="Remove the bots and everything they made from the app" checked={resetWhat.appData} onCheckedChange={(v) => setResetWhat({ ...resetWhat, appData: v === true })} className="mt-0.5" />
              <span>Remove the bots and everything they made from the app<span className="block text-xs text-muted-foreground">Their people, communities, events, orders, posts and votes. Real people's data is kept. Only works on your local database.</span></span>
            </label>
            <label className="flex items-start gap-2">
              <Checkbox aria-label="Set the spend counter back to zero" checked={resetWhat.spend} onCheckedChange={(v) => setResetWhat({ ...resetWhat, spend: v === true })} className="mt-0.5" />
              <span>Set the spend counter back to $0<span className="block text-xs text-destructive">Only changes this counter. Money already spent at OpenAI is NOT given back, so only tick this if you have topped up your credit.</span></span>
            </label>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={!resetWhat.history && !resetWhat.appData && !resetWhat.spend} onClick={doReset}>Reset</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={dialog === "budget"} onOpenChange={(o) => { if (!o) { setDialog(null); setPendingBudget(null); } }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Change the budget?</AlertDialogTitle>
            <AlertDialogDescription>
              Hard cap <strong className="text-foreground">{pendingBudget ? usd(pendingBudget.capUsd) : ""}</strong> ({budget ? usd(budget.reserveUsd) : "$0.40"} of it is kept for the final report) and at most{" "}
              <strong className="text-foreground">{pendingBudget ? usd(pendingBudget.dailyCeilingUsd) : ""}</strong> per day. This applies to the next run.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { const v = pendingBudget; setPendingBudget(null); if (v) act("Budget", async () => { const r = await api.setBudget(v); setBudget(r); return { message: r.message }; }); }}>Save budget</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Sheet open={!!openReport} onOpenChange={(o) => !o && setOpenReport(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          <SheetHeader>
            <SheetTitle>Report</SheetTitle>
            <SheetDescription className="font-mono text-xs">{openReport?.file}</SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-6">{openReport && <Markdown source={openReport.markdown} />}</div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

/** Always visible, near the top: the newest report, or an honest reason there isn't one. */
function LatestReportCard({ reports, error, onOpen }: {
  reports: ReportMeta[]; error: string | null; onOpen: (file: string) => void;
}) {
  const latest = reports[0];
  return (
    <Section title="Latest report" aside={reports.length > 1 ? <span className="text-xs text-muted-foreground">{reports.length} reports in all</span> : undefined}>
      {error ? (
        <p className="text-sm text-destructive">Couldn't load reports: {error}</p>
      ) : !latest ? (
        <p className="text-sm text-muted-foreground">
          No reports yet. One is written when you press Stop (with the tick box on), when you press <em>Write a report now</em> while the bots are running, and automatically as they run.
        </p>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="truncate font-medium">{latest.title}</div>
            <div className="text-xs text-muted-foreground">Written {dateTime(latest.at)}</div>
          </div>
          <Button onClick={() => onOpen(latest.file)}><FileText /> Open report</Button>
        </div>
      )}
    </Section>
  );
}

/** Choose the next run's limits. Only possible while the bots are stopped. */
function BudgetCard({ budget, locked, busy, onSave }: {
  budget: BudgetSettings | null; locked: boolean; busy: boolean; onSave: (v: { capUsd: number; dailyCeilingUsd: number }) => void;
}) {
  const [cap, setCap] = useState("");
  const [daily, setDaily] = useState("");
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    // Follow the server until the owner starts typing.
    if (budget && !dirty) { setCap(String(budget.capUsd)); setDaily(String(budget.dailyCeilingUsd)); }
  }, [budget, dirty]);

  if (!budget) return null;
  const { capN, dailyN, working, problem } = validateBudget(cap, daily, budget.reserveUsd);
  const unchanged = !problem && capN === budget.capUsd && dailyN === budget.dailyCeilingUsd;
  const disabled = locked || busy;

  return (
    <Section title="Budget for the next run" aside={<span className="text-xs text-muted-foreground">{locked ? "Locked while the bots are running" : "Applies when you press Start"}</span>}>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="space-y-1 text-sm">
          <span className="font-medium">Hard cap (total)</span>
          <div className="flex items-center gap-1"><span className="text-muted-foreground">$</span>
            <Input inputMode="decimal" className="font-mono" disabled={disabled} value={cap} onChange={(e) => { setCap(e.target.value); setDirty(true); }} /></div>
          <span className="block text-xs text-muted-foreground">Bots stop for good when this is reached.</span>
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium">Most per day</span>
          <div className="flex items-center gap-1"><span className="text-muted-foreground">$</span>
            <Input inputMode="decimal" className="font-mono" disabled={disabled} value={daily} onChange={(e) => { setDaily(e.target.value); setDirty(true); }} /></div>
          <span className="block text-xs text-muted-foreground">A brake so a bug can't burn it all at once.</span>
        </label>
        <div className="space-y-1 text-sm">
          <span className="font-medium">Working budget</span>
          <div className="rounded-md border bg-background px-3 py-2 font-mono">{Number.isFinite(working) && working > 0 ? usd(working) : "—"}</div>
          <span className="block text-xs text-muted-foreground">{usd(budget.reserveUsd)} is kept back for the final report. Spent so far: {usd(budget.spentUsd)}.</span>
        </div>
      </div>
      {problem && !locked && <p className="mt-3 text-sm text-destructive">{problem}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button disabled={disabled || !!problem || unchanged} onClick={() => onSave({ capUsd: capN, dailyCeilingUsd: dailyN })}>Save budget</Button>
        {dirty && !disabled && <Button variant="ghost" onClick={() => setDirty(false)}>Reset</Button>}
        {budget.stopped && <span className="text-sm text-destructive">The last run hit its budget. Raise the cap above what's been spent to start again.</span>}
      </div>
    </Section>
  );
}

function SpendMeter({ status }: { status: Status }) {
  const b = status.budget;
  const pct = Math.min(100, (b.spentUsd / b.capUsd) * 100);
  const reservePct = (b.reserveUsd / b.capUsd) * 100;
  const tone = pct >= 90 ? "bg-destructive" : pct >= 70 ? "bg-warning" : "bg-primary";
  const dayPct = Math.min(100, (b.spentTodayUsd / b.dailyCeilingUsd) * 100);
  const dayTone = dayPct >= 90 ? "bg-destructive" : dayPct >= 70 ? "bg-warning" : "bg-primary";
  const models = Object.entries(b.byModel);
  return (
    <Section title="Spend">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <div className="font-mono text-4xl font-medium tabular-nums sm:text-5xl">{usd(b.remainingUsd)}</div>
          <div className="text-sm text-muted-foreground">remaining of {usd(b.capUsd)} hard cap</div>
        </div>
        <div className="text-right text-sm text-muted-foreground">
          <div><span className="font-mono text-foreground">{usd(b.spentUsd)}</span> spent ({pct.toFixed(0)}%)</div>
          <div>{num(b.calls)} AI calls</div>
        </div>
      </div>
      <div className="relative mt-4 h-6 overflow-hidden rounded-md bg-muted">
        <div className={cn("h-full transition-all", tone)} style={{ width: `${pct}%` }} />
        <div className="reserve-stripes absolute inset-y-0 right-0 border-l-2 border-foreground/40" style={{ width: `${reservePct}%` }} />
      </div>
      <div className="mt-1 flex justify-between text-[11px] text-muted-foreground">
        <span>$0</span><span>{usd(b.workingCapUsd)} ↑ last {usd(b.reserveUsd)} reserved for the final report</span><span>{usd(b.capUsd)}</span>
      </div>

      <div className="mt-5">
        <div className="mb-1 flex justify-between text-sm"><span>Today</span><span className="font-mono">{usd(b.spentTodayUsd)} / {usd(b.dailyCeilingUsd)}</span></div>
        <div className="h-2.5 overflow-hidden rounded bg-muted"><div className={cn("h-full transition-all", dayTone)} style={{ width: `${dayPct}%` }} /></div>
      </div>

      <div className="mt-5 overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-muted-foreground">
            <tr className="border-b"><th className="py-2 font-medium">Model</th><th className="py-2 text-right font-medium">Calls</th><th className="py-2 text-right font-medium">Input tok</th><th className="py-2 text-right font-medium">Output tok</th><th className="py-2 text-right font-medium">Dollars</th></tr>
          </thead>
          <tbody className="font-mono tabular-nums">
            {models.map(([id, m]) => (
              <tr key={id} className="border-b last:border-0">
                <td className="py-2">{id}</td><td className="text-right">{num(m.calls)}</td><td className="text-right">{num(m.inputTokens)}</td><td className="text-right">{num(m.outputTokens)}</td><td className="text-right">{usd(m.usd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

function Funnel({ title, f }: { title: string; f: FunnelCounts }) {
  const steps: [string, number][] = [["Active", f.active], ["Browsed", f.browsed], ["Opened an event", f.openedEvent], ["Booked", f.booked], ["Paid", f.paid]];
  const max = Math.max(1, ...steps.map(([, v]) => v));
  return (
    <Section title={title}>
      <ul className="space-y-2">
        {steps.map(([label, v], i) => {
          const prev = i === 0 ? null : (steps[i - 1]?.[1] ?? null);
          const p = prev ? Math.round((v / prev) * 100) : null;
          return (
            <li key={label} className="grid grid-cols-[7.5rem_1fr_5.5rem] items-center gap-2 text-sm">
              <span className="truncate text-muted-foreground">{label}</span>
              <div className="h-5 rounded-sm bg-muted"><div className="h-full rounded-sm bg-primary/80" style={{ width: `${(v / max) * 100}%` }} /></div>
              <span className="text-right font-mono tabular-nums">{v}{p !== null && <span className="ml-1 text-xs text-muted-foreground">{p}%</span>}</span>
            </li>
          );
        })}
      </ul>
      <div className="mt-4 grid grid-cols-3 gap-2">
        <Stat label="Joined community" value={f.joinedCommunity} />
        <Stat label="Reacted" value={f.reacted} />
        <Stat label="Voted" value={f.voted} />
      </div>
    </Section>
  );
}
