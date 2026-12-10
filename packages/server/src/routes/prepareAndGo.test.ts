import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import type { youtube_v3 } from "googleapis";
import { prepareAndGoRouter } from "./prepareAndGo.js";
import { auditTrail } from "../audit/middleware.js";
import type { Auth } from "../auth/actor.js";
import type { AuditLog } from "../audit/log.js";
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
  /** Refuse any insert that asks for a latency, as YouTube does for one a channel cannot have. */
  refuseLatency?: boolean;
  bindError?: unknown;
  updateError?: unknown;
  /** Refuse the update of this one broadcast only. */
  updateErrorFor?: string;
  /** Lay each update over the listed broadcast, so a later press sees what the earlier one wrote. */
  applyUpdates?: boolean;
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
        if (ch.updateError) throw ch.updateError;
        if (ch.updateErrorFor && params.requestBody?.id === ch.updateErrorFor) throw { response: { status: 500 } };
        if (ch.applyUpdates) {
          const body = params.requestBody as youtube_v3.Schema$LiveBroadcast;
          ch.upcoming = ch.upcoming.map((b) =>
            b.id !== body.id
              ? b
              : {
                  ...b,
                  snippet: { ...b.snippet, ...body.snippet },
                  // An omitted privacyStatus keeps its value, as the update reference says.
                  status: { ...b.status, ...body.status },
                  contentDetails: { ...b.contentDetails, ...body.contentDetails },
                },
          );
        }
        return { data: params.requestBody };
      },
      insert: async (params: any) => {
        ch.inserts.push(params);
        if (ch.holdInsert) await ch.holdInsert;
        if (ch.insertError) throw ch.insertError;
        if (ch.refuseLatency && params.requestBody?.contentDetails?.latencyPreference) {
          throw { response: { status: 400, data: { error: { errors: [{ reason: "invalidLatencyPreferenceOptions" }] } } } };
        }
        const made = { id: `new-${ch.inserts.length}`, ...(params.requestBody ?? {}) };
        if (ch.applyUpdates) {
          ch.upcoming.push({ ...made, status: { ...made.status, lifeCycleStatus: "ready" } });
        }
        return { data: made };
      },
      bind: async (params: any) => {
        ch.binds.push(params);
        if (ch.bindError) throw ch.bindError;
        if (ch.applyUpdates) {
          ch.upcoming = ch.upcoming.map((b) =>
            b.id === params.id ? { ...b, contentDetails: { ...b.contentDetails, boundStreamId: params.streamId } } : b,
          );
        }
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
  keepStream: false,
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
  intendedStreamId: null,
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

let logged: ReturnType<typeof vi.fn>;
let audited: ReturnType<typeof vi.fn>;
let refreshed: ReturnType<typeof vi.fn>;

async function mount(ch: Channel) {
  logged = vi.fn();
  audited = vi.fn();
  refreshed = vi.fn(async () => {});
  const ctx = {
    yt: fakeYt(ch),
    store,
    logger: { push: logged },
    cache: { refresh: refreshed },
    audit: { record: vi.fn(async () => {}) },
    quota: { snapshot: () => ({ used: 0 }) },
    // The sweep before a preparation runs in the action queue; a pass-through queue here.
    runner: { runBroadcastDelete: (task: () => Promise<unknown>) => task(), noteDeleted: () => {} },
  } as unknown as AppContext;
  const app = express();
  app.use(express.json());
  app.use(
    auditTrail({
      audit: { record: audited } as unknown as AuditLog,
      auth: { callerOf: () => null } as unknown as Auth,
    }),
  );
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
    s.defaults = { ...s.defaults, defaultCategory: null, defaultStreamBoundId: "stream-default" };
  });
});

afterEach(async () => {
  vi.useRealTimers();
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
    expect(store.get().preparedBroadcasts[0]).toMatchObject({ streamId: KEY, intendedStreamId: KEY });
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

  // CMP-09 step 7 (QA 2026-12-10): two leftovers were listed, and the advice said "Delete it".
  it.each([
    [[bound("aaa", "Live stream", "unlisted")], "Delete it on the Broadcasts page to be sure."],
    [
      [bound("aaa", "Live stream", "unlisted"), bound("bbb", "Old talk", "private")],
      "Delete them on the Broadcasts page to be sure.",
    ],
  ])("names the leftovers left on the key, and asks for each to be deleted in the right number (%#)", async (upcoming, advice) => {
    // Under Refuse: under Use the soonest a leftover starting before the new one refuses the press
    // (the next test).
    await store.update((s) => {
      s.defaults.sharedKeyPolicy = "refuse";
    });
    const ch = channel({ upcoming });
    const url = await mount(ch);

    const { body } = await press(url);

    expect(body.go.state).toBe("ready");
    expect(body.go.message).toContain("Also on this key, starting on its own:");
    expect(body.go.message.endsWith(` YouTube decides which one airs. ${advice}`)).toBe(true);
  });

  // The #110 second review: under Use the soonest the target ranks a broadcast this app did not
  // make, starting on the key before ours, first, since OBS starting airs it. A press that went
  // ahead would air one broadcast and edit another.
  it("refuses under Use the soonest when a broadcast this app did not make starts first on the key, and writes nothing", async () => {
    const ch = channel({ upcoming: [bound("aaa", "Live stream", "unlisted")] });
    const url = await mount(ch);

    const { status, body } = await press(url);

    expect(status).toBe(409);
    expect(body.go.state).toBe("refused");
    expect(body.go.message).toMatch(
      /^Not going live: “⁨Live stream⁩” \(starts [^)]+\), not made by this app, starts first on this key and would air when OBS starts\. Delete it on the Broadcasts page, or edit it there and untick Start when the encoder starts, then press again\.$/,
    );
    expect(ch.inserts).toHaveLength(0);
    expect(ch.updates).toHaveLength(0);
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
    // have started with a public broadcast nobody on that key chose. Under Refuse, where a leftover
    // is named rather than refused for starting first.
    await store.update((s) => {
      s.defaults.sharedKeyPolicy = "refuse";
    });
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

  // The setting "Two or more prepared broadcasts on one key": a lecture due in 10 minutes and a
  // prayer due in 70, both ours, both on the key with auto-start on.
  describe("two of ours waiting on the key", () => {
    const at = (id: string, title: string, minutes: number, privacyStatus = "unlisted"): youtube_v3.Schema$LiveBroadcast => ({
      ...bound(id, title, privacyStatus),
      snippet: { title, scheduledStartTime: new Date(Date.now() + minutes * 60_000).toISOString() },
    });
    const lecture = at("lecture", "Lecture", 10);
    const prayer = at("prayer", "Prayer", 70);
    const ours = (policy?: "soonest" | "refuse") =>
      store.update((s) => {
        if (policy) s.defaults.sharedKeyPolicy = policy;
        s.preparedBroadcasts = [record("lecture", { title: "Lecture" }), record("prayer", { title: "Prayer" })];
      });

    it("goes with the soonest by default, and the answer and the activity name the other", async () => {
      await ours();
      const ch = channel({ upcoming: [prayer, lecture] });
      const url = await mount(ch);

      const { status, body } = await press(url);

      expect(status).toBe(200);
      expect(body.go).toMatchObject({ state: "ready", reused: true, broadcast: { id: "lecture" } });
      expect(body.go.message).toMatch(/^Going live on “⁨Lecture⁩”, prepared earlier\. Starting OBS airs it\. It is the soonest of 2/);
      expect(body.go.message).toContain("“⁨Prayer⁩”");
      expect(body.go.message).toContain("also waits on this key and will start on its own when OBS starts after this one ends.");
      expect(ch.inserts).toHaveLength(0);
      expect(logged).toHaveBeenCalledWith(expect.objectContaining({ level: "warn", message: `Prepare and go: ${body.go.message}` }));
    });

    it("refuses under Refuse, and writes nothing", async () => {
      await ours("refuse");
      const ch = channel({ upcoming: [prayer, lecture] });
      const url = await mount(ch);

      const { status, body } = await press(url);

      expect(status).toBe(409);
      expect(body.go.state).toBe("refused");
      expect(body.go.message).toMatch(/so this press will not guess/);
      expect(ch.inserts).toHaveLength(0);
      expect(ch.updates).toHaveLength(0);
    });

    it("still refuses a public leftover on the key under Use the soonest", async () => {
      await ours("soonest");
      const ch = channel({ upcoming: [prayer, lecture, bound("studio", "Studio leftover", "public")] });
      const url = await mount(ch);

      const { status, body } = await press(url);

      expect(status).toBe(409);
      expect(body.go.state).toBe("refused");
      expect(body.go.message).toContain("Studio leftover");
      expect(ch.inserts).toHaveLength(0);
      expect(ch.updates).toHaveLength(0);
    });
  });

  // The #110 review's P6: the Friday button finds only Sunday's public broadcast on the key.
  it("refuses to reuse a public broadcast another preset prepared, naming it and both presets, and writes nothing", async () => {
    await store.update((s) => {
      s.presets = [preset(), preset({ id: "sunday", title: "Sunday tafsir", slug: "SUN", privacyStatus: "public" })];
      s.preparedBroadcasts = [record("sun", { title: "Sunday tafsir", privacyStatus: "public", presetId: "sunday" })];
    });
    const ch = channel({ upcoming: [bound("sun", "Sunday tafsir", "public")] });
    const url = await mount(ch);

    const { status, body } = await press(url);

    expect(status).toBe(409);
    expect(body.go.state).toBe("refused");
    expect(body.go.message).toMatch(
      /^Not going live: “⁨Sunday tafsir⁩” is public and is the broadcast on this key, but it was prepared from the preset “⁨Sunday tafsir⁩”, and this press is for the preset “⁨Friday night⁩”, which did not ask for public\./,
    );
    expect(ch.inserts).toHaveLength(0);
    expect(ch.updates).toHaveLength(0);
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

  describe("a broadcast of ours on the key whose start is far off (Sunday's, made early for its link)", () => {
    const FRIDAY_PRESS = "2026-12-11T18:55:00Z";
    const SUNDAY_START = "2026-12-13T17:00:00Z";
    const sunday = (over: Partial<youtube_v3.Schema$LiveBroadcast> = {}): youtube_v3.Schema$LiveBroadcast => ({
      id: "sun",
      snippet: { title: "Sunday tafsir", description: "Link shared on Tuesday", scheduledStartTime: SUNDAY_START },
      status: { lifeCycleStatus: "ready", privacyStatus: "unlisted", selfDeclaredMadeForKids: false },
      contentDetails: { boundStreamId: KEY, enableAutoStart: true, enableDvr: true },
      ...over,
    });
    const oursSunday = () =>
      store.update((s) => {
        s.presets = [preset(), preset({ id: "sunday", title: "Sunday tafsir", slug: "SUN" })];
        s.preparedBroadcasts = [
          record("sun", {
            title: "Sunday tafsir",
            scheduledStartTime: SUNDAY_START,
            createdAt: "2026-12-08T10:00:00Z",
            presetId: "sunday",
          }),
        ];
      });
    const at = (iso: string) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(iso));
    };
    /** Ours on the key that would start when OBS does: never more than one after a press. */
    const startingOnTheirOwn = (ch: Channel) =>
      ch.upcoming.filter(
        (b) =>
          b.contentDetails?.boundStreamId === KEY &&
          b.contentDetails?.enableAutoStart === true &&
          store.get().preparedBroadcasts.some((r) => r.id === b.id),
      );
    const parkUpdates = (ch: Channel) =>
      ch.updates.filter((u) => u.requestBody.id === "sun" && u.requestBody.contentDetails?.enableAutoStart === false);

    it("Friday's press sets Sunday's aside, auto-start off and nothing else, then makes Friday's own", async () => {
      at(FRIDAY_PRESS);
      await oursSunday();
      const ch = channel({ upcoming: [sunday()] });
      const url = await mount(ch);

      const { status, body } = await press(url);

      expect(status).toBe(200);
      expect(body.go).toMatchObject({ state: "ready", reused: false, broadcast: { id: "new-1", title: "Friday night" } });
      expect(ch.inserts).toHaveLength(1);
      expect(ch.updates).toHaveLength(1);
      const sent = ch.updates[0].requestBody as youtube_v3.Schema$LiveBroadcast;
      expect(sent.id).toBe("sun");
      expect(sent.contentDetails?.enableAutoStart).toBe(false);
      // Nothing else on it moves: its title, time, description, key and setup go back as read.
      expect(sent.snippet).toMatchObject({
        title: "Sunday tafsir",
        description: "Link shared on Tuesday",
        scheduledStartTime: SUNDAY_START,
      });
      expect(sent.contentDetails).toMatchObject({ boundStreamId: KEY, enableDvr: true });
      expect(sent.status?.selfDeclaredMadeForKids).toBe(false);
      // Its link is the same broadcast id, and nothing was deleted (the fake's delete throws).
      expect(store.get().preparedBroadcasts.find((p) => p.id === "sun")?.watchUrl).toBe(
        "https://www.youtube.com/watch?v=sun",
      );
    });

    it("never writes privacy on the broadcast it sets aside", async () => {
      // Left out, it keeps its value (the update reference: "Omitting status.privacyStatus
      // preserves its existing value"), so setting one aside can never make anything public.
      at(FRIDAY_PRESS);
      await oursSunday();
      const ch = channel({ upcoming: [sunday()] });
      const url = await mount(ch);

      await press(url);

      const sent = parkUpdates(ch)[0].requestBody as youtube_v3.Schema$LiveBroadcast;
      expect(sent.status).toBeDefined();
      expect(sent.status).not.toHaveProperty("privacyStatus");
    });

    it("says so in go_message, short: the title and its start, and logs a warning in the activity feed", async () => {
      at(FRIDAY_PRESS);
      await oursSunday();
      const ch = channel({ upcoming: [sunday()] });
      const url = await mount(ch);

      const { body } = await press(url);

      expect(body.go.message).toBe(
        "Prepared “⁨Friday night⁩” and attached it to the key. Starting OBS airs it. Set aside “⁨Sunday tafsir⁩” (Sun 13 Dec 17:00 UTC): auto-start off, link kept.",
      );
      const entries = logged.mock.calls.map(([e]) => e as { level: string; category: string; message: string });
      const setAside = entries.find((e) => e.message.startsWith("Prepare and go set aside"));
      expect(setAside).toMatchObject({ level: "warn", category: "action" });
      expect(setAside?.message).toContain("Sunday tafsir");
      expect(setAside?.message).toContain("Sun 13 Dec 17:00 UTC");
    });

    it("names what it set aside in the audit entry for the press", async () => {
      at(FRIDAY_PRESS);
      await oursSunday();
      const ch = channel({ upcoming: [sunday()] });
      const url = await mount(ch);

      await press(url);

      await vi.waitFor(() => expect(audited).toHaveBeenCalled());
      expect(audited.mock.calls[0][0]).toMatchObject({
        action: "went live, setting aside a broadcast prepared for another show",
        target: "sun",
        notable: false,
      });
    });

    it("makes tonight's first, so a refused insert leaves Sunday's auto-start on", async () => {
      // A channel YouTube will not let create broadcasts is noted as riding. Had Sunday's been set
      // aside first, the next press (riding, so it reuses) would find nothing that airs.
      at(FRIDAY_PRESS);
      await oursSunday();
      const ch = channel({
        upcoming: [sunday()],
        insertError: { response: { status: 403, data: { error: { errors: [{ reason: "liveStreamingNotEnabled" }] } } } },
      });
      const url = await mount(ch);

      const { body } = await press(url);

      expect(body.go.state).toBe("failed");
      expect(ch.inserts).toHaveLength(1);
      expect(ch.updates).toHaveLength(0);
    });

    it("refuses before making anything when YouTube will not let Sunday's setup change", async () => {
      // Checked first: had tonight's been made, it and Sunday's would both start when OBS does.
      at(FRIDAY_PRESS);
      await oursSunday();
      const ch = channel({
        upcoming: [sunday({ status: { lifeCycleStatus: "testing", privacyStatus: "unlisted" } })],
        applyUpdates: true,
      });
      const url = await mount(ch);

      const { status, body } = await press(url);

      expect(status).toBe(409);
      expect(body.go.state).toBe("refused");
      expect(body.go.message).toBe(
        "Not going live: “⁨Sunday tafsir⁩” (Sun 13 Dec 17:00 UTC) starts on its own when OBS does, and YouTube will not change its setup now. The encoder is bound and previewing, so YouTube has already committed the setup. Stop the encoder to change it. Then press again.",
      );
      expect(ch.inserts).toHaveLength(0);
      expect(ch.updates).toHaveLength(0);
      expect(startingOnTheirOwn(ch).map((b) => b.id)).toEqual(["sun"]);
    });

    it("turns tonight's auto-start off too when Sunday's set-aside fails after the insert, so two cannot air", async () => {
      at(FRIDAY_PRESS);
      await oursSunday();
      const ch = channel({ upcoming: [sunday()], applyUpdates: true, updateErrorFor: "sun" });
      const url = await mount(ch);

      const { status, body } = await press(url);

      expect(status).toBe(502);
      // Anything but ready leaves OBS alone (the Companion group's If).
      expect(body.go.state).toBe("failed");
      expect(body.go.message).toBe(
        "Not going live: “⁨Sunday tafsir⁩” (Sun 13 Dec 17:00 UTC) could air instead, and its auto-start could not be turned off. Tonight's “⁨Friday night⁩” was made with its auto-start off too, so nothing will air until this is fixed. Untick Start when the encoder starts on “⁨Sunday tafsir⁩” on the Broadcasts page, then press again.",
      );
      expect(ch.inserts).toHaveLength(1);
      // Kept, never deleted (the fake's delete throws), and not starting on its own.
      expect(ch.upcoming.find((b) => b.id === "new-1")?.contentDetails?.enableAutoStart).toBe(false);
      expect(ch.upcoming.find((b) => b.id === "new-1")?.status?.privacyStatus).toBe("unlisted");
      expect(startingOnTheirOwn(ch).length).toBeLessThanOrEqual(1);
      // Once after the insert, and again once tonight's was parked, so the rail shows it off.
      expect(refreshed).toHaveBeenCalledTimes(2);
    });

    it("logs why when tonight's cannot be parked because YouTube has its setup locked", async () => {
      at(FRIDAY_PRESS);
      await oursSunday();
      const lockedTonight: youtube_v3.Schema$LiveBroadcast = {
        id: "new-1",
        snippet: { title: "Friday night", scheduledStartTime: FRIDAY_PRESS },
        status: { lifeCycleStatus: "testing", privacyStatus: "unlisted" },
        contentDetails: { boundStreamId: KEY, enableAutoStart: true },
      };
      const ch = channel({ upcoming: [sunday()], applyUpdates: true, updateErrorFor: "sun", byId: { "new-1": lockedTonight } });
      const url = await mount(ch);

      const { body } = await press(url);

      expect(body.go.state).toBe("failed");
      expect(body.go.message).toContain("also starts on its own, so do not start OBS");
      const entries = logged.mock.calls.map(([e]) => e as { level: string; message: string });
      expect(
        entries.find((e) => e.message.startsWith("Could not turn off auto-start on “⁨Friday night⁩”")),
      ).toMatchObject({ level: "warn", message: expect.stringContaining("The encoder is bound and previewing") });
    });

    it("reuses its own broadcast on a repeat press with the same explicit start, rather than make another", async () => {
      // A Companion key set to 19:30: pressed at 13:00 it made one; pressed again at 13:05 that one
      // is far off, and must not be set aside with a second made in its place.
      at("2026-12-11T13:00:00Z");
      const ch = channel({ applyUpdates: true });
      const url = await mount(ch);
      const first = await press(url, { presetId: "friday", scheduledStartTime: "2026-12-11T19:30:00.000Z" });
      expect(first.body.go).toMatchObject({ state: "ready", broadcast: { id: "new-1" } });

      vi.setSystemTime(new Date("2026-12-11T13:05:00Z"));
      const again = await press(url, { presetId: "friday", scheduledStartTime: "2026-12-11T19:30:00.000Z" });

      expect(again.body.go).toMatchObject({ state: "ready", reused: true, broadcast: { id: "new-1" } });
      expect(ch.inserts).toHaveLength(1);
      expect(ch.updates).toHaveLength(0);
    });

    it("matches a raw API caller's non-ISO start the same way: normalised once, then used for both", async () => {
      at("2026-12-11T13:00:00Z");
      const ch = channel({ applyUpdates: true });
      const url = await mount(ch);
      const start = "Fri, 11 Dec 2026 19:30:00 GMT";
      await press(url, { presetId: "friday", scheduledStartTime: start });
      expect(ch.inserts[0].requestBody.snippet.scheduledStartTime).toBe("2026-12-11T19:30:00.000Z");

      vi.setSystemTime(new Date("2026-12-11T13:05:00Z"));
      const again = await press(url, { presetId: "friday", scheduledStartTime: start });

      expect(again.body.go).toMatchObject({ state: "ready", reused: true, broadcast: { id: "new-1" } });
      expect(ch.inserts).toHaveLength(1);
    });

    it("says do not start OBS when neither auto-start can be turned off", async () => {
      at(FRIDAY_PRESS);
      await oursSunday();
      const ch = channel({ upcoming: [sunday()], applyUpdates: true, updateError: { response: { status: 500 } } });
      const url = await mount(ch);

      const { body } = await press(url);

      expect(body.go.state).toBe("failed");
      expect(body.go.message).toBe(
        "Not going live: “⁨Sunday tafsir⁩” (Sun 13 Dec 17:00 UTC) could air instead, and its auto-start could not be turned off. Tonight's “⁨Friday night⁩” was made and also starts on its own, so do not start OBS. On the Broadcasts page, untick Start when the encoder starts on one of them, then press again.",
      );
    });

    it("audits a failed press that made a broadcast, with that broadcast as target", async () => {
      at(FRIDAY_PRESS);
      const ch = channel({ bindError: { response: { status: 500 } } });
      const url = await mount(ch);

      const { body } = await press(url);

      expect(body.go.state).toBe("failed");
      await vi.waitFor(() => expect(audited).toHaveBeenCalled());
      expect(audited.mock.calls[0][0]).toMatchObject({ action: "did not go live; made a broadcast", target: "new-1" });
    });

    it("keeps the note and says did not go live when one was set aside before another failed", async () => {
      at(FRIDAY_PRESS);
      await oursSunday();
      await store.update((s) => {
        s.preparedBroadcasts.push(record("sun-2", { title: "Next Sunday", scheduledStartTime: "2026-12-20T17:00:00Z", createdAt: "2026-12-08T10:00:00Z" }));
      });
      const nextSunday = sunday({
        id: "sun-2",
        snippet: { title: "Next Sunday", scheduledStartTime: "2026-12-20T17:00:00Z" },
      });
      const ch = channel({ upcoming: [sunday(), nextSunday], applyUpdates: true, updateErrorFor: "sun-2" });
      const url = await mount(ch);

      const { body } = await press(url);

      expect(body.go.state).toBe("failed");
      expect(body.go.message).toContain("“⁨Next Sunday⁩” (Sun 20 Dec 17:00 UTC) could air instead");
      expect(body.go.message).toContain("Set aside “⁨Sunday tafsir⁩” (Sun 13 Dec 17:00 UTC): auto-start off, link kept.");
      expect(startingOnTheirOwn(ch).map((b) => b.id)).toEqual(["sun-2"]);
      // The feed says what was set aside before the press stopped, and the rail is refreshed.
      const entries = logged.mock.calls.map(([e]) => e as { message: string });
      expect(entries.some((e) => e.message.startsWith("Prepare and go stopped after setting aside “⁨Sunday tafsir⁩”"))).toBe(true);
      expect(refreshed).toHaveBeenCalledWith({ force: true });
      await vi.waitFor(() => expect(audited).toHaveBeenCalled());
      expect(audited.mock.calls[0][0]).toMatchObject({
        action: "did not go live; made a broadcast and set aside a broadcast prepared for another show",
        target: "new-1, sun",
      });
    });

    it("keeps the note when the wake fails after Sunday's was set aside", async () => {
      at(FRIDAY_PRESS);
      await oursSunday();
      await store.update((s) => {
        s.preparedBroadcasts.push(record("fri", { title: "Friday night", scheduledStartTime: "2026-12-11T19:00:00Z" }));
      });
      const fridayParked: youtube_v3.Schema$LiveBroadcast = {
        id: "fri",
        snippet: { title: "Friday night", scheduledStartTime: "2026-12-11T19:00:00Z" },
        status: { lifeCycleStatus: "ready", privacyStatus: "unlisted" },
        contentDetails: { boundStreamId: KEY, enableAutoStart: false },
      };
      const ch = channel({ upcoming: [sunday(), fridayParked], updateErrorFor: "fri" });
      const url = await mount(ch);

      const { body } = await press(url);

      expect(body.go.state).toBe("failed");
      expect(body.go.message).toContain("Set aside “⁨Sunday tafsir⁩” (Sun 13 Dec 17:00 UTC): auto-start off, link kept.");
      expect(ch.inserts).toHaveLength(0);
      await vi.waitFor(() => expect(audited).toHaveBeenCalled());
      expect(audited.mock.calls[0][0]).toMatchObject({ action: "did not go live; set aside a broadcast prepared for another show" });
    });

    it("sets nothing aside when the press is refused for another reason", async () => {
      at(FRIDAY_PRESS);
      await oursSunday();
      const ch = channel({ upcoming: [sunday()] });
      const url = await mount(ch);

      // No preset and no privacy: it would create a public broadcast nobody chose.
      const { body } = await press(url, { title: "Ad-hoc show", streamId: KEY });

      expect(body.go.state).toBe("refused");
      expect(ch.updates).toHaveLength(0);
      expect(ch.inserts).toHaveLength(0);
    });

    it("leaves a Studio-made broadcast alone, however far off", async () => {
      at(FRIDAY_PRESS);
      const ch = channel({ upcoming: [sunday()] });
      const url = await mount(ch);

      const { body } = await press(url);

      expect(body.go.state).toBe("ready");
      expect(ch.updates).toHaveLength(0);
      expect(ch.inserts).toHaveLength(1);
    });

    it("leaves one of ours on another key alone", async () => {
      at(FRIDAY_PRESS);
      await oursSunday();
      const ch = channel({ upcoming: [sunday({ contentDetails: { boundStreamId: "stream-other", enableAutoStart: true } })] });
      const url = await mount(ch);

      const { body } = await press(url);

      expect(body.go.state).toBe("ready");
      expect(ch.updates).toHaveLength(0);
    });

    it("writes nothing when the fresh read shows its auto-start already off", async () => {
      at(FRIDAY_PRESS);
      await oursSunday();
      const ch = channel({
        upcoming: [sunday()],
        byId: { sun: sunday({ contentDetails: { boundStreamId: KEY, enableAutoStart: false } }) },
      });
      const url = await mount(ch);

      const { body } = await press(url);

      expect(body.go.state).toBe("ready");
      expect(ch.updates).toHaveLength(0);
      expect(body.go.message).not.toContain("Set aside");
    });

    it("keeps today's behaviour in riding mode: Sunday's is reused, and nothing is written", async () => {
      at(FRIDAY_PRESS);
      await oursSunday();
      await store.update((s) => {
        s.liveEligibility = { mode: "riding", reason: "liveStreamingNotEnabled", message: null, checkedAt: FRIDAY_PRESS };
      });
      const ch = channel({ upcoming: [sunday()] });
      const url = await mount(ch);

      const { body } = await press(url);

      expect(body.go).toMatchObject({ state: "ready", reused: true, broadcast: { id: "sun" } });
      expect(ch.updates).toHaveLength(0);
      expect(ch.inserts).toHaveLength(0);
    });

    it("Sunday's own press within 3 h wakes it, the same broadcast and link, though Friday turned auto-start off", async () => {
      at(FRIDAY_PRESS);
      await oursSunday();
      const ch = channel({ upcoming: [sunday()], applyUpdates: true });
      const url = await mount(ch);
      await press(url);
      // Friday's press left Sunday's on the key, parked, and as private as it was.
      expect(ch.upcoming.find((b) => b.id === "sun")?.contentDetails?.enableAutoStart).toBe(false);
      expect(ch.upcoming.find((b) => b.id === "sun")?.status?.privacyStatus).toBe("unlisted");

      vi.setSystemTime(new Date("2026-12-13T15:30:00Z"));
      const { status, body } = await press(url, { presetId: "sunday" });

      expect(status).toBe(200);
      expect(body.go).toMatchObject({ state: "ready", reused: true, broadcast: { id: "sun" } });
      expect((body.go.broadcast as { watchUrl?: string }).watchUrl).toBe("https://www.youtube.com/watch?v=sun");
      expect(ch.inserts).toHaveLength(1); // Friday's only.
      expect(ch.updates.at(-1)?.requestBody.contentDetails.enableAutoStart).toBe(true);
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

  // The default privacy in Settings picks what a press with no privacy creates. Set to public it is
  // still not the button choosing public, so the press is refused as before; set to unlisted or
  // private, the press creates that.
  it("still refuses a press that would create public only because Settings default to public", async () => {
    await store.update((s) => {
      s.defaults.defaultPrivacy = "public";
    });
    const ch = channel();
    const url = await mount(ch);

    const { status, body } = await press(url, { title: "Ad-hoc show", streamId: KEY });

    expect(status).toBe(409);
    expect(body.go.state).toBe("refused");
    expect(ch.inserts).toHaveLength(0);
  });

  it.each(["unlisted", "private"] as const)(
    "creates the broadcast %s when Settings default to it and the press names no privacy",
    async (privacy) => {
      await store.update((s) => {
        s.defaults.defaultPrivacy = privacy;
      });
      const ch = channel();
      const url = await mount(ch);

      const { status, body } = await press(url, { title: "Ad-hoc show", streamId: KEY });

      expect(status).toBe(200);
      expect(body.go.state).toBe("ready");
      expect(ch.inserts[0].requestBody.status.privacyStatus).toBe(privacy);
    },
  );

  it("creates the broadcast with the preset's privacy, whatever Settings default to", async () => {
    await store.update((s) => {
      s.defaults.defaultPrivacy = "private";
    });
    const ch = channel();
    const url = await mount(ch);

    const { status } = await press(url);

    expect(status).toBe(200);
    expect(ch.inserts[0].requestBody.status.privacyStatus).toBe(preset().privacyStatus);
  });

  it("creates a public broadcast when the press asks for public", async () => {
    const ch = channel();
    const url = await mount(ch);

    const { status, body } = await press(url, { title: "Ad-hoc show", streamId: KEY, privacyStatus: "public" });

    expect(status).toBe(200);
    expect(body.go.state).toBe("ready");
    expect(ch.inserts[0].requestBody.status.privacyStatus).toBe("public");
  });

  // A latency YouTube would not take is dropped and the broadcast made with YouTube's own: a whole
  // preparation, so still ready, with the notice in the ready message right after the outcome.
  it("is ready when YouTube refuses the latency, and says which latency was dropped in the message", async () => {
    await store.update((s) => {
      s.defaults.latencyPreference = "ultraLow";
    });
    const ch = channel({ refuseLatency: true });
    const url = await mount(ch);

    const { status, body } = await press(url);

    expect(status).toBe(200);
    expect(body.go.state).toBe("ready");
    expect(ch.inserts).toHaveLength(2);
    expect(ch.inserts[1].requestBody.contentDetails).not.toHaveProperty("latencyPreference");
    expect(body.go.message).toMatch(/^Prepared “\u2068Friday night\u2069” and attached it to the key\. Starting OBS airs it\. .*Ultra-low/);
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
      s.defaults = { ...s.defaults, defaultCategory: null, defaultStreamBoundId: null };
    });
    const ch = channel();
    const url = await mount(ch);

    const { status, body } = await press(url);

    expect(status).toBe(400);
    expect(body.go.state).toBe("refused");
    expect(ch.inserts).toHaveLength(0);
  });
});
