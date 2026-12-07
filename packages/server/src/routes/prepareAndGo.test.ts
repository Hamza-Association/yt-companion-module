import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import type { youtube_v3 } from "googleapis";
import { prepareAndGoRouter } from "./prepareAndGo.js";
import type { AppContext } from "./context.js";
import { JsonStore } from "../storage/jsonStore.js";
import type { Preset, PreparedBroadcast } from "../storage/schema.js";

/**
 * POST /api/dashboard/broadcasts/prepare-and-go (PRD-18), against a fake channel. Nothing here
 * reaches YouTube; nothing here may ever delete a broadcast, so the fake's delete throws.
 */
const KEY = "stream-9";

interface Channel {
  active: youtube_v3.Schema$LiveBroadcast[];
  upcoming: youtube_v3.Schema$LiveBroadcast[];
  inserts: any[];
  binds: any[];
  updates: any[];
  /** What a read by id returns, when it should differ from the lists (it changed in between). */
  byId?: Record<string, youtube_v3.Schema$LiveBroadcast>;
  /** Resolves the in-flight insert, so a test can hold it open and press again. */
  holdInsert?: Promise<void>;
  insertError?: unknown;
  bindError?: unknown;
}

function fakeYt(ch: Channel): youtube_v3.Youtube {
  return {
    liveBroadcasts: {
      list: async (params: youtube_v3.Params$Resource$Livebroadcasts$List) => {
        if (params.broadcastStatus === "active") return { data: { items: ch.active } };
        if (params.broadcastStatus === "upcoming") return { data: { items: ch.upcoming } };
        if (params.id) {
          const ids = ([] as string[]).concat(params.id);
          const changed = ids.map((id) => ch.byId?.[id]).filter((b) => b !== undefined);
          if (changed.length > 0) return { data: { items: changed } };
          return { data: { items: [...ch.active, ...ch.upcoming].filter((b) => ids.includes(b.id ?? "")) } };
        }
        return { data: { items: [] } };
      },
      update: async (params: any) => {
        ch.updates.push(params);
        return { data: params.requestBody };
      },
      insert: async (params: any) => {
        ch.inserts.push(params);
        if (ch.holdInsert) await ch.holdInsert;
        if (ch.insertError) throw ch.insertError;
        return { data: { id: `new-${ch.inserts.length}`, ...(params.requestBody ?? {}) } };
      },
      bind: async (params: any) => {
        ch.binds.push(params);
        if (ch.bindError) throw ch.bindError;
        return { data: { id: params.id } };
      },
      delete: async () => {
        throw new Error("prepare-and-go must never delete a broadcast");
      },
    },
    videos: {
      list: async () => ({ data: { items: [{ snippet: { title: "t" } }] } }),
      update: async () => ({ data: {} }),
    },
  } as unknown as youtube_v3.Youtube;
}

const preset = (over: Partial<Preset> = {}): Preset => ({
  id: "friday",
  title: "Friday night",
  slug: "FRI",
  description: "Doors at 7",
  privacyStatus: "unlisted",
  category: null,
  streamBoundId: KEY,
  titleFallback: null,
  descriptionFallback: null,
  ...over,
});

const record = (id: string, over: Partial<PreparedBroadcast> = {}): PreparedBroadcast => ({
  id,
  title: "Prepared earlier",
  privacyStatus: "unlisted",
  scheduledStartTime: new Date().toISOString(),
  streamId: KEY,
  watchUrl: `https://www.youtube.com/watch?v=${id}`,
  createdAt: new Date().toISOString(),
  presetId: "friday",
  airedAt: null,
  retiredAt: null,
  retiredReason: null,
  ...over,
});

const bound = (id: string, title: string, privacyStatus = "unlisted"): youtube_v3.Schema$LiveBroadcast => ({
  id,
  snippet: { title, scheduledStartTime: new Date().toISOString() },
  status: { lifeCycleStatus: "ready", privacyStatus },
  contentDetails: { boundStreamId: KEY, enableAutoStart: true },
});

let dir: string;
let store: JsonStore;
let close: (() => Promise<void>) | null = null;

async function mount(ch: Channel) {
  const ctx = {
    yt: fakeYt(ch),
    store,
    logger: { push: vi.fn() },
    cache: { refresh: vi.fn(async () => {}) },
    audit: { record: vi.fn(async () => {}) },
    quota: { snapshot: () => ({ used: 0 }) },
  } as unknown as AppContext;
  const app = express();
  app.use(express.json());
  app.use("/api/dashboard/broadcasts/prepare-and-go", prepareAndGoRouter(ctx));
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, r));
  const { port } = server.address() as { port: number };
  close = () => new Promise<void>((r) => server.close(() => r()));
  return `http://127.0.0.1:${port}/api/dashboard/broadcasts/prepare-and-go`;
}

interface GoReply {
  go: { state: string; message: string; reused: boolean; broadcast: { id: string; title: string } | null };
  error?: { code: string; message: string };
}

const press = async (url: string, body: unknown = { presetId: "friday" }) => {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as GoReply };
};

const channel = (over: Partial<Channel> = {}): Channel => ({ active: [], upcoming: [], inserts: [], binds: [], updates: [], ...over });

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "prepare-and-go-"));
  store = new JsonStore(path.join(dir, "store.json"));
  await store.init();
  await store.update((s) => {
    s.presets = [preset()];
    s.defaults = { defaultCategory: null, defaultStreamBoundId: "stream-default" };
  });
});

afterEach(async () => {
  await close?.();
  close = null;
  await fs.rm(dir, { recursive: true, force: true });
});

describe("POST /api/dashboard/broadcasts/prepare-and-go", () => {
  it("creates and binds a broadcast from the preset when nothing of ours is on the key, and says OBS may start", async () => {
    const ch = channel();
    const url = await mount(ch);

    const { status, body } = await press(url);

    expect(status).toBe(200);
    expect(body.go).toMatchObject({ state: "ready", reused: false, broadcast: { id: "new-1", title: "Friday night" } });
    expect(ch.inserts).toHaveLength(1);
    expect(ch.inserts[0].requestBody.status.privacyStatus).toBe("unlisted");
    expect(ch.binds[0]).toMatchObject({ id: "new-1", streamId: KEY });
    // Ours from the moment it exists, so the sweep may clean it up and the next press reuses it.
    expect(store.get().preparedBroadcasts.map((p) => p.id)).toEqual(["new-1"]);
  });

  it("reuses the broadcast already prepared and bound, and creates nothing", async () => {
    await store.update((s) => {
      s.preparedBroadcasts = [record("ready-1")];
    });
    const ch = channel({ upcoming: [bound("ready-1", "Prepared earlier")] });
    const url = await mount(ch);

    const { status, body } = await press(url);

    expect(status).toBe(200);
    expect(body.go).toMatchObject({ state: "ready", reused: true, broadcast: { id: "ready-1" } });
    expect(ch.inserts).toHaveLength(0);
  });

  it("never creates two on a double press", async () => {
    let release!: () => void;
    const ch = channel({ holdInsert: new Promise<void>((r) => (release = r)) });
    const url = await mount(ch);

    const first = press(url);
    const second = press(url);
    // Both presses are in before the insert answers.
    await vi.waitFor(() => expect(ch.inserts).toHaveLength(1));
    release();
    const [a, b] = await Promise.all([first, second]);

    expect(ch.inserts).toHaveLength(1);
    expect(a.body.go.broadcast?.id).toBe("new-1");
    expect(b.body.go.broadcast?.id).toBe("new-1");

    // And a third press after both have finished reuses it, even before YouTube's list shows it.
    const third = await press(url);
    expect(ch.inserts).toHaveLength(1);
    expect(third.body.go).toMatchObject({ state: "ready", reused: true, broadcast: { id: "new-1" } });
  });

  it("never hands a press another press's answer when it asked for something different", async () => {
    // The press that asked for public may go ahead past a public leftover; the one that did not
    // must be refused. Joining the first would have given the second a `ready`, and OBS would
    // have started with a public broadcast nobody on that key chose.
    let release!: () => void;
    const ch = channel({
      upcoming: [bound("aEFaAs2qXvM", "Last week's show", "public")],
      holdInsert: new Promise<void>((r) => (release = r)),
    });
    const url = await mount(ch);

    const askedPublic = press(url, { presetId: "friday", privacyStatus: "public" });
    await vi.waitFor(() => expect(ch.inserts).toHaveLength(1));
    const didNotAsk = press(url, { presetId: "friday" });
    release();
    const [a, b] = await Promise.all([askedPublic, didNotAsk]);

    expect(a.body.go.state).toBe("ready");
    expect(b.status).toBe(409);
    expect(b.body.go.state).toBe("refused");
    expect(ch.inserts).toHaveLength(1);
  });

  it.each([
    ["template vars", { presetId: "friday", vars: { imam: "Sh. Saad" } }, { presetId: "friday", vars: { imam: "Sh. Omar" } }],
    [
      "explicit start times",
      { presetId: "friday", scheduledStartTime: "2026-12-07T19:00:00.000Z" },
      { presetId: "friday", scheduledStartTime: "2026-12-08T19:00:00.000Z" },
    ],
  ])("does not join presses whose %s differ: the second decides for itself", async (_what, first, second) => {
    let release!: () => void;
    const ch = channel({ holdInsert: new Promise<void>((r) => (release = r)) });
    const url = await mount(ch);

    const a = press(url, first);
    await vi.waitFor(() => expect(ch.inserts).toHaveLength(1));
    const b = press(url, second);
    release();
    const [ra, rb] = await Promise.all([a, b]);

    expect(ra.body.go).toMatchObject({ state: "ready", reused: false });
    // Its own decision, made once the first had finished: it finds that broadcast and says so,
    // rather than repeating the first press's "made it".
    expect(rb.body.go).toMatchObject({ state: "ready", reused: true, broadcast: { id: "new-1" } });
    expect(ch.inserts).toHaveLength(1);
  });

  describe("a broadcast of ours parked on the key with auto-start off", () => {
    const parked = (over: { privacy?: string; life?: string } = {}): youtube_v3.Schema$LiveBroadcast => ({
      id: "sun",
      snippet: { title: "Sunday", scheduledStartTime: new Date(Date.now() + 5 * 60_000).toISOString() },
      status: { lifeCycleStatus: over.life ?? "ready", privacyStatus: over.privacy ?? "unlisted" },
      contentDetails: { boundStreamId: KEY, enableAutoStart: false, enableDvr: true },
    });
    const ours = () =>
      store.update((s) => {
        s.preparedBroadcasts = [record("sun", { title: "Sunday", presetId: "friday" })];
      });

    it("is woken: auto-start back on through the guarded write, same id and link, no new broadcast", async () => {
      await ours();
      const ch = channel({ upcoming: [parked()] });
      const url = await mount(ch);

      const { status, body } = await press(url);

      expect(status).toBe(200);
      expect(body.go).toMatchObject({ state: "ready", reused: true, broadcast: { id: "sun" } });
      expect((body.go.broadcast as { watchUrl?: string }).watchUrl).toBe("https://www.youtube.com/watch?v=sun");
      expect(ch.inserts).toHaveLength(0);
      expect(ch.updates).toHaveLength(1);
      const sent = ch.updates[0].requestBody as youtube_v3.Schema$LiveBroadcast;
      expect(sent.id).toBe("sun");
      expect(sent.contentDetails?.enableAutoStart).toBe(true);
      // The rest of the setup is re-sent as it was, not reset.
      expect(sent.contentDetails?.enableDvr).toBe(true);
      expect(sent.snippet?.title).toBe("Sunday");
    });

    it("is not woken when it turned public and nothing asked for public: refused, nothing written", async () => {
      await ours();
      const ch = channel({ upcoming: [parked({ privacy: "public" })] });
      const url = await mount(ch);

      const { status, body } = await press(url);

      expect(status).toBe(409);
      expect(body.go.state).toBe("refused");
      expect(ch.updates).toHaveLength(0);
      expect(ch.inserts).toHaveLength(0);
    });

    it.each([
      ["turned public", { status: { lifeCycleStatus: "ready", privacyStatus: "public" } }],
      ["moved to another key", { contentDetails: { boundStreamId: "stream-other", enableAutoStart: false } }],
    ])("is not woken when the fresh read shows it %s since the list: refused, nothing written", async (_what, change) => {
      await ours();
      const ch = channel({ upcoming: [parked()], byId: { sun: { ...parked(), ...change } } });
      const url = await mount(ch);

      const { status, body } = await press(url);

      expect(status).toBe(409);
      expect(body.go.state).toBe("refused");
      expect(body.go.message).toContain("Sunday");
      expect(ch.updates).toHaveLength(0);
      expect(ch.inserts).toHaveLength(0);
    });

    it("fails, writing nothing, when YouTube has its setup locked", async () => {
      await ours();
      const ch = channel({ upcoming: [parked({ life: "testing" })] });
      const url = await mount(ch);

      const { status, body } = await press(url);

      expect(status).toBe(409);
      expect(body.go.state).toBe("failed");
      expect(body.go.message).toContain("Sunday");
      expect(ch.updates).toHaveLength(0);
      expect(ch.inserts).toHaveLength(0);
    });
  });

  it("answers failed, rather than leaving the press hanging, when something past YouTube throws", async () => {
    // An ineligible channel makes the route note riding mode in the store; a store that cannot be
    // written then throws out of the handler. Unanswered, the Companion group would wait on
    // `working` forever, and every press after it would join the one that never ends.
    const ch = channel({
      insertError: Object.assign(new Error("Live streaming is not enabled"), {
        response: { status: 403, data: { error: { errors: [{ reason: "liveStreamingNotEnabled" }] } } },
      }),
    });
    const url = await mount(ch);
    vi.spyOn(store, "update").mockRejectedValue(new Error("disk full"));

    const answer = await Promise.race([
      press(url),
      new Promise<null>((r) => setTimeout(() => r(null), 2000)),
    ]);

    expect(answer).not.toBeNull();
    expect(answer!.body.go.state).toBe("failed");
    // YouTube's refusal is the answer, not the disk error behind it.
    expect(answer!.body.error?.code).toBe("LIVE_NOT_ELIGIBLE");
    // And the next press is not stuck behind it.
    const next = await Promise.race([press(url), new Promise<null>((r) => setTimeout(() => r(null), 2000))]);
    expect(next?.body.go.state).toBe("failed");
  });

  it("refuses, and creates nothing, when Studio has left a public auto-start broadcast on the key", async () => {
    const ch = channel({ upcoming: [bound("aEFaAs2qXvM", "Last week's show", "public")] });
    const url = await mount(ch);

    const { status, body } = await press(url);

    expect(status).toBe(409);
    expect(body.go.state).toBe("refused");
    expect(body.error?.code).toBe("GO_REFUSED");
    expect(body.go.message).toContain("Last week's show");
    expect(ch.inserts).toHaveLength(0);
  });

  it("refuses a press that would create a public broadcast nobody chose", async () => {
    // No preset and no privacy: the app's own fallback is public (issue 074), which is fine for a
    // deliberate Prepare on the dashboard and not for a key that also starts OBS.
    const ch = channel();
    const url = await mount(ch);

    const { status, body } = await press(url, { title: "Ad-hoc show", streamId: KEY });

    expect(status).toBe(409);
    expect(body.go.state).toBe("refused");
    expect(ch.inserts).toHaveLength(0);
  });

  it("creates a public broadcast when the press asks for public", async () => {
    const ch = channel();
    const url = await mount(ch);

    const { status, body } = await press(url, { title: "Ad-hoc show", streamId: KEY, privacyStatus: "public" });

    expect(status).toBe(200);
    expect(body.go.state).toBe("ready");
    expect(ch.inserts[0].requestBody.status.privacyStatus).toBe("public");
  });

  it("says do not start OBS when the bind fails, and keeps the record so the broadcast can be cleaned up", async () => {
    const ch = channel({ bindError: { response: { status: 500 } } });
    const url = await mount(ch);

    const { status, body } = await press(url);

    expect(status).toBe(502);
    expect(body.go.state).toBe("failed");
    expect(store.get().preparedBroadcasts.map((p) => p.id)).toEqual(["new-1"]);
  });

  it("says do not start OBS when YouTube refuses the insert", async () => {
    const ch = channel({
      insertError: { response: { status: 403, data: { error: { errors: [{ reason: "userBroadcastsExceedLimit" }] } } } },
    });
    const url = await mount(ch);

    const { status, body } = await press(url);

    expect(status).toBe(409);
    expect(body.go.state).toBe("failed");
    expect(body.error?.code).toBe("BROADCAST_LIMIT_REACHED");
  });

  it("calls a broadcast already on air on the key ready, without creating anything", async () => {
    const live = { ...bound("on-air-1", "Tonight"), status: { lifeCycleStatus: "live", privacyStatus: "unlisted" } };
    const ch = channel({ active: [live] });
    const url = await mount(ch);

    const { status, body } = await press(url);

    expect(status).toBe(200);
    expect(body.go).toMatchObject({ state: "ready", broadcast: { id: "on-air-1" } });
    expect(ch.inserts).toHaveLength(0);
  });

  it("refuses with no key to go live on", async () => {
    await store.update((s) => {
      s.presets = [preset({ streamBoundId: null })];
      s.defaults = { defaultCategory: null, defaultStreamBoundId: null };
    });
    const ch = channel();
    const url = await mount(ch);

    const { status, body } = await press(url);

    expect(status).toBe(400);
    expect(body.go.state).toBe("refused");
    expect(ch.inserts).toHaveLength(0);
  });
});
