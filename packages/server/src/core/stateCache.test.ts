import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import type { youtube_v3 } from "googleapis";
import { JsonStore } from "../storage/jsonStore.js";
import { StateCache, latchArmed, replayablePayload } from "./stateCache.js";
import { cacheSchema, type PendingMetadata } from "../storage/schema.js";
import { StateEvents, announceStoreWrites } from "./events.js";
import { Logger } from "./logger.js";
import { AppError } from "./errors.js";
import {
  FAST_POLL_INTERVAL_MS,
  FAST_POLL_WINDOW_MS,
  FAST_PROBE_COST_UNITS,
} from "./pollCadence.js";
import { instrumentQuota, QUOTA_COST, QuotaTracker } from "./quota.js";

/** A YouTube client whose broadcast list rejects with `err`, to drive the failure path. */
function failingClient(err: unknown): youtube_v3.Youtube {
  return {
    liveBroadcasts: { list: () => Promise.reject(err) },
  } as unknown as youtube_v3.Youtube;
}

describe("StateCache activity logging (issue 018 / PRD-06 §3)", () => {
  let store: JsonStore;
  let dir: string;
  let logger: Logger;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "cache-log-"));
    store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
    logger = new Logger();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("logs a network-classified failure so it appears in the panel", async () => {
    const cache = new StateCache(
      failingClient({ code: "ECONNREFUSED", message: "connect ECONNREFUSED" }),
      store,
      { refreshIntervalMs: 60_000, healthFailureThreshold: 3 },
      undefined,
      logger,
    );
    await cache.refresh();

    const [entry] = logger.list();
    expect(entry.category).toBe("network");
    expect(entry.level).toBe("error");
    expect(entry.code).toBe("NETWORK_ERROR");
  });

  it("logs a recovery once the connection comes back healthy", async () => {
    // A client that fails first, then returns an idle (no-target) channel — a healthy state.
    let down = true;
    const flakyClient = {
      liveBroadcasts: {
        list: () =>
          down
            ? Promise.reject({ code: "ECONNREFUSED", message: "down" })
            : Promise.resolve({ data: { items: [] } }),
      },
    } as unknown as youtube_v3.Youtube;

    const cache = new StateCache(
      flakyClient,
      store,
      { refreshIntervalMs: 60_000, healthFailureThreshold: 3 },
      undefined,
      logger,
    );
    await cache.refresh(); // fails -> degraded, logs a network error
    logger.clear();
    down = false;
    await cache.refresh(); // recovers -> ok

    const [entry] = logger.list();
    expect(entry.category).toBe("system");
    expect(entry.level).toBe("info");
    expect(entry.message).toMatch(/recover/i);
  });

  it("does not log a recovery when refresh was already healthy", async () => {
    const cache = new StateCache(
      { liveBroadcasts: { list: () => Promise.resolve({ data: { items: [] } }) } } as unknown as youtube_v3.Youtube,
      store,
      { refreshIntervalMs: 60_000, healthFailureThreshold: 3 },
      undefined,
      logger,
    );
    await cache.refresh();
    expect(logger.list()).toHaveLength(0);
  });
});

/**
 * A client that reports a fixed set of broadcasts, so a refresh can be pointed at an idle
 * channel, a live one, or a channel whose live broadcast is not the one we last edited.
 */
/**
 * The broadcasts these tests latch onto ("the one we edited") without listing them: still on
 * YouTube, but in neither status list (it completed, say). A by-id read finds them, as YouTube
 * would, so a refresh does not take them for deleted and drop the latch (review item 6).
 */
const ON_YOUTUBE_UNLISTED: youtube_v3.Schema$LiveBroadcast[] = ["ghost", "ghost-we-edited"].map((id) => ({
  id,
  status: { lifeCycleStatus: "complete" },
}));

function clientWith(broadcasts: Record<string, youtube_v3.Schema$LiveBroadcast[]>) {
  return {
    liveBroadcasts: {
      list: async (params: youtube_v3.Params$Resource$Livebroadcasts$List) => {
        if (params.id) {
          const all = [...Object.values(broadcasts).flat(), ...ON_YOUTUBE_UNLISTED];
          return { data: { items: all.filter((b) => params.id!.includes(b.id!)) } };
        }
        if (params.broadcastStatus === "active") return { data: { items: broadcasts.active ?? [] } };
        if (params.broadcastStatus === "upcoming")
          return { data: { items: broadcasts.upcoming ?? [] } };
        return { data: { items: [] } };
      },
    },
  } as unknown as youtube_v3.Youtube;
}

const live = (id: string, title: string) => ({
  id,
  snippet: { title },
  status: { lifeCycleStatus: "live", privacyStatus: "public" },
});
/** The operator's stream key: the one a latched broadcast and an auto-started one share. */
const KEY = "stream-main";
/** `broadcast` bound to stream `key` — or to none, for null. */
const onKey = <T extends object>(broadcast: T, key: string | null = KEY) => ({
  ...broadcast,
  contentDetails: key === null ? {} : { boundStreamId: key },
});
/** A scheduled show later tonight — not the broadcast YouTube mints as an auto-start begins. */
const upcoming = (id: string, title: string) => ({
  id,
  snippet: {
    title,
    scheduledStartTime: new Date(Date.now() + 2 * 3600_000).toISOString(),
    publishedAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
  },
  status: { lifeCycleStatus: "ready", privacyStatus: "public" },
});

/** The broadcast YouTube creates moments before an auto-start session goes to air (PRD-12 §2). */
const mintedNow = (id: string, title: string) => ({
  id,
  snippet: {
    title,
    scheduledStartTime: new Date().toISOString(),
    publishedAt: new Date().toISOString(),
  },
  status: { lifeCycleStatus: "ready", privacyStatus: "public" },
});

/**
 * The go-live fix (PRD-12 §2). With an auto-start encoder, YouTube mints the broadcast that
 * airs about a minute before air — so a title set beforehand lands on a broadcast that never
 * goes live. The cache spots the mismatch and replays the intent onto the real one.
 */
/**
 * Whether a latched title is still waiting to land (review item 14): the replay's own lifetime,
 * not the 30-minute fast-probe window, because the latch replays onto the broadcast that airs for
 * as long as it is fresh.
 */
describe("latchArmed", () => {
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
  const input = (over: { capturedAt?: string | null; isLive?: boolean; apiEnabled?: boolean } = {}) => ({
    cache: cacheSchema.parse({
      status: { title: null, privacyStatus: null, isLive: over.isLive ?? false },
      pendingMetadata:
        over.capturedAt === null
          ? null
          : { payload: { title: "Tonight" }, targetId: "ghost", capturedAt: over.capturedAt ?? hoursAgo(0) },
    }),
    apiEnabled: over.apiEnabled ?? true,
    now: Date.now(),
  });

  it("is armed for as long as the latch would replay, past the fast-probe window", () => {
    expect(latchArmed(input({ capturedAt: hoursAgo(0) }))).toBe(true);
    expect(latchArmed(input({ capturedAt: hoursAgo(FAST_POLL_WINDOW_MS / 3600_000 + 0.1) }))).toBe(true);
    expect(latchArmed(input({ capturedAt: hoursAgo(5.9) }))).toBe(true);
  });

  it("is not armed once the latch is too old to replay", () => {
    expect(latchArmed(input({ capturedAt: hoursAgo(6.1) }))).toBe(false);
  });

  it("is armed at exactly six hours, and not a millisecond past (second review of #85)", () => {
    // The edge the replay uses too (latchFresh), so `armed` cannot say "waiting to land" for a
    // latch the replay would already refuse, or the other way round.
    const now = Date.parse("2026-12-07T18:00:00.000Z");
    const at = (capturedAt: number) => ({
      ...input({ capturedAt: new Date(capturedAt).toISOString() }),
      now,
    });
    const SIX_HOURS = 6 * 3600_000;
    expect(latchArmed(at(now - SIX_HOURS))).toBe(true);
    expect(latchArmed(at(now - SIX_HOURS - 1))).toBe(false);
  });

  it("is not armed with no latch, with the switch off, or with something on air", () => {
    expect(latchArmed(input({ capturedAt: null }))).toBe(false);
    expect(latchArmed(input({ apiEnabled: false }))).toBe(false);
    expect(latchArmed(input({ isLive: true }))).toBe(false);
  });

  it("is not armed by a latch whose time cannot be read", () => {
    expect(latchArmed(input({ capturedAt: "not a time" }))).toBe(false);
  });
});

describe("StateCache pending-metadata replay", () => {
  let store: JsonStore;
  let dir: string;
  let logger: Logger;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "cache-replay-"));
    store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
    logger = new Logger();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  /**
   * Latches an intent for `targetId`, as written while it was bound to `KEY` unless
   * `boundStreamId` says otherwise. `legacy` is a latch saved before latches named their key.
   */
  const arm = (
    targetId: string,
    opts: {
      capturedAt?: string;
      payload?: PendingMetadata["payload"];
      boundStreamId?: string | null;
      legacy?: boolean;
    } = {},
  ) =>
    store.update((s) => {
      s.cache.pendingMetadata = {
        payload: opts.payload ?? { title: "Tonight" },
        targetId,
        capturedAt: opts.capturedAt ?? new Date().toISOString(),
        ...(opts.legacy ? {} : { boundStreamId: opts.boundStreamId === undefined ? KEY : opts.boundStreamId }),
      };
    });

  function cacheFor(broadcasts: Record<string, youtube_v3.Schema$LiveBroadcast[]>) {
    return new StateCache(
      clientWith(broadcasts),
      store,
      { refreshIntervalMs: 60_000, healthFailureThreshold: 3 },
      undefined,
      logger,
    );
  }

  it("replays onto the broadcast that actually went live", async () => {
    const cache = cacheFor({ active: [onKey(live("new-one", "Studio's title"))] });
    const replayed: unknown[] = [];
    cache.setReplayHandler(async (p) => void replayed.push(p));
    await arm("ghost-we-edited");

    await cache.refresh();

    expect(replayed).toHaveLength(1);
    expect(store.get().cache.pendingMetadata).toBeNull();
    expect(logger.list()[0].message).toMatch(/re-applied your metadata/i);
  });

  it("does not replay when the live broadcast is the one we already edited", async () => {
    const cache = cacheFor({ active: [live("same-one", "Tonight")] });
    const replayed: unknown[] = [];
    cache.setReplayHandler(async (p) => void replayed.push(p));
    await arm("same-one");

    await cache.refresh();
    expect(replayed).toHaveLength(0);
  });

  it("disarms once the broadcast we edited airs, so the next show can't inherit its title", async () => {
    // Caught in a live test on 2026-08-05: the intent was satisfied but the latch stayed primed,
    // leaving this show's title queued for whatever went live next inside the TTL.
    const cache = cacheFor({ active: [live("same-one", "Tonight")] });
    cache.setReplayHandler(async () => {});
    await arm("same-one");

    await cache.refresh();
    expect(store.get().cache.pendingMetadata).toBeNull();
  });

  it("does not replay while still idle — nothing has gone live yet", async () => {
    const cache = cacheFor({ upcoming: [upcoming("up-1", "waiting")] });
    const replayed: unknown[] = [];
    cache.setReplayHandler(async (p) => void replayed.push(p));
    await arm("ghost");

    await cache.refresh();
    expect(replayed).toHaveLength(0);
    expect(store.get().cache.pendingMetadata).not.toBeNull();
  });

  it("drops a stale latch instead of putting yesterday's title on tonight's show", async () => {
    const cache = cacheFor({ active: [onKey(live("new-one", "Studio's title"))] });
    const replayed: unknown[] = [];
    cache.setReplayHandler(async (p) => void replayed.push(p));
    await arm("ghost", { capturedAt: new Date(Date.now() - 7 * 3600_000).toISOString() });

    await cache.refresh();
    expect(replayed).toHaveLength(0);
    expect(store.get().cache.pendingMetadata).toBeNull();
  });

  it("clears the latch and logs when the replay itself fails, so it cannot re-fire all show", async () => {
    const cache = cacheFor({ active: [onKey(live("new-one", "Studio's title"))] });
    cache.setReplayHandler(() => Promise.reject(new Error("YouTube said no")));
    await arm("ghost");

    await cache.refresh();
    expect(store.get().cache.pendingMetadata).toBeNull();
    expect(logger.list()[0].message).toMatch(/could not re-apply/i);
  });

  it("keeps the latch when the runner was busy — no YouTube call was made", async () => {
    const cache = cacheFor({ active: [onKey(live("new-one", "Studio's title"))] });
    cache.setReplayHandler(() => Promise.reject(new AppError("BUSY_TRY_AGAIN")));
    await arm("ghost");

    await cache.refresh();
    expect(store.get().cache.pendingMetadata?.targetId).toBe("ghost");
  });

  it("flags target drift when the edited broadcast changes while still idle", async () => {
    // Drift is a change observed *while running*, so the cache has to see "first" for itself
    // before a switch to "second" means anything.
    const broadcasts: Record<string, youtube_v3.Schema$LiveBroadcast[]> = {
      upcoming: [upcoming("first", "tonight")],
    };
    const cache = cacheFor(broadcasts);
    await cache.refresh();
    broadcasts.upcoming = [upcoming("second", "another")];

    await cache.refresh();
    expect(store.get().cache.targetConflict?.code).toBe("TARGET_DRIFT");
    // The app's own delete is the cleanup while YouTube lets this channel use it.
    expect(store.get().cache.targetConflict?.message).toContain("delete the broadcast it made on the Broadcasts page");
  });

  it("names Studio's Content page as the drift cleanup in riding mode, where this app's delete may be refused", async () => {
    // YouTube's errors page lists two of the three riding reasons on liveBroadcasts.delete too.
    await store.update((s) => {
      s.liveEligibility = { mode: "riding", reason: "liveStreamingNotEnabled", message: null, checkedAt: "2026-12-06T19:00:00Z" };
    });
    const broadcasts: Record<string, youtube_v3.Schema$LiveBroadcast[]> = {
      upcoming: [upcoming("first", "tonight")],
    };
    const cache = cacheFor(broadcasts);
    await cache.refresh();
    broadcasts.upcoming = [upcoming("second", "another")];

    await cache.refresh();
    const conflict = store.get().cache.targetConflict;
    expect(conflict?.code).toBe("TARGET_DRIFT");
    expect(conflict?.message).toContain("delete it in YouTube Studio under Content");
    expect(conflict?.message).not.toContain("Broadcasts page");
  });

  it("does not call a target id left over from a previous run 'drift'", async () => {
    // lastTargetId is persisted, so after a restart it names last session's target. Comparing
    // against it raised a drift banner for a whole refresh interval — usually during setup.
    const cache = cacheFor({ upcoming: [upcoming("tonight", "tonight")] });
    await store.update((s) => {
      s.cache.lastTargetId = "yesterdays-show";
      s.cache.status = {
        broadcastId: "yesterdays-show",
        title: "x",
        privacyStatus: "public",
        isLive: false,
        noTarget: false,
      };
    });

    await cache.refresh();
    expect(store.get().cache.targetConflict).toBeNull();
    expect(store.get().cache.lastTargetId).toBe("tonight");
  });

  it("does not call the auto-start mint 'drift' — that is the show starting (PRD-12 §2)", async () => {
    const broadcasts: Record<string, youtube_v3.Schema$LiveBroadcast[]> = {
      upcoming: [upcoming("the-one-we-edited", "tonight")],
    };
    const cache = cacheFor(broadcasts);
    await cache.refresh();
    broadcasts.upcoming = [mintedNow("minted", "tonight")];

    await cache.refresh();
    expect(store.get().cache.targetConflict).toBeNull();
  });

  it("forgets the conflict and the target id once the channel has no target at all", async () => {
    const cache = cacheFor({});
    await store.update((s) => {
      s.cache.lastTargetId = "gone";
      s.cache.targetConflict = { code: "TARGET_DRIFT", message: "drifted", ids: ["a", "b"] };
    });

    await cache.refresh();
    expect(store.get().cache.targetConflict).toBeNull();
    expect(store.get().cache.lastTargetId).toBeNull();
    expect(store.get().cache.status.noTarget).toBe(true);
  });

  it("replays once when the timer and a manual refresh overlap", async () => {
    const cache = cacheFor({ active: [onKey(live("new-one", "Studio's title"))] });
    const replayed: unknown[] = [];
    cache.setReplayHandler(async (p) => void replayed.push(p));
    await arm("ghost-we-edited");

    await Promise.all([cache.refresh(), cache.refresh()]);
    expect(replayed).toHaveLength(1);
  });

  it("does not call a show ending 'drift' — a new target after live is expected", async () => {
    const broadcasts: Record<string, youtube_v3.Schema$LiveBroadcast[]> = {
      active: [live("the-show-that-just-ended", "on air")],
    };
    const cache = cacheFor(broadcasts);
    await cache.refresh();
    broadcasts.active = [];
    broadcasts.upcoming = [upcoming("next", "next show")];

    await cache.refresh();
    expect(store.get().cache.targetConflict).toBeNull();
  });

  it("does not overwrite a newer latch when re-arming after a busy replay", async () => {
    // The replay was rejected before touching YouTube, so the latch is re-armed — but an action
    // that ran meanwhile has latched the operator's current intent, and that one wins.
    const cache = cacheFor({ active: [onKey(live("new-one", "Studio's title"))] });
    cache.setReplayHandler(async () => {
      await store.update((s) => {
        s.cache.pendingMetadata = { payload: { title: "Newer" }, targetId: "ghost-2", capturedAt: new Date().toISOString() };
      });
      throw new AppError("BUSY_TRY_AGAIN");
    });
    await arm("ghost");

    await cache.refresh();
    expect(store.get().cache.pendingMetadata?.payload.title).toBe("Newer");
  });

  /**
   * Found by the #85 recheck: a public preset confirmed for tonight's show while idle, then a
   * private test broadcast on another key went live and became the target — and the next refresh
   * replayed the latch onto it, making it public under the show's title.
   */
  describe("stays on the broadcast it is for", () => {
    const replayedInto = (cache: StateCache) => {
      const replayed: PendingMetadata[] = [];
      cache.setReplayHandler(async (p) => void replayed.push(p));
      return replayed;
    };

    it.each([
      ["the live broadcast is on another key", {}, "stream-test"],
      ["the live broadcast has no key", {}, null],
      ["the latch was saved before latches named their key", { legacy: true }, KEY],
      ["the latched broadcast had no key", { boundStreamId: null }, KEY],
    ] as const)("drops the latch and says so when %s", async (_why, latch, liveKey) => {
      const cache = cacheFor({ active: [onKey(live("new-one", "Live stream"), liveKey)] });
      const replayed = replayedInto(cache);
      await arm("show", latch);

      await cache.refresh();

      expect(replayed).toHaveLength(0);
      expect(store.get().cache.pendingMetadata).toBeNull();
      expect(logger.list().map((e) => [e.level, e.message])).toEqual([
        ["warn", expect.stringContaining("your change will not be re-applied")],
      ]);
    });

    it.each([
      ["its own broadcast airs", "new-one", 0],
      ["it is past its limit", "show", 7 * 3600_000],
    ])("drops the latch without a word when %s", async (_why, targetId, age) => {
      const cache = cacheFor({ active: [onKey(live("new-one", "Live stream"), "stream-test")] });
      replayedInto(cache);
      await arm(targetId, { capturedAt: new Date(Date.now() - age).toISOString() });

      await cache.refresh();

      expect(store.get().cache.pendingMetadata).toBeNull();
      expect(logger.list()).toEqual([]);
    });

    it("re-applies the title on the same key but never makes the broadcast public, and says so", async () => {
      const cache = cacheFor({ active: [onKey(live("new-one", "Live stream"))] });
      const replayed = replayedInto(cache);
      await arm("ghost", { payload: { title: "Tonight", privacyStatus: "public" } });

      await cache.refresh();

      expect(replayed).toHaveLength(1);
      expect(replayed[0].payload).toEqual({ title: "Tonight" });
      expect(logger.list()[0]).toMatchObject({
        level: "warn",
        category: "action",
        message:
          "YouTube started a new broadcast — re-applied your metadata (“⁨Tonight⁩”); privacy was left as YouTube set it — make it public from the dashboard if you meant to.",
      });
    });

    it.each(["unlisted", "private"] as const)("still re-applies %s privacy", async (privacy) => {
      const cache = cacheFor({ active: [onKey(live("new-one", "Live stream"))] });
      const replayed = replayedInto(cache);
      await arm("ghost", { payload: { title: "Tonight", privacyStatus: privacy } });

      await cache.refresh();

      expect(replayed[0].payload).toEqual({ title: "Tonight", privacyStatus: privacy });
      expect(logger.list()[0]).toMatchObject({ level: "info" });
      expect(logger.list()[0].message).not.toMatch(/privacy/);
    });

    it("writes nothing when public was all there was to re-apply, and says so", async () => {
      const cache = cacheFor({ active: [onKey(live("new-one", "Live stream"))] });
      const replayed = replayedInto(cache);
      await arm("ghost", { payload: { privacyStatus: "public" } });

      await cache.refresh();

      expect(replayed).toHaveLength(0);
      expect(store.get().cache.pendingMetadata).toBeNull();
      expect(logger.list()[0].message).toBe(
        "YouTube started a new broadcast — privacy was left as YouTube set it — make it public from the dashboard if you meant to.",
      );
    });
  });
});

describe("replayablePayload", () => {
  it("drops public, and says it did", () => {
    expect(replayablePayload({ title: "Tonight", privacyStatus: "public" })).toEqual({
      payload: { title: "Tonight" },
      publicDropped: true,
    });
  });

  it("keeps private and unlisted, and everything else", () => {
    for (const privacyStatus of ["private", "unlisted"] as const) {
      const payload = { title: "Tonight", description: "d", category: "27", privacyStatus };
      expect(replayablePayload(payload)).toEqual({ payload, publicDropped: false });
    }
  });
});

describe("StateCache refresh scheduling", () => {
  let store: JsonStore;
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "cache-refresh-"));
    store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("gives up on a request that never answers instead of wedging every later refresh", async () => {
    vi.useFakeTimers();
    // googleapis has no request timeout: a half-open socket leaves the promise pending forever,
    // and with refreshes deduped onto the in-flight run that would freeze health on stale state.
    const cache = new StateCache(
      { liveBroadcasts: { list: () => new Promise(() => {}) } } as unknown as youtube_v3.Youtube,
      store,
      { refreshIntervalMs: 60_000, healthFailureThreshold: 1 },
    );

    const hung = cache.refresh();
    await vi.advanceTimersByTimeAsync(25_000);
    await hung;

    expect(store.get().cache.health).not.toBe("ok");
    // The slot is free again, so the next refresh actually runs.
    expect(store.get().cache.healthMessage).toMatch(/did not respond/i);
  });

  // QA of #124, note 4: a background read nobody pressed is not told to "press again".
  it("words a rate-limited background read without a press, on the health line and the feed", async () => {
    const logger = new Logger();
    const rate = { response: { status: 403, data: { error: { errors: [{ reason: "rateLimitExceeded" }] } } }, message: "Rate Limit Exceeded" };
    const cache = new StateCache(failingClient(rate), store, { refreshIntervalMs: 60_000, healthFailureThreshold: 1 }, undefined, logger);
    await cache.refresh();
    const said = store.get().cache.healthMessage ?? "";
    expect(said).toMatch(/limiting how fast/i);
    expect(said).not.toMatch(/press/i);
    const line = logger.list().find((e) => e.code === "RATE_LIMITED");
    expect(line?.message ?? "").not.toMatch(/press/i);
    expect(line?.category).toBe("quota");
  });

  it("forces a fresh look rather than answering Re-check from a read that predates the fix", async () => {
    let calls = 0;
    let release: (() => void) | null = null;
    const cache = new StateCache(
      {
        liveBroadcasts: {
          list: async (p: youtube_v3.Params$Resource$Livebroadcasts$List) => {
            if (p.broadcastStatus === "active") {
              calls += 1;
              if (calls === 1) await new Promise<void>((r) => (release = r));
            }
            return { data: { items: [] } };
          },
        },
      } as unknown as youtube_v3.Youtube,
      store,
      { refreshIntervalMs: 60_000, healthFailureThreshold: 3 },
    );

    const first = cache.refresh();
    const forced = cache.refresh({ force: true });
    release!();
    await Promise.all([first, forced]);

    expect(calls).toBeGreaterThan(1);
  });

  it("still shares the in-flight run with an unforced caller", async () => {
    // Count the "active" query only — resolveTarget makes three list calls per refresh.
    let calls = 0;
    const cache = new StateCache(
      {
        liveBroadcasts: {
          list: async (p: youtube_v3.Params$Resource$Livebroadcasts$List) => {
            if (p.broadcastStatus === "active") calls += 1;
            return { data: { items: [] } };
          },
        },
      } as unknown as youtube_v3.Youtube,
      store,
      { refreshIntervalMs: 60_000, healthFailureThreshold: 3 },
    );

    await Promise.all([cache.refresh(), cache.refresh()]);
    expect(calls).toBe(1);
  });
});

/**
 * The active preset describes what is on air, so it has to survive only as long as that is true.
 * Every in-app route clears it explicitly; an edit made in YouTube Studio reaches none of them,
 * and left the Companion key lit on a preset that was no longer applied.
 */
describe("StateCache active-preset reconciliation", () => {
  let store: JsonStore;
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "cache-active-preset-"));
    store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  function cacheFor(broadcasts: Record<string, youtube_v3.Schema$LiveBroadcast[]>) {
    return new StateCache(clientWith(broadcasts), store, {
      refreshIntervalMs: 60_000,
      healthFailureThreshold: 3,
    });
  }

  it("keeps the active preset while YouTube still holds the title it wrote", async () => {
    const cache = cacheFor({ active: [live("bc1", "Jumu'ah")] });
    await cache.setActivePreset("p1", "Jumu'ah");

    await cache.refresh();

    expect(store.get().cache.activePresetId).toBe("p1");
  });

  it("drops the active preset when the title was changed in YouTube Studio", async () => {
    const cache = cacheFor({ active: [live("bc1", "Jumu'ah")] });
    await cache.setActivePreset("p1", "Jumu'ah");

    await cache.refresh(); // still matching
    // The operator retitles the same broadcast from Studio; the next poll sees the new title.
    const edited = cacheFor({ active: [live("bc1", "Edited in Studio")] });
    await edited.refresh();

    expect(store.get().cache.activePresetId).toBeNull();
    expect(store.get().cache.activePresetTitle).toBeNull();
  });

  it("drops the active preset when the channel has no broadcast at all", async () => {
    await cacheFor({}).setActivePreset("p1", "Jumu'ah");

    await cacheFor({}).refresh();

    expect(store.get().cache.activePresetId).toBeNull();
  });

  it("leaves a pre-upgrade active preset alone (no recorded title to compare)", async () => {
    // A store written before activePresetTitle existed defaults it to null — reconciling on that
    // would clear a preset that may well still be on air.
    await store.update((s) => {
      s.cache.activePresetId = "p1";
      s.cache.activePresetTitle = null;
    });

    await cacheFor({ active: [live("bc1", "Anything")] }).refresh();

    expect(store.get().cache.activePresetId).toBe("p1");
  });

  it("keeps the active preset when YouTube trimmed the title it stored", async () => {
    // YouTube normalizes what it stores; the preset is still what is on air, and treating the
    // difference as an outside edit would drop the highlight on every single poll.
    const cache = cacheFor({ active: [live("bc1", "Jumu'ah")] });
    await cache.setActivePreset("p1", "Jumu'ah ");

    await cache.refresh();

    expect(store.get().cache.activePresetId).toBe("p1");
  });

  it("keeps the active preset a replay is about to re-apply to the new broadcast", async () => {
    // The go-live case (PRD-12 §2): the operator applied a preset while idle, YouTube minted a
    // different broadcast, and this refresh reads its default title. The replay puts the preset's
    // metadata on air moments later, so the title read here is no reason to clear it.
    const cache = cacheFor({ active: [onKey(live("new-one", "Live stream"))] });
    cache.setReplayHandler(async () => undefined);
    await cache.setActivePreset("p1", "Jumu'ah");
    await store.update((s) => {
      s.cache.pendingMetadata = {
        payload: { title: "Jumu'ah" },
        targetId: "ghost-we-edited",
        capturedAt: new Date().toISOString(),
        boundStreamId: KEY,
      };
    });

    await cache.refresh();

    expect(store.get().cache.activePresetId).toBe("p1");
  });

  it("keeps the active preset through the pre-live mint window", async () => {
    // The same go-live case one poll earlier: YouTube has minted the broadcast that will air but
    // it is not live yet, so the replay cannot fire and the eligibility guard does not bite. The
    // title read is YouTube's placeholder on a broadcast the preset never wrote to — clearing on
    // it darks the key permanently, because the replay that follows never re-lights it.
    const cache = cacheFor({ upcoming: [mintedNow("new-one", "Live stream")] });
    cache.setReplayHandler(async () => undefined);
    await cache.setActivePreset("p1", "Jumu'ah", "ghost-we-edited");
    await store.update((s) => {
      s.cache.pendingMetadata = {
        payload: { title: "Jumu'ah" },
        targetId: "ghost-we-edited",
        capturedAt: new Date().toISOString(),
        boundStreamId: KEY,
      };
    });

    await cache.refresh();

    expect(store.get().cache.activePresetId).toBe("p1");
  });

  describe("what is reported (activePresetId)", () => {
    const presetOnGhost = async (cache: StateCache, latched: boolean) => {
      cache.setReplayHandler(async () => undefined);
      await cache.setActivePreset("p1", "Jumu'ah", "ghost-we-edited");
      if (!latched) return;
      await cache.setPendingMetadata({
        payload: { title: "Jumu'ah" },
        targetId: "ghost-we-edited",
        capturedAt: new Date().toISOString(),
        boundStreamId: KEY,
      });
    };

    it.each([
      ["lit on a broadcast minted on its key, with a replay coming", { upcoming: [onKey(mintedNow("new-one", "Live stream"))] }, true, "p1"],
      ["dark on that broadcast when no replay is coming", { upcoming: [onKey(mintedNow("new-one", "Live stream"))] }, false, null],
      ["dark on an idle broadcast on another key", { upcoming: [onKey(mintedNow("new-one", "Test"), "stream-test")] }, true, null],
      ["lit while no broadcast is in sight, with a replay coming", {}, true, "p1"],
      ["dark while no broadcast is in sight and no replay is coming", {}, false, null],
    ] as const)("is %s", async (_case, broadcasts, latched, reported) => {
      const cache = cacheFor(broadcasts as unknown as Record<string, youtube_v3.Schema$LiveBroadcast[]>);
      await presetOnGhost(cache, latched);

      await cache.refresh();

      expect(cache.activePresetId()).toBe(reported);
      // Only the report changes: the record is what a later replay or refresh needs.
      expect(store.get().cache.activePresetId).toBe("p1");
    });
  });

  it("keeps the active preset when the broadcast list is momentarily empty", async () => {
    // The upcoming -> active handover can answer with nothing at all for a poll. The preset was
    // written to a broadcast that still exists; a list that cannot see it is not evidence the
    // preset came off air.
    await cacheFor({}).setActivePreset("p1", "Jumu'ah", "bc1");

    await cacheFor({}).refresh();

    expect(store.get().cache.activePresetId).toBe("p1");
    expect(store.get().cache.activePresetTitle).toBe("Jumu'ah");
  });

  it("re-points the active preset at the broadcast a replay landed on", async () => {
    // Once the replay has put the preset's metadata on the new broadcast, that broadcast is the
    // one to reconcile against — otherwise the preset names a stale id and never drops again.
    const cache = cacheFor({ active: [onKey(live("new-one", "Live stream"))] });
    cache.setReplayHandler(async () => ({}));
    await cache.setActivePreset("p1", "Jumu'ah", "ghost-we-edited");
    await store.update((s) => {
      s.cache.pendingMetadata = {
        payload: { title: "Jumu'ah" },
        targetId: "ghost-we-edited",
        capturedAt: new Date().toISOString(),
        boundStreamId: KEY,
      };
    });

    await cache.refresh();
    expect(store.get().cache.activePresetTargetId).toBe("new-one");

    // And an outside edit to that broadcast now drops the preset, as it always did.
    await cacheFor({ active: [onKey(live("new-one", "Edited in Studio"))] }).refresh();
    expect(store.get().cache.activePresetId).toBeNull();
  });

  it("drops the active preset when the replayed metadata is not what the preset wrote", async () => {
    // The latch carried a later ad-hoc edit, so what is on air after the replay is not the preset.
    const cache = cacheFor({ active: [onKey(live("new-one", "Live stream"))] });
    cache.setReplayHandler(async () => ({}));
    await cache.setActivePreset("p1", "Jumu'ah", "ghost-we-edited");
    await store.update((s) => {
      s.cache.pendingMetadata = {
        payload: { title: "Something else entirely" },
        targetId: "ghost-we-edited",
        capturedAt: new Date().toISOString(),
        boundStreamId: KEY,
      };
    });

    await cache.refresh();

    expect(store.get().cache.activePresetId).toBeNull();
    expect(store.get().cache.activePresetTargetId).toBeNull();
  });

  it("keeps a preset applied while a refresh was already in flight", async () => {
    // That refresh is carrying the title from before the press. Clearing on it would dark the key
    // the operator just lit, and nothing later puts it back.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slowClient = {
      liveBroadcasts: {
        list: async () => {
          await gate;
          return { data: { items: [live("bc1", "Title from before the press")] } };
        },
      },
    } as unknown as youtube_v3.Youtube;
    const cache = new StateCache(slowClient, store, {
      refreshIntervalMs: 60_000,
      healthFailureThreshold: 3,
    });

    const inFlight = cache.refresh();
    await cache.setActivePreset("p1", "Jumu'ah");
    release();
    await inFlight;

    expect(store.get().cache.activePresetId).toBe("p1");
    expect(store.get().cache.activePresetTitle).toBe("Jumu'ah");
  });
});

/**
 * PRD-14: while a latch is armed and the channel is idle, a poll tick asks one cheap question —
 * has anything started — instead of re-resolving the whole target. Everything else keeps today's
 * behaviour exactly, including the cost.
 */
describe("StateCache fast probe while armed (issue 054 / PRD-14)", () => {
  let store: JsonStore;
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "cache-probe-"));
    store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  /** Records every `liveBroadcasts.list` call so a tick's exact cost can be asserted. */
  function countingClient(broadcasts: Record<string, youtube_v3.Schema$LiveBroadcast[]>) {
    const calls: youtube_v3.Params$Resource$Livebroadcasts$List[] = [];
    const inner = clientWith(broadcasts);
    const unused = async () => ({ data: {} });
    const yt = {
      // update/bind/videos are never called here, but instrumentQuota patches them, so the stub
      // has to carry the same surface as the real client.
      liveBroadcasts: {
        list: (params: youtube_v3.Params$Resource$Livebroadcasts$List) => {
          calls.push(params);
          return inner.liveBroadcasts.list(params);
        },
        update: unused,
        bind: unused,
        insert: unused,
        delete: unused,
      },
      videos: { list: unused, update: unused },
    } as unknown as youtube_v3.Youtube;
    return { yt, calls };
  }

  function cacheFor(yt: youtube_v3.Youtube) {
    return new StateCache(yt, store, { refreshIntervalMs: 60_000, healthFailureThreshold: 3 });
  }

  /** Arms a latch pointing at `targetId` on the main key, captured `agoMs` in the past. */
  async function arm(cache: StateCache, targetId: string, agoMs: number) {
    await cache.setPendingMetadata({
      payload: { title: "Tonight's show" },
      targetId,
      capturedAt: new Date(Date.now() - agoMs).toISOString(),
      boundStreamId: KEY,
    });
  }

  it("costs exactly what it costs today on an idle channel with no latch", async () => {
    const { yt, calls } = countingClient({ upcoming: [upcoming("bc1", "Later tonight")] });
    const cache = cacheFor(yt);

    await cache.pollOnce();
    const withProbe = calls.length;
    calls.length = 0;
    await cache.refresh();

    expect(withProbe).toBe(calls.length);
  });

  it("asks one cheap question while armed, instead of re-resolving the target", async () => {
    const { yt, calls } = countingClient({ upcoming: [upcoming("bc1", "Later tonight")] });
    const cache = cacheFor(yt);
    await arm(cache, "bc1", 60_000);
    // The normal interval's full refresh has just run; the ticks between it and the next one
    // are the ones that probe.
    await cache.refresh();
    calls.length = 0;

    await cache.pollOnce();

    expect(calls).toHaveLength(1);
    expect(calls[0].broadcastStatus).toBe("active");
    expect(cache.nextPollIntervalMs()).toBe(FAST_POLL_INTERVAL_MS);
  });

  it("hands off to the full refresh the moment the probe sees something on air", async () => {
    // Pre-show: a scheduled broadcast, nothing on air yet, and the interval's full refresh
    // already spent — so this tick is one of the probes between refreshes.
    const broadcasts: Record<string, youtube_v3.Schema$LiveBroadcast[]> = {
      upcoming: [upcoming("bc1", "Later tonight")],
    };
    const { yt, calls } = countingClient(broadcasts);
    const cache = cacheFor(yt);
    const replayed: unknown[] = [];
    cache.setReplayHandler(async (p) => void replayed.push(p));
    await arm(cache, "ghost-we-edited", 60_000);
    await cache.refresh();
    calls.length = 0;
    broadcasts.active = [onKey(live("the-one-that-aired", "Studio's title"))]; // the show starts

    await cache.pollOnce();

    // The probe answered "yes", so the refresh ran behind it — more than the probe's one call.
    expect(calls.length).toBeGreaterThan(1);
    expect(replayed).toHaveLength(1);
    expect(store.get().cache.pendingMetadata).toBeNull();
  });

  it("still replays on the normal interval once the fast window has expired", async () => {
    // Arming early must never be worse than arming late: past the window the latch stays armed
    // and the ordinary poll lands it, which is today's behaviour.
    const { yt } = countingClient({ active: [onKey(live("the-one-that-aired", "Studio's title"))] });
    const cache = cacheFor(yt);
    const replayed: unknown[] = [];
    cache.setReplayHandler(async (p) => void replayed.push(p));
    await arm(cache, "ghost-we-edited", FAST_POLL_WINDOW_MS + 60_000);

    expect(cache.nextPollIntervalMs()).toBe(60_000);
    await cache.pollOnce();

    expect(replayed).toHaveLength(1);
  });

  it("issues no probe at all with the API switched off", async () => {
    const { yt, calls } = countingClient({ upcoming: [upcoming("bc1", "Later tonight")] });
    const cache = cacheFor(yt);
    await arm(cache, "bc1", 60_000);
    await store.update((st) => {
      st.service.apiEnabled = false;
    });

    await cache.pollOnce();

    expect(calls).toHaveLength(0);
  });

  it("counts probes in the day's quota rather than hiding them", async () => {
    // A jump in units on a show day has to have an explanation on the readout.
    const { yt } = countingClient({ upcoming: [upcoming("bc1", "Later tonight")] });
    const tracker = new QuotaTracker(store, 10_000);
    tracker.init();
    const cache = cacheFor(instrumentQuota(yt, tracker));
    await arm(cache, "bc1", 60_000);
    await cache.refresh();
    const afterRefresh = tracker.snapshot().used;

    await cache.pollOnce();

    expect(tracker.snapshot().used - afterRefresh).toBe(QUOTA_COST["liveBroadcasts.list"] * FAST_PROBE_COST_UNITS);
  });

  it("keeps running the full refresh on the normal interval inside the fast window", async () => {
    // The probe never resolves the target, so if it replaced the full refresh outright, drift
    // and multiple-upcoming conflicts would go unraised for the whole 30-minute window — the
    // one stretch of pre-show setup they exist for.
    const { yt, calls } = countingClient({
      upcoming: [upcoming("bc1", "Later tonight"), upcoming("bc2", "Also tonight")],
    });
    const cache = cacheFor(yt);
    await arm(cache, "bc1", 60_000);

    await cache.pollOnce();

    expect(calls.length).toBeGreaterThan(1);
    expect(store.get().cache.targetConflict?.code).toBe("MULTIPLE_UPCOMING");
    expect(store.get().cache.lastRefreshedAt).not.toBeNull();
  });

  it("clears the failure counter on a probe that reached YouTube", async () => {
    // Failures accrue every 10s inside the fast window, so a probe that cannot also *undo* one
    // would let a brief blip escalate to `offline` six times faster and stay there.
    let down = true;
    const flaky = {
      liveBroadcasts: {
        list: (params: youtube_v3.Params$Resource$Livebroadcasts$List) => {
          if (down) return Promise.reject(new Error("connect ECONNREFUSED"));
          return clientWith({ upcoming: [upcoming("bc1", "Later tonight")] }).liveBroadcasts.list(
            params,
          );
        },
      },
    } as unknown as youtube_v3.Youtube;
    const cache = new StateCache(flaky, store, {
      refreshIntervalMs: 60_000,
      healthFailureThreshold: 2,
    });
    await arm(cache, "bc1", 60_000);

    await cache.refresh(); // one failure on record, still under the threshold
    down = false;
    await cache.pollOnce(); // a probe that succeeds must clear it
    down = true;
    await cache.refresh(); // one fresh failure — not the second of a run

    expect(store.get().cache.health).toBe("degraded");
  });

});

describe("StateCache broadcast identity (issue 065)", () => {
  let store: JsonStore;
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "cache-id-"));
    store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("carries the id of the broadcast the status describes", async () => {
    const cache = new StateCache(clientWith({ active: [live("bc1", "Tonight")] }), store, {
      refreshIntervalMs: 60_000,
      healthFailureThreshold: 3,
    });
    await cache.refresh();

    expect(cache.snapshot().status.broadcastId).toBe("bc1");
  });

  // An id that outlives the broadcast it named is worse than none: it is what a watch link would
  // still be built from after the show ended.
  it("forgets the id when the channel has no broadcast at all", async () => {
    const cache = new StateCache(clientWith({}), store, {
      refreshIntervalMs: 60_000,
      healthFailureThreshold: 3,
    });
    await cache.refresh();

    expect(cache.snapshot().status).toMatchObject({ broadcastId: null, noTarget: true });
  });
});

/**
 * Main 20 minutes late and vertical due in 10, both bound: about as close (within the 30-minute
 * default tie window), so the target is the one on the default stream key (airOrder.ts). The refresh and a press both have to hand that key to the
 * ranking, or the dashboard shows one broadcast and the next press edits the other.
 */
describe("the default stream key reaches the ranking", () => {
  let store: JsonStore;
  let dir: string;
  const lateShow = (id: string, minutesLate: number, key: string) => ({
    id,
    snippet: {
      title: id,
      scheduledStartTime: new Date(Date.now() - minutesLate * 60_000).toISOString(),
      publishedAt: new Date(Date.now() - 6 * 3600_000).toISOString(),
    },
    status: { lifeCycleStatus: "ready", privacyStatus: "unlisted" },
    contentDetails: { boundStreamId: key, enableAutoStart: true },
  });
  // Built once, when this file is collected, from the clock at that moment: every test here reads
  // the same channel, so "20 late and 10 ahead" drift by however long the file takes to run.
  // Seconds against minutes of margin, so the picks below do not move; a test that needs an exact
  // boundary must build its own broadcasts against its own clock.
  const channel = { upcoming: [lateShow("main", 20, "stream-main"), lateShow("vertical", -10, "stream-vertical")] };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "cache-default-key-"));
    store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("targets the late show on the default key in the refresh, and in a press", async () => {
    await store.update((s) => {
      s.defaults.defaultStreamBoundId = "stream-main";
    });
    const yt = clientWith(channel);
    const cache = new StateCache(yt, store, { refreshIntervalMs: 60_000, healthFailureThreshold: 3 });
    await cache.refresh();
    expect(cache.snapshot().status.broadcastId).toBe("main");
    // A press reads its target by id before it writes: that read names the broadcast it chose.
    const read: string[] = [];
    const pressYt = {
      liveBroadcasts: {
        list: async (params: youtube_v3.Params$Resource$Livebroadcasts$List) => {
          if (params.id) read.push(...(params.id as string[]));
          return yt.liveBroadcasts.list(params);
        },
      },
    } as unknown as youtube_v3.Youtube;
    const { ActionRunner } = await import("./actionRunner.js");
    await new ActionRunner(pressYt, store, cache).runUpdate({ description: "x" }).catch(() => undefined);
    expect(read[0]).toBe("main");
  });

  it("targets the closer one when no default key is set", async () => {
    const cache = new StateCache(clientWith(channel), store, { refreshIntervalMs: 60_000, healthFailureThreshold: 3 });
    await cache.refresh();
    expect(cache.snapshot().status.broadcastId).toBe("vertical");
  });
});

/**
 * Main 50 minutes late on the default key and vertical due in 10 on another: 40 minutes apart. Two
 * slots at a 30-minute tie window (vertical, the closer, is the target), one slot at 45 (main, on
 * the default key). The refresh, a press and the prepared readout all read the window from
 * Settings, so they name the same broadcast.
 */
describe("the tie window in Settings reaches the ranking", () => {
  let store: JsonStore;
  let dir: string;
  const show = (id: string, minutesLate: number, key: string) => ({
    id,
    snippet: {
      title: id,
      scheduledStartTime: new Date(Date.now() - minutesLate * 60_000).toISOString(),
      publishedAt: new Date(Date.now() - 6 * 3600_000).toISOString(),
    },
    status: { lifeCycleStatus: "ready", privacyStatus: "unlisted" },
    contentDetails: { boundStreamId: key, enableAutoStart: true },
  });
  const channel = { upcoming: [show("main", 50, "stream-main"), show("vertical", -10, "stream-vertical")] };
  const record = (b: (typeof channel.upcoming)[number]) => ({
    id: b.id,
    title: b.id,
    privacyStatus: "unlisted" as const,
    scheduledStartTime: b.snippet.scheduledStartTime,
    streamId: b.contentDetails.boundStreamId,
    watchUrl: `https://youtu.be/${b.id}`,
    createdAt: b.snippet.publishedAt,
    presetId: null,
    airedAt: null,
    retiredAt: null,
    retiredReason: null,
    intendedStreamId: b.contentDetails.boundStreamId,
  });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "cache-tie-window-"));
    store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([
    [30, "vertical"],
    [45, "main"],
  ] as const)("with %i minutes, the refresh, a press and the prepared readout all name %s", async (minutes, winner) => {
    await store.update((s) => {
      s.defaults.defaultStreamBoundId = "stream-main";
      s.defaults.tieWindowMinutes = minutes;
      s.preparedBroadcasts = channel.upcoming.map(record);
    });
    const yt = clientWith(channel);
    const cache = new StateCache(yt, store, { refreshIntervalMs: 60_000, healthFailureThreshold: 3 });
    await cache.refresh();
    expect(cache.snapshot().status.broadcastId).toBe(winner);

    const read: string[] = [];
    const pressYt = {
      liveBroadcasts: {
        list: async (params: youtube_v3.Params$Resource$Livebroadcasts$List) => {
          if (params.id) read.push(...(params.id as string[]));
          return yt.liveBroadcasts.list(params);
        },
      },
    } as unknown as youtube_v3.Youtube;
    const { ActionRunner } = await import("./actionRunner.js");
    const runner = new ActionRunner(pressYt, store, cache);
    await runner.runUpdate({ description: "x" }).catch(() => undefined);
    expect(read[0]).toBe(winner);

    const { buildDashboardState } = await import("./snapshot.js");
    const state = buildDashboardState(
      store,
      cache,
      runner,
      { snapshot: () => ({ date: "2026-12-10", used: 0, limit: 10000, remaining: 10000 }) } as unknown as QuotaTracker,
      { pending: () => null } as unknown as import("./fillRequests.js").FillRequests,
    );
    expect(state.prepared.id).toBe(winner);
  });
});

/**
 * A lecture 20 minutes late and a prayer due in 10, both on the default key with auto-start on.
 * Under `soonest` OBS starting on the key airs the lecture (the earliest, judgeContest), so the
 * refresh, a press, the prepared readout and a prepare-and-go press all name it; under `refuse`
 * closeness decides, as before. Before the #110 review fix the policy reached only the press.
 */
describe("the shared-key policy in Settings reaches the ranking", () => {
  let store: JsonStore;
  let dir: string;
  let broadcasts: Record<string, youtube_v3.Schema$LiveBroadcast>;
  let writes: youtube_v3.Schema$LiveBroadcast[];
  const show = (id: string, minutesLate: number): youtube_v3.Schema$LiveBroadcast => ({
    id,
    snippet: {
      title: id,
      description: "",
      scheduledStartTime: new Date(Date.now() - minutesLate * 60_000).toISOString(),
      publishedAt: new Date(Date.now() - 6 * 3600_000).toISOString(),
    },
    status: { lifeCycleStatus: "ready", privacyStatus: "unlisted" },
    contentDetails: { boundStreamId: KEY, enableAutoStart: true },
  });
  const record = (b: youtube_v3.Schema$LiveBroadcast) => ({
    id: b.id!,
    title: b.id!,
    privacyStatus: "unlisted" as const,
    scheduledStartTime: b.snippet!.scheduledStartTime!,
    streamId: KEY,
    watchUrl: `https://youtu.be/${b.id}`,
    createdAt: b.snippet!.publishedAt!,
    presetId: null,
    airedAt: null,
    retiredAt: null,
    retiredReason: null,
    intendedStreamId: KEY,
  });
  const yt = () =>
    ({
      liveBroadcasts: {
        list: async (p: youtube_v3.Params$Resource$Livebroadcasts$List) => {
          const all = Object.values(broadcasts);
          const items = p.id
            ? all.filter((x) => (p.id as string[]).includes(x.id!))
            : all.filter((x) => {
                // Completed broadcasts are in neither list, as on YouTube.
                const life = x.status?.lifeCycleStatus;
                return p.broadcastStatus === "active" ? life === "live" : life !== "live" && life !== "complete";
              });
          return { data: { items: structuredClone(items) } };
        },
        update: async (p: youtube_v3.Params$Resource$Livebroadcasts$Update) => {
          const body = p.requestBody as youtube_v3.Schema$LiveBroadcast;
          writes.push(body);
          broadcasts[body.id!] = structuredClone(body);
          return { data: body };
        },
      },
      liveStreams: { list: async () => ({ data: { items: [] } }) },
    }) as unknown as youtube_v3.Youtube;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "cache-shared-key-"));
    store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
    broadcasts = { lecture: show("lecture", 20), prayer: show("prayer", -10) };
    writes = [];
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([
    ["soonest", "lecture"],
    ["refuse", "prayer"],
  ] as const)("under %s, the refresh, a press and the prepared readout all name %s", async (policy, winner) => {
    await store.update((s) => {
      s.defaults.defaultStreamBoundId = KEY;
      s.defaults.sharedKeyPolicy = policy;
      s.preparedBroadcasts = Object.values(broadcasts).map(record);
    });
    const client = yt();
    const cache = new StateCache(client, store, { refreshIntervalMs: 60_000, healthFailureThreshold: 3 });
    await cache.refresh();
    expect(cache.snapshot().status.broadcastId).toBe(winner);

    const { ActionRunner } = await import("./actionRunner.js");
    const runner = new ActionRunner(client, store, cache);
    await runner.runUpdate({ description: "x" });
    expect(writes.map((w) => w.id)).toEqual([winner]);

    const { buildDashboardState } = await import("./snapshot.js");
    const state = buildDashboardState(
      store,
      cache,
      runner,
      { snapshot: () => ({ date: "2026-12-10", used: 0, limit: 10000, remaining: 10000 }) } as unknown as QuotaTracker,
      { pending: () => null } as unknown as import("./fillRequests.js").FillRequests,
    );
    expect(state.prepared.id).toBe(winner);
  });

  // The #110 second review's probe5, through the refresh, the readout and a Companion press: TEST
  // due in 10 and Tonight in 40 on one key. The operator unticks TEST's auto-start, as Tonight's
  // refused press told them to. Before, the readout and an off-air public press stayed on TEST.
  it.each([
    ["after the next refresh", true],
    ["before the next refresh", false],
  ])("after TEST is set aside, the readout and a public press follow Tonight, %s", async (_when, refreshed) => {
    broadcasts = { test: show("test", -10), tonight: show("tonight", -40) };
    await store.update((s) => {
      s.defaults.defaultStreamBoundId = KEY;
      s.preparedBroadcasts = Object.values(broadcasts).map(record);
    });
    const client = yt();
    const cache = new StateCache(client, store, { refreshIntervalMs: 60_000, healthFailureThreshold: 3 });
    const { ActionRunner } = await import("./actionRunner.js");
    const runner = new ActionRunner(client, store, cache);
    const { buildDashboardState } = await import("./snapshot.js");
    const readout = () =>
      buildDashboardState(
        store,
        cache,
        runner,
        { snapshot: () => ({ date: "2026-12-10", used: 0, limit: 10000, remaining: 10000 }) } as unknown as QuotaTracker,
        { pending: () => null } as unknown as import("./fillRequests.js").FillRequests,
      ).prepared.id;
    await cache.refresh();
    expect(cache.snapshot().status.broadcastId).toBe("test");
    expect(readout()).toBe("test");

    broadcasts.test.contentDetails!.enableAutoStart = false;
    if (refreshed) {
      await cache.refresh();
      expect(store.get().cache.autoStartOff).toEqual(["test"]);
      expect(cache.snapshot().status.broadcastId).toBe("tonight");
      expect(readout()).toBe("tonight");
    }

    // Companion's public press, naming no broadcast: it lands on Tonight, the prepared show the
    // operator is about to air, and never on TEST.
    await runner.runUpdate({ privacyStatus: "public" });
    expect(writes.map((w) => w.id)).toEqual(["tonight"]);
    expect(broadcasts.test.status?.privacyStatus).toBe("unlisted");
  });

  // A title set while idle is written to the target and latched. Under `soonest` the target is the
  // lecture, the broadcast OBS airs, so the title is on it when it goes live and the prayer keeps
  // its own. Before, the title went to the prayer.
  it("under soonest, a title set while idle lands on the broadcast that airs, and on no other", async () => {
    await store.update((s) => {
      s.defaults.defaultStreamBoundId = KEY;
      s.preparedBroadcasts = Object.values(broadcasts).map(record);
    });
    const client = yt();
    const cache = new StateCache(client, store, { refreshIntervalMs: 60_000, healthFailureThreshold: 3 });
    const { ActionRunner } = await import("./actionRunner.js");
    const runner = new ActionRunner(client, store, cache);
    cache.setReplayHandler((pending, targetId) => runner.replayPending(pending, targetId));
    await cache.refresh();

    await runner.runUpdate({ title: "Tonight's lesson" });
    expect(store.get().cache.pendingMetadata).toMatchObject({ targetId: "lecture" });

    // OBS starts: YouTube airs the lecture, the earliest on the key.
    broadcasts.lecture.status!.lifeCycleStatus = "live";
    await cache.refresh();

    expect(cache.snapshot().status.broadcastId).toBe("lecture");
    expect(broadcasts.lecture.snippet?.title).toBe("Tonight's lesson");
    expect(broadcasts.prayer.snippet?.title).toBe("prayer");
    expect(writes.filter((w) => w.id === "prayer")).toHaveLength(0);
  });

  // Review 2 of #118, item 1: only the sweep stamped `airedAt`, so a lecture on air (and, for 90
  // minutes after, a finished one) stayed "the next broadcast this app prepared". The whole evening,
  // through the real refresh and the pushed readout: before 9:00, during the lecture, after it.
  it("follows the whole evening: the lecture, then the prayer while the lecture is on air, then the prayer", async () => {
    const at = (minutesFromNow: number) => new Date(Date.now() + minutesFromNow * 60_000).toISOString();
    broadcasts = { lecture: show("lecture", -30), prayer: show("prayer", -90) };
    await store.update((s) => {
      s.defaults.defaultStreamBoundId = KEY;
      s.preparedBroadcasts = Object.values(broadcasts).map(record);
    });
    const client = yt();
    const cache = new StateCache(client, store, { refreshIntervalMs: 60_000, healthFailureThreshold: 3 });
    const { ActionRunner } = await import("./actionRunner.js");
    const runner = new ActionRunner(client, store, cache);
    const { buildDashboardState } = await import("./snapshot.js");
    const prepared = () =>
      buildDashboardState(
        store,
        cache,
        runner,
        { snapshot: () => ({ date: "2026-12-10", used: 0, limit: 10000, remaining: 10000 }) } as unknown as QuotaTracker,
        { pending: () => null } as unknown as import("./fillRequests.js").FillRequests,
      ).prepared;

    // 8:30. Both prepared on the key: green on the lecture, nothing named before it.
    await cache.refresh();
    expect(prepared()).toMatchObject({ id: "lecture", state: "prepared", keyColor: "Green", airsFirst: null });

    // 9:00. The lecture goes live. The refresh sees it on air and stamps our record.
    broadcasts.lecture.status!.lifeCycleStatus = "live";
    broadcasts.lecture.snippet!.actualStartTime = at(0);
    await cache.refresh();
    expect(store.get().preparedBroadcasts.find((r) => r.id === "lecture")?.airedAt).toBe(broadcasts.lecture.snippet!.actualStartTime);
    expect(prepared()).toMatchObject({
      id: "prayer",
      state: "prepared",
      keyColor: "Green",
      airsFirst: { id: "lecture", title: "lecture", onAir: true },
    });

    // 10:05. The lecture ended 65 minutes after its start (under the 90-minute leftover rule), and
    // the prayer is just due. Green on the prayer, with nothing said about the lecture.
    broadcasts.lecture.status!.lifeCycleStatus = "complete";
    broadcasts.lecture.snippet!.scheduledStartTime = at(-65);
    broadcasts.prayer.snippet!.scheduledStartTime = at(-5);
    await cache.refresh();
    const after = prepared();
    expect(after).toMatchObject({ id: "prayer", state: "prepared", keyColor: "Green", airsFirst: null });
    expect(after.meaning).not.toMatch(/airs after|airs first/);
  });
});

/**
 * PRD-18: "will anything air?" rides the refresh. It is computed from the same lists resolution
 * reads, so it costs nothing extra, and it reaches a Companion key on the next push.
 */
describe("StateCache air readout (PRD-18)", () => {
  let store: JsonStore;
  let dir: string;
  const KEY = "key-obs";
  const bound = (id: string, title: string) => ({
    ...upcoming(id, title),
    contentDetails: { boundStreamId: KEY, enableAutoStart: true },
  });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "cache-air-"));
    store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
    await store.update((s) => {
      s.defaults.defaultStreamBoundId = KEY;
    });
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const cacheFor = (broadcasts: Record<string, youtube_v3.Schema$LiveBroadcast[]>) =>
    new StateCache(clientWith(broadcasts), store, { refreshIntervalMs: 60_000, healthFailureThreshold: 3 });

  it("says nothing will air when the channel has no broadcast at all", async () => {
    const cache = cacheFor({});
    await cache.refresh();
    expect(cache.snapshot().air).toEqual({ state: "nothing", id: null, title: null, leftovers: [] });
  });

  it("names the broadcast that will air, and flags one on the key the app did not make", async () => {
    await store.update((s) => {
      s.preparedBroadcasts = [
        {
          id: "ours",
          title: "Tonight",
          privacyStatus: "unlisted",
          scheduledStartTime: null,
          streamId: KEY,
          watchUrl: "https://youtu.be/ours",
          createdAt: new Date().toISOString(),
          presetId: null,
          airedAt: null,
          retiredAt: null,
          retiredReason: null,
          intendedStreamId: null,
        },
      ];
    });
    const cache = cacheFor({ upcoming: [bound("ours", "Tonight"), bound("studio", "Last week")] });
    await cache.refresh();
    const air = cache.snapshot().air;
    expect(air?.state).toBe("contested");
    expect(air?.leftovers?.map((l) => l.id)).toEqual(["studio"]);
  });

  it("calls the encoder's broadcast on air, without reading the upcoming list", async () => {
    const onAir = { ...live("bc1", "Tonight"), contentDetails: { boundStreamId: KEY } };
    const cache = cacheFor({ active: [onAir] });
    await cache.refresh();
    expect(cache.snapshot().air).toEqual({ state: "on-air", id: "bc1", title: "Tonight", leftovers: null });
  });
});

/**
 * Riding mode (issue 061 / PRD-16 §6). YouTube refusing a channel's *permission* to create
 * broadcasts is a fact about the channel, and the cache's job here is to record it without
 * pretending the connection is broken — every one of these refusals is a 403 the app reached
 * YouTube to receive.
 */
describe("StateCache riding-mode detection", () => {
  let store: JsonStore;
  let dir: string;
  let logger: Logger;

  /** A 403 refusal in the shape googleapis returns it. */
  const refusal = (reason: string) => ({
    response: { status: 403, data: { error: { errors: [{ reason }] } } },
    message: "The user is not enabled for live streaming.",
  });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "cache-elig-"));
    store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
    logger = new Logger();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const run = async (err: unknown, events?: StateEvents) => {
    const cache = new StateCache(
      failingClient(err),
      store,
      { refreshIntervalMs: 60_000, healthFailureThreshold: 3 },
      events,
      logger,
    );
    await cache.refresh();
    return cache;
  };

  it.each(["insufficientLivePermissions", "livePermissionBlocked", "liveStreamingNotEnabled"])(
    "records riding mode on a %s refusal",
    async (reason) => {
      await run(refusal(reason));
      const held = store.get().liveEligibility;
      expect(held.mode).toBe("riding");
      expect(held.reason).toBe(reason);
      expect(held.message).toBe("The user is not enabled for live streaming.");
      expect(held.checkedAt).not.toBeNull();
    },
  );

  // The criterion that matters most: this must not raise the reconnect banner. Reconnecting the
  // same channel changes nothing, so sending the operator there is sending them nowhere.
  it("leaves health alone — riding mode is not a health state", async () => {
    await run(refusal("livePermissionBlocked"));
    expect(store.get().cache.health).toBe("ok");
    expect(store.get().cache.healthMessage).toBeNull();
  });

  it("logs it as a warning, not an error", async () => {
    await run(refusal("livePermissionBlocked"));
    const [entry] = logger.list();
    expect(entry.code).toBe("LIVE_NOT_ELIGIBLE");
    expect(entry.level).toBe("warn");
  });

  // The mode is a snapshot field, so entering it has to push. Health stays "ok" through this
  // path, so nothing else in the refresh writes the cache: the push comes from the mode's own
  // store write, announced as server.ts wires it.
  it("tells subscribers the moment it enters riding mode", async () => {
    const events = new StateEvents();
    announceStoreWrites(store, events);
    let ticks = 0;
    events.onChange(() => {
      ticks += 1;
    });
    await run(refusal("livePermissionBlocked"), events);
    expect(ticks).toBeGreaterThan(0);
  });

  // A permanent refusal comes back on every poll. One log line per poll would fill the 200-entry
  // ring buffer with copies of a single standing fact and push the rest of the Activity out.
  it("logs and signals once, not once per poll", async () => {
    const events = new StateEvents();
    let ticks = 0;
    events.onChange(() => {
      ticks += 1;
    });
    const cache = await run(refusal("livePermissionBlocked"), events);
    const afterFirst = ticks;
    await cache.refresh();
    await cache.refresh();
    expect(logger.list().filter((e) => e.code === "LIVE_NOT_ELIGIBLE")).toHaveLength(1);
    expect(ticks).toBe(afterFirst);
  });

  // googleapis is not consistent about where it puts the status; mapYouTubeError already reads
  // all three, and reading fewer here would send a real refusal down the auth path.
  it("records riding mode when the 403 rides on `status` rather than `response.status`", async () => {
    await run({
      status: 403,
      response: { data: { error: { errors: [{ reason: "liveStreamingNotEnabled" }] } } },
      message: "The user is not enabled for live streaming.",
    });
    expect(store.get().liveEligibility.mode).toBe("riding");
    expect(store.get().cache.health).toBe("ok");
  });

  it("does not enter riding mode on a 5xx", async () => {
    await run({ response: { status: 500 }, message: "server exploded" });
    expect(store.get().liveEligibility.mode).toBe("unknown");
    expect(store.get().cache.health).toBe("degraded");
  });

  it("does not enter riding mode on a network failure", async () => {
    await run({ code: "ECONNREFUSED", message: "connect ECONNREFUSED" });
    expect(store.get().liveEligibility.mode).toBe("unknown");
  });

  it("does not enter riding mode on a dead token", async () => {
    await run({ response: { status: 401 }, message: "invalid_grant" });
    expect(store.get().liveEligibility.mode).toBe("unknown");
    expect(store.get().cache.health).toBe("auth_error");
  });
});
