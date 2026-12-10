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
import type { Preset } from "../storage/schema.js";

/** What the fake channel should do on the next insert. */
interface FakeState {
  insertError?: unknown;
  bindError?: unknown;
  /**
   * Answer the insert with only an id, the way YouTube would if it ignored `snippet.categoryId`.
   * By default the fake echoes the body back, which is what YouTube does once it takes the field.
   */
  bareInsertAnswer?: boolean;
  inserts: any[];
  binds: any[];
  categoryUpdates: any[];
}

function fakeYt(state: FakeState): youtube_v3.Youtube {
  return {
    liveBroadcasts: {
      insert: async (params: any) => {
        state.inserts.push(params);
        if (state.insertError) throw state.insertError;
        if (state.bareInsertAnswer) return { data: { id: "new-1" } };
        return { data: { id: "new-1", ...(params.requestBody ?? {}) } };
      },
      bind: async (params: any) => {
        state.binds.push(params);
        if (state.bindError) throw state.bindError;
        return { data: { id: params.id } };
      },
    },
    liveStreams: {
      insert: async () => {
        throw new Error("liveStreams.insert must never be called");
      },
    },
    videos: {
      list: async () => ({ data: { items: [{ snippet: { title: "t" } }] } }),
      update: async (params: any) => {
        state.categoryUpdates.push(params);
        return { data: {} };
      },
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
  streamBoundId: "stream-9",
  keepStream: false,
  titleFallback: null,
  descriptionFallback: null,
  ...over,
});

let dir: string;
let store: JsonStore;
let close: (() => Promise<void>) | null = null;

async function mount(state: FakeState, over: Partial<AppContext> = {}) {
  const ctx = {
    yt: fakeYt(state),
    store,
    logger: { push: vi.fn() },
    cache: { refresh: vi.fn(async () => {}) },
    audit: { record: vi.fn(async () => {}) },
    quota: { snapshot: () => ({ used: 0 }) },
    // The sweep before a preparation runs in the action queue; a pass-through queue here.
    runner: { runBroadcastDelete: (task: () => Promise<unknown>) => task(), noteDeleted: () => {} },
    ...over,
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

const post = (url: string, body: unknown) =>
  fetch(`${url}/prepare`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "prepare-"));
  store = new JsonStore(path.join(dir, "store.json"));
  await store.init();
  await store.update((s) => {
    s.presets = [preset()];
    s.defaults = { ...s.defaults, defaultCategory: null, defaultStreamBoundId: "stream-default" };
  });
});

afterEach(async () => {
  await close?.();
  close = null;
  await fs.rm(dir, { recursive: true, force: true });
});

describe("POST /api/dashboard/broadcasts/prepare", () => {
  it("creates the broadcast from a preset and hands back a copyable link", async () => {
    const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
    const url = await mount(state);

    const res = await post(url, {
      presetId: "friday",
      scheduledStartTime: "2026-09-04T18:00:00.000Z",
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { prepared: any; quotaUnits: number };

    // The metadata is in the creating request, so the title is right on the first frame.
    const snippet = state.inserts[0].requestBody.snippet;
    expect(snippet.title).toBe("Friday night");
    expect(snippet.description).toBe("Doors at 7");
    expect(snippet.scheduledStartTime).toBe("2026-09-04T18:00:00.000Z");
    // The preset's own privacy, not the public default: a preset is a recorded decision, and a
    // default is only what applies when no decision was recorded (issue 074).
    expect(state.inserts[0].requestBody.status.privacyStatus).toBe("unlisted");
    expect(state.inserts[0].requestBody.contentDetails).toMatchObject({
      enableAutoStart: true,
      enableAutoStop: true,
      monitorStream: { enableMonitorStream: false },
    });

    expect(body.prepared.watchUrl).toBe("https://www.youtube.com/watch?v=new-1");
    // The insert and the bind, 1 unit each in YouTube's quota table.
    expect(body.quotaUnits).toBe(2);
    // The preset's own key, not the app default: the preset is the more specific answer.
    expect(state.binds[0]).toMatchObject({ id: "new-1", streamId: "stream-9" });
  });

  it("records our ownership of it — the only safe basis for ever deleting one", async () => {
    const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
    const url = await mount(state);
    await post(url, { presetId: "friday", scheduledStartTime: "2026-09-04T18:00:00.000Z" });

    const owned = store.get().preparedBroadcasts;
    expect(owned).toHaveLength(1);
    expect(owned[0]).toMatchObject({
      id: "new-1",
      title: "Friday night",
      streamId: "stream-9",
      intendedStreamId: "stream-9",
      presetId: "friday",
      watchUrl: "https://www.youtube.com/watch?v=new-1",
    });
  });

  it("takes the app default key when the preset names none", async () => {
    await store.update((s) => {
      s.presets = [preset({ streamBoundId: null })];
    });
    const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
    const url = await mount(state);
    await post(url, { presetId: "friday", scheduledStartTime: "2026-09-04T18:00:00.000Z" });
    expect(state.binds[0].streamId).toBe("stream-default");
    expect(store.get().preparedBroadcasts[0].intendedStreamId).toBe("stream-default");
  });

  it("refuses when no existing key can be resolved, rather than creating one", async () => {
    await store.update((s) => {
      s.presets = [preset({ streamBoundId: null })];
      s.defaults = { ...s.defaults, defaultCategory: null, defaultStreamBoundId: null };
    });
    const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
    const url = await mount(state);

    const res = await post(url, { presetId: "friday", scheduledStartTime: "2026-09-04T18:00:00.000Z" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error.code).toBe("INVALID_REQUEST");
    // Refused before anything was created — a broadcast nobody can feed is worse than none.
    expect(state.inserts).toHaveLength(0);
  });

  it("accepts an ad-hoc payload with no preset behind it", async () => {
    const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
    const url = await mount(state);
    const res = await post(url, {
      title: "One-off",
      description: "",
      privacyStatus: "public",
      category: "24",
      streamId: "stream-x",
      scheduledStartTime: "2026-09-04T18:00:00.000Z",
    });
    expect(res.status).toBe(200);
    expect(state.inserts[0].requestBody.snippet.title).toBe("One-off");
    expect(state.binds[0].streamId).toBe("stream-x");
    // The form's key, kept as the one asked for: a broadcast made for another key on purpose.
    expect(store.get().preparedBroadcasts[0].intendedStreamId).toBe("stream-x");
    expect(state.inserts[0].requestBody.snippet.categoryId).toBe("24");
    expect(store.get().preparedBroadcasts[0].presetId).toBeNull();
  });

  // The owner's hard rule: a test stream is never public. Public by default in Settings is a
  // starting value for the dashboard's Schedule form, which asks first. A press that names no
  // privacy (a Companion Prepare button left blank, a preset with none) must not make a public
  // broadcast on the strength of the setting alone (review of #114, mirroring prepare-and-go).
  describe("public only because of the setting", () => {
    it("refuses a press that names no privacy while Settings says Public, before any YouTube call", async () => {
      const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
      const pushes: any[] = [];
      const url = await mount(state, { logger: { push: (e: unknown) => pushes.push(e) } } as unknown as Partial<AppContext>);
      const res = await post(url, { title: "One-off", streamId: "stream-x", scheduledStartTime: "2026-09-04T18:00:00.000Z" });
      expect(res.status).toBe(409);
      const body = (await res.json()) as any;
      expect(body.error.code).toBe("INVALID_REQUEST");
      expect(body.error.message).toMatch(/would create a public broadcast/);
      expect(body.error.message).toMatch(/Choose a privacy on the button or the preset/);
      expect(state.inserts).toHaveLength(0);
      expect(store.get().preparedBroadcasts).toHaveLength(0);
      // Said on the activity feed too: a Companion press has no other screen.
      expect(pushes.some((p) => p.level === "warn" && /would create a public broadcast/.test(p.message))).toBe(true);
    });

    it("makes it public when the button chose public", async () => {
      const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
      const url = await mount(state);
      const res = await post(url, { title: "One-off", privacyStatus: "public", streamId: "stream-x", scheduledStartTime: "2026-09-04T18:00:00.000Z" });
      expect(res.status).toBe(200);
      expect(state.inserts[0].requestBody.status.privacyStatus).toBe("public");
    });

    it("makes it public when the preset chose public", async () => {
      await store.update((s) => {
        s.presets = [preset({ privacyStatus: "public" })];
      });
      const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
      const url = await mount(state);
      const res = await post(url, { presetId: "friday", scheduledStartTime: "2026-09-04T18:00:00.000Z" });
      expect(res.status).toBe(200);
      expect(state.inserts[0].requestBody.status.privacyStatus).toBe("public");
    });

    it("makes the button's own privacy when it names one, over a public preset", async () => {
      await store.update((s) => {
        s.presets = [preset({ privacyStatus: "public" })];
      });
      const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
      const url = await mount(state);
      const res = await post(url, { presetId: "friday", privacyStatus: "unlisted", scheduledStartTime: "2026-09-04T18:00:00.000Z" });
      expect(res.status).toBe(200);
      expect(state.inserts[0].requestBody.status.privacyStatus).toBe("unlisted");
    });
  });

  // The default privacy in Settings is the fallback: the request's privacy, then the preset's, win.
  describe("with the default privacy in Settings set", () => {
    it.each(["unlisted", "private"] as const)("creates a broadcast with no privacy named as %s", async (privacy) => {
      await store.update((s) => {
        s.defaults.defaultPrivacy = privacy;
      });
      const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
      const url = await mount(state);
      const res = await post(url, { title: "One-off", streamId: "stream-x", scheduledStartTime: "2026-09-04T18:00:00.000Z" });
      expect(res.status).toBe(200);
      expect(state.inserts[0].requestBody.status.privacyStatus).toBe(privacy);
      expect(store.get().preparedBroadcasts[0].privacyStatus).toBe(privacy);
    });

    it("keeps the privacy the request names, public included", async () => {
      await store.update((s) => {
        s.defaults.defaultPrivacy = "private";
      });
      const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
      const url = await mount(state);
      await post(url, { title: "One-off", privacyStatus: "public", streamId: "stream-x", scheduledStartTime: "2026-09-04T18:00:00.000Z" });
      expect(state.inserts[0].requestBody.status.privacyStatus).toBe("public");
    });

    it("keeps the preset's privacy: a preset is a recorded decision", async () => {
      await store.update((s) => {
        s.defaults.defaultPrivacy = "private";
      });
      const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
      const url = await mount(state);
      await post(url, { presetId: "friday", scheduledStartTime: "2026-09-04T18:00:00.000Z" });
      expect(state.inserts[0].requestBody.status.privacyStatus).toBe("unlisted");
    });
  });

  // Settings → New broadcasts → Latency: sent at insert, and only when one is set.
  describe("with a latency in Settings", () => {
    it("sends none while Settings leaves it to YouTube", async () => {
      const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
      const url = await mount(state);
      await post(url, { presetId: "friday", scheduledStartTime: "2026-09-04T18:00:00.000Z" });
      expect(state.inserts[0].requestBody.contentDetails).not.toHaveProperty("latencyPreference");
    });

    it.each(["normal", "low", "ultraLow"] as const)("asks for %s when the broadcast is made", async (latency) => {
      await store.update((s) => {
        s.defaults.latencyPreference = latency;
      });
      const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
      const url = await mount(state);
      const res = await post(url, { presetId: "friday", scheduledStartTime: "2026-09-04T18:00:00.000Z" });
      expect(res.status).toBe(200);
      expect(state.inserts[0].requestBody.contentDetails.latencyPreference).toBe(latency);
    });

    it("answers a refused latency as a notice beside a whole preparation, not as a warning", async () => {
      await store.update((s) => {
        s.defaults.latencyPreference = "ultraLow";
      });
      const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
      const yt = fakeYt(state);
      const insert = yt.liveBroadcasts.insert.bind(yt.liveBroadcasts);
      (yt.liveBroadcasts as any).insert = async (params: any) => {
        if (params.requestBody.contentDetails.latencyPreference) {
          state.inserts.push(params);
          throw Object.assign(new Error("Bad request"), {
            response: { status: 400, data: { error: { errors: [{ reason: "invalidLatencyPreferenceOptions" }] } } },
          });
        }
        return insert(params);
      };
      const url = await mount(state, { yt } as Partial<AppContext>);
      const res = await post(url, { presetId: "friday", scheduledStartTime: "2026-09-04T18:00:00.000Z" });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { warning: string | null; notice: string | null };
      expect(body.warning).toBeNull();
      expect(body.notice).toMatch(/Ultra-low/);
      expect(state.binds).toHaveLength(1);
    });
  });

  it("resolves the preset's template variables before the insert, never after", async () => {
    await store.update((s) => {
      s.presets = [preset({ title: "Service — {date}" })];
    });
    const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
    const url = await mount(state);
    const res = await post(url, {
      presetId: "friday",
      scheduledStartTime: "2026-09-04T18:00:00.000Z",
      vars: { date: "4 Sept" },
    });
    expect(res.status).toBe(200);
    expect(state.inserts[0].requestBody.snippet.title).toBe("Service — 4 Sept");
  });

  it("refuses before any YouTube call when a template variable has no value", async () => {
    await store.update((s) => {
      s.presets = [preset({ title: "Service — {date}" })];
    });
    const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
    const url = await mount(state);
    const res = await post(url, {
      presetId: "friday",
      scheduledStartTime: "2026-09-04T18:00:00.000Z",
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error.code).toBe("MISSING_TEMPLATE_VARS");
    expect(state.inserts).toHaveLength(0);
  });

  it("refuses a title it cannot build in plain words, and says so on the activity feed", async () => {
    await store.update((s) => {
      s.presets = [preset({ title: "Lesson {lessonNum}" })];
    });
    const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
    const logger = { push: vi.fn() };
    const url = await mount(state, { logger } as unknown as Partial<AppContext>);
    const res = await post(url, { presetId: "friday", scheduledStartTime: "2026-09-04T18:00:00.000Z" });
    expect(res.status).toBe(400);
    const body = (await res.json()) as any;
    expect(body.error.code).toBe("MISSING_TEMPLATE_VARS");
    expect(body.error.message).toMatch(/needs a value for lessonNum and the preset has no fallback title/);
    expect(body.error.message).toMatch(/nothing changed/i);
    expect(logger.push).toHaveBeenCalledWith(
      expect.objectContaining({ level: "warn", code: "MISSING_TEMPLATE_VARS", message: body.error.message }),
    );
    expect(state.inserts).toHaveLength(0);
  });

  it("creates the broadcast with the fallback title and no description when only the description is missing a value", async () => {
    await store.update((s) => {
      s.presets = [
        preset({ title: "Lesson {lessonNum}", titleFallback: "Weekly lesson", description: "Lesson {lessonNum} tonight" }),
      ];
    });
    const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
    const url = await mount(state);
    const res = await post(url, { presetId: "friday", scheduledStartTime: "2026-09-04T18:00:00.000Z" });
    expect(res.status).toBe(200);
    expect(state.inserts[0].requestBody.snippet.title).toBe("Weekly lesson");
    expect(state.inserts[0].requestBody.snippet.description).toBe("");
  });

  it("does not ask for the preset's title values when the request brings its own title", async () => {
    await store.update((s) => {
      s.presets = [preset({ title: "Lesson {lessonNum}" })];
    });
    const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
    const url = await mount(state);
    const res = await post(url, { presetId: "friday", title: "Tonight", scheduledStartTime: "2026-09-04T18:00:00.000Z" });
    expect(res.status).toBe(200);
    expect(state.inserts[0].requestBody.snippet.title).toBe("Tonight");
  });

  it("spends nothing while the YouTube API is paused", async () => {
    await store.update((s) => {
      s.service = { apiEnabled: false };
    });
    const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
    const url = await mount(state);
    const res = await post(url, { presetId: "friday", scheduledStartTime: "2026-09-04T18:00:00.000Z" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as any).error.code).toBe("SERVICE_DISABLED");
    expect(state.inserts).toHaveLength(0);
  });

  it("records the channel as driving once an insert has actually succeeded", async () => {
    const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
    const url = await mount(state);
    await post(url, { presetId: "friday", scheduledStartTime: "2026-09-04T18:00:00.000Z" });
    expect(store.get().liveEligibility.mode).toBe("driving");
  });

  it("surfaces a refused insert as riding mode, and records it", async () => {
    const state: FakeState = {
      inserts: [],
      binds: [],
      categoryUpdates: [],
      insertError: Object.assign(new Error("The user is not enabled for live streaming."), {
        response: {
          status: 403,
          data: { error: { errors: [{ reason: "liveStreamingNotEnabled" }] } },
        },
      }),
    };
    const url = await mount(state);
    const res = await post(url, { presetId: "friday", scheduledStartTime: "2026-09-04T18:00:00.000Z" });

    expect(res.status).toBe(409);
    expect(((await res.json()) as any).error.code).toBe("LIVE_NOT_ELIGIBLE");
    const eligibility = store.get().liveEligibility;
    expect(eligibility.mode).toBe("riding");
    expect(eligibility.reason).toBe("liveStreamingNotEnabled");
    expect(store.get().preparedBroadcasts).toHaveLength(0);
  });

  it("hands back the link and a warning when the bind fails after the broadcast exists", async () => {
    const state: FakeState = {
      inserts: [],
      binds: [],
      categoryUpdates: [],
      bindError: new Error("bind exploded"),
    };
    const url = await mount(state);
    const res = await post(url, { presetId: "friday", scheduledStartTime: "2026-09-04T18:00:00.000Z" });

    // Not a 502: the broadcast is on the channel, and an error body would hide the link the
    // operator needs — and get a second public broadcast created on the retry.
    expect(res.status).toBe(200);
    const body = (await res.json()) as { prepared: any; warning: string | null };
    expect(body.prepared.watchUrl).toBe("https://www.youtube.com/watch?v=new-1");
    expect(body.warning).toContain("could not be bound");
    // The record does not claim a key it never bound, but keeps the one it asked for.
    expect(store.get().preparedBroadcasts).toHaveLength(1);
    expect(store.get().preparedBroadcasts[0].streamId).toBeNull();
    expect(store.get().preparedBroadcasts[0].intendedStreamId).toBe("stream-9");
  });

  it("honours an explicit `category: null` instead of falling back to the app default", async () => {
    await store.update((s) => {
      s.defaults = { ...s.defaults, defaultCategory: "24", defaultStreamBoundId: "stream-default" };
    });
    const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
    const url = await mount(state);
    const res = await post(url, {
      presetId: "friday",
      category: null,
      scheduledStartTime: "2026-09-04T18:00:00.000Z",
    });
    expect(res.status).toBe(200);
    // "No category" is askable, and sends none — YouTube's own default applies.
    expect(state.inserts[0].requestBody.snippet).not.toHaveProperty("categoryId");
    expect(state.categoryUpdates).toHaveLength(0);
    expect(((await res.json()) as any).quotaUnits).toBe(2);
  });

  it("inherits the app default category when the request says nothing about one, and sets it at insert", async () => {
    await store.update((s) => {
      s.defaults = { ...s.defaults, defaultCategory: "24", defaultStreamBoundId: "stream-default" };
    });
    const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
    const url = await mount(state);
    const res = await post(url, { presetId: "friday", scheduledStartTime: "2026-09-04T18:00:00.000Z" });
    expect(state.inserts[0].requestBody.snippet.categoryId).toBe("24");
    expect(state.categoryUpdates).toHaveLength(0);
    expect(((await res.json()) as any).quotaUnits).toBe(2);
  });

  it("reports the video write it fell back to when YouTube's answer did not carry the category", async () => {
    await store.update((s) => {
      s.defaults = { ...s.defaults, defaultCategory: "24", defaultStreamBoundId: "stream-default" };
    });
    const state: FakeState = { inserts: [], binds: [], categoryUpdates: [], bareInsertAnswer: true };
    const url = await mount(state);
    const res = await post(url, { presetId: "friday", scheduledStartTime: "2026-09-04T18:00:00.000Z" });
    expect(state.categoryUpdates[0].requestBody.snippet.categoryId).toBe("24");
    // Insert 1 + bind 1 + videos.list 1 + videos.update 50 — what the press actually spent.
    expect(((await res.json()) as any).quotaUnits).toBe(53);
  });

  it("rejects a scheduled start that is not a timestamp", async () => {
    const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
    const url = await mount(state);
    const res = await post(url, { presetId: "friday", scheduledStartTime: "tonight" });
    expect(res.status).toBe(400);
    expect(state.inserts).toHaveLength(0);
  });
});

describe("GET /api/dashboard/broadcasts/prepared", () => {
  it("lists what this app created, newest first, without spending a unit", async () => {
    const state: FakeState = { inserts: [], binds: [], categoryUpdates: [] };
    const url = await mount(state);
    await store.update((s) => {
      s.preparedBroadcasts = [
        {
          id: "old",
          title: "Last week",
          privacyStatus: "unlisted",
          scheduledStartTime: "2026-08-28T18:00:00.000Z",
          streamId: "stream-9",
          watchUrl: "https://www.youtube.com/watch?v=old",
          createdAt: "2026-08-27T10:00:00.000Z",
          presetId: null,
          airedAt: null,
          retiredAt: null,
          retiredReason: null,
          intendedStreamId: null,
        },
        {
          id: "new",
          title: "Tonight",
          privacyStatus: "unlisted",
          scheduledStartTime: "2026-09-04T18:00:00.000Z",
          streamId: "stream-9",
          watchUrl: "https://www.youtube.com/watch?v=new",
          createdAt: "2026-09-03T10:00:00.000Z",
          presetId: null,
          airedAt: null,
          retiredAt: null,
          retiredReason: null,
          intendedStreamId: null,
        },
      ];
    });

    const res = await fetch(`${url}/prepared`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as any[]).map((p) => p.id)).toEqual(["new", "old"]);
    expect(state.inserts).toHaveLength(0);
  });
});
