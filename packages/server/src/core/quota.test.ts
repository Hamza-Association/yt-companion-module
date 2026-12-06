import { afterEach, describe, expect, it, vi } from "vitest";
import { QuotaTracker, QUOTA_COST, instrumentQuota, pacificDate } from "./quota.js";
import type { youtube_v3 } from "googleapis";
import { Logger } from "./logger.js";
import type { JsonStore } from "../storage/jsonStore.js";
import type { Store } from "../storage/schema.js";

function fakeStore(quota: Store["quota"]): JsonStore {
  const state = { quota } as Store;
  return {
    get: () => state,
    update: async (mut: (s: Store) => Store | void) => {
      mut(state);
      return state;
    },
  } as unknown as JsonStore;
}

afterEach(() => vi.useRealTimers());

describe("QuotaTracker", () => {
  it("accumulates cost-weighted usage", () => {
    const t = new QuotaTracker(fakeStore({ date: pacificDate(), used: 0 }), 10000);
    t.init();
    t.record(1);
    t.record(50);
    const snap = t.snapshot();
    expect(snap.used).toBe(51);
    expect(snap.remaining).toBe(9949);
    expect(snap.limit).toBe(10000);
  });

  it("seeds today's persisted count on init", () => {
    const t = new QuotaTracker(fakeStore({ date: pacificDate(), used: 500 }), 10000);
    t.init();
    expect(t.snapshot().used).toBe(500);
  });

  it("discards a stale (prior-day) persisted count on init", () => {
    const t = new QuotaTracker(fakeStore({ date: "2000-01-01", used: 9999 }), 10000);
    t.init();
    expect(t.snapshot().used).toBe(0);
  });

  it("clamps remaining at zero when over budget", () => {
    const t = new QuotaTracker(fakeStore({ date: pacificDate(), used: 0 }), 10);
    t.init();
    t.record(50);
    expect(t.snapshot().remaining).toBe(0);
  });

  it("logs a single quota warning when usage first crosses 90%", () => {
    const logger = new Logger();
    const t = new QuotaTracker(fakeStore({ date: pacificDate(), used: 0 }), 100, undefined, logger);
    t.init();
    t.record(89); // 89% — below the line, no warning
    expect(logger.list()).toHaveLength(0);
    t.record(2); // 91% — crosses the line
    t.record(2); // 93% — already warned, stays quiet
    const quotaWarnings = logger.list().filter((e) => e.category === "quota");
    expect(quotaWarnings).toHaveLength(1);
    expect(quotaWarnings[0].level).toBe("warn");
  });

  it("warns again on the next Pacific day — the rollover resets the warning latch (PRD-10 §4)", () => {
    const logger = new Logger();
    // Injectable clock: noon PT on day 1, advanced past Pacific-midnight to day 2.
    let now = new Date("2026-07-12T12:00:00-07:00");
    const t = new QuotaTracker(
      fakeStore({ date: pacificDate(now), used: 0 }),
      100,
      undefined,
      logger,
      () => now,
    );
    t.init();

    t.record(91); // day 1 crosses 90% → first warning
    const quotaWarnings = () => logger.list().filter((e) => e.category === "quota");
    expect(quotaWarnings()).toHaveLength(1);

    // Cross Pacific-midnight into the next day. The next record rolls the counter (used → 0) and,
    // crucially, clears the latch so the 90% heads-up can fire again.
    now = new Date("2026-07-13T12:00:00-07:00");
    t.record(91); // day 2 crosses 90% afresh → second warning
    expect(quotaWarnings()).toHaveLength(2);
  });
});

describe("instrumentQuota", () => {
  /** The slice of the client this app calls, each returning nothing of interest. */
  function stubClient() {
    const nothing = async () => ({ data: {} });
    return {
      liveBroadcasts: {
        list: nothing,
        update: nothing,
        bind: nothing,
        insert: nothing,
        delete: nothing,
      },
      videos: { list: nothing, update: nothing },
      liveStreams: { list: nothing },
    } as unknown as youtube_v3.Youtube;
  }

  /**
   * Every figure below is YouTube's own quota table (developers.google.com/youtube/v3/
   * determine_quota_cost, read 2026-12-06), not a number derived from this code: every
   * liveBroadcasts.* and liveStreams.* method costs 1, videos.list 1, videos.update 50.
   */
  it("charges each method what YouTube's quota table says it costs", async () => {
    const cases: Array<[string, (yt: youtube_v3.Youtube) => Promise<unknown>, number]> = [
      ["liveBroadcasts.list", (yt) => yt.liveBroadcasts.list({}), 1],
      ["liveBroadcasts.insert", (yt) => yt.liveBroadcasts.insert({}), 1],
      ["liveBroadcasts.update", (yt) => yt.liveBroadcasts.update({}), 1],
      ["liveBroadcasts.bind", (yt) => yt.liveBroadcasts.bind({}), 1],
      ["liveBroadcasts.delete", (yt) => yt.liveBroadcasts.delete({ id: "a" }), 1],
      ["liveStreams.list", (yt) => yt.liveStreams.list({}), 1],
      ["videos.list", (yt) => yt.videos.list({}), 1],
      ["videos.update", (yt) => yt.videos.update({}), 50],
    ];
    for (const [method, call, cost] of cases) {
      const t = new QuotaTracker(fakeStore({ date: pacificDate(), used: 0 }), 10000);
      t.init();
      await call(instrumentQuota(stubClient(), t));
      expect({ method, used: t.snapshot().used }).toEqual({ method, used: cost });
    }
  });

  it("charges a preset apply 1 unit for the broadcast write, not the 50 a video write costs", async () => {
    const t = new QuotaTracker(fakeStore({ date: pacificDate(), used: 0 }), 10000);
    t.init();
    const yt = instrumentQuota(stubClient(), t);

    // The guarded read-modify-write a preset apply does: one GET, one PUT.
    await yt.liveBroadcasts.list({});
    await yt.liveBroadcasts.update({});

    expect(t.snapshot().used).toBe(2);
  });

  it("charges a cleanup sweep 1 unit per ghost removed, plus the read that found them", async () => {
    const t = new QuotaTracker(fakeStore({ date: pacificDate(), used: 0 }), 10000);
    t.init();
    const yt = instrumentQuota(stubClient(), t);

    await yt.liveBroadcasts.list({});
    await yt.liveBroadcasts.delete({ id: "a" });
    await yt.liveBroadcasts.delete({ id: "b" });
    await yt.liveBroadcasts.delete({ id: "c" });
    expect(t.snapshot().used).toBe(4);
  });

  it("publishes the per-method table it charges from, so a route can state what it spent", () => {
    expect(QUOTA_COST["liveBroadcasts.update"]).toBe(1);
    expect(QUOTA_COST["videos.update"]).toBe(50);
  });
});

/**
 * The counter is written through on a 250ms debounce, long after the call that moved it has
 * returned — so nobody is left holding the promise. A rejected write there is an *unhandled*
 * rejection, which Node turns into a process exit: the server dies mid-show because a usage
 * counter could not be saved. Seen for real as a CI failure, where the store's directory was
 * removed while a flush was still pending (`ENOENT ... store.json.tmp`).
 *
 * The counter is disposable — it re-seeds from the store on the next boot and over-counts at
 * worst. Losing it must cost a log line, never the process.
 */
describe("QuotaTracker persistence failures", () => {
  /** A store whose write always fails, the way a full disk or a vanished directory does. */
  function failingStore(): JsonStore {
    const state = { quota: { date: pacificDate(), used: 0 } } as Store;
    return {
      get: () => state,
      update: async () => {
        throw Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" });
      },
    } as unknown as JsonStore;
  }

  it("survives a failed write-through instead of taking the process down with it", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (err: unknown) => unhandled.push(err);
    process.on("unhandledRejection", onUnhandled);
    try {
      const logger = new Logger();
      const t = new QuotaTracker(failingStore(), 10000, undefined, logger);
      t.init();
      t.record(50);

      // Past the debounce, then far enough into the microtask queue for the rejection to land.
      await new Promise((r) => setTimeout(r, 300));
      await new Promise((r) => setImmediate(r));

      expect(unhandled).toEqual([]);
      const [entry] = logger.list();
      expect(entry?.code).toBe("QUOTA_PERSIST_FAILED");
      expect(entry?.level).toBe("warn");
      expect(entry?.message).toContain("ENOENT");
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
