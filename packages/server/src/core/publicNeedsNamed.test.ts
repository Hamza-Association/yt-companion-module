import { afterEach, beforeEach, describe, expect, it } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import type { youtube_v3 } from "googleapis";
import { ActionRunner } from "./actionRunner.js";
import { JsonStore } from "../storage/jsonStore.js";
import { StateCache } from "./stateCache.js";
import { Logger } from "./logger.js";
import type { PreparedBroadcast, Preset } from "../storage/schema.js";
import { makesPublic, namedBy, PUBLIC_NEEDS_NAMED_TARGET_MESSAGE } from "./publicNeedsNamed.js";

const HOUR = 3_600_000;

describe("makesPublic", () => {
  const at = (privacyStatus: string | null) => ({ id: "bc1", status: { privacyStatus } });

  it("is true for a payload that sets public on a broadcast that is not public", () => {
    expect(makesPublic({ privacyStatus: "public" }, at("private"))).toBe(true);
    expect(makesPublic({ privacyStatus: "public" }, at("unlisted"))).toBe(true);
    expect(makesPublic({ privacyStatus: "public" }, at(null))).toBe(true);
    expect(makesPublic({ privacyStatus: "public" }, {})).toBe(true);
  });

  it("is false on a broadcast that is already public: writing public again makes nothing public", () => {
    expect(makesPublic({ privacyStatus: "public" }, at("public"))).toBe(false);
  });

  it("is false for a payload that does not set public", () => {
    expect(makesPublic({ privacyStatus: "unlisted" }, at("private"))).toBe(false);
    expect(makesPublic({ privacyStatus: "private" }, at("public"))).toBe(false);
    expect(makesPublic({ title: "Tonight" }, at("private"))).toBe(false);
  });
});

describe("namedBy", () => {
  const now = Date.parse("2026-12-09T18:00:00.000Z");
  const record = (over: Partial<PreparedBroadcast> = {}): PreparedBroadcast => ({
    id: "bc1",
    title: "Tonight",
    privacyStatus: "unlisted",
    scheduledStartTime: new Date(now + HOUR).toISOString(),
    streamId: "stream-main",
    watchUrl: "https://youtu.be/bc1",
    createdAt: new Date(now - HOUR).toISOString(),
    presetId: null,
    airedAt: null,
    retiredAt: null,
    retiredReason: null,
    ...over,
  });
  const none = { targetPin: null, preparedBroadcasts: [] };

  it("calls the broadcast on air on-air, whatever else is recorded", () => {
    expect(namedBy({ id: "bc9", isLive: true }, none, now)).toBe("on-air");
  });

  it("calls an idle target pinned when the pin is that broadcast", () => {
    const pin = { id: "bc1", label: null, pinnedAt: "2026-12-09T17:00:00.000Z" };
    expect(namedBy({ id: "bc1", isLive: false }, { ...none, targetPin: pin }, now)).toBe("pinned");
  });

  it("does not count a pin on another broadcast (the pin is gone and the app fell back)", () => {
    const pin = { id: "bc-gone", label: null, pinnedAt: "2026-12-09T17:00:00.000Z" };
    expect(namedBy({ id: "bc1", isLive: false }, { ...none, targetPin: pin }, now)).toBe("inferred");
  });

  it("calls an idle target prepared when it is the broadcast the prepared readout names", () => {
    expect(namedBy({ id: "bc1", isLive: false }, { ...none, preparedBroadcasts: [record()] }, now)).toBe(
      "prepared",
    );
  });

  it("does not count a record that is retired, aired, or not the prepared one", () => {
    const at = { id: "bc1", isLive: false };
    expect(namedBy(at, { ...none, preparedBroadcasts: [record({ retiredAt: "x" })] }, now)).toBe("inferred");
    expect(namedBy(at, { ...none, preparedBroadcasts: [record({ airedAt: "x" })] }, now)).toBe("inferred");
    const sooner = record({ id: "bc0", scheduledStartTime: new Date(now + 10 * 60_000).toISOString() });
    expect(namedBy(at, { ...none, preparedBroadcasts: [record(), sooner] }, now)).toBe("inferred");
  });

  it("calls anything else inferred", () => {
    expect(namedBy({ id: "bc1", isLive: false }, none, now)).toBe("inferred");
  });
});

/**
 * A Companion press (no `expectTargetId`) that would make a broadcast public, while nothing is on
 * air, goes ahead only on a broadcast the operator named: pinned on Broadcasts, or the one prepared
 * here. On an inferred target it is refused whole, with nothing written.
 */
describe("ActionRunner: a Companion press makes public only a named broadcast or the one on air", () => {
  let store: JsonStore;
  let dir: string;
  let broadcasts: Record<string, youtube_v3.Schema$LiveBroadcast>;
  /** Every write of any kind YouTube received: broadcast updates, binds, video updates. */
  let writes: string[];
  let logger: Logger;

  const refusal = { code: "PUBLIC_NEEDS_NAMED_TARGET", message: PUBLIC_NEEDS_NAMED_TARGET_MESSAGE };

  function yt(): youtube_v3.Youtube {
    return {
      liveBroadcasts: {
        list: async (p: youtube_v3.Params$Resource$Livebroadcasts$List) => {
          const all = Object.values(broadcasts);
          const items = p.id
            ? all.filter((b) => (p.id as string[]).includes(b.id!))
            : p.broadcastStatus === "active"
              ? all.filter((b) => b.status?.lifeCycleStatus === "live")
              : p.broadcastStatus === "upcoming"
                ? all.filter((b) => ["created", "ready", "testing"].includes(b.status?.lifeCycleStatus ?? ""))
                : [];
          return { data: { items: structuredClone(items) } };
        },
        update: async (p: youtube_v3.Params$Resource$Livebroadcasts$Update) => {
          const body = p.requestBody as youtube_v3.Schema$LiveBroadcast;
          writes.push(`update ${body.id} ${body.status?.privacyStatus}`);
          broadcasts[body.id!] = structuredClone(body);
          return { data: body };
        },
        bind: async (p: youtube_v3.Params$Resource$Livebroadcasts$Bind) => {
          writes.push(`bind ${p.id}`);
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
      liveStreams: { list: async () => ({ data: { items: [] } }) },
    } as unknown as youtube_v3.Youtube;
  }

  function runner(): ActionRunner {
    const client = yt();
    const cache = new StateCache(client, store, { refreshIntervalMs: 60_000, healthFailureThreshold: 3 }, undefined, logger);
    return new ActionRunner(client, store, cache, undefined, logger);
  }

  const upcoming = (id: string, privacyStatus: string): youtube_v3.Schema$LiveBroadcast => ({
    id,
    snippet: {
      title: `Title of ${id}`,
      description: "",
      scheduledStartTime: new Date(Date.now() + HOUR).toISOString(),
    },
    status: { lifeCycleStatus: "ready", privacyStatus },
    contentDetails: { boundStreamId: "stream-main" },
  });

  const preset = (id: string, privacyStatus: Preset["privacyStatus"]): Preset => ({
    id,
    title: `Preset ${id}`,
    slug: "",
    description: "",
    privacyStatus,
    category: null,
    streamBoundId: null,
    titleFallback: null,
    descriptionFallback: null,
  });

  const prepared = (id: string): PreparedBroadcast => ({
    id,
    title: `Title of ${id}`,
    privacyStatus: "unlisted",
    scheduledStartTime: new Date(Date.now() + HOUR).toISOString(),
    streamId: "stream-main",
    watchUrl: `https://youtu.be/${id}`,
    createdAt: new Date(Date.now() - HOUR).toISOString(),
    presetId: null,
    airedAt: null,
    retiredAt: null,
    retiredReason: null,
  });

  /** An undo point on `bc1` that restores public: the operator had made it private. */
  async function publicUndoPoint(): Promise<string> {
    const capturedAt = new Date(Date.now() - 60_000).toISOString();
    await store.update((s) => {
      s.cache.undoSnapshot = {
        payload: { title: "Title of bc1", description: "", privacyStatus: "public" },
        label: "Title of bc1",
        capturedAt,
        targetId: "bc1",
        targetTitle: "Title of bc1",
      };
    });
    return capturedAt;
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "runner-public-"));
    store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
    await store.update((s) => {
      s.presets = [preset("show", "public"), preset("quiet", "unlisted")];
    });
    broadcasts = { bc1: upcoming("bc1", "private") };
    writes = [];
    logger = new Logger();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  describe("idle, with a target the app only inferred", () => {
    it("refuses a public preset whole: no title, no privacy, no undo point, no latch", async () => {
      await expect(runner().runPreset("show")).rejects.toMatchObject(refusal);
      expect(writes).toEqual([]);
      expect(broadcasts.bc1.snippet?.title).toBe("Title of bc1");
      expect(store.get().cache.undoSnapshot).toBeNull();
      expect(store.get().cache.pendingMetadata).toBeNull();
      expect(store.get().cache.activePresetId).toBeNull();
    });

    it("refuses the privacy key set to public, and its toggle from private", async () => {
      const r = runner();
      await expect(r.runPrivacy({ status: "public" })).rejects.toMatchObject(refusal);
      await expect(r.runPrivacy({})).rejects.toMatchObject(refusal);
      expect(writes).toEqual([]);
      expect(broadcasts.bc1.status?.privacyStatus).toBe("private");
    });

    it("refuses an update that sets public", async () => {
      await expect(runner().runUpdate({ title: "Tonight", privacyStatus: "public" })).rejects.toMatchObject(
        refusal,
      );
      expect(writes).toEqual([]);
    });

    it("refuses an Undo that would restore public, and keeps the point", async () => {
      const at = await publicUndoPoint();
      await expect(runner().runUndo()).rejects.toMatchObject(refusal);
      expect(writes).toEqual([]);
      expect(store.get().cache.undoSnapshot?.capturedAt).toBe(at);
    });

    it("refuses on the broadcast the app fell back to when the pin is gone", async () => {
      await store.update((s) => {
        s.targetPin = { id: "bc-deleted", label: "Deleted", pinnedAt: new Date().toISOString() };
      });
      await expect(runner().runPrivacy({ status: "public" })).rejects.toMatchObject(refusal);
      expect(writes).toEqual([]);
    });

    it("says the refusal on the activity feed as a refusal, not a failure", async () => {
      await expect(runner().runPrivacy({ status: "public" })).rejects.toMatchObject(refusal);
      const entry = logger.list().find((e) => e.code === "PUBLIC_NEEDS_NAMED_TARGET");
      expect(entry).toMatchObject({ level: "warn", category: "action", message: PUBLIC_NEEDS_NAMED_TARGET_MESSAGE });
    });

    it("leaves presses that make nothing public as they were", async () => {
      broadcasts.bc1 = upcoming("bc1", "unlisted");
      const r = runner();
      await r.runPreset("quiet");
      await r.runPrivacy({ status: "private" });
      // A toggle from unlisted goes to private, so it makes nothing public.
      broadcasts.bc1.status!.privacyStatus = "unlisted";
      await r.runPrivacy({});
      await r.runUpdate({ title: "Just a title" });
      // The Undo of that update restores private: nothing public either.
      await r.runUndo();
      expect(writes).toEqual([
        "update bc1 unlisted",
        "update bc1 private",
        "update bc1 private",
        "update bc1 private",
        "update bc1 private",
      ]);
    });
  });

  describe("idle, with a guessed target that is already public (a Studio-scheduled show)", () => {
    beforeEach(() => {
      broadcasts.bc1 = upcoming("bc1", "public");
    });

    it("lets a title fix and its Undo through: neither makes anything public", async () => {
      const r = runner();
      await r.runUpdate({ title: "Typo fixed" });
      await r.runUndo();
      expect(writes).toEqual(["update bc1 public", "update bc1 public"]);
      expect(broadcasts.bc1.snippet?.title).toBe("Title of bc1");
    });

    it("lets a public preset and privacy public through, as before", async () => {
      const r = runner();
      await r.runPreset("show");
      await r.runPrivacy({ status: "public" });
      expect(writes).toEqual(["update bc1 public", "update bc1 public"]);
      expect(broadcasts.bc1.snippet?.title).toBe("Preset show");
    });

    it("lets an Undo through whose point restores public onto it", async () => {
      await publicUndoPoint();
      await runner().runUndo();
      expect(writes).toEqual(["update bc1 public"]);
    });

    it("refuses once it has been made private: then public would make it public", async () => {
      const r = runner();
      await r.runPrivacy({ status: "private" });
      await expect(r.runUndo()).rejects.toMatchObject(refusal);
      await expect(r.runPreset("show")).rejects.toMatchObject(refusal);
      expect(writes).toEqual(["update bc1 private"]);
      expect(broadcasts.bc1.status?.privacyStatus).toBe("private");
    });
  });

  describe("idle, with a target the operator named", () => {
    it("goes ahead on the broadcast pinned on Broadcasts", async () => {
      broadcasts.bc2 = upcoming("bc2", "private");
      await store.update((s) => {
        s.targetPin = { id: "bc2", label: "Title of bc2", pinnedAt: new Date().toISOString() };
      });
      const r = runner();
      await r.runPrivacy({ status: "public" });
      await r.runPreset("show");
      expect(writes).toEqual(["update bc2 public", "update bc2 public"]);
    });

    it("goes ahead on the broadcast prepared here (Schedule, or prepare-and-go)", async () => {
      await store.update((s) => {
        s.preparedBroadcasts = [prepared("bc1")];
      });
      const r = runner();
      await r.runPrivacy({});
      expect(writes).toEqual(["update bc1 public"]);
    });

    it("goes ahead with an Undo that restores public onto the pinned broadcast", async () => {
      await publicUndoPoint();
      await store.update((s) => {
        s.targetPin = { id: "bc1", label: "Title of bc1", pinnedAt: new Date().toISOString() };
      });
      await runner().runUndo();
      expect(writes).toEqual(["update bc1 public"]);
    });

    it("still refuses when the prepared broadcast is another one than the target", async () => {
      // The app's prepared broadcast is bc2, but the ranking picks bc1 (bound, sooner).
      broadcasts.bc2 = { ...upcoming("bc2", "private"), status: { lifeCycleStatus: "created", privacyStatus: "private" } };
      broadcasts.bc2.snippet!.scheduledStartTime = new Date(Date.now() + 3 * HOUR).toISOString();
      await store.update((s) => {
        s.preparedBroadcasts = [prepared("bc2")];
      });
      await expect(runner().runPrivacy({ status: "public" })).rejects.toMatchObject(refusal);
      expect(writes).toEqual([]);
    });
  });

  describe("on air", () => {
    it("lets the operator go public a little after going live, as today", async () => {
      // Started unlisted off air (allowed: nothing public), then live, then the public key.
      const r = runner();
      await r.runPreset("quiet");
      broadcasts.bc1.status!.lifeCycleStatus = "live";
      await r.runPrivacy({ status: "public" });
      await r.runPreset("show");
      expect(writes).toEqual(["update bc1 unlisted", "update bc1 public", "update bc1 public"]);
    });

    it("lets an Undo restore public on the broadcast on air", async () => {
      await publicUndoPoint();
      broadcasts.bc1.status!.lifeCycleStatus = "live";
      await runner().runUndo();
      expect(writes).toEqual(["update bc1 public"]);
    });
  });

  describe("dashboard presses, which name their broadcast", () => {
    it("are unchanged: public on the target the operator was shown goes ahead", async () => {
      const r = runner();
      await r.runPrivacy({ status: "public", expectTargetId: "bc1" });
      await r.runPreset("show", {}, { expectTargetId: "bc1" });
      expect(writes).toEqual(["update bc1 public", "update bc1 public"]);
    });

    it("are unchanged for Undo: a public restore on the broadcast shown goes ahead", async () => {
      const at = await publicUndoPoint();
      await runner().runUndo({ expectTargetId: "bc1", expectUndoAt: at });
      expect(writes).toEqual(["update bc1 public"]);
    });

    it("get their own Undo when they join a Companion Undo refused for naming nothing", async () => {
      const at = await publicUndoPoint();
      const r = runner();
      const companion = r.runUndo();
      const dashboard = r.runUndo({ expectTargetId: "bc1", expectUndoAt: at });
      const [c, d] = await Promise.allSettled([companion, dashboard]);
      expect(c).toMatchObject({ status: "rejected", reason: refusal });
      expect(d.status).toBe("fulfilled");
      expect(writes).toEqual(["update bc1 public"]);
    });

    it("leave a Companion Undo that joins a refused dashboard Undo to the rule", async () => {
      const at = await publicUndoPoint();
      const r = runner();
      const dashboard = r.runUndo({ expectTargetId: "bc9", expectUndoAt: at });
      const companion = r.runUndo();
      const [d, c] = await Promise.allSettled([dashboard, companion]);
      expect(d).toMatchObject({ status: "rejected", reason: { code: "TARGET_CHANGED" } });
      expect(c).toMatchObject({ status: "rejected", reason: refusal });
      expect(writes).toEqual([]);
    });

    it("are still refused with TARGET_CHANGED first when the target moved", async () => {
      await expect(runner().runPrivacy({ status: "public", expectTargetId: "bc9" })).rejects.toMatchObject({
        code: "TARGET_CHANGED",
      });
      expect(writes).toEqual([]);
    });
  });
});
