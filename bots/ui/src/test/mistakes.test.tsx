import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Dashboard } from "@/components/Dashboard";
import status from "./fixtures/status.json";
import mstatus from "./fixtures/status-mistakes.json";
import mfeed from "./fixtures/feed-mistakes.json";
import reports from "./fixtures/reports.json";
import budget from "./fixtures/budget.json";

let urls: string[] = [];
function serve(st: unknown) {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const u = new URL(url);
    urls.push(u.pathname + u.search);
    let body: unknown = {};
    if (u.pathname === "/api/status") body = st;
    else if (u.pathname === "/api/feed") {
      const f = u.searchParams.get("filter");
      const all = mfeed.entries;
      body = { entries: f === "mistakes" ? all : f === "errors" ? all.filter((x) => x.ok === false) : [] };
    } else if (u.pathname === "/api/reports") body = reports;
    else if (u.pathname === "/api/budget") body = budget;
    return new Response(JSON.stringify(body), { status: 200 });
  }));
}
beforeEach(() => { urls = []; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Human mistakes", () => {
  it("renders the section, numbers, per-type labels and the explanation", async () => {
    serve(mstatus);
    render(<Dashboard />);
    const h = await screen.findByText("Human mistakes");
    const sec = h.closest("section")!;
    expect(within(sec).getByText("Handled correctly")).toBeInTheDocument();
    expect(within(sec).getByText("Booked a sold-out event")).toBeInTheDocument();
    expect(within(sec).getByText("Changed their vote")).toBeInTheDocument();
    expect(within(sec).getByText(/Mistakes the bots made on purpose/)).toBeInTheDocument();
  });

  it("shows unexpected in the danger tone", async () => {
    serve(mstatus);
    render(<Dashboard />);
    const sec = (await screen.findByText("Human mistakes")).closest("section")!;
    const label = within(sec).getByText("Unexpected", { selector: "div,span,p" });
    expect(label.parentElement!.innerHTML).toContain("text-destructive");
  });

  it("copes when mistakes are absent", async () => {
    serve(status);
    render(<Dashboard />);
    await screen.findByText("Human mistakes");
    expect(screen.getByText("No mistakes yet")).toBeInTheDocument();
  });

  it("Mistakes tab requests filter=mistakes and shows handled chip and expected/got", async () => {
    serve(mstatus);
    render(<Dashboard />);
    fireEvent.mouseDown(await screen.findByRole("tab", { name: /mistakes/i }));
    fireEvent.click(screen.getByRole("tab", { name: /mistakes/i }));
    await waitFor(() => expect(urls.some((u) => u.includes("filter=mistakes"))).toBe(true));
    expect(await screen.findByText("handled")).toBeInTheDocument();
    expect(screen.getByText("expected 409 · got 409")).toBeInTheDocument();
  });

  it("an unexpected row appears under Errors", async () => {
    serve(mstatus);
    render(<Dashboard />);
    fireEvent.mouseDown(await screen.findByRole("tab", { name: /errors/i }));
    fireEvent.click(screen.getByRole("tab", { name: /errors/i }));
    expect(await screen.findByText("Server errored on a second vote")).toBeInTheDocument();
    expect(screen.queryByText("handled")).toBeNull();
  });
});
