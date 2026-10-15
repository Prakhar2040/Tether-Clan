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

describe("Budget for the next run", () => {
  const field = (label: RegExp) => screen.getByText(label).closest("label")!.querySelector("input") as HTMLInputElement;

  it("shows what the next run will use, from the server", async () => {
    render(<Dashboard />);
    await waitFor(() => expect(field(/^Hard cap \(total\)$/).value).toBe("1"));
    expect(field(/^Most per day$/).value).toBe("0.6");
    expect(screen.getByText(/Spent so far: \$0\.04/)).toBeInTheDocument();
    expect(screen.queryByText(/working budget/i)).not.toBeInTheDocument();
  });

  it("is locked while the bots are running", async () => {
    serve({ "/api/status": running });
    render(<Dashboard />);
    // both the Budget card and the Reset card say so
    await waitFor(() => expect(screen.getAllByText(/Locked while the bots are running/i).length).toBeGreaterThanOrEqual(2));
    expect(field(/^Hard cap \(total\)$/)).toBeDisabled();
    expect(screen.getByRole("button", { name: /save budget/i })).toBeDisabled();
  });

  it("flags a cap that leaves nothing to work with, and will not save it", async () => {
    render(<Dashboard />);
    await waitFor(() => expect(field(/^Hard cap \(total\)$/).value).toBe("1"));
    fireEvent.change(field(/^Hard cap \(total\)$/), { target: { value: "0.3" } });
    expect(screen.getByText(/must be at least \$0\.50/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /save budget/i })).toBeDisabled();
  });

  it("flags a daily limit above what the cap allows", async () => {
    render(<Dashboard />);
    await waitFor(() => expect(field(/^Hard cap \(total\)$/).value).toBe("1"));
    fireEvent.change(field(/^Most per day$/), { target: { value: "2" } });
    expect(screen.getByText(/daily limit can't be more than \$0\.60/i)).toBeInTheDocument();
  });

  it("asks for confirmation, then sends exactly the numbers typed", async () => {
    serve({ "POST /api/budget": () => ({ body: { ...budget, capUsd: 3, dailyCeilingUsd: 0.25, workingCapUsd: 2.6, message: "Limits saved" } }) });
    render(<Dashboard />);
    await waitFor(() => expect(field(/^Hard cap \(total\)$/).value).toBe("1"));
    fireEvent.change(field(/^Hard cap \(total\)$/), { target: { value: "3" } });
    fireEvent.change(field(/^Most per day$/), { target: { value: "0.25" } });
    fireEvent.click(screen.getByRole("button", { name: /save budget/i }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/Change the budget/i)).toBeInTheDocument();
    expect(calls.some((c) => c.method === "POST" && c.url === "/api/budget")).toBe(false); // nothing sent before confirming
    fireEvent.click(within(dialog).getByRole("button", { name: /save budget/i }));
    await waitFor(() => expect(calls.find((c) => c.method === "POST" && c.url === "/api/budget")).toBeTruthy());
    expect(calls.find((c) => c.method === "POST" && c.url === "/api/budget")!.body).toEqual({ capUsd: 3, dailyCeilingUsd: 0.25 });
  });
});

describe("Starting a live run", () => {
  const openLive = async () => {
    render(<Dashboard />);
    await waitFor(() => expect(screen.getByRole("button", { name: /^start$/i })).toBeEnabled());
    await waitFor(() => expect(calls.some((c) => c.url === "/api/budget")).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: /^start$/i }));
    fireEvent.click(await screen.findByRole("button", { name: /live/i }));
    return await screen.findByRole("alertdialog");
  };
  const capInput = (d: HTMLElement) => within(d).getByLabelText(/hard cap for this run/i) as HTMLInputElement;
  const dailyInput = (d: HTMLElement) => within(d).getByLabelText(/most per day for this run/i) as HTMLInputElement;
  const posts = () => calls.filter((c) => c.method === "POST").map((c) => `${c.url} ${JSON.stringify(c.body)}`);

  it("lets you choose the budget right there, prefilled with what the next run will use", async () => {
    const d = await openLive();
    await waitFor(() => expect(capInput(d).value).toBe("1"));
    expect(dailyInput(d).value).toBe("0.6");
    // no "working budget" line in this dialog: just the two fields
    expect(within(d).queryByText(/working budget/i)).not.toBeInTheDocument();
  });

  it("starts straight away, saving nothing, when the budget is left as it is", async () => {
    const d = await openLive();
    await waitFor(() => expect(capInput(d).value).toBe("1"));
    fireEvent.click(within(d).getByRole("button", { name: /start live/i }));
    await waitFor(() => expect(posts().length).toBeGreaterThan(0));
    expect(posts()).toEqual(['/api/start {"mode":"live"}']);
  });

  it("saves a changed budget FIRST, then starts", async () => {
    serve({ "POST /api/budget": () => ({ body: { ...budget, capUsd: 2, dailyCeilingUsd: 0.5, message: "Limits saved" } }), "POST /api/start": () => ({ body: { pid: 1 } }) });
    const d = await openLive();
    await waitFor(() => expect(capInput(d).value).toBe("1"));
    fireEvent.change(capInput(d), { target: { value: "2" } });
    fireEvent.change(dailyInput(d), { target: { value: "0.5" } });
    fireEvent.click(within(d).getByRole("button", { name: /start live/i }));
    await waitFor(() => expect(posts().length).toBe(2));
    expect(posts()).toEqual(['/api/budget {"capUsd":2,"dailyCeilingUsd":0.5}', '/api/start {"mode":"live"}']);
  });

  it("will not start while the budget is invalid, and says why", async () => {
    const d = await openLive();
    await waitFor(() => expect(capInput(d).value).toBe("1"));
    fireEvent.change(capInput(d), { target: { value: "0.3" } });
    expect(within(d).getByText(/must be at least \$0\.50/i)).toBeInTheDocument();
    expect(within(d).getByRole("button", { name: /start live/i })).toBeDisabled();
  });

  it("does not start if saving the budget fails", async () => {
    serve({ "POST /api/budget": () => ({ status: 409, body: { error: "Stop the bots before changing the budget." } }) });
    const d = await openLive();
    await waitFor(() => expect(capInput(d).value).toBe("1"));
    fireEvent.change(capInput(d), { target: { value: "2" } });
    fireEvent.change(dailyInput(d), { target: { value: "0.5" } });
    fireEvent.click(within(d).getByRole("button", { name: /start live/i }));
    await waitFor(() => expect(posts().length).toBeGreaterThan(0));
    expect(posts().some((p) => p.startsWith("/api/start"))).toBe(false);
  });
});

describe("Reset", () => {
  const openReset = async () => {
    render(<Dashboard />);
    const btn = await screen.findByRole("button", { name: /reset…/i });
    await waitFor(() => expect(btn).toBeEnabled());
    fireEvent.click(btn);
    return await screen.findByRole("alertdialog");
  };
  const resetPosts = () => calls.filter((c) => c.method === "POST" && c.url === "/api/reset");

  it("is locked while the bots are running", async () => {
    serve({ "/api/status": running });
    render(<Dashboard />);
    await waitFor(() => expect(screen.getByRole("button", { name: /reset…/i })).toBeDisabled());
  });

  it("ticks the log and the app's bot data by default, but NOT the spend counter", async () => {
    const d = await openReset();
    expect(within(d).getByLabelText(/clear the activity log and reports/i)).toBeChecked();
    expect(within(d).getByLabelText(/remove the bots and everything they made/i)).toBeChecked();
    expect(within(d).getByLabelText(/spend counter back to zero/i)).not.toBeChecked();
    expect(within(d).getByText(/NOT given back/)).toBeInTheDocument();
  });

  it("sends exactly what is ticked, and reports what was done", async () => {
    serve({ "POST /api/reset": () => ({ body: { appData: { ok: true, detail: "Removed 50 bots, 5 communities." }, history: { ok: true, detail: "Cleared the activity log." } } }) });
    const d = await openReset();
    fireEvent.click(within(d).getByRole("button", { name: /^reset$/i }));
    await waitFor(() => expect(resetPosts().length).toBe(1));
    expect(resetPosts()[0]!.body).toEqual({ history: true, appData: true, spend: false });
    await waitFor(() => expect(screen.getByText(/Removed 50 bots, 5 communities\./)).toBeInTheDocument());
  });

  it("includes the spend counter only when it is ticked", async () => {
    serve({ "POST /api/reset": () => ({ body: { spend: { ok: true, detail: "Spend counter set back to $0." } } }) });
    const d = await openReset();
    fireEvent.click(within(d).getByLabelText(/spend counter back to zero/i));
    fireEvent.click(within(d).getByLabelText(/clear the activity log and reports/i));
    fireEvent.click(within(d).getByLabelText(/remove the bots and everything they made/i));
    fireEvent.click(within(d).getByRole("button", { name: /^reset$/i }));
    await waitFor(() => expect(resetPosts().length).toBe(1));
    expect(resetPosts()[0]!.body).toEqual({ history: false, appData: false, spend: true });
  });

  it("cannot be confirmed with nothing ticked", async () => {
    const d = await openReset();
    fireEvent.click(within(d).getByLabelText(/clear the activity log and reports/i));
    fireEvent.click(within(d).getByLabelText(/remove the bots and everything they made/i));
    expect(within(d).getByRole("button", { name: /^reset$/i })).toBeDisabled();
  });

  it("shows the reason when part of it could not be done", async () => {
    serve({ "POST /api/reset": () => ({ body: { appData: { ok: false, error: "Refusing to remove the bots' data: the database host is not localhost." }, history: { ok: true, detail: "Cleared the activity log." } } }) });
    const d = await openReset();
    fireEvent.click(within(d).getByRole("button", { name: /^reset$/i }));
    await waitFor(() => expect(screen.getByText(/Refusing to remove the bots' data/)).toBeInTheDocument());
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
