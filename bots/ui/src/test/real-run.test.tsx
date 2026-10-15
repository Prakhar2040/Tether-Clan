import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Dashboard } from "@/components/Dashboard";
import status from "./fixtures/status-real-run.json";
import feed from "./fixtures/feed-real-run-mistakes.json";
import reports from "./fixtures/reports.json";
import report from "./fixtures/report.json";
import budget from "./fixtures/budget.json";

/* The page rendered with output captured from a REAL dry run: the real runner, the real app server
   and database, and the control server, six simulated weeks, 82 human mistakes. Written because
   the page's other tests use hand-made fixtures, and hand-made fixtures only prove the page copes
   with what we imagined the runner writes. */

const s = status as unknown as { status: { mistakes: { total: number; handledCorrectly: number; unexpected: number; byType: Record<string, { total: number }> } } };

function serve(over: Record<string, unknown> = {}) {
  const base: Record<string, unknown> = { "/api/status": status, "/api/feed": feed, "/api/reports": reports, "/api/reports/:file": report, "/api/budget": budget };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const u = new URL(url);
      const key = decodeURIComponent(u.pathname).startsWith("/api/reports/") ? "/api/reports/:file" : u.pathname;
      const body = over[key] ?? base[key];
      return body === undefined ? new Response("{}", { status: 404 }) : new Response(JSON.stringify(body), { status: 200 });
    }),
  );
}
beforeEach(() => serve());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the page, fed what a real run actually wrote", () => {
  it("shows the real mistake totals", async () => {
    render(<Dashboard />);
    const section = (await screen.findByText(/^Human mistakes$/i)).closest("section")!;
    const m = s.status.mistakes;
    await waitFor(() => expect(within(section).getAllByText(String(m.total)).length).toBeGreaterThan(0));
    expect(m.total).toBeGreaterThan(0);
    expect(m.unexpected).toBe(0);
    expect(m.handledCorrectly).toBe(m.total);
  });

  it("gives every type that really occurred a readable label, never the raw key", async () => {
    render(<Dashboard />);
    const section = (await screen.findByText(/^Human mistakes$/i)).closest("section")!;
    const types = Object.keys(s.status.mistakes.byType);
    expect(types.length).toBeGreaterThanOrEqual(8);
    for (const t of types) expect(within(section).queryByText(new RegExp(`^${t}$`)), `raw key shown for ${t}`).not.toBeInTheDocument();
    expect(within(section).getByText(/Opened an event that does not exist/i)).toBeInTheDocument();
  });

  it("shows no unexpected failures in the Errors count", async () => {
    render(<Dashboard />);
    await screen.findByText(/^Human mistakes$/i);
    expect(screen.getByText(/0 in 24h/)).toBeInTheDocument();
  });

  it("lists the real handled-mistake rows under the Mistakes tab, each marked handled", async () => {
    render(<Dashboard />);
    fireEvent.mouseDown(await screen.findByRole("tab", { name: /mistakes/i }));
    fireEvent.click(screen.getByRole("tab", { name: /mistakes/i }));
    await waitFor(() => expect(screen.getAllByText(/^handled$/i).length).toBeGreaterThan(0));
    expect(screen.getAllByText(/as expected/i).length).toBeGreaterThan(0);
  });
});
