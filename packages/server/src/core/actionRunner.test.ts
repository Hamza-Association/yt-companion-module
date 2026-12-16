import { summarizePrepared } from "@app/shared";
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

  // Matches the dashboard's Toggle privacy (OnAirActions): only public goes to private, so the
  // operators' "start unlisted, go public once live" works from a Companion toggle key too.
  // QA of #124, note 1: the new mapping is the new module's to ask for. A caller that does not ask
  // (a module from before 2.16.0) keeps the old one, which its key's description promises.
  it("flips unlisted -> public only when the caller asks (unlistedTo: public), as the dashboard's toggle does", () => {
    expect(togglePrivacy("unlisted", "public")).toBe("public");
    expect(togglePrivacy("private", "public")).toBe("public");
    expect(togglePrivacy("public", "public")).toBe("private");
  });

  it("keeps the old mapping for a caller that does not ask: unlisted -> private", () => {
    expect(togglePrivacy("unlisted")).toBe("private");
    expect(togglePrivacy("private")).toBe("public");
    expect(togglePrivacy("public")).toBe("private");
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
    const merged = mergePending(armed, { privacyStatus: "public" }, "ghost", "stream-main");
    expect(merged?.payload).toEqual({
      title: "Tonight",
      description: "Doors at 7",
      privacyStatus: "public",
      category: undefined,
    });
  });

  it("lets a later action overwrite a field it does carry", () => {
    expect(mergePending(armed, { title: "New title" }, "ghost", "stream-main")?.payload.title).toBe("New title");
  });

  it("leaves the latch standing when the action carries nothing replayable", () => {
    expect(mergePending(armed, { streamBoundId: "stream-9" }, "ghost", "stream-main")).toEqual(armed);
  });

  it("starts fresh when the target changed — another broadcast holds the old fields", () => {
    const merged = mergePending(armed, { privacyStatus: "public" }, "other", "stream-main");
    expect(merged?.targetId).toBe("other");
    expect(merged?.payload.title).toBeUndefined();
  });

  it("leaves the latch standing when a bare re-bind runs against another broadcast", () => {
    // Nothing replayable was carried, so nothing was said about tonight's title — whichever
    // broadcast the re-bind touched. Wiping the latch here would lose a still-valid intent.
    expect(mergePending(armed, { streamBoundId: "stream-9" }, "other", "stream-main")).toEqual(armed);
  });

  it("arms nothing when there is no latch and no replayable field", () => {
    expect(mergePending(null, { streamBoundId: "stream-9" }, "ghost", "stream-main")).toBeNull();
  });

  it("records the key the newest action left the broadcast bound to", () => {
    expect(mergePending(null, { title: "Tonight" }, "ghost", "stream-main")?.boundStreamId).toBe("stream-main");
    const rebound = { ...armed, boundStreamId: "stream-main" };
    expect(mergePending(rebound, { title: "Tonight" }, "ghost", "stream-backup")?.boundStreamId).toBe(
      "stream-backup",
    );
  });
});

describe("latchAfterUndo (the latch Undo leaves)", () => {
  const forBc2 = { payload: { title: "Eid Khutbah" }, targetId: "bc2", capturedAt: "2026-12-01T17:05:00.000Z" };
  const forBcX = { payload: { title: "Old show" }, targetId: "bcX", capturedAt: "2026-12-01T09:00:00.000Z" };

  it("drops the latch standing for the broadcast it restored", () => {
    expect(latchAfterUndo(forBc2, "bc2")).toBeNull();
  });

  it("leaves a latch for another broadcast as it is, and arms none", () => {
    expect(latchAfterUndo(forBcX, "bc2")).toBe(forBcX);
    expect(latchAfterUndo(null, "bc2")).toBeNull();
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
    keepStream: false,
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
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("latches the intent when the write lands, so it can be replayed at go-live", async () => {
    await runnerFor().runUpdate({ title: "Tonight" });
    expect(store.get().cache.pendingMetadata?.payload.title).toBe("Tonight");
  });

  it("does not latch an edit YouTube rejected — it would land on the next show for nothing", async () => {
    await expect(runnerFor(true).runUpdate({ title: "Tonight" })).rejects.toThrow();
    expect(store.get().cache.pendingMetadata).toBeNull();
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
    keepStream: false,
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
    // That Undo spent the point (Undo is one-shot), so the next press needs a point of its own.
    expect(store.get().cache.undoSnapshot?.spent).toBe(true);
    await store.update((s) => {
      s.cache.undoSnapshot = undoPoint;
    });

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

  /** A "Made here" record for the channel's broadcast, as a preparation writes it. */
  const madeHere = () =>
    store.update((s) => {
      s.preparedBroadcasts = [
        {
          id: "live-1",
          title: "Old",
          privacyStatus: "private",
          scheduledStartTime: null,
          streamId: null,
          watchUrl: "https://www.youtube.com/watch?v=live-1",
          createdAt: "2026-12-01T10:00:00.000Z",
          presetId: null,
          airedAt: null,
          retiredAt: null,
          retiredReason: null,
          intendedStreamId: null,
        },
      ];
    });

  // Review of #104: the record follows what is on YouTube, even when a later step of the press fails.
  it("updates the Made-here record when the broadcast write landed and a later step failed", async () => {
    await madeHere();
    const c = channel(true, { bindFails: true });
    await expect(
      c.runner.runUpdate({ title: "New", privacyStatus: "unlisted", streamBoundId: "stream-2" }),
    ).rejects.toThrow();
    expect(c.state.title).toBe("New");
    expect(store.get().preparedBroadcasts[0]).toMatchObject({ title: "New", privacyStatus: "unlisted" });
  });

  // otherKey was unreachable: nothing moved a record's key after its bind. A press binds the
  // default key (resolve: preset key, else the default), so a broadcast prepared on purpose for
  // the Vertical key that a Companion press moved onto the main key is on another key than the one
  // it was prepared for: the record follows YouTube, the intended key stays, and the readout says so.
  it("moves the Made-here record's key when a press rebinds it, keeps the intended key, and reads otherKey", async () => {
    await madeHere();
    await store.update((s) => {
      s.preparedBroadcasts[0].streamId = "stream-vertical";
      s.preparedBroadcasts[0].intendedStreamId = "stream-vertical";
      s.defaults.defaultStreamBoundId = "stream-main";
    });
    const c = channel(true);
    await c.runner.runUpdate({ title: "New" });
    expect(store.get().preparedBroadcasts[0]).toMatchObject({
      streamId: "stream-main",
      intendedStreamId: "stream-vertical",
    });
    const readout = summarizePrepared(store.get().preparedBroadcasts, Date.now(), "stream-main");
    expect(readout).toMatchObject({ state: "otherKey", keyColor: "Yellow" });
  });

  it("leaves the Made-here record's key alone when the bind did not land", async () => {
    await madeHere();
    const c = channel(true, { bindFails: true });
    await expect(c.runner.runUpdate({ title: "New", streamBoundId: "stream-2" })).rejects.toThrow();
    expect(store.get().preparedBroadcasts[0].streamId).toBeNull();
  });

  it("does not fail a press whose write landed when only the Made-here record cannot be saved", async () => {
    await madeHere();
    const c = channel(true);
    const update = store.update.bind(store);
    // A store that refuses exactly the record write (a full disk, say) and takes every other one.
    vi.spyOn(store, "update").mockImplementation(async (mutator, opts) => {
      const probe = structuredClone(store.get());
      mutator(probe);
      if (JSON.stringify(probe.preparedBroadcasts) !== JSON.stringify(store.get().preparedBroadcasts)) {
        throw new Error("disk full");
      }
      return update(mutator, opts);
    });

    const result = await c.runner.runUpdate({ title: "New" });

    expect(result.status.title).toBe("New");
    expect(c.state.title).toBe("New");
    expect(c.warnings()).toContain('The change landed, but the "Made here" list could not be updated: disk full');
    vi.restoreAllMocks();
    expect(store.get().preparedBroadcasts[0]?.title).toBe("Old");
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
  /** Every bind YouTube accepted, as "broadcast -> stream". */
  let binds: string[];
  /** What a GET by id answers instead of `broadcasts`, where the two have come apart. */
  let readById: Record<string, youtube_v3.Schema$LiveBroadcast>;
  /** When set, the next broadcast write waits for it — an action still running. */
  let holdNextUpdate: Promise<void> | null;

  const UPCOMING = new Set(["created", "ready", "testing"]);
  /** The shape of YouTube refusing a write: a 403. */
  const forbidden = (reason = "forbidden") =>
    Object.assign(new Error("Forbidden"), {
      response: { status: 403, data: { error: { message: "Forbidden", errors: [{ reason }] } } },
    });

  function yt(): youtube_v3.Youtube {
    return {
      liveBroadcasts: {
        list: async (p: youtube_v3.Params$Resource$Livebroadcasts$List) => {
          calls++;
          const all = Object.values(broadcasts);
          const items = p.id
            ? all.filter((b) => (p.id as string[]).includes(b.id!)).map((b) => readById[b.id!] ?? b)
            : p.broadcastStatus === "active"
              ? all.filter((b) => b.status?.lifeCycleStatus === "live")
              : p.broadcastStatus === "upcoming"
                ? all.filter((b) => UPCOMING.has(b.status?.lifeCycleStatus ?? ""))
                : [];
          return { data: { items: structuredClone(items) } };
        },
        update: async (p: youtube_v3.Params$Resource$Livebroadcasts$Update) => {
          calls++;
          if (holdNextUpdate) {
            const hold = holdNextUpdate;
            holdNextUpdate = null;
            await hold;
          }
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
        bind: async (p: youtube_v3.Params$Resource$Livebroadcasts$Bind) => {
          calls++;
          if (refuseNextBind) {
            const err = refuseNextBind;
            refuseNextBind = null;
            throw err;
          }
          const bound = broadcasts[p.id!];
          // "The current status of the live broadcast does not allow it to be bound to a stream."
          if (bound.status?.lifeCycleStatus === "live") throw forbidden("liveBroadcastBindingNotAllowed");
          bound.contentDetails = { ...bound.contentDetails, boundStreamId: p.streamId };
          binds.push(`${p.id} -> ${p.streamId}`);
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
    cache = new StateCache(client, store, { refreshIntervalMs: 60_000, healthFailureThreshold: 3 }, undefined, logger);
    const r = new ActionRunner(client, store, cache, undefined, logger);
    // Wired as server.ts wires it, so a refresh that sees an auto-started broadcast replays the latch.
    cache.setReplayHandler((pending, targetId) => r.replayPending(pending, targetId));
    return r;
  }

  /**
   * YouTube auto-starts a broadcast of its own on the main key (the case the latch is for), and a
   * refresh sees it.
   */
  async function autoStart(privacyStatus = "private", key = "stream-main"): Promise<void> {
    broadcasts.bc3 = {
      id: "bc3",
      snippet: { title: "Live stream", description: "" },
      status: { lifeCycleStatus: "live", privacyStatus },
      contentDetails: { boundStreamId: key },
    };
    await cache.refresh();
  }

  /** A private encoder test on its own key goes live, and a refresh sees it. */
  async function startTest(): Promise<void> {
    broadcasts.bc4 = {
      id: "bc4",
      snippet: { title: "Encoder test", description: "" },
      status: { lifeCycleStatus: "live", privacyStatus: "private" },
      contentDetails: { boundStreamId: "stream-test" },
    };
    await cache.refresh();
  }

  async function endTest(): Promise<void> {
    broadcasts.bc4.status!.lifeCycleStatus = "complete";
    await cache.refresh();
  }

  async function addEidPreset(over: Partial<Preset> = {}): Promise<void> {
    const eid: Preset = {
      id: "eid",
      title: "Eid Khutbah",
      slug: "",
      description: "Eid prayer and khutbah",
      privacyStatus: "unlisted",
      category: null,
      streamBoundId: null,
      keepStream: false,
      titleFallback: null,
      descriptionFallback: null,
      ...over,
    };
    await store.update((s) => {
      s.presets = [eid];
    });
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "runner-undo-"));
    store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
    // The key OBS uses, which the broadcasts here are on: a preset press with nothing live updates
    // the one waiting on it (presetPress.ts), where with no key set it would create one.
    await store.update((s) => {
      s.defaults.defaultStreamBoundId = "stream-main";
    });
    writes = [];
    calls = 0;
    refuseNextUpdate = null;
    refuseNextBind = null;
    binds = [];
    readById = {};
    holdNextUpdate = null;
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
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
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

  it("does not re-bind a live broadcast to the key it is already on, which YouTube refuses", async () => {
    const r = runner();
    await r.runUpdate({ title: "Changed" });

    await r.runUndo();

    expect(broadcasts.bc1.snippet?.title).toBe("Jumu'ah Khutbah");
    expect(binds).toEqual([]);
  });

  it("never puts a misfired public preset back with a second Undo, after one that only partly landed", async () => {
    // Review of 02704a2: Undo restored the title and private, then its re-bind failed. The undo
    // point had become the misfired state, so pressing Undo again made the broadcast public.
    broadcasts.bc1.status!.lifeCycleStatus = "complete";
    // A preset on its own key no longer lands on a pin on another key (seventh review of #121,
    // item 3), so the misfire is the same change sent as an edit of the pinned broadcast: public,
    // and moved to another key.
    await store.update((s) => {
      s.targetPin = { id: "bc2", label: null, pinnedAt: new Date().toISOString() };
    });
    const r = runner();
    // Pressed on the dashboard, naming bc2: a Companion press could not make an inferred target
    // public off air (PUBLIC_NEEDS_NAMED_TARGET).
    await r.runUpdate({ title: "Eid prayer", privacyStatus: "public", streamBoundId: "stream-backup" }, { expectTargetId: "bc2" });
    expect(broadcasts.bc2.status?.privacyStatus).toBe("public");
    refuseNextBind = new Error("bind refused");
    await expect(r.runUndo()).rejects.toThrow();
    expect(broadcasts.bc2.status?.privacyStatus).toBe("private");

    await r.runUndo();

    expect(broadcasts.bc2.status?.privacyStatus).toBe("private");
    expect(broadcasts.bc2.snippet?.title).toBe("Test stream");
    expect(broadcasts.bc2.contentDetails?.boundStreamId).toBe("stream-main");
  });

  it("queues an Undo pressed while the first change is still running, instead of refusing it", async () => {
    // No point yet when Undo is pressed — the running change is about to save the one it is for.
    const r = runner();
    let release!: () => void;
    holdNextUpdate = new Promise<void>((resolve) => (release = resolve));

    const update = r.runUpdate({ title: "Changed" });
    const undo = r.runUndo();
    release();
    await update;
    await undo;

    expect(broadcasts.bc1.snippet?.title).toBe("Jumu'ah Khutbah");
  });

  /**
   * Companion's Undo key has no busy guard. Check of bc389d8: the second press queued behind the
   * first and read its point late — the state the first had just taken back — so a private test
   * made public by a misfire went private, then public again.
   */
  describe("pressed twice", () => {
    /** Holds the next write until released; `started` settles once YouTube has been asked. */
    function holdWrite(): { started: Promise<void>; release: () => void } {
      let release!: () => void;
      let begin!: () => void;
      const started = new Promise<void>((resolve) => (begin = resolve));
      const gate = new Promise<void>((resolve) => (release = resolve));
      holdNextUpdate = { then: (...args: Parameters<Promise<void>["then"]>) => (begin(), gate.then(...args)) } as Promise<void>;
      return { started, release };
    }

    beforeEach(() => {
      broadcasts.bc1.status!.lifeCycleStatus = "complete";
    });

    // Each misfire is a dashboard press naming bc2: off air, a Companion press could not make the
    // inferred target public (PUBLIC_NEEDS_NAMED_TARGET). The Undo presses stay Companion's.

    it("undoes once when both presses come at once", async () => {
      const r = runner();
      await r.runPrivacy({ status: "public", expectTargetId: "bc2" });

      const results = await Promise.all([r.runUndo(), r.runUndo()]);

      expect(broadcasts.bc2.status?.privacyStatus).toBe("private");
      expect(writes).toHaveLength(2);
      expect(results[1]).toBe(results[0]);
    });

    it("undoes once when the second press comes during the first one's write", async () => {
      const r = runner();
      await r.runPrivacy({ status: "public", expectTargetId: "bc2" });
      const { started, release } = holdWrite();
      const first = r.runUndo();
      await started;
      const second = r.runUndo();
      release();
      await Promise.all([first, second]);

      expect(broadcasts.bc2.status?.privacyStatus).toBe("private");
      expect(writes).toHaveLength(2);
    });

    it("undoes the action once when both presses queue behind it", async () => {
      const r = runner();
      const { started, release } = holdWrite();
      const misfire = r.runPrivacy({ status: "public", expectTargetId: "bc2" });
      await started;
      const presses = [r.runUndo(), r.runUndo()];
      release();
      await Promise.all([misfire, ...presses]);

      expect(broadcasts.bc2.status?.privacyStatus).toBe("private");
      expect(writes).toHaveLength(2);
    });

    it("is busy, not done, when a newer change is already waiting behind the first Undo", async () => {
      // That second press is for the newer change. The first Undo's result would claim it undone.
      const r = runner();
      await r.runPrivacy({ status: "public", expectTargetId: "bc2" });
      const { started, release } = holdWrite();
      const first = r.runUndo();
      await started;
      const newer = r.runUpdate({ title: "Newer" });
      await expect(r.runUndo()).rejects.toMatchObject({ code: "BUSY_TRY_AGAIN" });
      release();
      await Promise.all([first, newer]);

      expect(broadcasts.bc2.snippet?.title).toBe("Newer");
    });

    it("gives both presses the failure, and the next press tries again", async () => {
      const r = runner();
      await r.runPrivacy({ status: "public", expectTargetId: "bc2" });
      refuseNextUpdate = forbidden();
      const results = await Promise.allSettled([r.runUndo(), r.runUndo()]);
      expect(results.map((x) => x.status)).toEqual(["rejected", "rejected"]);

      await r.runUndo();

      expect(broadcasts.bc2.status?.privacyStatus).toBe("private");
    });
  });

  it("lets a partly landed change overtake an older latch, as a fully landed one does", async () => {
    // Review of 5d4025f: the title landed, the bind failed, and lastAppliedAt was not stamped — so
    // a queued replay of an older latch would have written over the operator's fix.
    const r = runner();
    const latchedEarlier = {
      payload: { title: "Latched earlier" },
      targetId: "ghost",
      capturedAt: new Date(Date.now() - 60_000).toISOString(),
      boundStreamId: "stream-main",
    };
    refuseNextBind = new Error("bind refused");
    await expect(r.runUpdate({ title: "Operator's fix", streamBoundId: "stream-backup" })).rejects.toThrow();

    expect(await r.replayPending(latchedEarlier, "bc1")).toBeNull();
    expect(broadcasts.bc1.snippet?.title).toBe("Operator's fix");
  });

  it("drops a replay a newer change has overtaken, and runs one newer than the last change", async () => {
    // The replay queues behind operator actions. If one landed after the latch was captured, the
    // operator's newer edit is what should be on screen — replaying the older payload on top
    // would revert them just as they are fixing it.
    const r = runner();
    await r.runUpdate({ title: "Operator's fix" });
    const latched = (at: number) => ({
      payload: { title: "Latched" },
      targetId: "ghost",
      capturedAt: new Date(Date.now() + at).toISOString(),
      boundStreamId: "stream-main",
    });

    expect(await r.replayPending(latched(-60_000), "bc1")).toBeNull();
    expect(broadcasts.bc1.snippet?.title).toBe("Operator's fix");

    expect(await r.replayPending(latched(1000), "bc1")).not.toBeNull();
    expect(broadcasts.bc1.snippet?.title).toBe("Latched");
  });

  it("keeps the refused point, which can still only ever land on its own broadcast", async () => {
    const r = runner();
    await r.runUpdate({ title: "Changed on the show" });
    broadcasts.bc1.status!.lifeCycleStatus = "complete";
    await r.runUndo().catch(() => undefined);

    expect(store.get().cache.undoSnapshot?.targetId).toBe("bc1");
  });

  it("is one-shot: a second Undo is refused and never puts back the change it took back (QA LIV-03)", async () => {
    // QA 2026-12-10: unlisted, a public preset, Undo (unlisted again), Undo again: public, with no
    // question, because the Undo saved the misfire it had just taken back as the next point.
    broadcasts.bc1.status!.privacyStatus = "unlisted";
    const r = runner();
    await r.runUpdate({ title: "QA Public Talk", privacyStatus: "public" });
    expect(broadcasts.bc1.status?.privacyStatus).toBe("public");
    await r.runUndo();
    expect(broadcasts.bc1.status?.privacyStatus).toBe("unlisted");
    const writesBefore = writes.length;

    const err = await r.runUndo().catch((e: unknown) => e);

    expect((err as AppError).code).toBe("NO_UNDO_AVAILABLE");
    expect(broadcasts.bc1.status?.privacyStatus).toBe("unlisted");
    expect(broadcasts.bc1.snippet?.title).toBe("Jumu'ah Khutbah");
    expect(writes.length).toBe(writesBefore);
    expect(store.get().cache.undoSnapshot?.spent).toBe(true);
  });

  it("still undoes on the broadcast the change was made to", async () => {
    const r = runner();
    await r.runUpdate({ title: "Mistake", privacyStatus: "unlisted" });

    const result = await r.runUndo();

    expect(result.target.id).toBe("bc1");
    expect(broadcasts.bc1.snippet?.title).toBe("Jumu'ah Khutbah");
    expect(broadcasts.bc1.status?.privacyStatus).toBe("public");
    expect(writes.every((w) => w.id === "bc1")).toBe(true);
    // The point is spent: there is nothing left to undo.
    expect(store.get().cache.undoSnapshot?.spent).toBe(true);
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

    it("drops the latch for that broadcast entirely, with the earlier change merged into it", async () => {
      // Undo puts no older latch back: it could belong to another broadcast or have outlived its
      // TTL. The title set first is still on bc2; it just no longer replays.
      await addEidPreset();
      const r = runner();
      await r.runUpdate({ title: "Tonight's lesson" });
      await r.runPreset("eid");

      await r.runUndo();
      expect(store.get().cache.pendingMetadata).toBeNull();
      await autoStart();

      expect(toBc3()).toHaveLength(0);
    });

    it("never brings back another broadcast's old latch as fresh", async () => {
      // Review of 5d4025f: a stale latch for bcX stood; an edit to idle bc2 replaced it, and Undo
      // put it back stamped now — so when bc2 went live it got bcX's title (and public).
      await store.update((s) => {
        s.cache.pendingMetadata = {
          payload: { title: "Last week's show", privacyStatus: "public" },
          targetId: "bcX",
          capturedAt: new Date(Date.now() - 5 * 3600_000).toISOString(),
          boundStreamId: "stream-main",
        };
      });
      const r = runner();
      await r.runUpdate({ title: "Tonight's lesson" });

      await r.runUndo();
      expect(store.get().cache.pendingMetadata).toBeNull();
      const before = writes.length;
      broadcasts.bc2.status!.lifeCycleStatus = "live";
      await cache.refresh();

      expect(writes.length).toBe(before);
      expect(broadcasts.bc2.snippet?.title).toBe("Test stream");
      expect(broadcasts.bc2.status?.privacyStatus).toBe("private");
    });

    it("takes back the undone preset's latch even when Undo's re-bind fails after its write landed", async () => {
      // Review of 5d4025f: when Undo's re-bind failed, the latch step never ran, and the Eid latch
      // replayed onto the auto-started broadcast.
      // The same change as the Eid preset, sent as an edit of the pinned broadcast: a preset on its
      // own key no longer lands on a pin on another key (seventh review of #121, item 3).
      await store.update((s) => {
        s.targetPin = { id: "bc2", label: null, pinnedAt: new Date().toISOString() };
      });
      const r = runner();
      await r.runUpdate({ title: "Eid prayer", privacyStatus: "private", streamBoundId: "stream-backup" });
      refuseNextBind = new Error("bind refused");

      await expect(r.runUndo()).rejects.toThrow();
      expect(broadcasts.bc2.snippet?.title).toBe("Test stream");
      expect(store.get().cache.pendingMetadata).toBeNull();
      await autoStart("private", "stream-backup");

      expect(toBc3()).toHaveLength(0);
    });

    it("keeps the undo point of a landed write when the store fails at the latch step", async () => {
      const r = runner();
      cache.setPendingMetadata = async () => {
        throw new Error("disk full");
      };

      await expect(r.runUpdate({ title: "Tonight's lesson" })).rejects.toThrow("disk full");

      expect(store.get().cache.undoSnapshot).toMatchObject({ targetId: "bc2", targetTitle: "Tonight's lesson" });
    });

    /**
     * Found by the #85 recheck: while idle, a public title confirmed for tonight's show (bc2, on
     * the main key); then a private test broadcast on another key went live, became the target,
     * and the next refresh replayed the latch onto it — public, under the show's title.
     */
    it("does not replay onto a private test broadcast on another key that goes live", async () => {
      const r = runner();
      // Confirmed on the dashboard, naming bc2 (a Companion press could not make it public off air).
      await r.runUpdate({ title: "Tonight's show", privacyStatus: "public" }, { expectTargetId: "bc2" });

      await startTest();

      expect(writes.filter((w) => w.id === "bc4")).toHaveLength(0);
      expect(broadcasts.bc4.status?.privacyStatus).toBe("private");
      expect(broadcasts.bc4.snippet?.title).toBe("Encoder test");
    });

    /** Check of bc389d8: a latch kept armed past another broadcast renamed a later show. */
    describe("never puts tonight's title on a later show on the same key", () => {
      // No default key: these updates must not re-bind the test broadcast on air to it.
      beforeEach(async () => {
        await store.update((s) => {
          s.defaults.defaultStreamBoundId = null;
        });
      });
      const dropped =
        "The broadcast now live is not known to be on the stream key of the one you changed, so your change will not be re-applied — apply the preset again if the show needs it.";

      it("when the show aired on another key and was re-applied live", async () => {
        const r = runner();
        await r.runUpdate({ title: "Tonight", privacyStatus: "private" });
        await startTest();
        expect(store.get().cache.pendingMetadata).toBeNull();
        expect(logger.list()).toContainEqual(expect.objectContaining({ level: "warn", message: dropped }));
        await r.runUpdate({ title: "Tonight", privacyStatus: "public" });
        await endTest();

        await autoStart("public");

        expect(toBc3()).toHaveLength(0);
        expect(broadcasts.bc3.snippet?.title).toBe("Live stream");
        expect(broadcasts.bc3.status?.privacyStatus).toBe("public");
      });

      it("when the show aired while a later-started test was the target", async () => {
        const r = runner();
        await r.runUpdate({ title: "Tonight" });
        broadcasts.bc2.status!.lifeCycleStatus = "live";
        broadcasts.bc2.snippet!.actualStartTime = "2026-12-07T18:00:00Z";
        broadcasts.bc4 = {
          id: "bc4",
          snippet: { title: "Encoder test", description: "", actualStartTime: "2026-12-07T18:00:20Z" },
          status: { lifeCycleStatus: "live", privacyStatus: "private" },
          contentDetails: { boundStreamId: "stream-test" },
        };
        await cache.refresh();
        expect(store.get().cache.status.broadcastId).toBe("bc4");
        broadcasts.bc2.status!.lifeCycleStatus = "complete";
        await endTest();

        await autoStart();

        expect(toBc3()).toHaveLength(0);
      });
    });

    it("lets a change made on the live show end the latch", async () => {
      const r = runner();
      await r.runUpdate({ title: "Tonight's show" });
      broadcasts.bc3 = {
        id: "bc3",
        snippet: { title: "Live stream", description: "" },
        status: { lifeCycleStatus: "live", privacyStatus: "private" },
        contentDetails: { boundStreamId: "stream-main" },
      };
      await r.runUpdate({ title: "Fixed on air" });
      expect(store.get().cache.pendingMetadata).toBeNull();

      await cache.refresh();

      expect(broadcasts.bc3.snippet?.title).toBe("Fixed on air");
    });

    it("follows the broadcast to a new key when it is re-bound in Studio", async () => {
      const r = runner();
      await r.runUpdate({ title: "Tonight's show" });
      broadcasts.bc2.contentDetails!.boundStreamId = "stream-new";
      await cache.refresh();

      await autoStart("private", "stream-new");

      expect(broadcasts.bc3.snippet?.title).toBe("Tonight's show");
    });

    it("keeps the title when the broadcast is re-bound from the app", async () => {
      const r = runner();
      await r.runUpdate({ title: "Tonight's show" });
      await new Promise((resolve) => setTimeout(resolve, 5));
      await r.runUpdate({ streamBoundId: "stream-new" });
      await cache.refresh();

      await autoStart("private", "stream-new");

      expect(broadcasts.bc3.snippet?.title).toBe("Tonight's show");
    });

    /**
     * The cache checks the broadcast, then the replay queues and resolves the target again. Review
     * of 02704a2: that second resolve could pick another broadcast, on another key, and write there.
     */
    describe("a replay lands only on the broadcast that was checked", () => {
      const refusals: Array<[string, () => void]> = [
        [
          "another broadcast is the target by then",
          () => {
            broadcasts.bc3.status!.lifeCycleStatus = "complete";
            broadcasts.bc4 = {
              id: "bc4",
              snippet: { title: "Another show", description: "" },
              status: { lifeCycleStatus: "live", privacyStatus: "private" },
              contentDetails: { boundStreamId: "stream-main" },
            };
          },
        ],
        [
          "it is on another key by then",
          () => {
            broadcasts.bc3.contentDetails!.boundStreamId = "stream-test";
          },
        ],
        [
          "it is no longer live by then",
          () => {
            readById.bc3 = { ...broadcasts.bc3, status: { lifeCycleStatus: "complete", privacyStatus: "private" } };
          },
        ],
      ];

      it.each(refusals)("writes nothing when %s, and keeps the latch", async (_when, between) => {
        await addEidPreset();
        const r = runner();
        await r.runPreset("eid");
        writes = [];
        // After the cache's check, before the runner's turn.
        cache.setReplayHandler((pending, targetId) => {
          between();
          return r.replayPending(pending, targetId);
        });

        await autoStart();

        expect(writes).toEqual([]);
        expect(store.get().cache.pendingMetadata).toMatchObject({ targetId: "bc2", payload: { title: "Eid Khutbah" } });
        expect(store.get().cache.activePresetTargetId).toBe("bc2");
        expect(logger.list().filter((e) => e.level !== "info")).toEqual([]);
        expect(logger.list().map((e) => e.message).join()).not.toContain("re-applied");
      });

      it("gives up after 3 refusals with a warning, when YouTube's list and its GET keep disagreeing", async () => {
        const r = runner();
        await r.runUpdate({ title: "Tonight's show" });
        readById.bc3 = {
          id: "bc3",
          snippet: { title: "Live stream", description: "" },
          status: { lifeCycleStatus: "testing", privacyStatus: "private" },
          contentDetails: { boundStreamId: "stream-main" },
        };
        await autoStart();
        await cache.refresh();
        expect(store.get().cache.pendingMetadata).not.toBeNull();

        await cache.refresh();

        expect(store.get().cache.pendingMetadata).toBeNull();
        expect(toBc3()).toHaveLength(0);
        expect(logger.list()).toContainEqual(
          expect.objectContaining({ level: "warn", message: expect.stringContaining("could not confirm the new broadcast") }),
        );
      });

      it("still replays after a brief disagreement at go-live", async () => {
        const r = runner();
        await r.runUpdate({ title: "Tonight's show" });
        readById.bc3 = {
          id: "bc3",
          snippet: { title: "Live stream", description: "" },
          status: { lifeCycleStatus: "testing", privacyStatus: "private" },
          contentDetails: { boundStreamId: "stream-main" },
        };
        await autoStart();
        await cache.refresh();
        readById = {};

        await cache.refresh();

        expect(broadcasts.bc3.snippet?.title).toBe("Tonight's show");
      });
    });

    /** A change whose title landed while its re-bind failed arms no latch, but outdates the old one. */
    describe("a change that only partly lands while idle", () => {
      it("clears the latch it outdates and says so, so a restart cannot replay the old title", async () => {
        const r = runner();
        await r.runUpdate({ title: "Old title" });
        refuseNextBind = new Error("bind refused");
        await expect(r.runUpdate({ title: "New title", streamBoundId: "stream-backup" })).rejects.toThrow();

        expect(store.get().cache.pendingMetadata).toBeNull();
        expect(logger.list().map((e) => e.message)).toContain(
          "Only part of the last change landed, so nothing will be re-applied if YouTube starts a new broadcast — make the change again.",
        );
        runner(); // a restart: nothing remembered in memory
        await autoStart();

        expect(toBc3()).toHaveLength(0);
      });

      it("leaves the latch when YouTube refused the whole change", async () => {
        const r = runner();
        await r.runUpdate({ title: "Tonight's show" });
        refuseNextUpdate = forbidden();
        await expect(r.runUpdate({ title: "Refused" })).rejects.toThrow();

        await autoStart();

        expect(broadcasts.bc3.snippet?.title).toBe("Tonight's show");
      });

      it("leaves the latch when it changed no metadata, only tried to re-bind", async () => {
        const r = runner();
        await r.runUpdate({ title: "Tonight's show" });
        await new Promise((resolve) => setTimeout(resolve, 5));
        refuseNextBind = new Error("bind refused");
        await expect(r.runUpdate({ streamBoundId: "stream-backup" })).rejects.toThrow();

        await autoStart();

        expect(broadcasts.bc3.snippet?.title).toBe("Tonight's show");
      });
    });

    /** What Companion reads: the preset is lit only where it is, or where a replay is taking it. */
    describe("and the active preset Companion is told", () => {
      it("goes dark while a test on another key is live, and comes back with its broadcast", async () => {
        await addEidPreset();
        const r = runner();
        await r.runPreset("eid");
        expect(cache.activePresetId()).toBe("eid");

        await startTest();
        expect(cache.activePresetId()).toBeNull();

        await endTest();
        expect(cache.activePresetId()).toBe("eid");
      });

      it("stays lit all through a replay", async () => {
        await addEidPreset();
        const r = runner();
        await r.runPreset("eid");
        const seen: Array<string | null> = [];
        const write = cache.writeCache.bind(cache);
        cache.writeCache = async (patch) => {
          await write(patch);
          seen.push(cache.activePresetId());
        };

        await autoStart();

        expect(seen.length).toBeGreaterThan(2);
        expect(new Set(seen)).toEqual(new Set(["eid"]));
      });

      it("goes dark when the replay fails", async () => {
        await addEidPreset();
        const r = runner();
        await r.runPreset("eid");
        refuseNextUpdate = forbidden();

        await autoStart();

        expect(cache.activePresetId()).toBeNull();
      });
    });

    it("replays the title onto the broadcast auto-started on the same key, but not public, and says so", async () => {
      const r = runner();
      // Confirmed on the dashboard, naming bc2 (a Companion press could not make it public off air).
      await r.runUpdate({ title: "Tonight's show", privacyStatus: "public" }, { expectTargetId: "bc2" });

      await autoStart();

      expect(broadcasts.bc3.snippet?.title).toBe("Tonight's show");
      expect(broadcasts.bc3.status?.privacyStatus).toBe("private");
      expect(logger.list().map((e) => e.message)).toContain(
        "YouTube started a new broadcast — re-applied your metadata (“⁨Tonight's show⁩”); privacy was left as YouTube set it — make it public from the dashboard if you meant to.",
      );
    });

    it("strips public at the write too, whoever hands the runner a latch", async () => {
      const r = runner();
      broadcasts.bc3 = {
        id: "bc3",
        snippet: { title: "Live stream", description: "" },
        status: { lifeCycleStatus: "live", privacyStatus: "private" },
        contentDetails: { boundStreamId: "stream-main" },
      };
      const latched = {
        payload: { title: "Tonight's show", privacyStatus: "public" as const },
        targetId: "bc2",
        capturedAt: new Date().toISOString(),
        boundStreamId: "stream-main",
      };

      await r.replayPending(latched, "bc3");

      expect(broadcasts.bc3.snippet?.title).toBe("Tonight's show");
      expect(broadcasts.bc3.status?.privacyStatus).toBe("private");
      expect(await r.replayPending({ ...latched, payload: { privacyStatus: "public" } }, "bc3")).toBeNull();
    });

    it.each(["unlisted", "private"] as const)("still replays %s privacy onto the broadcast auto-started on the same key", async (privacy) => {
      const r = runner();
      await r.runUpdate({ title: "Tonight's show", privacyStatus: privacy });

      // As Studio's Stream tab makes it: public. Lowering it is safe, so it still replays.
      await autoStart("public");

      expect(broadcasts.bc3.snippet?.title).toBe("Tonight's show");
      expect(broadcasts.bc3.status?.privacyStatus).toBe(privacy);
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
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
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

  /**
   * #87 makes an Undo pressed while another runs or waits share that one's result. A press that
   * names its point or broadcast may only share an Undo of that point on that broadcast.
   */
  describe("pressed while another Undo is running or queued", () => {
    /** Holds every write from now until released. */
    const holdWrites = () => {
      let release: () => void = () => {};
      hold = new Promise<void>((resolve) => (release = resolve));
      return () => {
        hold = null;
        release();
      };
    };
    const settled = (p: Promise<unknown>) => p.catch((e: unknown) => e);
    /** A misfire that made the private bc1 public, and the point that takes it back. */
    const misfired = async (r: ActionRunner) => {
      broadcasts.bc1.status!.privacyStatus = "private";
      await r.runPrivacy({ status: "public" });
      vi.setSystemTime(Date.parse("2026-12-07T18:00:05.000Z"));
      writes = [];
      return store.get().cache.undoSnapshot!;
    };

    it.each([
      ["at once", false],
      ["during the first one's write", true],
    ])("sends one write for a dashboard double press of the same Undo (%s)", async (_, during) => {
      const r = runner();
      const p = await misfired(r);
      const pin = { expectTargetId: "bc1", expectUndoAt: p.capturedAt };
      const release = holdWrites();
      const first = r.runUndo(pin);
      if (during) await new Promise((resolve) => setTimeout(resolve, 10));
      const second = r.runUndo(pin);
      release();

      expect(await second).toBe(await first);
      expect(writes).toHaveLength(1);
      expect(broadcasts.bc1.status?.privacyStatus).toBe("private");
    });

    it("joins the Undo it names even when a newer change already waits behind it", async () => {
      const r = runner();
      const p = await misfired(r);
      const release = holdWrites();
      const first = r.runUndo();
      const newer = r.runUpdate({ title: "Newer" });
      const second = r.runUndo({ expectTargetId: "bc1", expectUndoAt: p.capturedAt });
      // Without a name it is for the newer change, so it is busy (#87).
      await expect(r.runUndo()).rejects.toMatchObject({ code: "BUSY_TRY_AGAIN" });
      release();

      expect(await second).toBe(await first);
      await newer;
      expect(writes).toHaveLength(2);
      expect(broadcasts.bc1.snippet?.title).toBe("Newer");
    });

    it("refuses a dashboard Undo for another point while Companion's Undo is running", async () => {
      const r = runner();
      await misfired(r);
      const release = holdWrites();
      const companion = r.runUndo();
      const dashboard = settled(r.runUndo({ expectTargetId: "bc1", expectUndoAt: "2026-12-07T17:00:00.000Z" }));
      // Refused while the other still runs, not once it is done.
      expect(await dashboard).toMatchObject(UNDO_CHANGED);
      expect(writes).toHaveLength(0);
      release();
      await companion;

      expect(writes).toHaveLength(1);
      expect(logger.list().some((e) => e.code === "UNDO_CHANGED" && e.level === "warn")).toBe(true);
    });

    it.each([["another broadcast", "bc2"], ["no broadcast", null]])(
      "refuses one that expects %s while Companion's Undo is running",
      async (_, expectTargetId) => {
        const r = runner();
        const p = await misfired(r);
        const release = holdWrites();
        const companion = r.runUndo();
        const dashboard = settled(r.runUndo({ expectTargetId, expectUndoAt: p.capturedAt }));
        expect(await dashboard).toMatchObject({ code: "TARGET_CHANGED" });
        release();
        await companion;

        expect(writes).toHaveLength(1);
      },
    );

    it("refuses one that joined Companion's queued Undo when the action ahead replaced its point", async () => {
      const r = runner();
      const p = await misfired(r);
      const release = holdWrites();
      const press = r.runUpdate({ title: "Newer" });
      const companion = r.runUndo();
      const dashboard = settled(r.runUndo({ expectTargetId: "bc1", expectUndoAt: p.capturedAt }));
      release();
      await Promise.all([press, companion]);

      expect(await dashboard).toMatchObject(UNDO_CHANGED);
      // The press and Companion's Undo of it; the misfire's point was not undone.
      expect(writes).toHaveLength(2);
      expect(broadcasts.bc1.snippet?.title).toBe("Jumu'ah Khutbah");
      expect(broadcasts.bc1.status?.privacyStatus).toBe("public");
    });

    // A refusal for the dashboard's own expectations says only that the dashboard's picture was
    // stale. Companion's press asked for no such thing, so it is not answered with it: inheriting
    // it would write nothing and leave a public misfire public. It runs as its own Undo instead,
    // re-checked as any Undo is.
    it("runs Companion's Undo on its own when the dashboard Undo it joined is refused for its point", async () => {
      const r = runner();
      const p = await misfired(r);
      const release = holdWrites();
      const press = r.runUpdate({ title: "Newer" });
      const dashboard = settled(r.runUndo({ expectTargetId: "bc1", expectUndoAt: p.capturedAt }));
      const companion = settled(r.runUndo());
      release();
      await press;

      expect(await dashboard).toMatchObject(UNDO_CHANGED);
      // Companion's Undo is for the newest change, as an Undo pressed on its own would be.
      expect(await companion).toMatchObject({ target: { id: "bc1" } });
      expect(writes).toHaveLength(2);
      expect(broadcasts.bc1.snippet?.title).toBe("Jumu'ah Khutbah");
    });

    it("runs Companion's Undo on its own when the dashboard Undo it joined is refused for its broadcast", async () => {
      const r = runner();
      await misfired(r);
      const release = holdWrites();
      // A dashboard still showing bc2 as the target, and the misfire on bc1, the target now.
      const dashboard = settled(r.runUndo({ expectTargetId: "bc2" }));
      const companion = settled(r.runUndo());
      release();

      expect(await dashboard).toMatchObject({ code: "TARGET_CHANGED" });
      expect(await companion).toMatchObject({ target: { id: "bc1" } });
      expect(writes).toHaveLength(1);
      expect(broadcasts.bc1.status?.privacyStatus).toBe("private");
    });

    // The rerun is for the change the press was made about: the point current when the Undo it
    // joined was refused. A change queued meanwhile replaces that point, and undoing the new one
    // would put back what the operator just took away.
    it("refuses Companion's own Undo when a change queued behind the stale one replaced the point", async () => {
      const r = runner();
      await misfired(r);
      const release = holdWrites();
      const dashboard = settled(r.runUndo({ expectTargetId: "bc2" }));
      const companion = settled(r.runUndo());
      // Companion's next key, "privacy private", queued behind the dashboard Undo.
      const fixed = r.runPrivacy({ status: "private" });
      release();

      expect(await dashboard).toMatchObject({ code: "TARGET_CHANGED" });
      await fixed;
      expect(await companion).toMatchObject(UNDO_CHANGED);
      // Only the privacy press wrote; the rerun restored nothing.
      expect(writes).toHaveLength(1);
      expect(broadcasts.bc1.status?.privacyStatus).toBe("private");
    });

    it("still refuses a second press with the same stale expectations, and writes nothing", async () => {
      const r = runner();
      await misfired(r);
      const release = holdWrites();
      const first = settled(r.runUndo({ expectTargetId: "bc2" }));
      const second = settled(r.runUndo({ expectTargetId: "bc2" }));
      release();

      expect(await first).toMatchObject({ code: "TARGET_CHANGED" });
      expect(await second).toMatchObject({ code: "TARGET_CHANGED" });
      expect(writes).toHaveLength(0);
      expect(broadcasts.bc1.status?.privacyStatus).toBe("public");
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
