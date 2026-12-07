import { afterEach, beforeEach, describe, expect, it } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import type { youtube_v3 } from "googleapis";
import { ActionRunner, togglePrivacy, snapshotOf, mergePending } from "./actionRunner.js";
import type { BroadcastResource } from "./resolve.js";
import { AppError } from "./errors.js";
import { JsonStore } from "../storage/jsonStore.js";
import { StateCache } from "./stateCache.js";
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

  const UPCOMING = new Set(["created", "ready", "testing"]);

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

  let logger: Logger;

  function runner(): ActionRunner {
    const client = yt();
    const cache = new StateCache(client, store, { refreshIntervalMs: 60_000, healthFailureThreshold: 3 });
    return new ActionRunner(client, store, cache, undefined, logger);
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "runner-undo-"));
    store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
    writes = [];
    calls = 0;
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
    expect((err as AppError).message).toContain("Jumu'ah Khutbah");
    expect((err as AppError).message).toContain("nothing changed");
    expect(writes.length).toBe(before);
    expect(broadcasts.bc2.status?.privacyStatus).toBe("private");
    expect(broadcasts.bc2.snippet?.title).toBe("Test stream");
    // Said on the activity feed as the safety check it is — a warning, not a red failure.
    expect(logger.list()[0]).toMatchObject({ level: "warn", code: "UNDO_TARGET_CHANGED" });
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
});
