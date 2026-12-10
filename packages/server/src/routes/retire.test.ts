import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import type { youtube_v3 } from "googleapis";
import { broadcastsRouter } from "./broadcasts.js";
import type { AppContext } from "./context.js";
import { JsonStore } from "../storage/jsonStore.js";
import { pinGoneFor } from "../core/pinGone.js";
import type { PreparedBroadcast } from "../storage/schema.js";

/** The channel, and a record of everything the routes asked it to do. */
interface FakeState {
  /** What `liveBroadcasts.list` knows about, by id. */
  channel: youtube_v3.Schema$LiveBroadcast[];
  deleted: string[];
  inserts: any[];
  deleteError?: unknown;
  listError?: unknown;
  insertError?: unknown;
}

function fakeYt(state: FakeState): youtube_v3.Youtube {
  return {
    liveBroadcasts: {
      list: async (params: any) => {
        if (state.listError) throw state.listError;
        const ids: string[] = params.id ?? [];
        return { data: { items: state.channel.filter((b) => ids.includes(b.id ?? "")) } };
      },
      delete: async (params: any) => {
        if (state.deleteError) throw state.deleteError;
        state.deleted.push(params.id);
        return { data: {} };
      },
      insert: async (params: any) => {
        state.inserts.push(params);
        if (state.insertError) throw state.insertError;
        return { data: { id: "new-1", ...(params.requestBody ?? {}) } };
      },
      bind: async (params: any) => ({ data: { id: params.id } }),
    },
    liveStreams: {
      insert: async () => {
        throw new Error("liveStreams.insert must never be called");
      },
    },
    videos: {
      list: async () => ({ data: { items: [{ snippet: { title: "t" } }] } }),
      update: async () => ({ data: {} }),
    },
  } as unknown as youtube_v3.Youtube;
}

const record = (over: Partial<PreparedBroadcast> = {}): PreparedBroadcast => ({
  id: "ours-1",
  title: "Friday night",
  privacyStatus: "public",
  // Long past due by the time these tests run their clock forward.
  scheduledStartTime: "2020-01-01T18:00:00.000Z",
  streamId: "stream-9",
  watchUrl: "https://www.youtube.com/watch?v=ours-1",
  createdAt: "2020-01-01T10:00:00.000Z",
  presetId: null,
  airedAt: null,
  retiredAt: null,
  retiredReason: null,
  intendedStreamId: null,
  ...over,
});

let dir: string;
let store: JsonStore;
let close: (() => Promise<void>) | null = null;
let logger: { push: ReturnType<typeof vi.fn> };
let audit: { record: ReturnType<typeof vi.fn> };
/** What the routes asked of the action queue: a task run through it, and the ids noted deleted. */
let runner: { queued: number; noted: string[] };

let events: { emitChange: ReturnType<typeof vi.fn> };

async function mount(state: FakeState) {
  logger = { push: vi.fn() };
  events = { emitChange: vi.fn() };
  audit = { record: vi.fn(async () => {}) };
  runner = { queued: 0, noted: [] };
  const ctx = {
    yt: fakeYt(state),
    store,
    logger,
    audit,
    cache: { refresh: vi.fn(async () => {}) },
    events,
    quota: { snapshot: () => ({ used: 0 }) },
    // A confirmed delete runs in the action queue; these tests are about the YouTube calls, and
    // the queue is covered against the real runner in api.integration.test.ts.
    runner: {
      runBroadcastDelete: (task: () => Promise<unknown>) => {
        runner.queued += 1;
        return task();
      },
      noteDeleted: (id: string) => {
        runner.noted.push(id);
      },
    },
  } as unknown as AppContext;
  const app = express();
  app.use(express.json());
  app.use("/api/dashboard/broadcasts", broadcastsRouter(ctx));
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, r));
  const { port } = server.address() as { port: number };
  close = () => new Promise<void>((r) => server.close(() => r()));
  return `http://127.0.0.1:${port}/api/dashboard/broadcasts`;
}

const del = (url: string, id: string, body?: unknown) =>
  fetch(`${url}/${id}`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "retire-"));
  store = new JsonStore(path.join(dir, "store.json"));
  await store.init();
  await store.update((s) => {
    s.defaults = { ...s.defaults, defaultCategory: null, defaultStreamBoundId: "stream-default" };
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await close?.();
  close = null;
  await fs.rm(dir, { recursive: true, force: true });
});

const idle = (id: string): youtube_v3.Schema$LiveBroadcast => ({
  id,
  snippet: { scheduledStartTime: "2020-01-01T18:00:00.000Z" },
  status: { lifeCycleStatus: "created" },
});

describe("POST /api/dashboard/broadcasts/retire", () => {
  it("retires an app-created, unused, past-due broadcast", async () => {
    await store.update((s) => {
      s.preparedBroadcasts = [record()];
    });
    const state: FakeState = { channel: [idle("ours-1")], deleted: [], inserts: [] };
    const url = await mount(state);

    const res = await fetch(`${url}/retire`, { method: "POST" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { retired: PreparedBroadcast[]; quotaUnits: number };
    expect(state.deleted).toEqual(["ours-1"]);
    expect(body.retired).toHaveLength(1);
    expect(body.quotaUnits).toBe(2);
  });

  // A tester's report: the sweep deleted broadcasts outside the action queue and never cleared a
  // go-live latch or undo point naming one, as a Delete press does. A latch for a deleted test
  // broadcast puts its title on the next broadcast YouTube starts on that key.
  it("deletes in the action queue and forgets the latch and undo point for what it deleted", async () => {
    const now = new Date().toISOString();
    await store.update((s) => {
      s.preparedBroadcasts = [record()];
      s.cache.pendingMetadata = { payload: { title: "TEST delete me" }, targetId: "ours-1", capturedAt: now, boundStreamId: "stream-9" };
      s.cache.undoSnapshot = { payload: { title: "Before" }, label: "Before", capturedAt: now, targetId: "ours-1" };
      s.cache.lastTargetId = "ours-1";
    });
    const state: FakeState = { channel: [idle("ours-1")], deleted: [], inserts: [] };
    const url = await mount(state);

    const res = await fetch(`${url}/retire`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(state.deleted).toEqual(["ours-1"]);
    expect(runner.queued).toBe(1);
    expect(runner.noted).toEqual(["ours-1"]);
    expect(store.get().cache.pendingMetadata).toBeNull();
    expect(store.get().cache.undoSnapshot).toBeNull();
    expect(store.get().cache.lastTargetId).toBeNull();
  });

  it("leaves a latch and undo point for another broadcast alone", async () => {
    const now = new Date().toISOString();
    await store.update((s) => {
      s.preparedBroadcasts = [record()];
      s.cache.pendingMetadata = { payload: { title: "Tonight" }, targetId: "tonight", capturedAt: now, boundStreamId: "stream-9" };
      s.cache.undoSnapshot = { payload: { title: "Before" }, label: "Before", capturedAt: now, targetId: "tonight" };
    });
    const url = await mount({ channel: [idle("ours-1")], deleted: [], inserts: [] });

    await fetch(`${url}/retire`, { method: "POST" });
    expect(store.get().cache.pendingMetadata?.targetId).toBe("tonight");
    expect(store.get().cache.undoSnapshot?.targetId).toBe("tonight");
  });

  it("forgets what waited for a broadcast the sweep found already gone from YouTube", async () => {
    const now = new Date().toISOString();
    await store.update((s) => {
      // Two records, so the read answers about one of them: a read that names none of the ids is
      // inconclusive, and the sweep stamps nothing gone on it.
      s.preparedBroadcasts = [record(), record({ id: "ours-2" })];
      s.cache.pendingMetadata = { payload: { title: "Gone" }, targetId: "ours-1", capturedAt: now, boundStreamId: "stream-9" };
    });
    const state: FakeState = { channel: [idle("ours-2")], deleted: [], inserts: [] };
    const url = await mount(state);

    await fetch(`${url}/retire`, { method: "POST" });
    expect(state.deleted).toEqual(["ours-2"]);
    expect(runner.noted.sort()).toEqual(["ours-1", "ours-2"]);
    expect(store.get().cache.pendingMetadata).toBeNull();
  });

  // A full disk: YouTube deleted the broadcast, then writing its record failed. The runner must
  // already know it is gone, or a latch naming it is applied to the next show on its key while
  // this process runs; and the operator is told it was deleted, not just that something failed.
  it("tells the runner about each deletion before the record write, so a full disk cannot skip it", async () => {
    const now = new Date().toISOString();
    await store.update((s) => {
      s.preparedBroadcasts = [record(), record({ id: "ours-2" })];
      s.cache.pendingMetadata = { payload: { title: "TEST delete me" }, targetId: "ours-1", capturedAt: now, boundStreamId: "stream-9" };
    });
    const state: FakeState = { channel: [idle("ours-1"), idle("ours-2")], deleted: [], inserts: [] };
    const url = await mount(state);
    store.update = async () => {
      throw new Error("ENOSPC: no space left on device, write");
    };

    const res = await fetch(`${url}/retire`, { method: "POST" });
    expect(res.status).toBeGreaterThanOrEqual(500);
    // The first delete landed, its write failed, and the sweep stopped there.
    expect(state.deleted).toEqual(["ours-1"]);
    expect(runner.noted).toEqual(["ours-1"]);
    const logged = logger.push.mock.calls.map(([e]) => (e as { message: string }).message);
    expect(logged.some((m) => /Deleted 1 broadcast from YouTube/.test(m) && /ENOSPC/.test(m))).toBe(true);
  });

  // The cleanup in the sweep's `finally` failing too (here: the feed itself throws) must not
  // replace the sweep's own error, which is the one the operator has to act on.
  it("answers with the sweep's own error when clearing what waited fails as well", async () => {
    const now = new Date().toISOString();
    await store.update((s) => {
      s.preparedBroadcasts = [record()];
      s.cache.pendingMetadata = { payload: { title: "TEST delete me" }, targetId: "ours-1", capturedAt: now, boundStreamId: "stream-9" };
    });
    const url = await mount({ channel: [idle("ours-1")], deleted: [], inserts: [] });
    logger.push.mockImplementation((e: { message: string }) => {
      if (/could not clear what was waiting/.test(e.message)) throw new Error("feed down");
    });
    store.update = async () => {
      throw new Error("ENOSPC: no space left on device, write");
    };

    const res = await fetch(`${url}/retire`, { method: "POST" });
    const body = (await res.json()) as { error: { message: string } };
    expect(body.error.message).toMatch(/ENOSPC/);
    expect(body.error.message).not.toMatch(/feed down/);
  });

  it("runs the sweep before a preparation in the action queue too", async () => {
    await store.update((s) => {
      s.preparedBroadcasts = [record()];
    });
    const url = await mount({ channel: [idle("ours-1")], deleted: [], inserts: [] });
    await fetch(`${url}/prepare`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Tonight", privacyStatus: "unlisted", scheduledStartTime: "2026-09-04T18:00:00.000Z" }),
    });
    expect(runner.queued).toBe(1);
    expect(runner.noted).toEqual(["ours-1"]);
  });

  // The guard issue 071 deliberately did *not* relax. An operator pressing Delete on a row they
  // chose may now remove anything on the channel; the unattended sweep may not, ever, because
  // nothing is there to be asked.
  it("never retires a broadcast the app did not create, whatever the channel holds", async () => {
    // Two past-due strays on the channel and no ownership record for either.
    const state: FakeState = {
      channel: [idle("studio-1"), idle("studio-2")],
      deleted: [],
      inserts: [],
    };
    const url = await mount(state);

    const res = await fetch(`${url}/retire`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(state.deleted).toEqual([]);
  });

  it("never retires one that aired", async () => {
    await store.update((s) => {
      s.preparedBroadcasts = [record()];
    });
    const state: FakeState = {
      channel: [
        {
          id: "ours-1",
          snippet: { actualStartTime: "2020-01-01T18:00:30.000Z" },
          status: { lifeCycleStatus: "complete" },
        },
      ],
      deleted: [],
      inserts: [],
    };
    const url = await mount(state);

    await fetch(`${url}/retire`, { method: "POST" });
    expect(state.deleted).toEqual([]);
    expect(store.get().preparedBroadcasts[0].airedAt).toBe("2020-01-01T18:00:30.000Z");
    expect(store.get().preparedBroadcasts[0].retiredAt).toBeNull();
  });

  it("records what was removed and why, where the operator can see it", async () => {
    await store.update((s) => {
      s.preparedBroadcasts = [record()];
    });
    const state: FakeState = { channel: [idle("ours-1")], deleted: [], inserts: [] };
    const url = await mount(state);

    await fetch(`${url}/retire`, { method: "POST" });

    const kept = store.get().preparedBroadcasts[0];
    expect(kept.retiredAt).not.toBeNull();
    expect(kept.retiredReason).toMatch(/never went to air/i);
    const logged = logger.push.mock.calls.map((c) => String(c[0].message)).join("\n");
    expect(logged).toContain("Friday night");
    expect(logged).toMatch(/never went to air/i);
  });
});

describe("DELETE /api/dashboard/broadcasts/:id", () => {
  beforeEach(async () => {
    await store.update((s) => {
      s.preparedBroadcasts = [record()];
    });
  });

  it("refuses without a confirmation, and says what the confirmation is for", async () => {
    const state: FakeState = { channel: [idle("ours-1")], deleted: [], inserts: [] };
    const url = await mount(state);

    const res = await del(url, "ours-1");
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: { code: string }; confirmation: any };
    expect(state.deleted).toEqual([]);
    // Names the broadcast, and warns that the shared link breaks — the harm that does not undo.
    expect(body.confirmation.question).toContain("Friday night");
    expect(body.confirmation.warning).toContain("https://www.youtube.com/watch?v=ours-1");
  });

  it("deletes on a confirmed press and records it", async () => {
    const state: FakeState = { channel: [idle("ours-1")], deleted: [], inserts: [] };
    const url = await mount(state);

    const res = await del(url, "ours-1", { confirm: true });
    expect(res.status).toBe(200);
    expect(state.deleted).toEqual(["ours-1"]);
    const kept = store.get().preparedBroadcasts[0];
    expect(kept.retiredAt).not.toBeNull();
    expect(kept.retiredReason).toMatch(/by hand|deleted/i);
    expect(logger.push).toHaveBeenCalled();
  });

  // Issue 071: the line is not who created the broadcast — it is whether a human is deciding.
  it("deletes a broadcast this app never made, once the operator has confirmed", async () => {
    const state: FakeState = { channel: [idle("studio-1")], deleted: [], inserts: [] };
    const url = await mount(state);

    const res = await del(url, "studio-1", { confirm: true });
    expect(res.status).toBe(200);
    expect(state.deleted).toEqual(["studio-1"]);
    const body = (await res.json()) as { retired: unknown; appCreated: boolean; quotaUnits: number };
    // No ownership record is invented for it: "Made here" is a record of what was made here.
    expect(body.retired).toBeNull();
    expect(body.appCreated).toBe(false);
    expect(store.get().preparedBroadcasts.map((p) => p.id)).toEqual(["ours-1"]);
    // One read to learn what it is and whether it has aired, plus the write.
    expect(body.quotaUnits).toBe(2);
  });

  // Tester report 4, item 5: "deleted a broadcast" entries in the audit log named no title. The
  // answer now says which broadcast went, so the trail can name it (audit/log.ts broadcastOf).
  it("names the deleted broadcast in its answer, made here or not", async () => {
    const state: FakeState = {
      channel: [{ ...idle("studio-1"), snippet: { title: "Parish AGM" } }],
      deleted: [],
      inserts: [],
    };
    const url = await mount(state);
    const res = await del(url, "studio-1", { confirm: true });
    const body = (await res.json()) as { deleted: { id: string; title: string } };
    expect(body.deleted).toEqual({ id: "studio-1", title: "Parish AGM" });
  });

  it("asks the question first for one it did not make, and says it cannot vouch for the link", async () => {
    const state: FakeState = {
      channel: [{ ...idle("studio-1"), snippet: { title: "Parish AGM" }, status: { lifeCycleStatus: "ready", privacyStatus: "public" } }],
      deleted: [],
      inserts: [],
    };
    const url = await mount(state);

    const res = await del(url, "studio-1");
    expect(res.status).toBe(409);
    expect(state.deleted).toEqual([]);
    const body = (await res.json()) as { confirmation: { question: string; warning: string } };
    expect(body.confirmation.question).toContain("Parish AGM");
    expect(body.confirmation.warning).toMatch(/did not create/i);
  });

  it("refuses an id the channel does not have at all", async () => {
    const state: FakeState = { channel: [], deleted: [], inserts: [] };
    const url = await mount(state);

    const res = await del(url, "nowhere-1", { confirm: true });
    expect(res.status).toBe(404);
    expect(state.deleted).toEqual([]);
    expect(((await res.json()) as any).error.message).toMatch(/not on this channel/i);
  });

  // The aired guard is about the artifact, not about ownership, so it applies to everything.
  it("refuses one it did not make that is on air, whatever the caller claims", async () => {
    const state: FakeState = {
      channel: [
        { id: "studio-1", snippet: { title: "Evensong" }, status: { lifeCycleStatus: "live" } },
      ],
      deleted: [],
      inserts: [],
    };
    const url = await mount(state);

    const res = await del(url, "studio-1", { confirm: true });
    expect(res.status).toBe(409);
    expect(state.deleted).toEqual([]);
    expect(((await res.json()) as any).error.message).toMatch(/recording/i);
  });

  it("clears the pin when the deleted broadcast was the target, and says so", async () => {
    await store.update((s) => {
      s.targetPin = { id: "studio-1", label: "Parish AGM", pinnedAt: "2026-01-01T00:00:00.000Z" };
    });
    const state: FakeState = { channel: [idle("studio-1")], deleted: [], inserts: [] };
    const url = await mount(state);

    const res = await del(url, "studio-1", { confirm: true });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).pinCleared).toBe(true);
    expect(store.get().targetPin).toBeNull();
    const logged = logger.push.mock.calls.map((c) => String(c[0].message)).join("\n");
    expect(logged).toMatch(/edit target/i);
    // LIV-10: every other tab hears it from the push, not only the caller from this reply.
    expect(pinGoneFor(store).read({ targetId: null, pinnedId: null })).toMatchObject({ id: "studio-1" });
  });

  // Review of #107: noted before the pin-clearing write, a snapshot built while that write was
  // persisting saw the old pin and wiped the notice for good. Noted only once the pin is cleared,
  // with a push of its own so every tab hears it.
  it("notes the deleted pin only once the pin is cleared, then pushes", async () => {
    await store.update((s) => {
      s.targetPin = { id: "studio-1", label: "Parish AGM", pinnedAt: "2026-01-01T00:00:00.000Z" };
    });
    const update = store.update.bind(store);
    const seenWhileWriting: unknown[] = [];
    vi.spyOn(store, "update").mockImplementation(async (...args: Parameters<JsonStore["update"]>) => {
      seenWhileWriting.push(pinGoneFor(store).read({ targetId: "studio-1", pinnedId: store.get().targetPin?.id ?? null }));
      return update(...args);
    });
    const state: FakeState = { channel: [idle("studio-1")], deleted: [], inserts: [] };
    const url = await mount(state);
    events.emitChange.mockImplementation(() => {
      expect(pinGoneFor(store).read({ targetId: "studio-1", pinnedId: null })).not.toBeNull();
    });

    await del(url, "studio-1", { confirm: true });

    expect(seenWhileWriting).toEqual([null]);
    expect(events.emitChange).toHaveBeenCalled();
    expect(pinGoneFor(store).read({ targetId: "studio-1", pinnedId: null })).toMatchObject({ id: "studio-1" });
  });

  it("notes nothing when the pin could not be cleared", async () => {
    await store.update((s) => {
      s.targetPin = { id: "studio-1", label: "Parish AGM", pinnedAt: "2026-01-01T00:00:00.000Z" };
    });
    vi.spyOn(store, "update").mockRejectedValue(new Error("ENOSPC"));
    const state: FakeState = { channel: [idle("studio-1")], deleted: [], inserts: [] };
    const url = await mount(state);

    const res = await del(url, "studio-1", { confirm: true });

    expect(((await res.json()) as any).pinCleared).toBe(false);
    expect(pinGoneFor(store).read({ targetId: "studio-1", pinnedId: null })).toBeNull();
  });

  it("leaves a pin on a different broadcast alone", async () => {
    await store.update((s) => {
      s.targetPin = { id: "other-1", label: "Other", pinnedAt: "2026-01-01T00:00:00.000Z" };
    });
    const state: FakeState = { channel: [idle("ours-1")], deleted: [], inserts: [] };
    const url = await mount(state);

    const res = await del(url, "ours-1", { confirm: true });
    expect(((await res.json()) as any).pinCleared).toBe(false);
    expect(store.get().targetPin?.id).toBe("other-1");
    expect(pinGoneFor(store).read({ targetId: null, pinnedId: null })).toBeNull();
  });

  it("refuses one that has been on air — deleting it would take the recording too", async () => {
    await store.update((s) => {
      s.preparedBroadcasts = [record({ airedAt: "2020-01-01T18:00:30.000Z" })];
    });
    const state: FakeState = { channel: [idle("ours-1")], deleted: [], inserts: [] };
    const url = await mount(state);

    const res = await del(url, "ours-1", { confirm: true });
    expect(res.status).toBe(409);
    expect(state.deleted).toEqual([]);
    expect(((await res.json()) as any).error.message).toMatch(/recording/i);
  });

  // The record's `airedAt` is stamped by the sweep, so a broadcast that went live an hour ago
  // still carries `null` there until one runs. The channel is the only thing that knows.
  it("refuses one it made that is on air now, though no sweep has stamped it", async () => {
    const state: FakeState = {
      channel: [{ id: "ours-1", snippet: {}, status: { lifeCycleStatus: "live" } }],
      deleted: [],
      inserts: [],
    };
    const url = await mount(state);

    const res = await del(url, "ours-1", { confirm: true });
    expect(res.status).toBe(409);
    expect(state.deleted).toEqual([]);
    expect(((await res.json()) as any).error.message).toMatch(/recording/i);
    expect(store.get().preparedBroadcasts[0].retiredAt).toBeNull();
  });

  // A record wrongly stamped gone must not strand a broadcast the channel still lists: that is
  // the dead end issue 071 exists to remove, arrived at from the other side.
  it("deletes one stamped retired that YouTube still has", async () => {
    await store.update((s) => {
      s.preparedBroadcasts = [record({ retiredAt: "2026-01-01T00:00:00.000Z" })];
    });
    const state: FakeState = { channel: [idle("ours-1")], deleted: [], inserts: [] };
    const url = await mount(state);

    const res = await del(url, "ours-1", { confirm: true });
    expect(res.status).toBe(200);
    expect(state.deleted).toEqual(["ours-1"]);
  });

  // Deleting the target is the operator's own doing, so the next refresh must not report the
  // change of target as "something else is creating broadcasts" (TARGET_DRIFT).
  it("forgets the last resolved target so the refresh does not call the deletion drift", async () => {
    await store.update((s) => {
      s.cache.lastTargetId = "ours-1";
    });
    const state: FakeState = { channel: [idle("ours-1")], deleted: [], inserts: [] };
    const url = await mount(state);

    const res = await del(url, "ours-1", { confirm: true });
    expect(res.status).toBe(200);
    expect(store.get().cache.lastTargetId).toBeNull();
  });

  it("charges the read it spends on a broadcast it made, as it does for one it did not", async () => {
    const state: FakeState = { channel: [idle("ours-1")], deleted: [], inserts: [] };
    const url = await mount(state);

    const res = await del(url, "ours-1", { confirm: true });
    expect(((await res.json()) as any).quotaUnits).toBe(2);
  });

  it("refuses one it already retired, when YouTube agrees it is gone", async () => {
    await store.update((s) => {
      s.preparedBroadcasts = [record({ retiredAt: "2026-01-01T00:00:00.000Z" })];
    });
    const state: FakeState = { channel: [], deleted: [], inserts: [] };
    const url = await mount(state);

    const res = await del(url, "ours-1", { confirm: true });
    expect(res.status).toBe(409);
    expect(state.deleted).toEqual([]);
  });
});

describe("POST /api/dashboard/broadcasts/prepare, with cleanup", () => {
  const prepare = (url: string) =>
    fetch(`${url}/prepare`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Tonight", privacyStatus: "unlisted", scheduledStartTime: "2026-09-04T18:00:00.000Z" }),
    });

  it("clears the ghosts before creating, so the insert is not the thing that finds the limit", async () => {
    await store.update((s) => {
      s.preparedBroadcasts = [record()];
    });
    const state: FakeState = { channel: [idle("ours-1")], deleted: [], inserts: [] };
    const url = await mount(state);

    const res = await prepare(url);
    expect(res.status).toBe(200);
    expect(state.deleted).toEqual(["ours-1"]);
    expect(state.inserts).toHaveLength(1);
    // The sweep's read and its delete are calls this press made, so the cost it reports has to
    // count them — otherwise the number on screen disagrees with the quota tracker.
    expect(((await res.json()) as any).quotaUnits).toBe(2 + 2);
  });

  it("still creates the broadcast when the sweep itself fails", async () => {
    await store.update((s) => {
      s.preparedBroadcasts = [record()];
    });
    const state: FakeState = {
      channel: [idle("ours-1")],
      deleted: [],
      inserts: [],
      listError: new Error("list is down"),
    };
    const url = await mount(state);

    const res = await prepare(url);
    expect(res.status).toBe(200);
    expect(state.inserts).toHaveLength(1);
  });

  it("names a full channel as a full channel, with the cleanup to do about it", async () => {
    const full: any = new Error("too many broadcasts");
    full.response = { status: 403, data: { error: { errors: [{ reason: "limitExceeded" }] } } };
    const state: FakeState = { channel: [], deleted: [], inserts: [], insertError: full };
    const url = await mount(state);

    const res = await prepare(url);
    // 409, not 502: the channel is in a state the operator can act on, not a server fault.
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("BROADCAST_LIMIT_REACHED");
    expect(body.error.message).toMatch(/delete/i);
  });
});
