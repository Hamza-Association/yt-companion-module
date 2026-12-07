import { describe, expect, it } from "vitest";
import type { LogEntry } from "../api.js";
import {
  FEED_TEXT,
  LEVEL_LABEL,
  eventTime,
  feedState,
  filterEntries,
  filterOptions,
  needsGuide,
  reconcileEntries,
} from "./logFeed.js";

const entry = (over: Partial<LogEntry> = {}): LogEntry => ({
  ts: "2026-07-12T10:00:00.000Z",
  level: "info",
  category: "system",
  code: null,
  message: "boot",
  ...over,
});

describe("reconcileEntries", () => {
  it("returns the SAME array reference when the poll is unchanged (the idle no-op)", () => {
    const current = [entry({ ts: "t1", message: "a" }), entry({ ts: "t2", message: "b" })];
    // A distinct array with identical rows, as a fresh fetch would produce.
    const fetched = [entry({ ts: "t1", message: "a" }), entry({ ts: "t2", message: "b" })];
    expect(reconcileEntries(current, fetched)).toBe(current);
  });

  it("returns the fetched array when a new entry has been appended", () => {
    const current = [entry({ ts: "t1", message: "a" })];
    const fetched = [entry({ ts: "t1", message: "a" }), entry({ ts: "t2", message: "b" })];
    expect(reconcileEntries(current, fetched)).toBe(fetched);
  });

  it("returns the fetched array when the newest row changed at the same length (ring rotated)", () => {
    const current = [entry({ ts: "t1", message: "a" }), entry({ ts: "t2", message: "b" })];
    const fetched = [entry({ ts: "t2", message: "b" }), entry({ ts: "t3", message: "c" })];
    expect(reconcileEntries(current, fetched)).toBe(fetched);
  });

  it("treats two empty polls as unchanged (same reference)", () => {
    const current: LogEntry[] = [];
    expect(reconcileEntries(current, [])).toBe(current);
  });

  it("distinguishes rows that share a timestamp but differ in content", () => {
    const current = [entry({ ts: "t1", message: "a", level: "info" })];
    const fetched = [entry({ ts: "t1", message: "a", level: "error" })];
    expect(reconcileEntries(current, fetched)).toBe(fetched);
  });
});

describe("filterOptions", () => {
  it("offers All plus only the categories present, in a fixed order", () => {
    const entries = [entry({ category: "system" }), entry({ category: "auth" }), entry({ category: "auth" })];
    expect(filterOptions(entries, "all")).toEqual([
      { value: "all", label: "All" },
      { value: "auth", label: "Auth" },
      { value: "system", label: "System" },
    ]);
  });

  it("keeps the chosen category on offer after its last event has rotated out", () => {
    expect(filterOptions([entry({ category: "system" })], "quota").map((o) => o.value)).toEqual(["all", "quota", "system"]);
  });
});

describe("filterEntries", () => {
  it("keeps the order and only the chosen category", () => {
    const a = entry({ category: "auth", message: "a" });
    const b = entry({ category: "system", message: "b" });
    const c = entry({ category: "auth", message: "c" });
    expect(filterEntries([a, b, c], "all")).toEqual([a, b, c]);
    expect(filterEntries([a, b, c], "auth")).toEqual([a, c]);
  });
});

describe("feedState", () => {
  it("tells the first read, a failure with nothing shown, empty and filtered-empty apart", () => {
    expect(feedState({ read: false, error: false, entries: [], filter: "all" })).toBe("first-read");
    expect(feedState({ read: false, error: true, entries: [], filter: "all" })).toBe("failed");
    expect(feedState({ read: true, error: true, entries: [], filter: "all" })).toBe("failed");
    expect(feedState({ read: true, error: false, entries: [], filter: "all" })).toBe("empty");
    expect(feedState({ read: true, error: false, entries: [entry()], filter: "auth" })).toBe("filtered-empty");
    expect(feedState({ read: true, error: true, entries: [entry()], filter: "all" })).toBe("list");
  });

  it("uses the spec's words for each", () => {
    expect(FEED_TEXT["first-read"]).toBe("Reading the activity feed…");
    expect(FEED_TEXT.failed).toBe("Couldn’t reach the activity feed. It’ll reappear once the connection is back.");
    expect(FEED_TEXT.empty).toBe("Nothing yet. Auth, network, quota and action events will show up here.");
    expect(FEED_TEXT["filtered-empty"]).toBe("No events in this category.");
  });
});

describe("needsGuide", () => {
  it("links auth and network events to the guide, and nothing else", () => {
    expect(needsGuide("auth")).toBe(true);
    expect(needsGuide("network")).toBe(true);
    for (const c of ["quota", "action", "system"] as const) expect(needsGuide(c)).toBe(false);
  });
});

describe("eventTime", () => {
  it("gives the time of day for today's events, and adds the day for older ones", () => {
    const now = new Date(2026, 11, 7, 20, 0).getTime();
    expect(eventTime(new Date(2026, 11, 7, 19, 30, 5).toISOString(), now)).toBe("19:30:05");
    expect(eventTime(new Date(2026, 11, 6, 23, 59, 0).toISOString(), now)).toBe("Sun 6 Dec, 23:59:00");
  });
});

describe("LEVEL_LABEL", () => {
  it("names each level in a word, so the level is never told by colour alone", () => {
    expect(LEVEL_LABEL).toEqual({ info: "Info", warn: "Warning", error: "Error" });
  });
});
