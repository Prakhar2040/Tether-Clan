import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getFeed } from "../src/lib";

/* A dry run keeps its log in state/dry/, a live run in state/. The feed must follow the mode
   in status.json; it showed nothing for dry runs before. */

function scratch(mode: "dry" | "live") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-feed-"));
  fs.mkdirSync(path.join(dir, "state", "dry"), { recursive: true });
  fs.writeFileSync(path.join(dir, "state", "status.json"), JSON.stringify({ state: "running", mode }));
  fs.writeFileSync(path.join(dir, "state", "log.jsonl"), JSON.stringify({ at: "t1", bot: "live-bot", action: "browse" }) + "\n");
  fs.writeFileSync(path.join(dir, "state", "dry", "log.jsonl"), JSON.stringify({ at: "t2", bot: "dry-bot", action: "browse" }) + "\n");
  return dir;
}

describe("the feed follows the runner's mode", () => {
  it("reads the dry log during a dry run", () => {
    expect(getFeed(scratch("dry"), "all").map((e) => e.bot)).toEqual(["dry-bot"]);
  });
  it("reads the live log during a live run", () => {
    expect(getFeed(scratch("live"), "all").map((e) => e.bot)).toEqual(["live-bot"]);
  });
  it("reads the live log when there is no status yet", () => {
    const dir = scratch("live");
    fs.rmSync(path.join(dir, "state", "status.json"));
    expect(getFeed(dir, "all").map((e) => e.bot)).toEqual(["live-bot"]);
  });
});
