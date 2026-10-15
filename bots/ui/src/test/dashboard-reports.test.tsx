import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Dashboard } from "@/components/Dashboard";
import status from "./fixtures/status.json";
import feed from "./fixtures/feed.json";
import reports from "./fixtures/reports.json";
import report from "./fixtures/report.json";
import budget from "./fixtures/budget.json";

/* The page, rendered against the control server's REAL responses (captured into fixtures), with
   the bots stopped after a live run. Written because the Reports panel stayed empty on the owner's
   screen, and extended for the budget form and the Stop dialog. */

const NAME = reports.reports[0]!.name;
const TITLE = NAME.replace(/\.md$/, "");

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];

function serve(over: Record<string, () => { status?: number; body: unknown }> = {}) {
  const base: Record<string, () => { status?: number; body: unknown }> = {
    "/api/status": () => ({ body: status }),
    "/api/feed": () => ({ body: feed }),
    "/api/reports": () => ({ body: reports }),
    "/api/reports/:file": () => ({ body: report }),
    "/api/budget": () => ({ body: budget }),
    "/api/control": () => ({ body: { command: "stop" } }),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      const key = decodeURIComponent(u.pathname).startsWith("/api/reports/") ? "/api/reports/:file" : u.pathname;
      calls.push({ url: u.pathname, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const h = over[`${init?.method ?? "GET"} ${key}`] ?? over[key] ?? base[key];
      if (!h) return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
      const r = h();
      return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
    }),
  );
}
const running = () => ({ body: { ...status, status: { ...status.status, state: "running", updatedAt: new Date().toISOString() } } });

beforeEach(() => {
  calls = [];
  serve();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Reports, after a live run with the bots stopped", () => {
  it("shows the latest report in its own card near the top, and in the list", async () => {
    render(<Dashboard />);
    await waitFor(() => expect(screen.getAllByText(TITLE).length).toBeGreaterThanOrEqual(2));
    expect(screen.getByText("Latest report")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /open report/i })).toBeInTheDocument();
  });

  it("opens the report when the card's button is pressed", async () => {
    render(<Dashboard />);
    fireEvent.click(await screen.findByRole("button", { name: /open report/i }));
    await waitFor(() => expect(within(screen.getByRole("dialog")).getByText(/What happened/i)).toBeInTheDocument());
  });

  it("opens the report when a row in the list is pressed", async () => {
    render(<Dashboard />);
    const rows = await screen.findAllByText(TITLE);
    fireEvent.click(rows[rows.length - 1]!);
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
  });

  it("says plainly when the reports cannot be loaded, instead of showing nothing", async () => {
    serve({ "/api/reports": () => ({ status: 500, body: { error: "disk on fire" } }) });
    render(<Dashboard />);
    await waitFor(() => expect(screen.getAllByText(/Couldn't load reports/i).length).toBeGreaterThan(0));
    expect(screen.getAllByText(/disk on fire/).length).toBeGreaterThan(0);
  });

  it("explains how a report gets written when there are none", async () => {
    serve({ "/api/reports": () => ({ body: { reports: [] } }) });
    render(<Dashboard />);
    await waitFor(() => expect(screen.getByText(/No reports yet\. One is written when you press Stop/i)).toBeInTheDocument());
  });

  it("disables 'Write a report now' unless the bots are running or paused", async () => {
    render(<Dashboard />);
    const btn = await screen.findByRole("button", { name: /write a report now/i });
    expect(btn).toBeDisabled();
    cleanup();
    serve({ "/api/status": running });
    render(<Dashboard />);
    await waitFor(() => expect(screen.getByRole("button", { name: /write a report now/i })).toBeEnabled());
  });
});

describe("The Start popup holds everything about starting", () => {
  const popup = async () => {
    render(<Dashboard />);
    await waitFor(() => expect(screen.getByRole("button", { name: /^start$/i })).toBeEnabled());
    await waitFor(() => expect(calls.some((c) => c.url === "/api/budget")).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: /^start$/i }));
    return await screen.findByRole("alertdialog");
  };
  const chooseLive = (d: HTMLElement) => fireEvent.click(within(d).getByRole("radio", { name: /live/i }));
  const capInput = (d: HTMLElement) => within(d).getByLabelText(/hard cap for this run/i) as HTMLInputElement;
  const dailyInput = (d: HTMLElement) => within(d).getByLabelText(/most per day for this run/i) as HTMLInputElement;
  const tick = (d: HTMLElement, label: RegExp) => fireEvent.click(within(d).getByLabelText(label));
  const LOG = /clear the activity log and reports/i;
  const APP = /remove the bots and everything they made/i;
  const SPEND = /spend counter back to zero/i;
  const posts = () => calls.filter((c) => c.method === "POST").map((c) => `${c.url} ${JSON.stringify(c.body)}`);
  const startBtn = (d: HTMLElement, name: RegExp) => within(d).getByRole("button", { name });

  it("is the only place for budget and reset: the page itself has neither", async () => {
    render(<Dashboard />);
    await screen.findByRole("button", { name: /^start$/i });
    expect(screen.queryByText(/budget for the next run/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /save budget/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /reset…/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/working budget/i)).not.toBeInTheDocument();
  });

  it("opens on a dry run with no budget fields, and nothing destructive ticked", async () => {
    const d = await popup();
    expect(within(d).getByRole("radio", { name: /dry/i })).toHaveAttribute("aria-checked", "true");
    expect(within(d).queryByLabelText(/hard cap for this run/i)).not.toBeInTheDocument();
    for (const l of [LOG, APP, SPEND]) expect(within(d).getByLabelText(l)).not.toBeChecked();
    expect(within(d).getByText(/NOT given back/)).toBeInTheDocument();
    expect(startBtn(d, /start dry run/i)).toBeEnabled();
  });

  it("shows the cap and daily limit once Live is chosen, prefilled from what the next run will use", async () => {
    const d = await popup();
    chooseLive(d);
    await waitFor(() => expect(capInput(d).value).toBe("1"));
    expect(dailyInput(d).value).toBe("0.6");
    expect(within(d).queryByText(/working budget/i)).not.toBeInTheDocument();
  });

  it("a dry run starts with nothing else sent", async () => {
    const d = await popup();
    fireEvent.click(startBtn(d, /start dry run/i));
    await waitFor(() => expect(posts().length).toBeGreaterThan(0));
    expect(posts()).toEqual(['/api/start {"mode":"dry"}']);
  });

  it("a live run with the budget left as it is saves nothing and starts", async () => {
    const d = await popup();
    chooseLive(d);
    await waitFor(() => expect(capInput(d).value).toBe("1"));
    fireEvent.click(startBtn(d, /start live/i));
    await waitFor(() => expect(posts().length).toBeGreaterThan(0));
    expect(posts()).toEqual(['/api/start {"mode":"live"}']);
  });

  it("saves a changed budget FIRST, then starts", async () => {
    serve({ "POST /api/budget": () => ({ body: { ...budget, capUsd: 2, dailyCeilingUsd: 0.5, message: "Limits saved" } }), "POST /api/start": () => ({ body: { pid: 1 } }) });
    const d = await popup();
    chooseLive(d);
    await waitFor(() => expect(capInput(d).value).toBe("1"));
    fireEvent.change(capInput(d), { target: { value: "2" } });
    fireEvent.change(dailyInput(d), { target: { value: "0.5" } });
    fireEvent.click(startBtn(d, /start live/i));
    await waitFor(() => expect(posts().length).toBe(2));
    expect(posts()).toEqual(['/api/budget {"capUsd":2,"dailyCeilingUsd":0.5}', '/api/start {"mode":"live"}']);
  });

  it("will not start live while the budget is invalid, and says why", async () => {
    const d = await popup();
    chooseLive(d);
    await waitFor(() => expect(capInput(d).value).toBe("1"));
    fireEvent.change(capInput(d), { target: { value: "0.3" } });
    expect(within(d).getByText(/must be at least \$0\.50/i)).toBeInTheDocument();
    expect(startBtn(d, /start live/i)).toBeDisabled();
  });

  it("does not start if saving the budget fails", async () => {
    serve({ "POST /api/budget": () => ({ status: 400, body: { error: "The cap must be at least $0.50" } }) });
    const d = await popup();
    chooseLive(d);
    await waitFor(() => expect(capInput(d).value).toBe("1"));
    fireEvent.change(capInput(d), { target: { value: "2" } });
    fireEvent.change(dailyInput(d), { target: { value: "0.5" } });
    fireEvent.click(startBtn(d, /start live/i));
    await waitFor(() => expect(posts().length).toBeGreaterThan(0));
    expect(posts().some((p) => p.startsWith("/api/start"))).toBe(false);
  });

  it("clears first, then starts, when 'start fresh' boxes are ticked", async () => {
    serve({
      "POST /api/reset": () => ({ body: { appData: { ok: true, detail: "Removed 50 bots." }, history: { ok: true, detail: "Cleared the log." } } }),
      "POST /api/start": () => ({ body: { pid: 1 } }),
    });
    const d = await popup();
    tick(d, LOG); tick(d, APP);
    fireEvent.click(startBtn(d, /start dry run/i));
    await waitFor(() => expect(posts().length).toBe(2));
    expect(posts()).toEqual(['/api/reset {"history":true,"appData":true,"spend":false}', '/api/start {"mode":"dry"}']);
    await waitFor(() => expect(screen.getByText(/Removed 50 bots\./)).toBeInTheDocument());
  });

  it("goes in order: clean-up, then budget, then start", async () => {
    serve({
      "POST /api/reset": () => ({ body: { history: { ok: true, detail: "Cleared the log." } } }),
      "POST /api/budget": () => ({ body: { ...budget, capUsd: 2, dailyCeilingUsd: 0.5, message: "Limits saved" } }),
    });
    const d = await popup();
    chooseLive(d);
    await waitFor(() => expect(capInput(d).value).toBe("1"));
    tick(d, LOG);
    fireEvent.change(capInput(d), { target: { value: "2" } });
    fireEvent.change(dailyInput(d), { target: { value: "0.5" } });
    fireEvent.click(startBtn(d, /start live/i));
    await waitFor(() => expect(posts().length).toBe(3));
    expect(posts().map((p) => p.split(" ")[0])).toEqual(["/api/reset", "/api/budget", "/api/start"]);
  });

  it("includes the spend counter only when it is ticked", async () => {
    serve({ "POST /api/reset": () => ({ body: { spend: { ok: true, detail: "Spend counter set back to $0." } } }) });
    const d = await popup();
    tick(d, SPEND);
    fireEvent.click(startBtn(d, /start dry run/i));
    await waitFor(() => expect(posts().length).toBe(2));
    expect(posts()[0]).toBe('/api/reset {"history":false,"appData":false,"spend":true}');
  });

  it("starts nothing when part of the clean-up is refused, and shows why", async () => {
    serve({ "POST /api/reset": () => ({ body: { appData: { ok: false, error: "Refusing to remove the bots' data: the database host is not localhost." }, history: { ok: true, detail: "Cleared the log." } } }) });
    const d = await popup();
    tick(d, LOG); tick(d, APP);
    fireEvent.click(startBtn(d, /start dry run/i));
    await waitFor(() => expect(screen.getByText(/Refusing to remove the bots' data/)).toBeInTheDocument());
    expect(screen.getByText(/Nothing was started/)).toBeInTheDocument();
    expect(posts().some((p) => p.startsWith("/api/start"))).toBe(false);
  });

  it("can be opened after a run hit its budget, and says so, so the cap can be raised there", async () => {
    serve({ "/api/budget": () => ({ body: { ...budget, stopped: true, spentUsd: 1 } }), "/api/status": () => ({ body: { ...status, status: { ...status.status, state: "budget_stopped" } } }) });
    render(<Dashboard />);
    await waitFor(() => expect(screen.getByRole("button", { name: /^start$/i })).toBeEnabled());
    await waitFor(() => expect(calls.some((c) => c.url === "/api/budget")).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: /^start$/i }));
    const d = await screen.findByRole("alertdialog");
    chooseLive(d);
    expect(await within(d).findByText(/last run hit its budget/i)).toBeInTheDocument();
  });

  it("cannot be opened while the bots are running", async () => {
    serve({ "/api/status": running });
    render(<Dashboard />);
    await waitFor(() => expect(screen.getByRole("button", { name: /^start$/i })).toBeDisabled());
  });
});
describe("Stopping the bots", () => {
  const openStop = async () => {
    serve({ "/api/status": running });
    render(<Dashboard />);
    const stop = await screen.findByRole("button", { name: /^stop$/i });
    await waitFor(() => expect(stop).toBeEnabled());
    fireEvent.click(stop);
    return await screen.findByRole("alertdialog");
  };

  it("offers a final report, ticked by default, and asks for it", async () => {
    const dialog = await openStop();
    expect(within(dialog).getByRole("checkbox")).toBeChecked();
    fireEvent.click(within(dialog).getByRole("button", { name: /^stop$/i }));
    await waitFor(() => expect(calls.find((c) => c.url === "/api/control")).toBeTruthy());
    expect(calls.find((c) => c.url === "/api/control")!.body).toEqual({ command: "stop", report: true });
  });

  it("does not ask for a report when the box is unticked", async () => {
    const dialog = await openStop();
    fireEvent.click(within(dialog).getByRole("checkbox"));
    fireEvent.click(within(dialog).getByRole("button", { name: /^stop$/i }));
    await waitFor(() => expect(calls.find((c) => c.url === "/api/control")).toBeTruthy());
    expect(calls.find((c) => c.url === "/api/control")!.body).toEqual({ command: "stop" });
  });
});
