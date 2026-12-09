import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import type { youtube_v3 } from "googleapis";
import { JsonStore } from "../storage/jsonStore.js";
import { StateCache } from "./stateCache.js";

/**
 * After a restart (review item 6). The runner refuses a latch or undo point for a broadcast it
 * deleted, but that set lives in memory: a store write that failed when the broadcast was deleted,
 * or a delete in Studio, leaves a latch naming a broadcast that no longer exists — and a latch
 * replays onto the next broadcast YouTube starts on its key. A refresh that read the whole channel
 * now drops them, and only then: a list cut short, or not read, proves nothing about what is gone.
 */
function channel(opts: {
  active?: youtube_v3.Schema$LiveBroadcast[];
  upcoming?: youtube_v3.Schema$LiveBroadcast[];
  /** Broadcasts a by-id read still finds (completed ones, say), beyond the two lists. */
  elsewhere?: youtube_v3.Schema$LiveBroadcast[];
  /** The upcoming list never ends: every page names a next one. */
  endless?: boolean;
}) {
  const active = opts.active ?? [];
  const upcoming = opts.upcoming ?? [];
  const all = [...active, ...upcoming, ...(opts.elsewhere ?? [])];
  const byId = vi.fn((ids: string[]) => all.filter((b) => ids.includes(b.id ?? "")));
  const list = vi.fn(async (params: { broadcastStatus?: string; id?: string[] }) => {
    if (params.id) return { data: { items: byId(params.id) } };
    if (params.broadcastStatus === "active") return { data: { items: active } };
    return { data: { items: upcoming, nextPageToken: opts.endless ? "more" : undefined } };
  });
  const yt = {
    liveBroadcasts: { list },
    liveStreams: { list: vi.fn(async () => ({ data: { items: [] } })) },
  } as unknown as youtube_v3.Youtube;
  return { yt, byId };
}

const tonight: youtube_v3.Schema$LiveBroadcast = {
  id: "tonight",
  snippet: { title: "Tonight", scheduledStartTime: new Date(Date.now() + 3_600_000).toISOString() },
  status: { lifeCycleStatus: "ready", privacyStatus: "unlisted" },
  contentDetails: { boundStreamId: "S1" },
};

describe("dropping what waited for a broadcast YouTube no longer has", () => {
  let dir: string;
  let store: JsonStore;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "forget-gone-"));
    store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const waitingFor = async (id: string) => {
    const now = new Date().toISOString();
    await store.update((s) => {
      s.cache.pendingMetadata = { payload: { title: "TEST delete me" }, targetId: id, capturedAt: now, boundStreamId: "S1" };
      s.cache.undoSnapshot = { payload: { title: "Before" }, label: "Before", capturedAt: now, targetId: id };
    });
  };
  const refresh = (yt: youtube_v3.Youtube) =>
    new StateCache(yt, store, { refreshIntervalMs: 60_000, healthFailureThreshold: 3 }).refresh();

  it("drops a latch and undo point whose broadcast is gone from YouTube", async () => {
    await waitingFor("deleted-in-studio");
    const { yt } = channel({ upcoming: [tonight] });
    await refresh(yt);
    expect(store.get().cache.pendingMetadata).toBeNull();
    expect(store.get().cache.undoSnapshot).toBeNull();
  });

  it("keeps them for a broadcast that has only left the lists (completed), not YouTube", async () => {
    await waitingFor("finished");
    const finished = { id: "finished", status: { lifeCycleStatus: "complete" } };
    const { yt } = channel({ upcoming: [tonight], elsewhere: [finished] });
    await refresh(yt);
    expect(store.get().cache.pendingMetadata?.targetId).toBe("finished");
    expect(store.get().cache.undoSnapshot?.targetId).toBe("finished");
  });

  it("keeps them for a broadcast still in the list, without asking again", async () => {
    await waitingFor("tonight");
    const { yt, byId } = channel({ upcoming: [tonight] });
    await refresh(yt);
    expect(store.get().cache.pendingMetadata?.targetId).toBe("tonight");
    // Only the target's own GET: nothing was missing, so nothing was looked up.
    expect(byId.mock.calls.every(([ids]) => ids.length === 1 && ids[0] === "tonight")).toBe(true);
  });

  it("keeps them when the upcoming list was cut short", async () => {
    await waitingFor("deleted-in-studio");
    const { yt } = channel({ upcoming: [tonight], endless: true });
    await refresh(yt);
    expect(store.get().cache.pendingMetadata?.targetId).toBe("deleted-in-studio");
  });

  it("keeps them while something is live, when the upcoming list is not read", async () => {
    await waitingFor("deleted-in-studio");
    const live = { ...tonight, id: "live-now", status: { lifeCycleStatus: "live", privacyStatus: "unlisted" } };
    const { yt } = channel({ active: [live] });
    await refresh(yt);
    expect(store.get().cache.pendingMetadata?.targetId).toBe("deleted-in-studio");
  });

  it("drops them on an empty channel too, once YouTube says the broadcast is gone", async () => {
    await waitingFor("deleted-in-studio");
    const { yt } = channel({});
    await refresh(yt);
    expect(store.get().cache.pendingMetadata).toBeNull();
  });
});
