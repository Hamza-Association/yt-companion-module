import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DashboardState } from "../api.js";
import { freshPress, freshTarget, pressKey } from "./freshTarget.js";

const state = (broadcastId: string | null, lastRefreshedAt: string) =>
  ({
    status: { broadcastId, title: broadcastId, noTarget: broadcastId === null },
    target: { title: broadcastId },
    lastRefreshedAt,
  }) as unknown as DashboardState;

const OLD = "2026-12-07T18:00:00.000Z";
const NEW = "2026-12-07T18:00:30.000Z";

describe("freshTarget: the target after a TARGET_CHANGED refusal", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** Runs it against these reads, the last one repeating; gives the answer, when it came, and the read count. */
  const run = async (reads: (DashboardState | Error | "hang")[], before: DashboardState | null = state("b1", OLD)) => {
    let n = 0;
    const read = vi.fn(() => {
      const next = reads[Math.min(n++, reads.length - 1)]!;
      if (next === "hang") return new Promise<DashboardState>(() => {});
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    });
    let ms: number | null = null;
    const start = Date.now();
    const answer = freshTarget({ refused: "b1", before: Promise.resolve(before), read, everyMs: 500, timeoutMs: 10_000 });
    void answer.then(() => (ms = Date.now() - start));
    await vi.advanceTimersByTimeAsync(10_000);
    return { found: await answer, ms, reads: read.mock.calls.length };
  };

  it("skips the old cache and takes the first state the server's own refresh produced", async () => {
    const r = await run([state("b1", OLD), state("b1", OLD), state("b2", NEW)]);
    expect(r).toEqual({ found: { id: "b2", title: "b2" }, ms: 1_000, reads: 3 });
  });

  it("does not take another broadcast, or none, from a cache older than the refusal", async () => {
    expect((await run([state("b3", OLD), state("b2", NEW)], state("b3", OLD))).found?.id).toBe("b2");
    expect((await run([state(null, OLD), state("b2", NEW)], state(null, OLD))).found?.id).toBe("b2");
  });

  it("waits past a refresh that was already running and still says the refused broadcast", async () => {
    expect((await run([state("b1", NEW), state("b2", "2026-12-07T18:00:31.000Z")])).found?.id).toBe("b2");
  });

  it("says there is none when a fresh state has none", async () => {
    expect((await run([state(null, NEW)])).found).toEqual({ id: null, title: null });
  });

  it("keeps trying through a failed read", async () => {
    expect((await run([new Error("offline"), state("b2", NEW)])).found?.id).toBe("b2");
  });

  it("gives up at the time limit when reads hang or the refresh never lands, and then stops reading", async () => {
    expect(await run(["hang"])).toEqual({ found: null, ms: 10_000, reads: 1 });
    expect((await run([state(null, OLD)])).found).toBeNull();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops reading once the page has gone", async () => {
    let alive = true;
    const read = vi.fn(() => Promise.resolve(state("b1", OLD)));
    const answer = freshTarget({
      refused: "b1",
      before: Promise.resolve(state("b1", OLD)),
      read,
      alive: () => alive,
      everyMs: 500,
      timeoutMs: 10_000,
    });
    await vi.advanceTimersByTimeAsync(600);
    expect(read).toHaveBeenCalledTimes(2);
    alive = false;
    await vi.advanceTimersByTimeAsync(500);
    await answer;
    expect(read).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("at the time limit, takes the last broadcast it read", async () => {
    // The refresh had landed before the first stamp was read, so no stamp ever looks newer.
    expect((await run([state("b2", NEW)], state("b2", NEW))).found?.id).toBe("b2");
  });
});

describe("freshPress: what a preset press does, after a TARGET_CHANGED refusal", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const pressing = (nextPress: unknown, lastRefreshedAt: string) =>
    ({ status: { broadcastId: null, noTarget: true }, nextPress, lastRefreshedAt }) as unknown as DashboardState;
  const CREATE = { action: "create", id: null, title: null, why: null, reason: null };
  const UPDATE = { action: "update", id: "made-1", title: "Isha", why: "waiting", reason: null };

  it("keys a decision by its broadcast for an update, and by its action otherwise", () => {
    expect(pressKey({ action: "update", id: "b1", title: null, reason: null })).toBe("update:b1");
    expect(pressKey({ action: "create", id: null, title: null, reason: null })).toBe("create");
  });

  it("waits past the cache that refused a create, and takes the update the server's refresh names", async () => {
    let n = 0;
    const reads = [pressing(CREATE, OLD), pressing(CREATE, NEW), pressing(UPDATE, "2026-12-07T18:00:31.000Z")];
    const read = vi.fn(() => Promise.resolve(reads[Math.min(n++, reads.length - 1)]!));
    const answer = freshPress({ refused: "create", before: Promise.resolve(pressing(CREATE, OLD)), read, everyMs: 500, timeoutMs: 10_000 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await answer).toEqual({ action: "update", id: "made-1", title: "Isha", reason: null });
  });

  it("reads the decision for the preset it was given (second review of #121)", async () => {
    const reads = [
      { ...pressing(UPDATE, NEW), presetPress: { own: CREATE } } as unknown as DashboardState,
    ];
    const answer = freshPress({
      refused: "update:made-1",
      presetId: "own",
      before: Promise.resolve(pressing(UPDATE, OLD)),
      read: () => Promise.resolve(reads[0]!),
      everyMs: 500,
      timeoutMs: 10_000,
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await answer).toEqual({ action: "create", id: null, title: null, reason: null });
  });
});
