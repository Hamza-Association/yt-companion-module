import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import type { youtube_v3 } from "googleapis";
import { ActionRunner, togglePrivacy, snapshotOf, mergePending, latchAfterUndo } from "./actionRunner.js";
import type { BroadcastResource } from "./resolve.js";
import { AppError } from "./errors.js";
import { JsonStore } from "../storage/jsonStore.js";
import { StateCache } from "./stateCache.js";
import { QuotaTracker, instrumentQuota } from "./quota.js";
import { Logger } from "./logger.js";
import type { Preset } from "../storage/schema.js";

describe("togglePrivacy", () => {
  it("flips private -> public", () => {
    expect(togglePrivacy("private")).toBe("public");
  });

  it("flips public -> private", () => {
    expect(togglePrivacy("public")).toBe("private");
  });

  it("treats unlisted as visible and flips it to private", () => {
    expect(togglePrivacy("unlisted")).toBe("private");
  });

  it("defaults an unknown/absent value to private (fail closed)", () => {
    expect(togglePrivacy(null)).toBe("private");
    expect(togglePrivacy(undefined)).toBe("private");
  });
});

describe("snapshotOf (undo capture)", () => {
  const broadcast: BroadcastResource = {
    id: "v1",
    snippet: { title: "Old title", description: "Old desc" },
    status: { privacyStatus: "public" },
    contentDetails: { boundStreamId: "stream-9" },
  };

  it("captures the owned broadcast fields", () => {
    const snap = snapshotOf(broadcast);
    expect(snap.payload).toEqual({
      title: "Old title",
      description: "Old desc",
      privacyStatus: "public",
      streamBoundId: "stream-9",
    });
    expect(snap.label).toBe("Old title");
    expect(snap.capturedAt).toBeTypeOf("string");
  });

  it("omits an out-of-enum privacy value rather than restoring garbage", () => {
    const snap = snapshotOf({ ...broadcast, status: { privacyStatus: "weird" } });
    expect(snap.payload.privacyStatus).toBeUndefined();
  });

  it("omits stream binding when the target has none", () => {
    const snap = snapshotOf({ ...broadcast, contentDetails: {} });
    expect(snap.payload.streamBoundId).toBeUndefined();
  });

  it("captures the category the change is about to replace, so undo can put it back", () => {
    expect(snapshotOf(broadcast, "27").payload.category).toBe("27");
  });

  it("captures no category when the change leaves it alone — undo then never writes one", () => {
    expect(snapshotOf(broadcast).payload).not.toHaveProperty("category");
  });

  it("names the broadcast it was read from, so undo can only ever land back there", () => {
    expect(snapshotOf(broadcast).targetId).toBe("v1");
  });
});

describe("mergePending (latch accumulation while idle)", () => {
  const armed = {
    payload: { title: "Tonight", description: "Doors at 7" },
    targetId: "ghost",
    capturedAt: "2026-08-06T18:00:00Z",
  };

  it("keeps earlier fields when a narrower action follows", () => {
    // Set a title, then flip privacy: the latch has to describe the ghost broadcast's final
    // owned state, or the replay lands privacy and leaves YouTube's default title on air.
    const merged = mergePending(armed, { privacyStatus: "public" }, "ghost");
    expect(merged?.payload).toEqual({
      title: "Tonight",
      description: "Doors at 7",
      privacyStatus: "public",
      category: undefined,
    });
  });

  it("lets a later action overwrite a field it does carry", () => {
    expect(mergePending(armed, { title: "New title" }, "ghost")?.payload.title).toBe("New title");
  });

  it("leaves the latch standing when the action carries nothing replayable", () => {
    expect(mergePending(armed, { streamBoundId: "stream-9" }, "ghost")).toEqual(armed);
  });

  it("starts fresh when the target changed — another broadcast holds the old fields", () => {
    const merged = mergePending(armed, { privacyStatus: "public" }, "other");
    expect(merged?.targetId).toBe("other");
    expect(merged?.payload.title).toBeUndefined();
  });

  it("leaves the latch standing when a bare re-bind runs against another broadcast", () => {
    // Nothing replayable was carried, so nothing was said about tonight's title — whichever
    // broadcast the re-bind touched. Wiping the latch here would lose a still-valid intent.
    expect(mergePending(armed, { streamBoundId: "stream-9" }, "other")).toEqual(armed);
  });

  it("arms nothing when there is no latch and no replayable field", () => {
    expect(mergePending(null, { streamBoundId: "stream-9" }, "ghost")).toBeNull();
  });
});

describe("latchAfterUndo (the latch Undo leaves)", () => {
  const before = {
    payload: { title: "Tonight's lesson" },
    targetId: "bc2",
    capturedAt: "2026-12-01T17:00:00.000Z",
  };
  const left = {
    payload: { title: "Eid Khutbah", privacyStatus: "unlisted" as const },
    targetId: "bc2",
    capturedAt: "2026-12-01T17:05:00.000Z",
  };

  it("leaves the latch alone when the undone change did not move it", () => {
    expect(latchAfterUndo(left, undefined)).toBe(left);
    expect(latchAfterUndo(null, undefined)).toBeNull();
  });

  it("takes back what the undone change latched when nothing was latched before it", () => {
    expect(latchAfterUndo(left, { before: null, left: left.capturedAt })).toBeNull();
  });

  it("puts back what was latched before the undone change, stamped now so its replay is not taken as overtaken", () => {
    const undoneAt = Date.now();
    const restored = latchAfterUndo(left, { before, left: left.capturedAt });
    expect(restored).toMatchObject({ payload: before.payload, targetId: "bc2" });
    expect(Date.parse(restored!.capturedAt)).toBeGreaterThanOrEqual(undoneAt);
  });

  it("leaves a latch that was settled since — replayed or disarmed — as it is", () => {
    expect(latchAfterUndo(null, { before, left: left.capturedAt })).toBeNull();
  });

  it("re-arms what an undone Undo took back", () => {
    // Undo took the preset's latch away and left none; undoing that Undo brings it back.
    expect(latchAfterUndo(null, { before: left, left: null })?.payload).toEqual(left.payload);
  });
});

describe("ActionRunner.runPreset template handling", () => {
  function makeRunner(preset: Preset, apiEnabled = true) {
    // Only store.get() is reached on the paths under test; YouTube is never called, so a
    // throwing stub guards against an accidental network hit.
    const store = { get: () => ({ presets: [preset], service: { apiEnabled } }) } as never;
    const yt = new Proxy({}, { get: () => { throw new Error("YouTube must not be called"); } }) as never;
    return new ActionRunner(yt, store, {} as never);
  }

  const templated: Preset = {
    id: "lesson",
    title: "Drs {lesson}",
    slug: "",
    description: "",
    privacyStatus: "public",
    category: null,
    streamBoundId: null,
    titleFallback: null,
    descriptionFallback: null,
  };

  it("rejects with MISSING_TEMPLATE_VARS before touching YouTube when a var is unresolved", async () => {
    const runner = makeRunner(templated);
    await expect(runner.runPreset("lesson", {})).rejects.toMatchObject({
      code: "MISSING_TEMPLATE_VARS",
    });
  });

  it("rejects with INVALID_PRESET for an unknown preset id", async () => {
    const runner = makeRunner(templated);
    await expect(runner.runPreset("nope")).rejects.toBeInstanceOf(AppError);
  });

  it("rejects with SERVICE_DISABLED before touching YouTube when the API is switched off", async () => {
    const runner = makeRunner({ ...templated, title: "Plain" }, false);
    await expect(runner.runPreset("lesson")).rejects.toMatchObject({ code: "SERVICE_DISABLED" });
  });
});

/**
 * The cache writes an action performs. These run against a real store so the ordering between
 * "the write landed on YouTube" and "the intent is latched" is pinned, not assumed.
 */
describe("ActionRunner cache writes", () => {
  let store: JsonStore;
  let dir: string;

  const idle = {
    id: "upcoming-1",
    snippet: {
      title: "Old",
      scheduledStartTime: new Date(Date.now() + 2 * 3600_000).toISOString(),
    },
    status: { lifeCycleStatus: "ready", privacyStatus: "public" },
  };

  /** A client serving one upcoming (idle) broadcast; `updateFails` rejects the PUT. */
  function ytFor(updateFails: boolean): youtube_v3.Youtube {
    return {
      liveBroadcasts: {
        list: async (p: youtube_v3.Params$Resource$Livebroadcasts$List) => ({
          data: {
            items: p.broadcastStatus === "active" ? [] : p.id || p.broadcastStatus === "upcoming" ? [idle] : [],
          },
        }),
        update: async () => {
          if (updateFails) throw new Error("YouTube said no");
          return { data: idle };
        },
      },
    } as unknown as youtube_v3.Youtube;
  }

  function runnerFor(updateFails = false) {
    const yt = ytFor(updateFails);
    const cache = new StateCache(yt, store, {
      refreshIntervalMs: 60_000,
      healthFailureThreshold: 3,
    });
    return new ActionRunner(yt, store, cache);
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "runner-"));
    store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("latches the intent when the write lands, so it can be replayed at go-live", async () => {
    await runnerFor().runUpdate({ title: "Tonight" });
    expect(store.get().cache.pendingMetadata?.payload.title).toBe("Tonight");
  });

  it("does not latch an edit YouTube rejected — it would land on the next show for nothing", async () => {
    await expect(runnerFor(true).runUpdate({ title: "Tonight" })).rejects.toThrow();
    expect(store.get().cache.pendingMetadata).toBeNull();
  });

  it("drops a replay the operator has already overtaken", async () => {
    // The replay queues behind operator actions. If one landed after the latch was captured, the
    // operator's newer edit is what should be on screen — replaying the older payload on top
    // would revert them just as they are fixing it.
    const runner = runnerFor();
    await runner.runUpdate({ title: "Operator's fix" });
    const stale = {
      payload: { title: "Latched earlier" },
      targetId: "ghost",
      capturedAt: new Date(Date.now() - 60_000).toISOString(),
    };

    expect(await runner.replayPending(stale)).toBeNull();
  });

  it("still replays a latch newer than the last operator action", async () => {
    const runner = runnerFor();
    await runner.runUpdate({ title: "Earlier" });
    const fresh = {
      payload: { title: "Latched after" },
      targetId: "ghost",
      capturedAt: new Date(Date.now() + 1000).toISOString(),
    };

    expect(await runner.replayPending(fresh)).not.toBeNull();
  });

  it("keeps a drift warning standing — applying a preset does not delete the stray broadcasts", async () => {
    await store.update((s) => {
      s.cache.targetConflict = { code: "TARGET_DRIFT", message: "drifted", ids: ["a", "b"] };
    });

    await runnerFor().runUpdate({ title: "Tonight" });
    expect(store.get().cache.targetConflict?.code).toBe("TARGET_DRIFT");
  });
});

/**
 * The target precondition (review item 2). The dashboard sends the broadcast it shows as
 * `expectTargetId`; the runner compares it with the target it resolves fresh before writing, and
 * refuses without writing when they differ. A press is then never applied to a broadcast the
 * operator was not looking at — an auto-start mint, a stray event, a pin removed elsewhere.
 * Absent, nothing changes: Companion never sends it.
 */
describe("ActionRunner target precondition (expectTargetId)", () => {
  let store: JsonStore;
  let dir: string;

  const live = (id: string) => ({
    id,
    snippet: { title: `Title of ${id}`, description: "" },
    status: { lifeCycleStatus: "live", privacyStatus: "private" },
    contentDetails: {},
  });

  /** A channel with one live broadcast, `current.id`, that counts every write. */
  function channel() {
    const current = { id: "bc2" };
    const writes: string[] = [];
    const yt = {
      liveBroadcasts: {
        list: async (p: youtube_v3.Params$Resource$Livebroadcasts$List) => ({
          data: { items: p.broadcastStatus === "upcoming" ? [] : [live(current.id)] },
        }),
        update: async (p: { requestBody?: any }) => {
          writes.push(p.requestBody.id);
          return { data: p.requestBody };
        },
        bind: async () => {
          writes.push("bind");
          return { data: {} };
        },
      },
      videos: {
        list: async () => ({ data: { items: [] } }),
        update: async () => {
          writes.push("videos.update");
          return { data: {} };
        },
      },
    } as unknown as youtube_v3.Youtube;
    const cache = new StateCache(yt, store, { refreshIntervalMs: 60_000, healthFailureThreshold: 3 });
    const logger = new Logger();
    const runner = new ActionRunner(yt, store, cache, undefined, logger);
    return { current, writes, runner, logger, cache };
  }

  const preset: Preset = {
    id: "jumuah",
    title: "Jumu'ah",
    slug: "",
    description: "",
    privacyStatus: "unlisted",
    category: null,
    streamBoundId: null,
    titleFallback: null,
    descriptionFallback: null,
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "runner-target-"));
    store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
    await store.update((s) => {
      s.presets = [preset];
    });
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const refused = {
    code: "TARGET_CHANGED",
    message: "The target changed \u2014 check and press again.",
  };

  it("refuses an update aimed at another broadcast, and writes nothing", async () => {
    const c = channel();
    await expect(c.runner.runUpdate({ title: "New" }, { expectTargetId: "bc1" })).rejects.toMatchObject(
      refused,
    );
    expect(c.writes).toEqual([]);
    expect(store.get().cache.undoSnapshot).toBeNull();
    expect(store.get().cache.pendingMetadata).toBeNull();
  });

  it("refuses a preset and a privacy change the same way", async () => {
    const c = channel();
    await expect(c.runner.runPreset("jumuah", {}, { expectTargetId: "bc1" })).rejects.toMatchObject(
      refused,
    );
    await expect(
      c.runner.runPrivacy({ status: "private", expectTargetId: "bc1" }),
    ).rejects.toMatchObject(refused);
    expect(c.writes).toEqual([]);
    expect(store.get().cache.activePresetId).toBeNull();
  });

  it("goes ahead when the broadcast it expected is still the target", async () => {
    const c = channel();
    const result = await c.runner.runUpdate({ title: "New" }, { expectTargetId: "bc2" });
    expect(result.target.id).toBe("bc2");
    expect(c.writes).toEqual(["bc2"]);

    await c.runner.runPreset("jumuah", {}, { expectTargetId: "bc2" });
    await c.runner.runPrivacy({ status: "private", expectTargetId: "bc2" });
    expect(c.writes).toEqual(["bc2", "bc2", "bc2"]);
  });

  it("goes ahead as it always has when nothing is expected", async () => {
    const c = channel();
    await c.runner.runUpdate({ title: "New" });
    await c.runner.runPreset("jumuah");
    await c.runner.runPrivacy({ status: "private" });
    expect(c.writes).toEqual(["bc2", "bc2", "bc2"]);
  });

  it("refreshes after a refusal, so the next push names the broadcast a press would hit", async () => {
    // Without it the dashboard keeps showing the old target, sends it again, and is refused
    // again until the background poll happens to catch up.
    const c = channel();
    await expect(c.runner.runUpdate({ title: "New" }, { expectTargetId: "bc1" })).rejects.toMatchObject(
      refused,
    );
    await vi.waitFor(() => expect(store.get().cache.status.broadcastId).toBe("bc2"));
    expect(c.writes).toEqual([]);
  });

  it("starts one refresh for refusals in a row while it is in flight, and a new one after it", async () => {
    // A forced refresh chains a fresh run behind any in flight, so each refusal used to queue one
    // more: a few quick presses on a stale dashboard meant a run of full channel reads.
    const c = channel();
    let finish: () => void = () => {};
    const refresh = vi.spyOn(c.cache, "refresh").mockImplementation(
      () => new Promise<void>((r) => (finish = r)),
    );
    for (let i = 0; i < 3; i++) {
      await expect(
        c.runner.runUpdate({ title: "New" }, { expectTargetId: "bc1" }),
      ).rejects.toMatchObject(refused);
    }
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith({ force: true });

    finish();
    await vi.waitFor(async () => {
      await expect(
        c.runner.runPrivacy({ status: "private", expectTargetId: "bc1" }),
      ).rejects.toMatchObject(refused);
      expect(refresh).toHaveBeenCalledTimes(2);
    });
    expect(c.writes).toEqual([]);
  });

  it("starts the next refresh after a refusal's refresh has failed", async () => {
    const c = channel();
    const refresh = vi.spyOn(c.cache, "refresh").mockRejectedValueOnce(new Error("offline"));
    await expect(c.runner.runUpdate({ title: "New" }, { expectTargetId: "bc1" })).rejects.toThrow();
    await vi.waitFor(async () => {
      await expect(c.runner.runUpdate({ title: "New" }, { expectTargetId: "bc1" })).rejects.toThrow();
      expect(refresh).toHaveBeenCalledTimes(2);
    });
  });

  it("says on the activity feed that the press was refused, as a warning", async () => {
    const c = channel();
    await expect(c.runner.runUpdate({ title: "New" }, { expectTargetId: "bc1" })).rejects.toThrow();
    const entry = c.logger.list().find((e) => e.code === "TARGET_CHANGED");
    expect(entry).toMatchObject({ level: "warn", category: "action" });
  });

  /** An undo point as a press on the live broadcast would have left it. */
  // Saved on bc2, the channel's live broadcast, so the point's own check (#87) passes and only
  // the caller's expectTargetId is under test here.
  const undoPoint = {
    payload: { title: "Before", description: "", privacyStatus: "public" as const },
    label: "Before",
    capturedAt: "2026-12-07T10:00:00.000Z",
    targetId: "bc2",
  };

  it("refuses an undo aimed at another broadcast, writing nothing and keeping the undo point", async () => {
    // Undo can put a broadcast back to public. Asked about one broadcast, it must not land on the
    // one that took its place (second review of #85).
    await store.update((s) => {
      s.cache.undoSnapshot = undoPoint;
    });
    const c = channel();
    await expect(c.runner.runUndo({ expectTargetId: "bc1" })).rejects.toMatchObject(refused);
    expect(c.writes).toEqual([]);
    expect(store.get().cache.undoSnapshot).toEqual(undoPoint);
  });

  it("undoes when the broadcast it expected is still the target, and when nothing is expected", async () => {
    await store.update((s) => {
      s.cache.undoSnapshot = undoPoint;
    });
    const c = channel();
    const result = await c.runner.runUndo({ expectTargetId: "bc2" });
    expect(result).toMatchObject({ target: { id: "bc2" }, status: { title: "Before" } });
    expect(c.writes).toEqual(["bc2"]);

    // Absent, as Companion sends it: the undo runs exactly as it always has.
    await c.runner.runUndo();
    expect(c.writes).toEqual(["bc2", "bc2"]);
  });

  it("treats an expectation of null as 'no target', refusing every action once one resolves", async () => {
    // The dashboard showed no broadcast; a press must not land on one that appeared since
    // (recheck of #85). Absent still means no check — that is the case above.
    await store.update((s) => {
      s.cache.undoSnapshot = undoPoint;
    });
    const c = channel();
    const refresh = vi.spyOn(c.cache, "refresh").mockResolvedValue();
    await expect(c.runner.runUpdate({ title: "New" }, { expectTargetId: null })).rejects.toMatchObject(refused);
    await expect(c.runner.runPreset("jumuah", {}, { expectTargetId: null })).rejects.toMatchObject(refused);
    await expect(c.runner.runPrivacy({ status: "private", expectTargetId: null })).rejects.toMatchObject(
      refused,
    );
    await expect(c.runner.runUndo({ expectTargetId: null })).rejects.toMatchObject(refused);
    expect(c.writes).toEqual([]);
    expect(refresh).toHaveBeenCalled();
    expect(store.get().cache.undoSnapshot).toEqual(undoPoint);
  });

  it("answers TARGET_CHANGED when both the caller's broadcast and the undo point's are not the target", async () => {
    // The caller's check wins: the dashboard re-reads, sees the new target, and its Undo readout
    // goes null on its own, which says the rest. UNDO_TARGET_CHANGED would name a broadcast the
    // dashboard was not even showing.
    const elsewhere = { ...undoPoint, targetId: "bc1" };
    await store.update((s) => {
      s.cache.undoSnapshot = elsewhere;
    });
    const c = channel();
    const refresh = vi.spyOn(c.cache, "refresh").mockResolvedValue();
    await expect(c.runner.runUndo({ expectTargetId: "bc3" })).rejects.toMatchObject(refused);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(c.writes).toEqual([]);
    expect(store.get().cache.undoSnapshot).toEqual(elsewhere);
  });

  it("still refuses with UNDO_TARGET_CHANGED when the caller's broadcast is the target but the point's is not", async () => {
    const elsewhere = { ...undoPoint, targetId: "bc1" };
    await store.update((s) => {
      s.cache.undoSnapshot = elsewhere;
    });
    const c = channel();
    await expect(c.runner.runUndo({ expectTargetId: "bc2" })).rejects.toMatchObject({
      code: "UNDO_TARGET_CHANGED",
    });
    expect(c.writes).toEqual([]);
    expect(store.get().cache.undoSnapshot).toEqual(elsewhere);
  });
});

/**
 * Undo puts the category back (owner's decision, 2026-12-07), through the same write as every
 * other category change: on the broadcast's `snippet.categoryId` inside the guarded
 * `liveBroadcasts.update`, with `videos.update` as the fallback when YouTube does not take the
 * field (PRD-18). Driven through the runner against a fake channel whose calls are metered by the
 * real quota tracker, so the units asserted are the ones the dashboard would print.
 */
describe("ActionRunner.runUndo — the category", () => {
  let store: JsonStore;
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "undo-category-"));
    store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  /**
   * One live broadcast whose category starts at 27 (Education).
   *
   * `takesCategory: true` is a channel where YouTube reports and accepts `snippet.categoryId` on
   * the broadcast. `false` is one where it does neither — the GET never carries it and a write
   * that sends it comes back without it — so the category lives on the video alone.
   * `reportsCategory` overrides the GET half on its own, for a channel that takes the field on a
   * write but leaves it out of the read. `staleCategory` is a GET that reports a category that is
   * not the video's. `bindFails` fails the stream bind, after the metadata write has landed, and
   * `control.updateFails` fails the broadcast write itself from the moment it is set.
   */
  function channel(
    takesCategory: boolean,
    opts: {
      reportsCategory?: boolean;
      videoListFails?: boolean;
      staleCategory?: string;
      bindFails?: boolean;
    } = {},
  ) {
    const reportsCategory = opts.reportsCategory ?? takesCategory;
    const state = { category: "27", title: "Old" };
    const control = { updateFails: false };
    const calls: string[] = [];
    const updates: any[] = [];
    const view = () => ({
      id: "live-1",
      snippet: {
        title: state.title,
        description: "",
        ...(opts.staleCategory !== undefined
          ? { categoryId: opts.staleCategory }
          : reportsCategory
            ? { categoryId: state.category }
            : {}),
      },
      status: { privacyStatus: "public", lifeCycleStatus: "live" },
      contentDetails: {},
    });
    const raw = {
      liveBroadcasts: {
        list: async (p: youtube_v3.Params$Resource$Livebroadcasts$List) => {
          calls.push("liveBroadcasts.list");
          return { data: { items: p.broadcastStatus === "upcoming" ? [] : [view()] } };
        },
        update: async (p: { requestBody?: any }) => {
          calls.push("liveBroadcasts.update");
          if (control.updateFails) {
            throw Object.assign(new Error("Backend Error"), { response: { status: 503 } });
          }
          const body = structuredClone(p.requestBody);
          updates.push(body);
          state.title = body.snippet.title;
          if (!takesCategory) delete body.snippet.categoryId;
          else if (body.snippet.categoryId) state.category = body.snippet.categoryId;
          return { data: body };
        },
        bind: async () => {
          calls.push("liveBroadcasts.bind");
          if (opts.bindFails) {
            throw Object.assign(new Error("Backend Error"), { response: { status: 503 } });
          }
          return { data: {} };
        },
        insert: async () => ({ data: {} }),
        delete: async () => ({ data: {} }),
      },
      videos: {
        list: async () => {
          calls.push("videos.list");
          if (opts.videoListFails) {
            throw Object.assign(new Error("Backend Error"), { response: { status: 503 } });
          }
          return { data: { items: [{ snippet: { title: state.title, categoryId: state.category } }] } };
        },
        update: async (p: { requestBody?: any }) => {
          calls.push("videos.update");
          state.category = p.requestBody.snippet.categoryId;
          return { data: {} };
        },
      },
    } as unknown as youtube_v3.Youtube;
    const quota = new QuotaTracker(store, 10_000);
    quota.init();
    const yt = instrumentQuota(raw, quota);
    const cache = new StateCache(yt, store, { refreshIntervalMs: 60_000, healthFailureThreshold: 3 });
    const logger = new Logger();
    const runner = new ActionRunner(yt, store, cache, undefined, logger);
    /** Runs `fn` and reports the YouTube calls it made and the units they cost. */
    const measure = async (fn: () => Promise<unknown>) => {
      const before = quota.snapshot().used;
      calls.length = 0;
      await fn();
      return { calls: [...calls], units: quota.snapshot().used - before };
    };
    /** The activity feed's warnings, oldest first. */
    const warnings = () =>
      logger
        .list()
        .filter((e) => e.level === "warn")
        .map((e) => e.message)
        .reverse();
    return { state, control, updates, runner, measure, warnings };
  }

  it("keeps the video's category for undo when the write proves the broadcast's is not the real one", async () => {
    // The GET says 1, but the write falls back to the video, whose category is 27: the fallback
    // is the proof that the broadcast's value is not where the category lives.
    const c = channel(false, { staleCategory: "1" });
    await c.runner.runUpdate({ title: "New", category: "22" });
    expect(c.state.category).toBe("22");

    await c.runner.runUndo();

    expect(c.state).toEqual({ category: "27", title: "Old" });
  });

  it("leaves the category alone on undo when the video fallback failed and the GET's value was not the real one", async () => {
    // The broadcast write lands, then reading the video fails: the category never changed. Undo
    // must not write the broadcast's stale value over the video's.
    const c = channel(false, { staleCategory: "1", videoListFails: true });
    await expect(c.runner.runUpdate({ title: "New", category: "22" })).rejects.toThrow();
    expect(c.state).toEqual({ category: "27", title: "New" });

    await c.runner.runUndo();

    expect(c.state).toEqual({ category: "27", title: "Old" });
  });

  it("keeps the replaced category for undo even when a later step of the same press fails", async () => {
    // The video write lands, then the stream bind fails. The category has changed on YouTube, so
    // undo must still know what it was.
    const c = channel(false, { bindFails: true });
    await expect(
      c.runner.runUpdate({ title: "New", category: "22", streamBoundId: "stream-2" }),
    ).rejects.toThrow();
    expect(c.state.category).toBe("22");

    await c.runner.runUndo();

    expect(c.state).toEqual({ category: "27", title: "Old" });
  });

  it("keeps the undo point when a press fails before its write lands", async () => {
    const c = channel(true);
    await c.runner.runUpdate({ title: "Misfire" });
    c.control.updateFails = true;
    await expect(c.runner.runUpdate({ title: "Fix attempt" })).rejects.toThrow();
    c.control.updateFails = false;

    await c.runner.runUndo();

    // The failed press changed nothing on YouTube, so it must not have replaced the undo point.
    expect(c.state.title).toBe("Old");
  });

  it("answers an Undo with nothing to undo at once, without flashing busy", async () => {
    const c = channel(true);
    const setBusy = vi.spyOn(c.runner as unknown as { setBusy: (v: boolean) => void }, "setBusy");

    await expect(c.runner.runUndo()).rejects.toMatchObject({ code: "NO_UNDO_AVAILABLE" });

    expect(setBusy).not.toHaveBeenCalled();
  });

  it("says there is nothing to undo, not busy, when the queue is full and nothing has landed yet", async () => {
    const c = channel(true);
    const first = c.runner.runUpdate({ title: "First" });
    const second = c.runner.runUpdate({ title: "Second" });

    await expect(c.runner.runUndo()).rejects.toMatchObject({ code: "NO_UNDO_AVAILABLE" });
    await Promise.all([first, second]);
  });

  it("undoes the change in front of it in the queue, not the one before", async () => {
    // An undo pressed while another action is still running waits its turn. It must undo what
    // that action did, so it reads the undo point when its turn comes, not when it was pressed.
    const c = channel(true);
    await c.runner.runUpdate({ title: "First" });

    const second = c.runner.runUpdate({ title: "Second" });
    const undo = c.runner.runUndo();
    await second;
    await undo;

    expect(c.state.title).toBe("First");
  });

  it("does not warn about the category on a press that never asked for one", async () => {
    // Only the app default category rode along. Warning on every such press buries the warning.
    await store.update((s) => {
      s.defaults.defaultCategory = "22";
    });
    const c = channel(true, { reportsCategory: false });

    await c.runner.runUpdate({ title: "New" });

    expect(c.warnings()).toEqual([]);
  });

  it("puts back a category the last change replaced, inside the broadcast write, for no extra units", async () => {
    const c = channel(true);
    const change = await c.measure(() => c.runner.runUpdate({ title: "New", category: "22" }));
    // The GET already said what the category was: nothing extra was read to remember it.
    expect(change.calls).not.toContain("videos.list");

    const undo = await c.measure(() => c.runner.runUndo());

    expect(c.state).toEqual({ category: "27", title: "Old" });
    expect(c.updates.at(-1).snippet.categoryId).toBe("27");
    // Find the live broadcast (1), read it (1), write it back with the category riding along (1).
    expect(undo).toEqual({
      calls: ["liveBroadcasts.list", "liveBroadcasts.list", "liveBroadcasts.update"],
      units: 3,
    });
  });

  it("falls back to the video write when YouTube does not take the category on the broadcast", async () => {
    const c = channel(false);
    await c.runner.runUpdate({ title: "New", category: "22" });
    expect(c.state.category).toBe("22");

    const undo = await c.measure(() => c.runner.runUndo());

    expect(c.state).toEqual({ category: "27", title: "Old" });
    expect(undo.calls.filter((m) => m === "videos.update")).toHaveLength(1);
    // 3 for the undo itself and the fallback's videos.list + videos.update (1 + 50). The category
    // the undo replaces — kept so the undo can be undone — comes off that same read.
    expect(undo.units).toBe(54);
  });

  it("charges a category press on such a channel what it did before: one video read, not two", async () => {
    const c = channel(false);

    const change = await c.measure(() => c.runner.runUpdate({ title: "New", category: "22" }));

    // Remembering the old category rides on the fallback's own read of the video.
    expect(change.calls.filter((m) => m === "videos.list")).toHaveLength(1);
    expect(change.units).toBe(54);
  });

  it("fails the press before the category changes when the video cannot be read, leaving undo nothing to miss", async () => {
    const c = channel(false, { videoListFails: true });

    await expect(c.runner.runUpdate({ title: "New", category: "22" })).rejects.toThrow();
    expect(c.state.category).toBe("27");
  });

  it("says so when it cannot learn the category it replaced, and undo says it did not restore it", async () => {
    // Takes the field on a write but leaves it out of the read: the write lands on the broadcast,
    // so no video read ever says what the category was.
    const c = channel(true, { reportsCategory: false });
    await c.runner.runUpdate({ title: "New", category: "22" });
    expect(c.warnings()).toEqual([expect.stringMatching(/Undo will not put the category back/)]);

    const undo = await c.measure(() => c.runner.runUndo());

    expect(c.state).toEqual({ category: "22", title: "Old" });
    expect(undo.calls).not.toContain("videos.update");
    expect(c.warnings().at(-1)).toMatch(/not the category/);
  });

  it.each([
    ["takes the category on the broadcast", true],
    ["does not take the category on the broadcast", false],
  ])(
    "writes nothing extra undoing a change that left the category alone (channel %s)",
    async (_label, takesCategory) => {
      const c = channel(takesCategory);
      await c.runner.runUpdate({ title: "New" });

      const undo = await c.measure(() => c.runner.runUndo());

      expect(c.state).toEqual({ category: "27", title: "Old" });
      expect(undo).toEqual({
        calls: ["liveBroadcasts.list", "liveBroadcasts.list", "liveBroadcasts.update"],
        units: 3,
      });
    },
  );

  it("writes nothing extra undoing a change that set the category the broadcast already had", async () => {
    // A preset whose category is the one already on air. It changed nothing about the category,
    // so its undo must not pay the 51-unit fallback to "restore" the same value.
    const c = channel(false);
    await c.runner.runUpdate({ title: "New", category: "27" });

    const undo = await c.measure(() => c.runner.runUndo());

    expect(undo.calls).not.toContain("videos.update");
    expect(undo.units).toBe(3);
  });
});

/**
 * Undo is tied to the broadcast its point was saved on. Before, the point carried no broadcast
 * and undo wrote it onto whatever resolved next — so a title fix on a public show, undone after
 * the show ended, made the private test broadcast behind it public.
 */
describe("ActionRunner.runUndo only undoes on the broadcast it was saved on", () => {
  let store: JsonStore;
  let dir: string;
  let broadcasts: Record<string, youtube_v3.Schema$LiveBroadcast>;
  /** Every broadcast write YouTube received, in order. */
  let writes: youtube_v3.Schema$LiveBroadcast[];
  /** Every YouTube call of any kind, so "refused before YouTube" can be checked. */
  let calls: number;
  /** When set, YouTube refuses the next broadcast write (or bind) with it, once. */
  let refuseNextUpdate: unknown;
  let refuseNextBind: unknown;

  const UPCOMING = new Set(["created", "ready", "testing"]);
  /** The shape of YouTube refusing a write: a 403. */
  const forbidden = () =>
    Object.assign(new Error("Forbidden"), {
      response: { status: 403, data: { error: { message: "Forbidden", errors: [{ reason: "forbidden" }] } } },
    });

  function yt(): youtube_v3.Youtube {
    return {
      liveBroadcasts: {
        list: async (p: youtube_v3.Params$Resource$Livebroadcasts$List) => {
          calls++;
          const all = Object.values(broadcasts);
          const items = p.id
            ? all.filter((b) => (p.id as string[]).includes(b.id!))
            : p.broadcastStatus === "active"
              ? all.filter((b) => b.status?.lifeCycleStatus === "live")
              : p.broadcastStatus === "upcoming"
                ? all.filter((b) => UPCOMING.has(b.status?.lifeCycleStatus ?? ""))
                : [];
          return { data: { items: structuredClone(items) } };
        },
        update: async (p: youtube_v3.Params$Resource$Livebroadcasts$Update) => {
          calls++;
          if (refuseNextUpdate) {
            const err = refuseNextUpdate;
            refuseNextUpdate = null;
            throw err;
          }
          const body = p.requestBody as youtube_v3.Schema$LiveBroadcast;
          writes.push(body);
          broadcasts[body.id!] = structuredClone(body);
          return { data: body };
        },
        bind: async () => {
          calls++;
          if (refuseNextBind) {
            const err = refuseNextBind;
            refuseNextBind = null;
            throw err;
          }
          return { data: {} };
        },
      },
      // Read by a refresh's ingestion check; nothing here depends on it.
      liveStreams: { list: async () => ({ data: { items: [] } }) },
    } as unknown as youtube_v3.Youtube;
  }

  let logger: Logger;
  let cache: StateCache;

  function runner(): ActionRunner {
    const client = yt();
    cache = new StateCache(client, store, { refreshIntervalMs: 60_000, healthFailureThreshold: 3 });
    const r = new ActionRunner(client, store, cache, undefined, logger);
    // Wired as server.ts wires it, so a refresh that sees an auto-started broadcast replays the latch.
    cache.setReplayHandler((pending) => r.replayPending(pending));
    return r;
  }

  /** YouTube auto-starts a broadcast of its own (the case the latch is for), and a refresh sees it. */
  async function autoStart(): Promise<void> {
    broadcasts.bc3 = {
      id: "bc3",
      snippet: { title: "Live stream", description: "" },
      status: { lifeCycleStatus: "live", privacyStatus: "private" },
      contentDetails: { boundStreamId: "stream-main" },
    };
    await cache.refresh();
  }

  async function addEidPreset(): Promise<void> {
    const eid: Preset = {
      id: "eid",
      title: "Eid Khutbah",
      slug: "",
      description: "Eid prayer and khutbah",
      privacyStatus: "unlisted",
      category: null,
      streamBoundId: null,
      titleFallback: null,
      descriptionFallback: null,
    };
    await store.update((s) => {
      s.presets = [eid];
    });
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "runner-undo-"));
    store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
    writes = [];
    calls = 0;
    refuseNextUpdate = null;
    refuseNextBind = null;
    logger = new Logger();
    broadcasts = {
      bc1: {
        id: "bc1",
        snippet: { title: "Jumu'ah Khutbah", description: "Live from the masjid" },
        status: { lifeCycleStatus: "live", privacyStatus: "public" },
        contentDetails: { boundStreamId: "stream-main" },
      },
      bc2: {
        id: "bc2",
        snippet: {
          title: "Test stream",
          description: "Checking the encoder",
          scheduledStartTime: new Date(Date.now() + 2 * 3600_000).toISOString(),
        },
        status: { lifeCycleStatus: "ready", privacyStatus: "private" },
        contentDetails: { boundStreamId: "stream-main" },
      },
    };
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("refuses to write a public show's undo point onto the private test broadcast that follows it", async () => {
    const r = runner();
    await r.runUpdate({ title: "Jumu'ah Khutbah — the imam's name fixed" });
    expect(store.get().cache.undoSnapshot?.payload.privacyStatus).toBe("public");
    // The show ends; the private test broadcast is what resolves now.
    broadcasts.bc1.status!.lifeCycleStatus = "complete";
    const before = writes.length;

    const err = await r.runUndo().catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe("UNDO_TARGET_CHANGED");
    // Named by the title the show had once the change landed — what the operator last saw it
    // called — not the title from before the change.
    expect((err as AppError).message).toBe(
      "Undo was for “⁨Jumu'ah Khutbah — the imam's name fixed⁩”, which is no longer the target — nothing changed.",
    );
    expect(writes.length).toBe(before);
    expect(broadcasts.bc2.status?.privacyStatus).toBe("private");
    expect(broadcasts.bc2.snippet?.title).toBe("Test stream");
    // Said on the activity feed as the safety check it is: a warning with the actions, not a
    // failure in the system lane.
    expect(logger.list()[0]).toMatchObject({
      level: "warn",
      category: "action",
      code: "UNDO_TARGET_CHANGED",
      message: (err as AppError).message,
    });
  });

  it("names a broadcast whose title it does not know as the broadcast you changed", async () => {
    await store.update((s) => {
      s.cache.undoSnapshot = {
        payload: { title: "Jumu'ah Khutbah", privacyStatus: "public" },
        label: "Jumu'ah Khutbah",
        capturedAt: new Date().toISOString(),
        targetId: "bc1",
        targetTitle: null,
      };
    });
    broadcasts.bc1.status!.lifeCycleStatus = "complete";

    const err = await runner().runUndo().catch((e: unknown) => e);

    expect((err as AppError).message).toBe(
      "Undo was for the broadcast you changed, which is no longer the target — nothing changed.",
    );
  });

  it("keeps the real undo point when YouTube refuses the next change", async () => {
    await addEidPreset();
    const r = runner();
    await r.runUpdate({ title: "Jumu'ah Khutbah — part 2" });
    refuseNextUpdate = forbidden();
    await expect(r.runPreset("eid")).rejects.toThrow();
    expect(broadcasts.bc1.snippet?.title).toBe("Jumu'ah Khutbah — part 2");

    await r.runUndo();

    expect(broadcasts.bc1.snippet?.title).toBe("Jumu'ah Khutbah");
  });

  it("undoes the change before a refused one when the Undo was queued behind it", async () => {
    await addEidPreset();
    const r = runner();
    await r.runUpdate({ title: "Jumu'ah Khutbah — part 2" });
    refuseNextUpdate = forbidden();

    // Pressed while the preset is still running: the Undo waits its turn behind it.
    const preset = r.runPreset("eid").catch((e: unknown) => e);
    const undo = r.runUndo();

    expect(await preset).toBeInstanceOf(Error);
    await undo;
    expect(broadcasts.bc1.snippet?.title).toBe("Jumu'ah Khutbah");
  });

  it("still keeps an undo point when the broadcast write landed and only the bind after it failed", async () => {
    const r = runner();
    refuseNextBind = new Error("bind refused");
    await expect(r.runUpdate({ title: "Changed", streamBoundId: "stream-backup" })).rejects.toThrow();
    expect(broadcasts.bc1.snippet?.title).toBe("Changed");

    await r.runUndo();

    expect(broadcasts.bc1.snippet?.title).toBe("Jumu'ah Khutbah");
  });

  it("keeps the refused point, which can still only ever land on its own broadcast", async () => {
    const r = runner();
    await r.runUpdate({ title: "Changed on the show" });
    broadcasts.bc1.status!.lifeCycleStatus = "complete";
    await r.runUndo().catch(() => undefined);

    expect(store.get().cache.undoSnapshot?.targetId).toBe("bc1");
  });

  it("still undoes on the broadcast the change was made to", async () => {
    const r = runner();
    await r.runUpdate({ title: "Mistake", privacyStatus: "unlisted" });

    const result = await r.runUndo();

    expect(result.target.id).toBe("bc1");
    expect(broadcasts.bc1.snippet?.title).toBe("Jumu'ah Khutbah");
    expect(broadcasts.bc1.status?.privacyStatus).toBe("public");
    expect(writes.every((w) => w.id === "bc1")).toBe(true);
    // Undo saves its own point on the same broadcast, so pressing it again still lands there.
    expect(store.get().cache.undoSnapshot?.targetId).toBe("bc1");
  });

  it("treats a point saved before points named their broadcast as nothing to undo, before asking YouTube", async () => {
    await store.update((s) => {
      s.cache.undoSnapshot = {
        payload: { title: "Jumu'ah Khutbah", privacyStatus: "public" },
        label: "Jumu'ah Khutbah",
        capturedAt: new Date().toISOString(),
      };
    });

    const err = await runner().runUndo().catch((e: unknown) => e);

    expect((err as AppError).code).toBe("NO_UNDO_AVAILABLE");
    expect(calls).toBe(0);
    expect(broadcasts.bc2.status?.privacyStatus).toBe("private");
  });

  it("still loads a store holding a point saved before points named their broadcast", async () => {
    const file = path.join(dir, "old-store.json");
    const old = {
      cache: {
        undoSnapshot: {
          payload: { title: "Old", privacyStatus: "public" },
          label: "Old",
          capturedAt: "2026-11-01T18:00:00.000Z",
        },
      },
    };
    await fs.writeFile(file, JSON.stringify(old));
    const loaded = new JsonStore(file);

    await loaded.init();

    expect(loaded.get().cache.undoSnapshot?.label).toBe("Old");
    expect(loaded.get().cache.undoSnapshot?.targetId).toBeUndefined();
  });

  /**
   * The latch: metadata set while idle, replayed if YouTube auto-starts a broadcast of its own.
   * Undo must not reach that broadcast through it — neither with what it restores (the whole
   * point, privacy included) nor by leaving standing what the undone change latched.
   */
  describe("and never reaches another broadcast through the latch", () => {
    beforeEach(() => {
      // The show is over, so the idle test broadcast is the target and the latch is in play.
      broadcasts.bc1.status!.lifeCycleStatus = "complete";
    });

    const toBc3 = () => writes.filter((w) => w.id === "bc3");

    it("still latches a normal change made while idle, and replays it onto the broadcast that auto-starts", async () => {
      const r = runner();
      await r.runUpdate({ title: "Tonight's lesson" });
      expect(store.get().cache.pendingMetadata).toMatchObject({
        targetId: "bc2",
        payload: { title: "Tonight's lesson" },
      });

      await autoStart();

      expect(toBc3()).toHaveLength(1);
      expect(broadcasts.bc3.snippet?.title).toBe("Tonight's lesson");
    });

    it("latches nothing it restores, so the broadcast that auto-starts gets no write", async () => {
      // A change that latches nothing (a bare re-bind): its undo point holds the broadcast's whole
      // state, privacy included, and there is no latch for Undo to put back.
      broadcasts.bc2.status!.privacyStatus = "unlisted";
      const r = runner();
      await r.runUpdate({ streamBoundId: "stream-backup" });
      expect(store.get().cache.pendingMetadata).toBeNull();

      await r.runUndo();
      expect(store.get().cache.pendingMetadata).toBeNull();
      await autoStart();

      expect(toBc3()).toHaveLength(0);
      expect(broadcasts.bc3.status?.privacyStatus).toBe("private");
    });

    it("takes back what an undone preset latched, so the preset does not replay onto the broadcast that auto-starts", async () => {
      await addEidPreset();
      const r = runner();
      await r.runPreset("eid");
      expect(store.get().cache.pendingMetadata?.payload.title).toBe("Eid Khutbah");

      await r.runUndo();
      expect(store.get().cache.pendingMetadata).toBeNull();
      await autoStart();

      expect(toBc3()).toHaveLength(0);
      expect(broadcasts.bc3.snippet?.title).toBe("Live stream");
      expect(broadcasts.bc3.status?.privacyStatus).toBe("private");
    });

    it("puts back what was latched before the undone change, which still replays", async () => {
      await addEidPreset();
      const r = runner();
      await r.runUpdate({ title: "Tonight's lesson" });
      await r.runPreset("eid");

      await r.runUndo();
      expect(store.get().cache.pendingMetadata?.payload).toEqual({ title: "Tonight's lesson" });
      await autoStart();

      expect(toBc3()).toHaveLength(1);
      expect(broadcasts.bc3.snippet?.title).toBe("Tonight's lesson");
      expect(broadcasts.bc3.status?.privacyStatus).toBe("private");
    });

    it("latches the preset again when the Undo is itself undone", async () => {
      await addEidPreset();
      const r = runner();
      await r.runPreset("eid");
      await r.runUndo();

      await r.runUndo();

      expect(broadcasts.bc2.snippet?.title).toBe("Eid Khutbah");
      expect(store.get().cache.pendingMetadata?.payload.title).toBe("Eid Khutbah");
    });
  });
});

/**
 * Undo is pinned to the undo point the dashboard showed, not only to its broadcast (recheck of
 * #85). A live public show's point comes from a title fix, so the dashboard does not ask before
 * Undo. A Companion privacy press (going private) is in flight; the dashboard's Undo queues behind
 * it. Without the pin the Undo would undo Companion's change instead, and the show would be public
 * again with nobody asked. With `expectUndoAt` — the `capturedAt` of the point it showed — the
 * Undo refuses UNDO_CHANGED when its turn comes, before it looks anything up.
 */
describe("ActionRunner.runUndo only undoes the point the caller saw (expectUndoAt)", () => {
  let store: JsonStore;
  let dir: string;
  let broadcasts: Record<string, youtube_v3.Schema$LiveBroadcast>;
  let writes: youtube_v3.Schema$LiveBroadcast[];
  /** Every YouTube call, so "refused before YouTube" can be checked. */
  let calls: number;
  /** When set, a broadcast write waits for it — the press held in flight. */
  let hold: Promise<void> | null;
  let logger: Logger;

  function yt(): youtube_v3.Youtube {
    return {
      liveBroadcasts: {
        list: async (p: youtube_v3.Params$Resource$Livebroadcasts$List) => {
          calls++;
          const all = Object.values(broadcasts);
          const items = p.id
            ? all.filter((b) => (p.id as string[]).includes(b.id!))
            : p.broadcastStatus === "active"
              ? all.filter((b) => b.status?.lifeCycleStatus === "live")
              : [];
          return { data: { items: structuredClone(items) } };
        },
        update: async (p: youtube_v3.Params$Resource$Livebroadcasts$Update) => {
          calls++;
          if (hold) await hold;
          const body = p.requestBody as youtube_v3.Schema$LiveBroadcast;
          writes.push(body);
          broadcasts[body.id!] = structuredClone(body);
          return { data: body };
        },
        bind: async () => {
          calls++;
          return { data: {} };
        },
      },
    } as unknown as youtube_v3.Youtube;
  }

  function runner(): ActionRunner {
    const client = yt();
    const cache = new StateCache(client, store, { refreshIntervalMs: 60_000, healthFailureThreshold: 3 });
    return new ActionRunner(client, store, cache, undefined, logger);
  }

  beforeEach(async () => {
    // Only the clock is faked, so each press's undo point has its own `capturedAt`.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse("2026-12-07T18:00:00.000Z"));
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "runner-undo-at-"));
    store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
    writes = [];
    calls = 0;
    hold = null;
    logger = new Logger();
    broadcasts = {
      bc1: {
        id: "bc1",
        snippet: { title: "Jumu'ah Khutbah", description: "Live from the masjid" },
        status: { lifeCycleStatus: "live", privacyStatus: "public" },
        contentDetails: { boundStreamId: "stream-main" },
      },
    };
  });

  afterEach(async () => {
    vi.useRealTimers();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const UNDO_CHANGED = {
    code: "UNDO_CHANGED",
    message: "Undo now points at a newer change — check what it would undo and press again.",
  };

  it("refuses an Undo queued behind a press that replaced the point it was shown, leaving the show private", async () => {
    const r = runner();
    // P1: a title fix on the public live show. Its point holds privacy public.
    await r.runUpdate({ title: "Jumu'ah Khutbah — the imam's name fixed" });
    const p1 = store.get().cache.undoSnapshot!;
    expect(p1.payload.privacyStatus).toBe("public");
    vi.setSystemTime(Date.parse("2026-12-07T18:00:05.000Z"));

    // Companion's privacy press, going private, held at its write.
    let release: () => void = () => {};
    hold = new Promise<void>((resolve) => (release = resolve));
    const press = r.runPrivacy({ status: "private" });
    await vi.waitFor(() => expect(r.isBusy()).toBe(true));
    // The dashboard's Undo, for the point it showed, queues behind the press.
    const undo = r.runUndo({ expectTargetId: "bc1", expectUndoAt: p1.capturedAt }).catch((e: unknown) => e);

    hold = null;
    release();
    await press;
    const writesAfterPress = writes.length;
    const callsAfterPress = calls;

    expect(await undo).toMatchObject(UNDO_CHANGED);
    expect(broadcasts.bc1.status?.privacyStatus).toBe("private");
    expect(writes.length).toBe(writesAfterPress);
    // Refused before resolving the target: not one YouTube call.
    expect(calls).toBe(callsAfterPress);
    // The point stays Companion's press, for an Undo that names it.
    expect(store.get().cache.undoSnapshot?.capturedAt).not.toBe(p1.capturedAt);
  });

  it("undoes when the point is still the one the caller saw", async () => {
    const r = runner();
    await r.runUpdate({ title: "Fixed" });
    const p1 = store.get().cache.undoSnapshot!;

    const result = await r.runUndo({ expectTargetId: "bc1", expectUndoAt: p1.capturedAt });

    expect(result.status.title).toBe("Jumu'ah Khutbah");
    expect(broadcasts.bc1.snippet?.title).toBe("Jumu'ah Khutbah");
  });

  it("refuses at once, without going busy, when the point has already moved on", async () => {
    const r = runner();
    await r.runUpdate({ title: "Fixed" });
    const p1 = store.get().cache.undoSnapshot!;
    vi.setSystemTime(Date.parse("2026-12-07T18:00:05.000Z"));
    await r.runPrivacy({ status: "private" });
    const before = calls;
    const busy = vi.fn();
    const seen = setInterval(() => r.isBusy() && busy(), 0);

    await expect(r.runUndo({ expectUndoAt: p1.capturedAt })).rejects.toMatchObject(UNDO_CHANGED);
    clearInterval(seen);

    expect(calls).toBe(before);
    expect(r.isBusy()).toBe(false);
  });

  it("refuses UNDO_CHANGED, not NO_UNDO_AVAILABLE, when the point it saw is gone", async () => {
    const r = runner();
    await expect(r.runUndo({ expectUndoAt: "2026-12-07T17:00:00.000Z" })).rejects.toMatchObject({
      code: "UNDO_CHANGED",
      message: "The change you saw is no longer there to undo — nothing changed.",
    });
    // Without the pin, as Companion calls it, nothing to undo is still said as before.
    await expect(r.runUndo()).rejects.toMatchObject({ code: "NO_UNDO_AVAILABLE" });
  });

  it("says the refusal on the activity feed as a warning with the actions, not a fault", async () => {
    const r = runner();
    await r.runUpdate({ title: "Fixed" });
    await expect(r.runUndo({ expectUndoAt: "2026-12-07T17:00:00.000Z" })).rejects.toThrow();
    const entry = logger.list().find((e) => e.code === "UNDO_CHANGED");
    expect(entry).toMatchObject({
      level: "warn",
      category: "action",
      message: UNDO_CHANGED.message,
    });
  });

  it("runs as it always has with no pin, undoing whatever point is current", async () => {
    const r = runner();
    await r.runUpdate({ title: "Fixed" });
    vi.setSystemTime(Date.parse("2026-12-07T18:00:05.000Z"));
    await r.runPrivacy({ status: "private" });

    await r.runUndo();

    expect(broadcasts.bc1.status?.privacyStatus).toBe("public");
  });
});
