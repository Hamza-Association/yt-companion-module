import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import type { youtube_v3 } from "googleapis";
import { PRESS_NOT_KNOWN } from "@app/shared";
import { JsonStore } from "../storage/jsonStore.js";
import { StateCache } from "../core/stateCache.js";
import { ActionRunner } from "../core/actionRunner.js";
import { QuotaTracker } from "../core/quota.js";
import { StateEvents, announceStoreWrites } from "../core/events.js";
import { Logger } from "../core/logger.js";
import { FillRequests } from "../core/fillRequests.js";
import { PRESETS_REFUSAL, mountApiRoutes, mountAuditTrail, mountBootRoutes } from "../app.js";
import { renderTextPng } from "../core/titleImage.js";
import { AuditLog } from "../audit/log.js";
import { attachStateSocket, closeServer } from "./socket.js";
import { HEARTBEAT_MS } from "./stream.js";
import WebSocket, { type WebSocketServer } from "ws";
import type { AppContext } from "./context.js";
import { Auth, SESSION_COOKIE } from "../auth/actor.js";
import { createAccount } from "../auth/accounts.js";

/**
 * Route integration tests (PRD-05 §2.1): the real route table from app.ts, over real HTTP, with a
 * fake YouTube client. Unit tests already cover the core in isolation; what only shows up here is
 * the wiring — that a runner error reaches the client as a 200 + body-encoded code (PRD-01 §7),
 * that the error map survives the round trip, and that both action bases hit the same handler.
 */

/** Whatever the fake YouTube API should do on the next call. Mutated per-test. */
interface FakeState {
  /** The one broadcast the channel has, or null for an idle channel (→ NO_TARGET_FOUND). */
  broadcast: youtube_v3.Schema$LiveBroadcast | null;
  /** Broadcasts that ended: in neither status list, but a by-id read still finds them. */
  completed?: youtube_v3.Schema$LiveBroadcast[];
  /** Thrown by every call when set — used to drive the mapYouTubeError paths. */
  error?: unknown;
  /** Awaited inside liveBroadcasts.list, so a test can hold an action in flight (busy/queue). */
  gate?: Promise<void>;
  streams?: youtube_v3.Schema$LiveStream[];
  /** Broadcasts the channel has scheduled but not started — the pool the pin picks from. */
  upcoming?: youtube_v3.Schema$LiveBroadcast[];
  categories?: youtube_v3.Schema$VideoCategory[];
  /** Every liveBroadcasts.insert the route table made. Creating a broadcast is never implicit. */
  inserts: youtube_v3.Schema$LiveBroadcast[];
  /** Every regionCode videoCategories.list was called with — the cache tests read this. */
  categoryRegions: string[];
  /** Every stream liveBroadcasts.bind was asked to bind, in order. Unset: not recorded. */
  binds?: string[];
  /** Thrown by liveBroadcasts.bind (after it is recorded) while set: a bind YouTube refuses. */
  bindError?: unknown;
  /** Thrown by every read by id (liveBroadcasts.list with `id`) while set. */
  byIdError?: unknown;
  /** Counts every read by id (liveBroadcasts.list with `id`) while set to a number. */
  byIdReads?: number;
  /** Awaited by any liveBroadcasts.list whose params it returns a promise for: one slow read. */
  holdList?: (params: youtube_v3.Params$Resource$Livebroadcasts$List) => Promise<void> | undefined;
  /** More broadcasts on air beside `broadcast` (two shows live on two keys). */
  liveToo?: youtube_v3.Schema$LiveBroadcast[];
  /** While set, the upcoming list always says there is another page: a list cut short by paging. */
  upcomingCutShort?: boolean;
  /**
   * Thrown by videos.update while set: the category step failing after the broadcast landed. The
   * broadcast write then answers without the category, which is what sends it to the video.
   */
  videoError?: unknown;
  /** Thrown by liveBroadcasts.insert while set: an insert YouTube refuses. */
  insertError?: unknown;
  /**
   * Latency on one write: the next liveBroadcasts.update waits here, after its caller's read and
   * before it lands, then the hold is used up. `reached` is set once a write is waiting on it.
   */
  holdNextUpdate?: { until: Promise<void>; reached: boolean };
}

/** The slice of the YouTube API this app actually calls. Everything else is left undefined. */
function fakeYouTube(state: FakeState): youtube_v3.Youtube {
  const guard = async () => {
    if (state.gate) await state.gate;
    if (state.error) throw state.error;
  };
  const items = () => [...(state.broadcast ? [state.broadcast] : []), ...(state.liveToo ?? [])];
  return {
    liveBroadcasts: {
      list: async (params: youtube_v3.Params$Resource$Livebroadcasts$List) => {
        await guard();
        await state.holdList?.(params);
        if (params.broadcastStatus === "upcoming")
          return { data: { items: state.upcoming ?? [], ...(state.upcomingCutShort ? { nextPageToken: "more" } : {}) } };
        if (params.id != null) {
          if (state.byIdReads !== undefined) state.byIdReads++;
          if (state.byIdError) throw state.byIdError;
          const byId = [...items(), ...(state.upcoming ?? []), ...(state.completed ?? [])].filter(
            (b) => params.id!.includes(b.id ?? ""),
          );
          return { data: { items: byId } };
        }
        // `active` resolves; anything else comes back empty, so an absent broadcast walks the full
        // resolveTarget fallback chain and ends in NO_TARGET_FOUND.
        const matches = params.broadcastStatus === "active";
        return { data: { items: matches ? items() : [] } };
      },
      update: async (
        params: youtube_v3.Params$Resource$Livebroadcasts$Update,
      ) => {
        await guard();
        const hold = state.holdNextUpdate;
        if (hold && !hold.reached) {
          hold.reached = true;
          await hold.until;
        }
        const body = params.requestBody as youtube_v3.Schema$LiveBroadcast;
        // Write back to whichever broadcast the request names, not unconditionally to the active
        // one: with several upcoming events on the channel, "which one did the write land on" is
        // the entire question these tests exist to answer.
        const index = (state.upcoming ?? []).findIndex((b) => b.id === body.id);
        // YouTube keeps when a broadcast was made across an update (the write does not send it).
        const made = (state.upcoming ?? [])[index]?.snippet?.publishedAt;
        const also = (state.liveToo ?? []).findIndex((b) => b.id === body.id);
        if (index >= 0) state.upcoming![index] = made ? { ...body, snippet: { ...body.snippet, publishedAt: made } } : body;
        else if (also >= 0) state.liveToo![also] = body;
        else state.broadcast = body;
        if (state.videoError) return { data: { ...body, snippet: { ...body.snippet, categoryId: undefined } } };
        return { data: body };
      },
      bind: async (params: youtube_v3.Params$Resource$Livebroadcasts$Bind) => {
        state.binds?.push(params.streamId!);
        if (state.bindError) throw state.bindError;
        // Only while a test records binds, so the tests that never asked keep the channel as it was.
        if (state.binds) {
          const bound = [...items(), ...(state.upcoming ?? [])].find((b) => b.id === params.id);
          if (bound) bound.contentDetails = { ...(bound.contentDetails ?? {}), boundStreamId: params.streamId! };
        }
        return { data: {} };
      },
      delete: async (params: youtube_v3.Params$Resource$Livebroadcasts$Delete) => {
        await guard();
        if (state.broadcast?.id === params.id) state.broadcast = null;
        state.upcoming = (state.upcoming ?? []).filter((b) => b.id !== params.id);
        return { data: {} };
      },
      insert: async (params: youtube_v3.Params$Resource$Livebroadcasts$Insert) => {
        await guard();
        if (state.insertError) throw state.insertError;
        const body = (params.requestBody ?? {}) as youtube_v3.Schema$LiveBroadcast;
        state.inserts.push(body);
        // YouTube answers an insert with the new broadcast in `created`.
        const created = { ...body, id: `made-${state.inserts.length}`, status: { ...body.status, lifeCycleStatus: "created" } };
        state.upcoming = [...(state.upcoming ?? []), created];
        return { data: created };
      },
    },
    videos: {
      list: async () => ({ data: { items: [{ snippet: { title: "t" } }] } }),
      update: async () => {
        if (state.videoError) throw state.videoError;
        return { data: {} };
      },
    },
    liveStreams: {
      list: async () => {
        await guard();
        return { data: { items: state.streams ?? [] } };
      },
    },
    videoCategories: {
      list: async (params: youtube_v3.Params$Resource$Videocategories$List) => {
        // Recorded before the guard so a failing call still counts as a call — that is what
        // proves a 502 was not cached.
        state.categoryRegions.push(params.regionCode!);
        await guard();
        return { data: { items: state.categories ?? [] } };
      },
    },
  } as unknown as youtube_v3.Youtube;
}

const liveBroadcast = (): youtube_v3.Schema$LiveBroadcast => ({
  id: "bc1",
  snippet: { title: "Original title", description: "desc" },
  status: { privacyStatus: "private", lifeCycleStatus: "live" },
  contentDetails: { boundStreamId: "s1" },
});

/** A 401/403 as googleapis reports it — the shape mapYouTubeError reads. */
const httpError = (status: number, reason?: string) => ({
  response: {
    status,
    data: reason ? { error: { errors: [{ reason }] } } : undefined,
  },
  message: `HTTP ${status}`,
});

interface Harness {
  url: string;
  store: JsonStore;
  auth: Auth;
  state: FakeState;
  /** Exposed so the socket tests can drive a push without going through an action. */
  events: StateEvents;
  /** Exposed so a test can wait for the action queue to fill, rather than guess how long it takes. */
  runner: ActionRunner;
  /** The activity feed, so a test can read what a route said there. */
  logger: Logger;
  /**
   * Resolves once every cache refresh started so far has finished, the ones a route fires and
   * does not await included (the pin, a prepare). A test waits for exactly those instead of a
   * fixed sleep that a slow machine outlasts.
   */
  refreshesSettled: () => Promise<void>;
  regionCode: string;
  /** Exposed so a test can wait for the trail: entries are written after the response is sent. */
  audit: AuditLog;
  /** The HTTP server and its push socket, so the shutdown tests can close them as server.ts does. */
  server: http.Server;
  wss: WebSocketServer;
  /** The fake channel's client, so a test can fail one call of it. */
  yt: youtube_v3.Youtube;
  /** What a Request fill key reads to know whether anyone would see it. */
  fills: FillRequests;
  close: (opts?: { keepData?: boolean }) => Promise<void>;
  /** The data directory (the store file), kept across {@link restart}. */
  dir: string;
}

/**
 * A restart: the server stops and a new one boots on the same store file and the same fake
 * channel, as the app does after a crash or an update. Nothing held in memory survives.
 */
async function restart(): Promise<void> {
  await h.refreshesSettled();
  const old = h;
  await old.close({ keepData: true });
  h = await boot({ dir: old.dir, state: old.state });
}

/** How long a test waits on a condition before failing: generous, because CI machines are slow. */
const WAIT = { timeout: 5000, interval: 10 };

/**
 * `categories.ts` caches per region for the process lifetime, so every boot gets its own region
 * and the module cache cannot leak a result from one test into the next.
 */
let regionSeq = 0;

/** Boots the credentialed route table on an ephemeral port, exactly as server.ts wires it. */
async function boot(reuse?: { dir: string; state: FakeState }): Promise<Harness> {
  const regionCode = `R${regionSeq++}`;
  const dir = reuse?.dir ?? (await fs.mkdtemp(path.join(os.tmpdir(), "api-integration-")));
  const store = new JsonStore(path.join(dir, "store.json"));
  await store.init();

  const state: FakeState = reuse?.state ?? { broadcast: liveBroadcast(), categoryRegions: [], inserts: [] };
  const yt = fakeYouTube(state);
  const events = new StateEvents();
  // Wired exactly as server.ts does, so a store write reaches the sockets under test.
  announceStoreWrites(store, events);
  const logger = new Logger();
  const quota = new QuotaTracker(store, 10000, events, logger);
  quota.init();
  // Never started: the poll loop would race the assertions. Tests drive refresh explicitly.
  const cache = new StateCache(
    yt,
    store,
    // The readout's own reads time out sooner than in the app, so a test can see that happen.
    { refreshIntervalMs: 60_000, healthFailureThreshold: 3, pressReadTimeoutMs: 500 },
    events,
    logger,
  );
  // Every refresh the cache starts is recorded as it starts, so `refreshesSettled` can await the
  // ones a route fires and forgets. Same arguments, same promise back: an observer, not a change.
  const refreshes = new Set<Promise<void>>();
  const refresh = cache.refresh.bind(cache);
  cache.refresh = (opts) => {
    const run = refresh(opts);
    refreshes.add(run);
    const forget = () => refreshes.delete(run);
    run.then(forget, forget);
    return run;
  };
  const runner = new ActionRunner(yt, store, cache, events, logger);
  const fills = new FillRequests(events);
  // No admin seeded: authentication is dormant, exactly as it is on a desktop/LAN install, so
  // every existing test below exercises the route table unchanged. The guarded-route tests seed
  // an admin through this handle to turn it on.
  const auth = new Auth(store);
  const audit = new AuditLog(path.join(dir, "audit.log"));
  const ctx: AppContext = {
    store,
    runner,
    cache,
    yt,
    quota,
    events,
    logger,
    fills,
    auth,
    audit,
    regionCode,
  };

  const app = express();
  app.use(express.json());
  mountAuditTrail(app, { audit, auth });
  // Mounted ahead of the route table, exactly as server.ts does — sign-in and setup have to
  // answer in setup mode too, so they cannot live inside mountApiRoutes.
  mountBootRoutes(app, {
    auth,
    setup: { store, configured: true, requestRestart: () => {} },
    appInfo: { version: "0.0.0-test", changelog: [] },
  });
  mountApiRoutes(app, ctx);

  const server = http.createServer(app);
  // Attached exactly as server.ts does, so the upgrade handling under test is the real one.
  const wss = attachStateSocket(server, ctx);
  await new Promise<void>((r) => server.listen(0, r));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}`,
    dir,
    store,
    auth,
    state,
    events,
    runner,
    logger,
    refreshesSettled: async () => {
      // Looped: a refresh can start another (a forced one chains behind the one in flight).
      while (refreshes.size > 0) await Promise.allSettled([...refreshes]);
    },
    regionCode,
    audit,
    server,
    wss,
    yt,
    fills,
    close: async (opts: { keepData?: boolean } = {}) => {
      // The same shutdown server.ts runs: an open socket would keep server.close from ever calling
      // back. Safe to run after a test already closed the server itself.
      await closeServer(server, wss, { graceMs: 50 });
      if (opts.keepData) {
        await store.settled();
        await audit.settled();
        return;
      }
      // Audit entries are recorded from a response that has already been sent, so the last one is
      // still in flight when the request returns. Without this the rm below races it and fails
      // with ENOTEMPTY — the audit write recreates the file under the directory being removed.
      await audit.settled();
      // maxRetries: a store write started by the last request (the cache refresh after a prepare,
      // a grace-mode stamp) can still be landing its temp file here, and rm then fails ENOTEMPTY —
      // seen once in CI on 2026-12-06. Node retries exactly that error when asked to.
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

let h: Harness;

beforeEach(async () => {
  h = await boot();
});
afterEach(async () => {
  await h.close();
});

/** GET/POST helper returning status + parsed body together — every assertion needs both. */
async function call(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  route: string,
  body?: unknown,
): Promise<{ status: number; body: any }> {
  const res = await fetch(`${h.url}${route}`, {
    method,
    headers:
      body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/** Creates a preset through the API, so the tests exercise the same validation the UI does. */
async function createPreset(
  fields: Record<string, unknown> = {},
): Promise<string> {
  const res = await call("POST", "/api/dashboard/presets", {
    title: "Friday Khutbah",
    privacyStatus: "public",
    ...fields,
  });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

describe("action routes: always 200, success/error in the body (PRD-01 §7)", () => {
  it("applies a preset and reports the new status", async () => {
    const id = await createPreset({
      title: "Jumu'ah",
      privacyStatus: "public",
    });
    const res = await call("POST", "/api/action/preset", { presetId: id });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      status: { title: "Jumu'ah", privacyStatus: "public" },
      target: { id: "bc1", isLive: true },
    });
    expect(h.state.broadcast?.snippet?.title).toBe("Jumu'ah");
  });

  it("updates ad-hoc metadata", async () => {
    const res = await call("POST", "/api/action/update", { title: "Ad hoc" });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.status.title).toBe("Ad hoc");
  });

  it("toggles privacy without touching the title", async () => {
    const res = await call("POST", "/api/action/privacy", {});
    expect(res.status).toBe(200);
    expect(res.body.status).toMatchObject({
      title: "Original title",
      privacyStatus: "public",
    });
  });

  it("undoes the previous change", async () => {
    await call("POST", "/api/action/update", { title: "Mistake" });
    const res = await call("POST", "/api/action/undo");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      status: { title: "Original title" },
    });
  });

  it("undoes a Broadcasts-page edit made after an Undo, and only once (review of #108)", async () => {
    const id = await createPreset({ title: "Jumu'ah", privacyStatus: "unlisted" });
    expect((await call("POST", "/api/action/preset", { presetId: id })).body.success).toBe(true);
    const first = await call("POST", "/api/action/undo");
    expect(first.body).toMatchObject({ success: true, status: { title: "Original title" } });
    // The point is spent: nothing to undo, and the readout says so.
    expect((await call("POST", "/api/action/undo")).body.error.code).toBe("NO_UNDO_AVAILABLE");
    expect((await call("GET", "/api/dashboard/state")).body.undo).toBeNull();

    const edit = await call("PATCH", "/api/dashboard/broadcasts/bc1", { title: "Fixed by hand" });
    expect(edit.status).toBe(200);
    expect(h.state.broadcast?.snippet?.title).toBe("Fixed by hand");

    // The edit made after the spent Undo is the last change this app made, so Undo reverts it.
    const second = await call("POST", "/api/action/undo");
    expect(second.body).toMatchObject({ success: true, status: { title: "Original title" } });
    expect(h.state.broadcast?.snippet?.title).toBe("Original title");
    expect((await call("POST", "/api/action/undo")).body.error.code).toBe("NO_UNDO_AVAILABLE");
  });

  it("answers NO_UNDO_AVAILABLE in words that fit a fresh install too", async () => {
    const res = await call("POST", "/api/action/undo");
    expect(res.body.error.code).toBe("NO_UNDO_AVAILABLE");
    expect(res.body.error.message).not.toMatch(/since the last Undo/i);
  });

  it("refuses Companion's Undo once the show it was saved on has ended, and hides it", async () => {
    h.state.broadcast = {
      ...liveBroadcast(),
      snippet: { title: "Jumu'ah Khutbah", description: "desc" },
      status: { privacyStatus: "public", lifeCycleStatus: "live" },
    };
    await call("POST", "/api/action/update", { title: "Jumu'ah Khutbah — name fixed" });
    expect((await call("GET", "/api/dashboard/state")).body.undo).not.toBeNull();
    // The show ends; a private test broadcast is next.
    const test = {
      id: "bc2",
      snippet: {
        title: "Test stream",
        description: "",
        scheduledStartTime: new Date(Date.now() + 3600_000).toISOString(),
      },
      status: { privacyStatus: "private", lifeCycleStatus: "ready" },
      contentDetails: { boundStreamId: "s1" },
    };
    // Ended, not deleted: YouTube still has it, under neither status list.
    h.state.completed = [{ ...h.state.broadcast, status: { privacyStatus: "public", lifeCycleStatus: "complete" } }];
    h.state.broadcast = null;
    h.state.upcoming = [test];
    await call("POST", "/api/action/refresh");

    // The Companion base: no confirmation step stands in front of this key.
    const res = await call("POST", "/api/action/undo");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: false,
      error: { code: "UNDO_TARGET_CHANGED", message: expect.stringContaining("nothing changed") },
    });
    expect(h.state.upcoming[0]).toEqual(test);
    expect((await call("GET", "/api/dashboard/state")).body.undo).toBeNull();
  });

  it("refuses Companion's public press off air on a guessed target, and lets the dashboard's through", async () => {
    const guess = {
      id: "bc2",
      snippet: {
        title: "Test stream",
        description: "",
        scheduledStartTime: new Date(Date.now() + 3600_000).toISOString(),
      },
      status: { privacyStatus: "private", lifeCycleStatus: "ready" },
      contentDetails: { boundStreamId: "s1" },
    };
    h.state.broadcast = null;
    h.state.upcoming = [structuredClone(guess)];

    const res = await call("POST", "/api/action/privacy", { status: "public" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: false,
      error: {
        code: "PUBLIC_NEEDS_NAMED_TARGET",
        message:
          "Not made public: nothing is on air and no broadcast is chosen. Choose one on Broadcasts, or go live first.",
      },
    });
    expect(h.state.upcoming[0]).toEqual(guess);

    // The dashboard names the broadcast it shows, so its press goes ahead as before.
    const dash = await call("POST", "/api/dashboard/action/privacy", { status: "public", expectTargetId: "bc2" });
    expect(dash.body).toMatchObject({ success: true, status: { privacyStatus: "public" } });
  });

  it("refreshes the cache from YouTube", async () => {
    const res = await call("POST", "/api/action/refresh");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, health: "ok" });
    expect(res.body.status.title).toBe("Original title");
  });

  it("refresh returns the full dashboard state — quota/undo/apiEnabled, not a partial cache (PRD-10 §1)", async () => {
    // Make an undoable change so an undo snapshot exists to surface across the refresh.
    await call("POST", "/api/action/update", { title: "Changed" });

    const refresh = await call("POST", "/api/action/refresh");
    expect(refresh.status).toBe(200);
    expect(refresh.body.success).toBe(true);

    // The refresh payload carries the same authoritative fields the /state route serves — a raw
    // cache snapshot has none of these, and the client would blank them until the next push.
    const state = await call("GET", "/api/dashboard/state");
    expect(refresh.body.quota).toEqual(state.body.quota);
    expect(refresh.body.quota).toMatchObject({ limit: 10000 });
    expect(refresh.body.apiEnabled).toBe(state.body.apiEnabled);
    expect(refresh.body).toHaveProperty("busy", false);
    // Fully-assembled state fields the raw snapshot never carried are present too.
    expect(typeof refresh.body.displayLabel).toBe("string");
    // Undo stayed available across the refresh (the operator can still revert immediately).
    expect(refresh.body.undo).not.toBeNull();
    expect(refresh.body.undo).toEqual(state.body.undo);
  });

  it("returns 200 + NO_UNDO_AVAILABLE when nothing has changed yet", async () => {
    const res = await call("POST", "/api/action/undo");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: false,
      error: { code: "NO_UNDO_AVAILABLE", message: expect.any(String) },
    });
  });

  it("returns 200 + INVALID_PRESET for an unknown preset id", async () => {
    const res = await call("POST", "/api/action/preset", { presetId: "nope" });
    expect(res.status).toBe(200);
    expect(res.body.error.code).toBe("INVALID_PRESET");
  });

  it("returns 200 + MISSING_TEMPLATE_VARS when a template var has no value and no fallback", async () => {
    const id = await createPreset({ title: "Khutbah — {speaker}" });
    const res = await call("POST", "/api/action/preset", { presetId: id });
    expect(res.status).toBe(200);
    expect(res.body.error).toMatchObject({ code: "MISSING_TEMPLATE_VARS" });
    expect(res.body.error.message).toContain("speaker");
  });

  it("returns 200 + INVALID_REQUEST for a malformed body", async () => {
    const res = await call("POST", "/api/action/update", { title: "" });
    expect(res.status).toBe(200);
    expect(res.body.error.code).toBe("INVALID_REQUEST");
  });

  it("returns 200 + NO_TARGET_FOUND on an idle channel", async () => {
    h.state.broadcast = null;
    const res = await call("POST", "/api/action/update", { title: "x" });
    expect(res.status).toBe(200);
    expect(res.body.error.code).toBe("NO_TARGET_FOUND");
  });

  it("returns 200 + SERVICE_DISABLED when the API master switch is off", async () => {
    const off = await call("PUT", "/api/dashboard/service", {
      apiEnabled: false,
    });
    expect(off.body).toEqual({ apiEnabled: false });
    const res = await call("POST", "/api/action/update", { title: "x" });
    expect(res.status).toBe(200);
    expect(res.body.error.code).toBe("SERVICE_DISABLED");
    // And no YouTube call was made — the switch is checked before the client is touched.
    expect(h.state.broadcast?.snippet?.title).toBe("Original title");
  });
});

/**
 * Tester report 4, item 5: switching the API off or on, and a press the app refused, never reached
 * /activity, and a refused press's audit entry named no broadcast.
 */
describe("the activity feed and the audit log hear the switch and the refusals", () => {
  const browser = { "content-type": "application/json", "sec-fetch-site": "same-origin" };
  const put = (headers: Record<string, string>, apiEnabled: boolean) =>
    fetch(`${h.url}/api/dashboard/service`, { method: "PUT", headers, body: JSON.stringify({ apiEnabled }) });
  const feed = () => h.logger.list().map((e) => e.message);

  it("says the API was switched off and on, and from where", async () => {
    await put(browser, false);
    await put({ "content-type": "application/json" }, true);
    expect(feed()).toEqual(
      expect.arrayContaining([
        "YouTube API switched off from the dashboard. Nothing is sent to YouTube until it is on again.",
        "YouTube API switched on from Companion.",
      ]),
    );
    await h.audit.settled();
    const entries = await h.audit.list();
    expect(entries.map((e) => e.action)).toEqual([
      "switched the YouTube API on (from Companion)",
      "switched the YouTube API off (from the dashboard)",
    ]);
  });

  it("says nothing when the switch is set to what it already was", async () => {
    await put(browser, true);
    expect(feed().some((m) => /switched (on|off)/.test(m))).toBe(false);
  });

  it("puts a refused press on the feed, with the action and where it came from", async () => {
    await put(browser, false);
    await call("POST", "/api/action/update", { title: "x" });
    const line = h.logger.list().find((e) => e.code === "SERVICE_DISABLED");
    expect(line).toMatchObject({ level: "warn", category: "action" });
    expect(line?.message).toMatch(/^Refused “Update live metadata” from Companion: /);
  });

  it("puts an invalid press on the feed too", async () => {
    await call("POST", "/api/action/privacy", { status: "loud" });
    const line = h.logger.list().find((e) => e.code === "INVALID_REQUEST");
    expect(line?.message).toMatch(/^Refused “Toggle privacy” from Companion: /);
  });

  it("does not say a refusal the runner already said twice", async () => {
    await call("POST", "/api/action/preset", { presetId: "nope" });
    await call("POST", "/api/action/undo", {});
    const said = h.logger.list().filter((e) => e.code === "INVALID_PRESET" || e.code === "NO_UNDO_AVAILABLE");
    expect(said.map((e) => e.code).sort()).toEqual(["INVALID_PRESET", "NO_UNDO_AVAILABLE"]);
  });

  it("names the broadcast a refused press was aimed at in the audit log", async () => {
    // The harness's live broadcast is the target once the channel has been read.
    await call("POST", "/api/action/refresh");
    await put(browser, false);
    await call("POST", "/api/action/update", { title: "x" });
    await h.audit.settled();
    const [entry] = await h.audit.list();
    expect(entry).toMatchObject({ outcome: "refused", code: "SERVICE_DISABLED", target: "bc1", targetTitle: "Original title" });
  });
});

// Tester report 4, item 2: the latch could be cleared only by editing store.json.
describe("DELETE /api/dashboard/latch (Disarm)", () => {
  it("clears the waiting title, says so on /activity, and records who", async () => {
    await h.store.update((s) => {
      s.cache.pendingMetadata = {
        payload: { title: "Tonight's lesson", privacyStatus: "unlisted" },
        targetId: "bc1",
        capturedAt: new Date().toISOString(),
        boundStreamId: "s1",
      };
    });
    const res = await call("DELETE", "/api/dashboard/latch");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ disarmed: true });
    expect(h.store.get().cache.pendingMetadata).toBeNull();
    expect(h.logger.list().some((e) => /Disarmed: “.Tonight's lesson.” will not be applied/.test(e.message))).toBe(true);
    await h.audit.settled();
    const [entry] = await h.audit.list();
    expect(entry).toMatchObject({ action: "disarmed the waiting title", outcome: "ok", target: "bc1" });
  });

  // Review of #118, item 5: it audited "disarmed the waiting title, ok" over nothing.
  it("answers that nothing was waiting, changes nothing, and does not audit a disarm", async () => {
    const res = await call("DELETE", "/api/dashboard/latch");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ disarmed: false });
    await h.audit.settled();
    const [entry] = await h.audit.list();
    expect(entry).toMatchObject({ action: "found nothing waiting to disarm", outcome: "ok" });
  });
});

/**
 * Companion shows `error.message` as it stands, in its log and on button-sized variables. zod 4's
 * own wording ("Invalid input: expected string, received undefined") is long and names no field,
 * so the bodies Companion sends carry short messages of their own (#73 review).
 */
describe("the messages Companion shows for a body it got wrong", () => {
  const PRIVACY = "must be public, unlisted or private.";
  it.each([
    ["POST", "/api/action/preset", {}, "presetId is required."],
    ["POST", "/api/action/preset", { presetId: "" }, "presetId is required."],
    ["POST", "/api/action/preset", { presetId: 7 }, "presetId must be text."],
    ["POST", "/api/action/preset", { presetId: "p", vars: { speaker: 1 } }, "Each var must be text."],
    ["POST", "/api/action/preset", { presetId: "p", vars: "speaker" }, "vars must be an object of names to text."],
    ["POST", "/api/action/update", {}, "title is required."],
    ["POST", "/api/action/update", { title: "" }, "title is required."],
    ["POST", "/api/action/update", { title: "T", description: 3 }, "description must be text."],
    ["POST", "/api/action/update", { title: "T", privacyStatus: "secret" }, `privacyStatus ${PRIVACY}`],
    ["POST", "/api/action/update", { title: "T", category: "" }, "category must not be empty."],
    ["POST", "/api/action/update", { title: "T", streamBoundId: "" }, "streamBoundId must not be empty."],
    ["POST", "/api/action/privacy", { status: "hidden" }, `status ${PRIVACY}`],
    ["POST", "/api/action/privacy", { mode: "flip" }, 'mode can only be "toggle".'],
    ["POST", "/api/action/privacy", { unlistedTo: "private" }, 'unlistedTo can only be "public".'],
    ["POST", "/api/dashboard/fill-request", {}, "presetId is required."],
    ["PUT", "/api/dashboard/service", { apiEnabled: "yes" }, "apiEnabled must be true or false."],
    ["POST", "/api/dashboard/broadcasts/prepare", {}, "scheduledStartTime is required."],
    [
      "POST",
      "/api/dashboard/broadcasts/prepare",
      { scheduledStartTime: "2026-12-07T18:00:00Z", privacyStatus: "nope" },
      `privacyStatus ${PRIVACY}`,
    ],
    ["POST", "/api/dashboard/broadcasts/prepare-and-go", { title: "" }, "title must not be empty."],
  ] as const)("%s %s %j → %s", async (method, route, body, message) => {
    const res = await call(method, route, body);
    expect(res.body.error).toEqual({ code: "INVALID_REQUEST", message });
  });
});

describe("action routes: YouTube error mapping survives the round trip", () => {
  it("maps a 401 to YOUTUBE_AUTH_ERROR", async () => {
    h.state.error = httpError(401);
    const res = await call("POST", "/api/action/update", { title: "x" });
    expect(res.status).toBe(200);
    expect(res.body.error.code).toBe("YOUTUBE_AUTH_ERROR");
  });

  it("maps a 403 quotaExceeded to YOUTUBE_QUOTA_EXCEEDED", async () => {
    h.state.error = httpError(403, "quotaExceeded");
    const res = await call("POST", "/api/action/update", { title: "x" });
    expect(res.status).toBe(200);
    expect(res.body.error.code).toBe("YOUTUBE_QUOTA_EXCEEDED");
  });

  it("maps a transport failure to NETWORK_ERROR, not an auth problem (PRD-06 §0)", async () => {
    h.state.error = Object.assign(new Error("connect ECONNREFUSED"), {
      code: "ECONNREFUSED",
    });
    const res = await call("POST", "/api/action/update", { title: "x" });
    expect(res.status).toBe(200);
    expect(res.body.error.code).toBe("NETWORK_ERROR");
  });

  it("returns 200 + BUSY_TRY_AGAIN once one action runs and one is queued (PRD §5.5)", async () => {
    let open!: () => void;
    h.state.gate = new Promise<void>((r) => {
      open = r;
    });
    const first = call("POST", "/api/action/update", { title: "a" });
    const second = call("POST", "/api/action/update", { title: "b" });
    // Wait for both requests to reach the runner and take the in-flight + queued slots. The queue
    // slot has no public reading; this is the one test that needs to see it.
    await vi.waitFor(() => {
      expect((h.runner as unknown as { queued: unknown }).queued).not.toBeNull();
    }, WAIT);
    const third = await call("POST", "/api/action/update", { title: "c" });
    expect(third.status).toBe(200);
    expect(third.body.error.code).toBe("BUSY_TRY_AGAIN");
    open();
    await Promise.all([first, second]);
  });
});

describe("dual-alias guarantee: /api/action/* and /api/dashboard/action/* are the same handler", () => {
  it("serves every action verb identically under both bases", async () => {
    const id = await createPreset({
      title: "Aliased",
      privacyStatus: "unlisted",
    });
    for (const base of ["/api/action", "/api/dashboard/action"]) {
      const res = await call("POST", `${base}/preset`, { presetId: id });
      expect(res.status, base).toBe(200);
      expect(res.body.success, base).toBe(true);
      expect(res.body.status.title, base).toBe("Aliased");
    }
    // Errors travel the same path too, not just the happy one.
    for (const base of ["/api/action", "/api/dashboard/action"]) {
      const res = await call("POST", `${base}/preset`, { presetId: "nope" });
      expect(res.status, base).toBe(200);
      expect(res.body.error.code, base).toBe("INVALID_PRESET");
    }
  });

  it("exposes update, privacy, undo and refresh under the dashboard base as well", async () => {
    for (const route of ["/update", "/privacy", "/undo", "/refresh"]) {
      const body = route === "/update" ? { title: "x" } : {};
      const res = await call("POST", `/api/dashboard/action${route}`, body);
      // Reachable and contract-abiding — never a 404 from a missing alias.
      expect(res.status, route).toBe(200);
      expect(res.body.success, route).toBe(true);
    }
  });
});

/**
 * The target precondition (review item 2) through the real route table. Kept to the envelope
 * every action uses — HTTP 200, `success:false`, the code in the body (PRD §7) — rather than a
 * 409, because the same router answers Companion, whose contract is that it never branches on
 * status codes.
 */
describe("action routes: the target precondition (expectTargetId)", () => {
  const refusal = {
    success: false,
    error: { code: "TARGET_CHANGED", message: "The target changed \u2014 check and press again." },
  };

  it("refuses preset, update and privacy aimed at another broadcast, on both bases, writing nothing", async () => {
    const id = await createPreset({ title: "Jumu'ah", privacyStatus: "unlisted" });
    const bodies: Record<string, Record<string, unknown>> = {
      "/preset": { presetId: id },
      "/update": { title: "Should not land" },
      "/privacy": { status: "unlisted" },
    };
    for (const base of ["/api/dashboard/action", "/api/action"]) {
      for (const [route, body] of Object.entries(bodies)) {
        const res = await call("POST", `${base}${route}`, { ...body, expectTargetId: "not-bc1" });
        expect(res.status, `${base}${route}`).toBe(200);
        expect(res.body, `${base}${route}`).toEqual(refusal);
      }
    }
    expect(h.state.broadcast).toEqual(liveBroadcast());
    expect((await call("POST", "/api/action/undo")).body.error.code).toBe("NO_UNDO_AVAILABLE");
  });

  it("goes ahead when the expected broadcast is still the target", async () => {
    const id = await createPreset({ title: "Jumu'ah", privacyStatus: "unlisted" });
    const preset = await call("POST", "/api/dashboard/action/preset", { presetId: id, expectTargetId: "bc1" });
    expect(preset.body).toMatchObject({ success: true, target: { id: "bc1" } });
    const update = await call("POST", "/api/dashboard/action/update", { title: "Landed", expectTargetId: "bc1" });
    expect(update.body).toMatchObject({ success: true, status: { title: "Landed" } });
    const privacy = await call("POST", "/api/dashboard/action/privacy", { status: "private", expectTargetId: "bc1" });
    expect(privacy.body).toMatchObject({ success: true, status: { privacyStatus: "private" } });
    expect(h.state.broadcast?.snippet?.title).toBe("Landed");
  });

  it("never passes the expectation on as metadata", async () => {
    // The update body is otherwise handed to the runner as the payload; the precondition is not a
    // field of the broadcast and must not reach the write.
    await call("POST", "/api/dashboard/action/update", { title: "Landed", expectTargetId: "bc1" });
    expect(JSON.stringify(h.state.broadcast)).not.toContain("expectTargetId");
  });

  it("goes ahead as before when no expectation is sent", async () => {
    const res = await call("POST", "/api/dashboard/action/update", { title: "Plain" });
    expect(res.body).toMatchObject({ success: true, status: { title: "Plain" } });
  });

  it("refuses an undo aimed at another broadcast, on both bases, writing nothing", async () => {
    // Undo can put a broadcast back to public, so it takes the same precondition (second review
    // of #85). The undo point stays for the press that names the right broadcast.
    await call("POST", "/api/dashboard/action/update", { title: "Landed" });
    const before = structuredClone(h.state.broadcast);
    for (const base of ["/api/dashboard/action", "/api/action"]) {
      const res = await call("POST", `${base}/undo`, { expectTargetId: "not-bc1" });
      expect(res.status, base).toBe(200);
      expect(res.body, base).toEqual(refusal);
    }
    expect(h.state.broadcast).toEqual(before);
    expect((await call("GET", "/api/dashboard/state")).body.undo).not.toBeNull();
  });

  it("undoes when the expected broadcast is still the target, on both bases", async () => {
    for (const base of ["/api/dashboard/action", "/api/action"]) {
      await call("POST", "/api/dashboard/action/update", { title: `Landed via ${base}` });
      const res = await call("POST", `${base}/undo`, { expectTargetId: "bc1" });
      expect(res.body, base).toMatchObject({ success: true, target: { id: "bc1" } });
      expect(h.state.broadcast?.snippet?.title, base).not.toBe(`Landed via ${base}`);
    }
  });

  it("undoes as before with an empty body, with no body, and without an expectation", async () => {
    for (const base of ["/api/dashboard/action", "/api/action"]) {
      await call("POST", "/api/dashboard/action/update", { title: "One" });
      expect((await call("POST", `${base}/undo`, {})).body.success, `${base} {}`).toBe(true);
      await call("POST", "/api/dashboard/action/update", { title: "Two" });
      expect((await call("POST", `${base}/undo`)).body.success, `${base} no body`).toBe(true);
    }
  });

  it("takes expectTargetId: null as 'no target expected', refusing all four actions on both bases", async () => {
    // Belt and braces for a dashboard that showed no broadcast (recheck of #85): a target that
    // resolves since is not the one it meant. Absent still means no check.
    const id = await createPreset({ title: "Jumu'ah", privacyStatus: "unlisted" });
    await call("POST", "/api/action/update", { title: "Undo point" });
    const before = structuredClone(h.state.broadcast);
    const bodies: Record<string, Record<string, unknown>> = {
      "/preset": { presetId: id },
      "/update": { title: "Should not land" },
      "/privacy": { status: "private" },
      "/undo": {},
    };
    for (const base of ["/api/dashboard/action", "/api/action"]) {
      for (const [route, body] of Object.entries(bodies)) {
        const res = await call("POST", `${base}${route}`, { ...body, expectTargetId: null });
        expect(res.status, `${base}${route}`).toBe(200);
        expect(res.body, `${base}${route}`).toEqual(refusal);
      }
    }
    expect(h.state.broadcast).toEqual(before);
  });

  it("still answers NO_TARGET_FOUND, writing nothing, when null was expected and none resolves", async () => {
    h.state.broadcast = null;
    for (const base of ["/api/dashboard/action", "/api/action"]) {
      const res = await call("POST", `${base}/update`, { title: "x", expectTargetId: null });
      expect(res.status, base).toBe(200);
      expect(res.body.error.code, base).toBe("NO_TARGET_FOUND");
    }
    expect(h.state.broadcast).toBeNull();
  });

  it("refuses an undo whose point is not the one the caller saw, on both bases, writing nothing", async () => {
    // expectUndoAt is the `capturedAt` of the point the dashboard showed (recheck of #85).
    const undoChanged = {
      success: false,
      error: {
        code: "UNDO_CHANGED",
        message: "Undo now points at a newer change — check what it would undo and press again.",
      },
    };
    await call("POST", "/api/dashboard/action/update", { title: "Landed" });
    const shown = (await call("GET", "/api/dashboard/state")).body.undo.capturedAt as string;
    const before = structuredClone(h.state.broadcast);
    for (const base of ["/api/dashboard/action", "/api/action"]) {
      const res = await call("POST", `${base}/undo`, { expectUndoAt: "2026-01-01T00:00:00.000Z" });
      expect(res.status, base).toBe(200);
      expect(res.body, base).toEqual(undoChanged);
    }
    expect(h.state.broadcast).toEqual(before);

    for (const base of ["/api/dashboard/action", "/api/action"]) {
      await call("POST", "/api/dashboard/action/update", { title: `Landed via ${base}` });
      const current = (await call("GET", "/api/dashboard/state")).body.undo.capturedAt as string;
      expect(current, base).not.toBe(shown);
      const res = await call("POST", `${base}/undo`, { expectTargetId: "bc1", expectUndoAt: current });
      expect(res.body, base).toMatchObject({ success: true, target: { id: "bc1" } });
    }
  });

  it("rejects an empty undo point expectation as a malformed body", async () => {
    await call("POST", "/api/dashboard/action/update", { title: "Landed" });
    const res = await call("POST", "/api/dashboard/action/undo", { expectUndoAt: "" });
    expect(res.status).toBe(200);
    expect(res.body.error.code).toBe("INVALID_REQUEST");
    expect(h.state.broadcast?.snippet?.title).toBe("Landed");
  });

  it("rejects an empty undo expectation as a malformed body", async () => {
    await call("POST", "/api/dashboard/action/update", { title: "Landed" });
    const res = await call("POST", "/api/dashboard/action/undo", { expectTargetId: "" });
    expect(res.status).toBe(200);
    expect(res.body.error.code).toBe("INVALID_REQUEST");
    expect(h.state.broadcast?.snippet?.title).toBe("Landed");
  });

  it("rejects an empty expectation as a malformed body", async () => {
    const res = await call("POST", "/api/dashboard/action/update", { title: "x", expectTargetId: "" });
    expect(res.status).toBe(200);
    expect(res.body.error.code).toBe("INVALID_REQUEST");
  });

  it("brings the dashboard state onto the new target after a refusal", async () => {
    await call("POST", "/api/action/refresh");
    expect((await call("GET", "/api/dashboard/state")).body.status.broadcastId).toBe("bc1");
    // YouTube now airs another broadcast; the dashboard still shows bc1 and says so.
    h.state.broadcast = { ...liveBroadcast(), id: "bc2", snippet: { title: "Minted", description: "" } };

    const res = await call("POST", "/api/dashboard/action/update", { title: "x", expectTargetId: "bc1" });
    expect(res.body.error.code).toBe("TARGET_CHANGED");
    await expect
      .poll(async () => (await call("GET", "/api/dashboard/state")).body.status.broadcastId)
      .toBe("bc2");
    expect(h.state.broadcast?.snippet?.title).toBe("Minted");
  });
});

describe("feedback routes (cache-served, zero quota)", () => {
  it("serves the health probe with the quota budget", async () => {
    const res = await call("GET", "/api/feedback/health");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: "ok",
      authenticated: true,
      apiEnabled: true,
      quotaLimit: 10000,
    });
  });

  it("reports auth_error + authenticated:false after YouTube rejects the token", async () => {
    h.state.error = httpError(401);
    // The threshold is 3 — escalate past it so health lands on auth_error rather than degraded.
    for (let i = 0; i < 3; i++) await call("POST", "/api/action/refresh");
    const res = await call("GET", "/api/feedback/health");
    expect(res.body).toMatchObject({
      status: "auth_error",
      authenticated: false,
    });
  });

  it("serves the active-preset superset after a preset is applied", async () => {
    const id = await createPreset({
      title: "Fajr",
      slug: "FAJR",
      privacyStatus: "public",
    });
    await call("POST", "/api/action/preset", { presetId: id });
    const res = await call("GET", "/api/feedback/active-preset");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      activePresetId: id,
      title: "Fajr",
      displayLabel: "FAJR",
      isLive: true,
      busy: false,
      health: "ok",
    });
    expect(res.body.activePreset.id).toBe(id);
    expect(typeof res.body.slugPng).toBe("string");
  });

  it("stops naming the preset everywhere once another broadcast is the target", async () => {
    const id = await createPreset({ title: "Fajr", slug: "FAJR", privacyStatus: "public" });
    await call("POST", "/api/action/preset", { presetId: id });
    const slugPng = async () =>
      Buffer.from(await (await fetch(`${h.url}/api/feedback/slug.png`)).arrayBuffer()).toString("base64");
    const lit = await slugPng();

    await h.store.update((s) => {
      s.cache.status.broadcastId = "another-broadcast";
    });

    const feedback = await call("GET", "/api/feedback/active-preset");
    expect(feedback.body).toMatchObject({ activePresetId: null, activePreset: null, displayLabel: "Custom" });
    const state = await call("GET", "/api/dashboard/state");
    expect(state.body).toMatchObject({ activePresetId: null, displayLabel: "Custom" });
    expect(state.body.slugPng).toBe(feedback.body.slugPng);
    expect(await slugPng()).not.toBe(lit);
  });

  it("serves status and busy", async () => {
    const status = await call("GET", "/api/feedback/status");
    expect(status.status).toBe(200);
    expect(status.body).toEqual({
      title: null,
      privacyStatus: null,
      isLive: false,
    });
    const busy = await call("GET", "/api/feedback/busy");
    expect(busy.body).toEqual({ busy: false });
  });

  it("renders slug.png, and 404s title.png when there is no live title to draw", async () => {
    const png = await fetch(`${h.url}/api/feedback/slug.png`);
    expect(png.status).toBe(200);
    expect(png.headers.get("content-type")).toBe("image/png");
    const title = await call("GET", "/api/feedback/title.png");
    expect(title.status).toBe(404);
  });

  it("serves each preset's label as an image, the title when there is no slug", async () => {
    // The apply keys need these: Companion's fonts draw an Arabic label as boxes
    const fiqh = await createPreset({ title: "درس الفقه", slug: "" });
    const jumuah = await createPreset({ title: "خطبة الجمعة", slug: "الجمعة" });
    const res = await call("GET", "/api/feedback/preset-labels");
    expect(res.status).toBe(200);
    expect(res.body[fiqh]).toBe(renderTextPng("درس الفقه", "slug"));
    expect(res.body[jumuah]).toBe(renderTextPng("الجمعة", "slug"));
  });
});

describe("dashboard routes", () => {
  it("serves the state rail from the cache", async () => {
    await call("POST", "/api/action/refresh");
    const res = await call("GET", "/api/dashboard/state");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      health: "ok",
      busy: false,
      apiEnabled: true,
      status: { title: "Original title", isLive: true },
    });
    expect(res.body.quota).toMatchObject({ limit: 10000 });
  });

  it("serves the first paint from the shared builder, not a hand-rolled subset", async () => {
    // This route used to duplicate the payload by hand, so every field added to the contract was
    // missing until the next SSE push. Pin the assembled-only fields and the contract's full key
    // set so a future addition can't silently go missing on load.
    await call("POST", "/api/action/refresh");
    const state = await call("GET", "/api/dashboard/state");
    const refresh = await call("POST", "/api/action/refresh");

    expect(typeof state.body.displayLabel).toBe("string");
    expect(state.body).toHaveProperty("targetConflict");
    const { success, error, ...refreshState } = refresh.body;
    expect(Object.keys(state.body).sort()).toEqual(
      Object.keys(refreshState).sort(),
    );
  });

  it("round-trips preset CRUD, and 404s an unknown id", async () => {
    const id = await createPreset({ title: "One" });
    const list = await call("GET", "/api/dashboard/presets");
    expect(list.body).toHaveLength(1);

    const updated = await call("PUT", `/api/dashboard/presets/${id}`, {
      title: "Two",
      privacyStatus: "private",
    });
    expect(updated.status).toBe(200);
    expect(updated.body.title).toBe("Two");

    const missing = await call("PUT", "/api/dashboard/presets/ghost", {
      title: "Two",
      privacyStatus: "private",
    });
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("INVALID_PRESET");

    const bad = await call("POST", "/api/dashboard/presets", {
      privacyStatus: "public",
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("INVALID_REQUEST");

    expect((await call("DELETE", `/api/dashboard/presets/${id}`)).status).toBe(
      200,
    );
    expect((await call("DELETE", `/api/dashboard/presets/${id}`)).status).toBe(
      404,
    );
  });

  it("exports and re-imports presets", async () => {
    await createPreset({ title: "Backed up" });
    const exported = await call("GET", "/api/dashboard/presets/export");
    expect(exported.body).toMatchObject({ version: 2 });

    const imported = await call("POST", "/api/dashboard/presets/import", {
      presets: exported.body.presets,
      mode: "replace",
    });
    expect(imported.status).toBe(200);
    expect(imported.body.count).toBe(1);
    expect(imported.body.presets[0].title).toBe("Backed up");
  });

  it("round-trips settings and rejects a malformed body", async () => {
    const put = await call("PUT", "/api/dashboard/settings", {
      defaultCategory: "22",
      defaultStreamBoundId: null,
    });
    expect(put.status).toBe(200);
    expect(
      (await call("GET", "/api/dashboard/settings")).body.defaultCategory,
    ).toBe("22");

    const bad = await call("PUT", "/api/dashboard/settings", {
      defaultCategory: "",
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("INVALID_REQUEST");
  });

  it("lists the channel's streams with a key hint, never a key, and 502s a YouTube failure", async () => {
    // Error first: a failed list is never cached, so the success below still hits YouTube. The
    // reverse order would be served from the router's 30s cache and prove nothing.
    h.state.error = httpError(401);
    const failed = await call("GET", "/api/dashboard/streams");
    expect(failed.status).toBe(502);
    expect(failed.body.error.code).toBe("YOUTUBE_AUTH_ERROR");

    // The stream key is a credential: anyone who reads it off a screen, a screenshot or a screen
    // share can push their own video onto the channel. Only a hint of its last characters leaves.
    const KEYS = ["abcd-efgh-ijkl-mnop-qrst", "wxyz-1234-5678-9abc-defg", "short-key"];
    h.state.error = undefined;
    h.state.streams = KEYS.map((key, i) => ({
      id: `s${i}`,
      snippet: { title: `Key ${i}` },
      cdn: {
        ingestionInfo: {
          streamName: key,
          ingestionAddress: "rtmp://a.rtmp.youtube.com/live2",
          rtmpsIngestionAddress: "rtmps://a.rtmps.youtube.com:443/live2",
        },
      },
    }));
    const ok = await call("GET", "/api/dashboard/streams");
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual([
      { id: "s0", title: "Key 0", keyHint: "…qrst" },
      { id: "s1", title: "Key 1", keyHint: "…defg" },
      // Too short for four characters to be only a hint.
      { id: "s2", title: "Key 2", keyHint: null },
    ]);

    const raw = JSON.stringify(ok.body);
    for (const key of KEYS) expect(raw).not.toContain(key);
    expect(raw).not.toContain("streamName");
    expect(raw).not.toContain("rtmp");
  });

  it("records actions on the activity feed", async () => {
    await call("POST", "/api/action/update", { title: "Logged" });
    const res = await call("GET", "/api/dashboard/logs");
    expect(res.status).toBe(200);
    const entries = Array.isArray(res.body) ? res.body : res.body.entries;
    expect(
      entries.some((e: { message: string }) => e.message.includes("Logged")),
    ).toBe(true);
  });

  it("raises a fill request and broadcasts it — reads don't consume it", async () => {
    const id = await createPreset({ title: "Lesson {topic}" });
    // A dashboard is open: without one, and with no phone push, nothing would show it.
    const dash = await openSocket("/api/dashboard/ws");

    const raised = await call("POST", "/api/dashboard/fill-request", {
      presetId: id,
    });
    expect(raised.status).toBe(200);
    expect(raised.body.success).toBe(true);

    // Every dashboard reads the same pending request off state; a read never clears it, so a
    // second surface (e.g. a phone over Tailscale) still sees it and pops its own popup.
    const first = await call("GET", "/api/dashboard/state");
    expect(first.body.fillRequest).toMatchObject({
      id: raised.body.id,
      presetId: id,
    });
    const second = await call("GET", "/api/dashboard/state");
    expect(second.body.fillRequest).toMatchObject({
      id: raised.body.id,
      presetId: id,
    });
    dash.ws.close();
  });

  // QA of #124, note 1: unlisted -> public is asked for by the module that knows it (2.16.0 sends
  // unlistedTo: "public"); an older key, which says unlisted goes private, still gets private.
  // Third review of #124, item 2: Generic HTTP buttons and scripts send extra fields (onAirOnly),
  // so an unknown field is still accepted; old apps are told apart by the unlistedTo echo alone.
  it("accepts a privacy request with a field it does not know", async () => {
    await call("POST", "/api/action/privacy", { status: "unlisted" });
    const res = await call("POST", "/api/action/privacy", { mode: "toggle", unlistedTo: "public", onAirOnly: true });
    expect(res.body).toMatchObject({ success: true, unlistedTo: "public", status: { privacyStatus: "public" } });
  });

  it("toggles an unlisted broadcast to private without unlistedTo, and to public with it", async () => {
    await call("POST", "/api/action/privacy", { status: "unlisted" });
    const old = await call("POST", "/api/action/privacy", {});
    expect(old.body).toMatchObject({ success: true, status: { privacyStatus: "private" } });
    await call("POST", "/api/action/privacy", { status: "unlisted" });
    const next = await call("POST", "/api/action/privacy", { unlistedTo: "public" });
    // The flag is echoed, so the module can tell this app from one that ignored it.
    expect(next.body).toMatchObject({ success: true, unlistedTo: "public", status: { privacyStatus: "public" } });
    expect(old.body).not.toHaveProperty("unlistedTo");
  });

  // Caveat rules, 2026-12-15: a Request fill key that nothing will show is refused, in words that
  // say what to do, rather than answered as a success that leaves the operator waiting.
  describe("a fill request nothing will show", () => {
    const FILL = "/api/dashboard/fill-request";
    const closed = (ws: WebSocket) => new Promise<void>((r) => (ws.readyState === ws.CLOSED ? r() : ws.once("close", () => r())));

    it("is refused when no dashboard is open and phone push is not set up, and raises nothing", async () => {
      const id = await createPreset({ title: "Lesson {topic}" });
      const res = await call("POST", FILL, { presetId: id });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ success: false, error: { code: "FILL_NOT_SHOWN" } });
      expect(res.body.error.message).toMatch(/open the dashboard/i);
      expect(res.body.error.message).toMatch(/Settings → Notifications/);
      expect((await call("GET", "/api/dashboard/state")).body.fillRequest).toBeNull();
    });

    it("is refused once the last dashboard closes; Companion's own socket is not a dashboard", async () => {
      const id = await createPreset({ title: "Lesson {topic}" });
      const deck = await openSocket("/api/feedback/ws");
      const dash = await openSocket("/api/dashboard/ws");
      dash.ws.close();
      await closed(dash.ws);
      await new Promise((r) => setTimeout(r, 20));
      expect((await call("POST", FILL, { presetId: id })).body.error?.code).toBe("FILL_NOT_SHOWN");
      deck.ws.close();
    });

    // Third review of #124, item 3: only a dashboard someone can see counts. The page says whether
    // it is visible when it connects and when that changes.
    it("is refused while the only dashboard is hidden, and goes through once it is shown", async () => {
      const id = await createPreset({ title: "Lesson {topic}" });
      const dash = await openSocket("/api/dashboard/ws?visible=0");
      expect((await call("POST", FILL, { presetId: id })).body.error?.code).toBe("FILL_NOT_SHOWN");
      dash.ws.send(JSON.stringify({ visible: true }));
      await dash.roundTrip();
      expect((await call("POST", FILL, { presetId: id })).body.success).toBe(true);
      dash.ws.send(JSON.stringify({ visible: false }));
      await dash.roundTrip();
      expect((await call("POST", FILL, { presetId: id })).body.error?.code).toBe("FILL_NOT_SHOWN");
      dash.ws.close();
      await closed(dash.ws);
    });

    it("does not count a hidden dashboard on the event stream, and counts a visible one", async () => {
      const id = await createPreset({ title: "Lesson {topic}" });
      const hidden = await openEventStream("/api/dashboard/stream?visible=0");
      await new Promise((r) => setTimeout(r, 20));
      expect((await call("POST", FILL, { presetId: id })).body.error?.code).toBe("FILL_NOT_SHOWN");
      const shown = await openEventStream("/api/dashboard/stream?visible=1");
      await new Promise((r) => setTimeout(r, 20));
      expect((await call("POST", FILL, { presetId: id })).body.success).toBe(true);
      hidden.close();
      shown.close();
    });

    it("goes through while a dashboard polls for state (its fallback when the push is down)", async () => {
      const id = await createPreset({ title: "Lesson {topic}" });
      await call("GET", "/api/dashboard/state?watching=1");
      expect((await call("POST", FILL, { presetId: id })).body.success).toBe(true);
    });

    it("goes through with no dashboard open when the phone push is delivered", async () => {
      const id = await createPreset({ title: "Lesson {topic}" });
      const realFetch = globalThis.fetch;
      vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) =>
        String(url).startsWith("https://ntfy.test") ? new Response("{}", { status: 200 }) : realFetch(url, init),
      );
      try {
        await call("PUT", "/api/dashboard/notify", { ntfyServer: "https://ntfy.test", ntfyTopic: "masjid-fill", publicBaseUrl: "http://studio.test:8080" });
        expect((await call("POST", FILL, { presetId: id })).body.success).toBe(true);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    // Review of #124, item 2: a push ntfy did not take shows nothing either.
    it("is refused, and withdrawn, when the phone push does not go through and no dashboard is open", async () => {
      const id = await createPreset({ title: "Lesson {topic}" });
      // A server nobody listens on: the push fails fast.
      await call("PUT", "/api/dashboard/notify", { ntfyServer: "http://127.0.0.1:9", ntfyTopic: "masjid-fill", publicBaseUrl: "http://studio.test:8080" });
      const res = await call("POST", FILL, { presetId: id });
      expect(res.body).toMatchObject({ success: false, error: { code: "FILL_NOT_SHOWN" } });
      expect((await call("GET", "/api/dashboard/state")).body.fillRequest).toBeNull();
    });
  });

  it("rejects a fill request for an unknown preset in the 200 envelope", async () => {
    const res = await call("POST", "/api/dashboard/fill-request", {
      presetId: "ghost",
    });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe("INVALID_PRESET");
  });

  it("round-trips the ntfy notify config and rejects a bad server URL", async () => {
    const put = await call("PUT", "/api/dashboard/notify", {
      ntfyServer: "",
      ntfyTopic: "masjid-fill",
      publicBaseUrl: "http://studio.tail1234.ts.net:8080",
    });
    expect(put.status).toBe(200);
    // Empty server falls back to the public default rather than persisting "".
    expect(put.body).toEqual({
      ntfyServer: "https://ntfy.sh",
      ntfyTopic: "masjid-fill",
      publicBaseUrl: "http://studio.tail1234.ts.net:8080",
    });
    expect((await call("GET", "/api/dashboard/notify")).body.ntfyTopic).toBe(
      "masjid-fill",
    );

    const bad = await call("PUT", "/api/dashboard/notify", {
      ntfyServer: "not a url",
      ntfyTopic: "",
      publicBaseUrl: "",
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("INVALID_REQUEST");
  });
});

/**
 * The pinned edit target, over real HTTP: choosing a broadcast has to actually change where the
 * next write lands, which is the only claim that matters and the one a unit test on resolveTarget
 * cannot make on its own.
 */
describe("edit target pin", () => {
  const idle = (id: string, title: string, hoursAhead: number) => ({
    id,
    snippet: {
      title,
      scheduledStartTime: new Date(
        Date.now() + hoursAhead * 3600_000,
      ).toISOString(),
      publishedAt: new Date().toISOString(),
    },
    status: { privacyStatus: "private", lifeCycleStatus: "created" },
    contentDetails: { boundStreamId: "s1" },
  });

  beforeEach(() => {
    // Idle channel with two indistinguishable-by-title events — the state that makes the app guess.
    h.state.broadcast = null;
    h.state.upcoming = [
      idle("soon", "Soonest", 1),
      idle("mine", "The one I want", 5),
    ];
  });

  it("sends the write to the pinned broadcast instead of the automatic pick", async () => {
    // Unpinned, an update lands on the soonest event.
    await call("POST", "/api/action/update", { title: "before" });
    expect(h.state.upcoming!.find((b) => b.id === "soon")!.snippet!.title).toBe(
      "before",
    );

    await call("PUT", "/api/dashboard/target", {
      id: "mine",
      label: "The one I want",
    });
    const res = await call("POST", "/api/action/update", { title: "after" });
    expect(res.body.target.id).toBe("mine");
    expect(h.state.upcoming!.find((b) => b.id === "mine")!.snippet!.title).toBe(
      "after",
    );
    // The automatic pick keeps the earlier value — the pin moved the write, it did not fan out.
    expect(h.state.upcoming!.find((b) => b.id === "soon")!.snippet!.title).toBe(
      "before",
    );
  });

  it("surfaces the pin on dashboard state and clears it back to automatic", async () => {
    await call("PUT", "/api/dashboard/target", {
      id: "mine",
      label: "The one I want",
    });
    expect(
      (await call("GET", "/api/dashboard/state")).body.targetPin,
    ).toMatchObject({
      id: "mine",
      label: "The one I want",
    });

    await call("PUT", "/api/dashboard/target", { id: null });
    expect(
      (await call("GET", "/api/dashboard/state")).body.targetPin,
    ).toBeNull();
    expect(
      (await call("POST", "/api/action/update", { title: "auto" })).body.target
        .id,
    ).toBe("soon");
  });

  it("falls back to the automatic pick and reports the pin as gone when it is deleted", async () => {
    await call("PUT", "/api/dashboard/target", {
      id: "mine",
      label: "The one I want",
    });
    h.state.upcoming = h.state.upcoming!.filter((b) => b.id !== "mine");

    const res = await call("POST", "/api/action/update", {
      title: "recovered",
    });
    expect(res.body.target.id).toBe("soon");
    const state = await call("GET", "/api/dashboard/state");
    expect(state.body.targetConflict.code).toBe("PINNED_TARGET_GONE");
    // Left standing deliberately: only the operator clears it, so the banner cannot disappear
    // before they have seen it.
    expect(state.body.targetPin.id).toBe("mine");
  });

  it("does not report the operator's own pin as drift", async () => {
    // Distinct stream keys, so no other conflict can mask the drift check.
    h.state.upcoming = [
      {
        ...idle("soon", "Soonest", 1),
        contentDetails: { boundStreamId: "s-a" },
      },
      {
        ...idle("mine", "The one I want", 5),
        contentDetails: { boundStreamId: "s-b" },
      },
    ];
    // A refresh first, so the app has a target on record to compare against.
    await call("POST", "/api/action/refresh");
    await call("PUT", "/api/dashboard/target", {
      id: "mine",
      label: "The one I want",
    });
    // No second explicit refresh here: the PUT fires its own, and that first post-pin refresh is
    // exactly where the false banner appeared. Waited for itself, not for a guessed 50 ms: a
    // second refresh could clear a banner the first one raised, and hide the bug.
    await h.refreshesSettled();

    // The target did change — because the operator said so. Reporting that back as "something
    // else is creating broadcasts, close Studio's stream page" accuses them of their own choice.
    const pinned = await call("GET", "/api/dashboard/state");
    expect(pinned.body.targetConflict).toBeNull();

    // Same on the way back to automatic.
    await call("PUT", "/api/dashboard/target", { id: null });
    await h.refreshesSettled();
    const cleared = await call("GET", "/api/dashboard/state");
    expect(cleared.body.targetConflict?.code ?? null).not.toBe("TARGET_DRIFT");
    // Unpinned with two upcoming, the ordinary ambiguity warning is the only one expected.
    expect(cleared.body.targetConflict?.code ?? null).toBe("MULTIPLE_UPCOMING");
  });

  it("rejects an empty id rather than storing an unusable pin", async () => {
    const res = await call("PUT", "/api/dashboard/target", { id: "" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_REQUEST");
  });
});

describe("setup route under a configured boot", () => {
  it("reports configured without ever echoing a secret", async () => {
    await h.store.update((s) => {
      s.credentials = {
        clientId: "id",
        clientSecret: "sec",
        refreshToken: "1//tok",
      };
    });
    const res = await call("GET", "/api/setup/status");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      configured: true,
      hasClientId: true,
      hasRefreshToken: true,
      // No browser to open in a headless boot, so the in-app OAuth flow is unavailable.
      connectMode: null,
    });
    expect(JSON.stringify(res.body)).not.toContain("1//tok");
  });
});

describe("categories route", () => {
  it("serves only assignable categories, sorted by title", async () => {
    h.state.categories = [
      { id: "24", snippet: { title: "Entertainment", assignable: true } },
      { id: "29", snippet: { title: "Nonprofits", assignable: false } },
      { id: "22", snippet: { title: "Blogs", assignable: true } },
    ];
    const res = await call("GET", "/api/dashboard/categories");
    expect(res.status).toBe(200);
    // Non-assignable is dropped: writing one back to a video is rejected by YouTube (PRD §6).
    expect(res.body).toEqual([
      { id: "22", title: "Blogs" },
      { id: "24", title: "Entertainment" },
    ]);
  });

  it("falls back to the id when a category carries no title", async () => {
    h.state.categories = [{ id: "17", snippet: { assignable: true } }];
    const res = await call("GET", "/api/dashboard/categories");
    // A blank row in the picker is worse than a numeric one — the operator can still pick it.
    expect(res.body).toEqual([{ id: "17", title: "17" }]);
  });

  it("asks YouTube once per region, then serves the cache", async () => {
    h.state.categories = [{ id: "22", snippet: { title: "Blogs", assignable: true } }];
    await call("GET", "/api/dashboard/categories");
    await call("GET", "/api/dashboard/categories");
    // The list is effectively static and costs a quota unit per call, so the second dashboard
    // load must not spend one.
    expect(h.state.categoryRegions).toEqual([h.regionCode]);
  });

  it("maps a YouTube failure to 502 with the error body", async () => {
    h.state.error = httpError(403, "quotaExceeded");
    const res = await call("GET", "/api/dashboard/categories");
    expect(res.status).toBe(502);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe("YOUTUBE_QUOTA_EXCEEDED");
  });

  it("does not cache a failure — the next load retries", async () => {
    h.state.error = httpError(403, "quotaExceeded");
    expect((await call("GET", "/api/dashboard/categories")).status).toBe(502);
    h.state.error = undefined;
    h.state.categories = [{ id: "22", snippet: { title: "Blogs", assignable: true } }];
    const res = await call("GET", "/api/dashboard/categories");
    expect(res.status).toBe(200);
    expect(res.body).toEqual([{ id: "22", title: "Blogs" }]);
    expect(h.state.categoryRegions).toHaveLength(2);
  });
});

describe("webhook route", () => {
  it("reports no webhook on a fresh store", async () => {
    const res = await call("GET", "/api/dashboard/webhook");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ url: null });
  });

  it("stores a url and reads it back", async () => {
    const put = await call("PUT", "/api/dashboard/webhook", {
      url: "https://hooks.example.test/state",
    });
    expect(put.status).toBe(200);
    expect(put.body).toEqual({ url: "https://hooks.example.test/state" });
    // Persisted, not just echoed.
    expect((await call("GET", "/api/dashboard/webhook")).body.url).toBe(
      "https://hooks.example.test/state",
    );
    expect(h.store.get().webhook.url).toBe("https://hooks.example.test/state");
  });

  it("treats an empty string as clearing the webhook", async () => {
    await call("PUT", "/api/dashboard/webhook", { url: "https://hooks.example.test/state" });
    const res = await call("PUT", "/api/dashboard/webhook", { url: "" });
    expect(res.status).toBe(200);
    // Null, not "": the dispatcher tests `url` for truthiness, and an empty string would be
    // stored as a configured-but-unusable endpoint.
    expect(res.body).toEqual({ url: null });
  });

  it("clears through surrounding whitespace too", async () => {
    const res = await call("PUT", "/api/dashboard/webhook", { url: "   " });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ url: null });
  });

  it("rejects a value that is not a url and leaves the stored one alone", async () => {
    await call("PUT", "/api/dashboard/webhook", { url: "https://hooks.example.test/state" });
    const res = await call("PUT", "/api/dashboard/webhook", { url: "not a url" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_REQUEST");
    expect(h.store.get().webhook.url).toBe("https://hooks.example.test/state");
  });

  it.each(["file:///etc/passwd", "javascript:alert(1)", "ftp://hooks.example.test/state"])(
    "rejects %s — a url, but not one a webhook can be delivered to",
    async (url) => {
      await call("PUT", "/api/dashboard/webhook", { url: "https://hooks.example.test/state" });
      const res = await call("PUT", "/api/dashboard/webhook", { url });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("INVALID_REQUEST");
      expect(res.body.error.message).toMatch(/http:\/\/ or https:\/\//);
      expect(h.store.get().webhook.url).toBe("https://hooks.example.test/state");
    },
  );

  it("still accepts a plain http url — a LAN receiver has no certificate", async () => {
    const res = await call("PUT", "/api/dashboard/webhook", { url: "http://192.168.1.20:9000/hook" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ url: "http://192.168.1.20:9000/hook" });
  });

  it("rejects a body with no url field", async () => {
    const res = await call("PUT", "/api/dashboard/webhook", {});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_REQUEST");
  });
});

/** Opens a push socket and buffers every frame, so a test can assert silence as well as arrival. */
async function openSocket(path: string, opts: WebSocket.ClientOptions = {}): Promise<{
  ws: WebSocket;
  frames: any[];
  roundTrip: () => Promise<void>;
}> {
  const ws = new WebSocket(`${h.url.replace("http://", "ws://")}${path}`, opts);
  const frames: any[] = [];
  ws.on("message", (data) => frames.push(JSON.parse(String(data))));
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  // Every frame the server queued before it answers this ping has arrived when the pong does:
  // one socket, in order, and ws answers pings itself (autoPong). So "nothing else came" can be
  // asserted without waiting a guessed while for it not to.
  const roundTrip = (): Promise<void> =>
    new Promise((resolve) => {
      ws.once("pong", () => resolve());
      ws.ping();
    });
  // The state frame is sent on connect, before any ping can be answered.
  await roundTrip();
  return { ws, frames, roundTrip };
}

describe("state push socket", () => {
  it("sends the current state on connect", async () => {
    // The poll loop is off in the harness, so prime the cache: an empty envelope would pass an
    // assertion on shape alone and prove nothing.
    await call("POST", "/api/action/refresh");
    const { ws, frames } = await openSocket("/api/feedback/ws");
    expect(frames).toHaveLength(1);
    expect(frames[0].event).toBe("state");
    expect(frames[0].state.status.title).toBe("Original title");
    ws.close();
  });

  it("serves the dashboard base as the same stream", async () => {
    // Both bases are mounted deliberately, mirroring the two /action bases — a dashboard
    // pointed at the Companion path (or the reverse) must not get a dead socket.
    await call("POST", "/api/action/refresh");
    const { ws, frames } = await openSocket("/api/dashboard/ws");
    expect(frames).toHaveLength(1);
    expect(frames[0].state.status.title).toBe("Original title");
    ws.close();
  });

  it("refuses an unknown upgrade path", async () => {
    await expect(openSocket("/api/nope")).rejects.toBeTruthy();
  });

  it("pushes on a real change and stays quiet on a no-op tick", async () => {
    await call("POST", "/api/action/refresh");
    const { ws, frames, roundTrip } = await openSocket("/api/feedback/ws");
    // Producers emit liberally; the socket dedupes by signature, so this must not reach anyone.
    // emitChange is synchronous, so a frame it caused would be queued before the ping goes out.
    h.events.emitChange();
    await roundTrip();
    expect(frames).toHaveLength(1);

    await call("POST", "/api/action/update", { title: "Pushed" });
    await vi.waitFor(() => expect(frames.at(-1).state.status.title).toBe("Pushed"), WAIT);
    expect(frames.length).toBeGreaterThan(1);
    ws.close();
  });

  it("pushes a slug edit on the active preset at once, not on the next heartbeat", async () => {
    const id = await createPreset({ title: "Jumu'ah", slug: "FAJR" });
    await call("POST", "/api/action/preset", { presetId: id });
    const { ws, frames, roundTrip } = await openSocket("/api/feedback/ws");
    expect(frames.at(-1).state.displayLabel).toBe("FAJR");

    const res = await call("PUT", `/api/dashboard/presets/${id}`, {
      title: "Jumu'ah",
      slug: "ISHA",
      privacyStatus: "public",
    });
    expect(res.status).toBe(200);
    // The write announces itself synchronously, so the frame is queued before the ping goes out:
    // no waiting on the 25 s heartbeat that used to be the only thing carrying it.
    await roundTrip();
    expect(frames.at(-1).state.displayLabel).toBe("ISHA");
    ws.close();
  });

  it("re-sends unchanged state when the client asks", async () => {
    await call("POST", "/api/action/refresh");
    const { ws, frames, roundTrip } = await openSocket("/api/feedback/ws");
    // A button configured after connect pulls state on demand instead of waiting for a change;
    // the content of the frame is ignored. The ping follows it, so its answer comes after.
    ws.send("resync");
    await roundTrip();
    expect(frames).toHaveLength(2);
    expect(frames[1].state.status.title).toBe("Original title");
    ws.close();
  });

  it("stops rebuilding state once a client disconnects", async () => {
    const before = h.events.listenerCount("change");
    const { ws } = await openSocket("/api/feedback/ws");
    expect(h.events.listenerCount("change")).toBe(before + 1);
    ws.close();
    // Without the close teardown the subscription (and its heartbeat) leaks for the process life.
    await vi.waitFor(() => expect(h.events.listenerCount("change")).toBe(before), WAIT);
  });
});

/**
 * Fourth review of #124, item 3. A dashboard that lost its network sends no close frame, so its
 * socket looked open until TCP gave up, and a Request fill key counted it as someone watching. The
 * ping now has to be answered by the next one. Only the interval timer is faked.
 */
describe("a socket that stops answering pings", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is cut at the next heartbeat, and no longer counts as a dashboard someone is watching", async () => {
    const { ws } = await openSocket("/api/dashboard/ws?visible=1", { autoPong: false });
    const closed = new Promise<void>((r) => ws.once("close", () => r()));
    const pinged = new Promise<void>((r) => ws.once("ping", () => r()));
    expect(h.fills.watched()).toBe(true);
    vi.advanceTimersByTime(HEARTBEAT_MS);
    await pinged;
    // Given the whole interval to answer.
    expect(h.wss.clients.size).toBe(1);
    expect(h.fills.watched()).toBe(true);
    vi.advanceTimersByTime(HEARTBEAT_MS);
    await closed;
    await vi.waitFor(() => expect(h.fills.watched()).toBe(false), WAIT);
    expect(h.wss.clients.size).toBe(0);
  });

  it.each(["/api/dashboard/ws?visible=1", "/api/feedback/ws"])("is not cut on %s while the client answers", async (path) => {
    const { ws, roundTrip } = await openSocket(path);
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(HEARTBEAT_MS);
      // Twice: the client's own pong has then reached the server ahead of the second ping.
      await roundTrip();
      await roundTrip();
    }
    expect(ws.readyState).toBe(ws.OPEN);
    expect(h.wss.clients.size).toBe(1);
    ws.close();
  });
});

/**
 * Fourth review of #124, item 5: the handshake awaits the session check, and the client can be gone
 * by the time it answers.
 */
describe("a client that leaves while its session is being checked", () => {
  it.each(["close", "reset"] as const)("leaves no socket and no watcher behind (%s)", async (how) => {
    let answer: () => void = () => {};
    const asked = new Promise<void>((reached) => {
      vi.spyOn(h.auth, "required", "get").mockReturnValue(true);
      vi.spyOn(h.auth, "callerOfHeaders").mockImplementation(() => {
        reached();
        return new Promise((r) => {
          answer = () => r({ kind: "session" } as never);
        });
      });
    });
    const { port } = h.server.address() as { port: number };
    const client = net.connect(port, "127.0.0.1");
    client.on("error", () => {});
    client.write(
      `GET /api/dashboard/ws?visible=1 HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
        "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n",
    );
    await asked;
    if (how === "reset") client.resetAndDestroy();
    else client.destroy();
    await new Promise((r) => setTimeout(r, 50));
    answer();
    await vi.waitFor(() => {
      expect(h.wss.clients.size).toBe(0);
      expect(h.fills.watched()).toBe(false);
    }, WAIT);
    await new Promise((r) => setTimeout(r, 50));
    expect(h.fills.watched()).toBe(false);
    vi.restoreAllMocks();
  });
});

describe("graceful shutdown (tester report 4)", () => {
  // ws 8's WebSocketServer.close() leaves existing clients connected, and the HTTP server's
  // closeAllConnections() does not reach upgraded sockets — so a shutdown that relied on those two
  // never finished while Companion was connected. The desktop app then never exited, and the old
  // process kept the socket and kept sending stale frames to a Companion that read "connected".

  /** Resolves with the close code and reason the client saw. */
  const closedWith = (ws: WebSocket) =>
    new Promise<{ code: number; reason: string }>((resolve) =>
      ws.once("close", (code, reason) => resolve({ code, reason: String(reason) })),
    );

  it("tells a connected Companion the server is restarting, and finishes", async () => {
    const { ws } = await openSocket("/api/feedback/ws");
    const seen = closedWith(ws);

    await closeServer(h.server, h.wss);

    // 1012 is "service restart": the module reconnects, and its keys show the link down meanwhile.
    expect(await seen).toEqual({ code: 1012, reason: "server restarting" });
    expect(h.wss.clients.size).toBe(0);
  });

  it("cuts a client that never answers the close, after the grace period", async () => {
    const { ws } = await openSocket("/api/feedback/ws");
    // A client that stopped reading (a frozen Companion, a dead network) never sends its half of
    // the close handshake. It must not hold the shutdown open.
    (ws as unknown as { _socket: { pause(): void } })._socket.pause();
    const started = Date.now();

    await closeServer(h.server, h.wss, { graceMs: 100 });

    expect(Date.now() - started).toBeLessThan(2000);
    expect(h.wss.clients.size).toBe(0);
    ws.terminate();
  });

  it("frees the port for a restart, and a client connects to the new server", async () => {
    const { ws } = await openSocket("/api/feedback/ws");
    const seen = closedWith(ws);
    const { port } = h.server.address() as { port: number };

    await closeServer(h.server, h.wss);
    await seen;

    // What the in-process restart (requestRestart) does next: listen again on the same port.
    const next = http.createServer((_req, res) => res.end());
    const nextWss = new (await import("ws")).WebSocketServer({ server: next });
    await new Promise<void>((resolve, reject) => {
      next.once("error", reject);
      next.listen(port, resolve);
    });
    try {
      const again = new WebSocket(`ws://127.0.0.1:${port}/`);
      await new Promise<void>((resolve, reject) => {
        again.once("open", () => resolve());
        again.once("error", reject);
      });
      again.close();
    } finally {
      await closeServer(next, nextWss);
    }
  });
});

/** Opens an SSE stream and buffers its text, so a test can count events and pings. */
async function openEventStream(route: string) {
  const ac = new AbortController();
  const res = await fetch(`${h.url}${route}`, { signal: ac.signal });
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let done = false;
  void (async () => {
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += decoder.decode(chunk.value, { stream: true });
      }
    } catch {
      // aborted
    }
    done = true;
  })();
  const count = (marker: string) => text.split("\n").filter((l) => l.startsWith(marker)).length;
  return {
    states: () => count("event: state"),
    pings: () => count(": ping"),
    isDone: () => done,
    close: () => ac.abort(),
  };
}

/**
 * Which stream re-sends state on its heartbeat (review item 15). The dashboard's does, so a quiet
 * channel and a dead server look different (spec 2.3); the Companion-facing one is documented as
 * one event per change, so its heartbeat stays a comment. Only the interval timer is faked: the
 * sockets and every other timer stay real.
 */
describe("SSE heartbeats, by stream", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("re-sends state on the dashboard stream and only pings on the feedback stream", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const dashboard = await openEventStream("/api/dashboard/stream");
    const feedback = await openEventStream("/api/feedback/stream");
    try {
      await vi.waitFor(() => {
        expect(dashboard.states()).toBe(1);
        expect(feedback.states()).toBe(1);
      });

      vi.advanceTimersByTime(HEARTBEAT_MS);

      await vi.waitFor(() => {
        expect(dashboard.states()).toBe(2);
        expect(feedback.pings()).toBe(1);
      });
      expect(feedback.states()).toBe(1);
      expect(dashboard.pings()).toBe(0);
    } finally {
      dashboard.close();
      feedback.close();
    }
  });
});

/**
 * Issue 043's thin slice through the real route table: with an admin seeded, exactly one route
 * enforces a session and every other route behaves as it did before.
 */
describe("the guarded route", () => {
  /** Signs in through the real login route and returns the browser's Cookie header. */
  async function signIn(): Promise<string> {
    const res = await fetch(`${h.url}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "operator", password: "a-long-enough-secret" }),
    });
    expect(res.status).toBe(200);
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`));
    return cookie!.split(";")[0];
  }

  /**
   * Every route a signed-out browser must still reach after issue 044 widened the guard across
   * `/api/dashboard/*`. What is left is Companion's, and stays open until issues 047 → 049 give
   * the module a token to carry.
   */
  const stillOpen = ["/api/feedback/health", "/api/feedback/status"];

  it("is open while no admin is seeded", async () => {
    expect((await call("GET", "/api/dashboard/settings")).status).toBe(200);
  });

  it("refuses a signed-out caller once an admin is seeded", async () => {
    await h.auth.seed({ name: "operator", password: "a-long-enough-secret" });
    const res = await call("GET", "/api/dashboard/settings");
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
  });

  it("admits a signed-in caller, on reads and writes alike", async () => {
    await h.auth.seed({ name: "operator", password: "a-long-enough-secret" });
    const cookie = await signIn();
    const read = await fetch(`${h.url}/api/dashboard/settings`, { headers: { cookie } });
    expect(read.status).toBe(200);
    const write = await fetch(`${h.url}/api/dashboard/settings`, {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ defaultCategory: "20", defaultStreamBoundId: null }),
    });
    expect(write.status).toBe(200);
    expect(h.store.get().defaults.defaultCategory).toBe("20");
  });

  it("guards the partial-update PATCHes exactly as their PUTs", async () => {
    await h.auth.seed({ name: "operator", password: "a-long-enough-secret" });
    const cookie = await signIn();
    const patches = [
      { route: "/api/dashboard/settings", body: { defaultCategory: "20" } },
      { route: "/api/dashboard/notify", body: { ntfyTopic: "masjid-fill" } },
    ];
    for (const { route, body } of patches) {
      const init = { method: "PATCH", body: JSON.stringify(body) };
      const json = { "content-type": "application/json" };
      const signedOut = await fetch(`${h.url}${route}`, { ...init, headers: json });
      expect(`${route} signed out → ${signedOut.status}`).toBe(`${route} signed out → 401`);
      const signedIn = await fetch(`${h.url}${route}`, { ...init, headers: { ...json, cookie } });
      expect(`${route} signed in → ${signedIn.status}`).toBe(`${route} signed in → 200`);
    }
    expect(h.store.get().defaults.defaultCategory).toBe("20");
    expect(h.store.get().notify.ntfyTopic).toBe("masjid-fill");
  });

  it("leaves the Companion-facing routes open — the guard stops at /api/dashboard", async () => {
    await h.auth.seed({ name: "operator", password: "a-long-enough-secret" });
    for (const route of stillOpen) {
      expect(`${route} → ${(await call("GET", route)).status}`).toBe(`${route} → 200`);
    }
    // Companion's action endpoints keep working too: the module holds no session and issue 049 is
    // what eventually gives it a token.
    expect((await call("POST", "/api/action/refresh")).status).toBe(200);
  });

  it("now refuses the rest of the dashboard too (issue 044)", async () => {
    await h.auth.seed({ name: "operator", password: "a-long-enough-secret" });
    // A sample here; guard.integration.test.ts is what walks the whole table.
    for (const route of ["/api/dashboard/presets", "/api/dashboard/state", "/api/dashboard/logs"]) {
      expect(`${route} → ${(await call("GET", route)).status}`).toBe(`${route} → 401`);
    }
  });
});

/**
 * Preparing a broadcast (PRD-16 §2, issue 062), through the real route table.
 *
 * The half that only shows up here is the boundary: creation is its own explicit route, and no
 * amount of applying presets or editing metadata reaches it.
 */
describe("preparing a broadcast is a deliberate press, never a side effect", () => {
  it("never inserts while applying a preset or an ad-hoc update", async () => {
    const id = await createPreset({ title: "Jumu'ah", privacyStatus: "public" });
    await call("POST", "/api/action/preset", { presetId: id });
    await call("POST", "/api/action/update", { title: "Ad hoc" });
    await call("POST", "/api/action/privacy", {});
    await call("POST", "/api/action/undo", {});
    expect(h.state.inserts).toHaveLength(0);
  });

  it("creates one on the explicit route, bound to the existing key, and records it as ours", async () => {
    await call("PUT", "/api/dashboard/settings", {
      defaultCategory: null,
      defaultStreamBoundId: "s1",
    });
    const id = await createPreset({ title: "Tonight", privacyStatus: "unlisted" });

    const res = await call("POST", "/api/dashboard/broadcasts/prepare", {
      presetId: id,
      scheduledStartTime: "2026-09-04T18:00:00.000Z",
    });

    expect(res.status).toBe(200);
    expect(h.state.inserts).toHaveLength(1);
    expect(h.state.inserts[0].snippet?.title).toBe("Tonight");
    expect(h.state.inserts[0].contentDetails?.enableAutoStart).toBe(true);
    expect(res.body.prepared.watchUrl).toBe("https://www.youtube.com/watch?v=made-1");

    const listed = await call("GET", "/api/dashboard/broadcasts/prepared");
    expect(listed.body.map((p: { id: string }) => p.id)).toEqual(["made-1"]);
  });
});

/**
 * A tester's report: the "Made here" list, the delete question and the `prepared` state push kept
 * the title a broadcast was prepared with after an ad-hoc update, a preset, a privacy toggle, an
 * Undo or a Companion press renamed it. Only a Broadcasts-page edit updated the record. Every write
 * the action runner lands now updates the record of the broadcast it wrote, and only that one.
 */
describe("the record of a broadcast made here follows the action runner's writes", () => {
  const record = (id: string, title: string) => ({
    id,
    title,
    privacyStatus: "private" as const,
    scheduledStartTime: null,
    streamId: "s1",
    watchUrl: `https://www.youtube.com/watch?v=${id}`,
    createdAt: "2026-12-01T10:00:00.000Z",
    presetId: null,
    airedAt: null,
    retiredAt: null,
    retiredReason: null,
    intendedStreamId: null,
  });
  const prepared = async (id = "bc1") =>
    ((await call("GET", "/api/dashboard/broadcasts/prepared")).body as Array<{ id: string; title: string; privacyStatus: string }>).find(
      (p) => p.id === id,
    );

  beforeEach(async () => {
    await h.store.update((s) => {
      s.preparedBroadcasts = [record("bc1", "Original title"), record("other", "Someone else")];
    });
  });

  it("takes the title and privacy of an ad-hoc update", async () => {
    const res = await call("POST", "/api/action/update", { title: "Renamed", privacyStatus: "unlisted" });
    expect(res.body.success).toBe(true);
    expect(await prepared()).toMatchObject({ title: "Renamed", privacyStatus: "unlisted" });
    expect(await prepared("other")).toMatchObject({ title: "Someone else", privacyStatus: "private" });
  });

  it("takes the title of an applied preset", async () => {
    const id = await createPreset({ title: "From the preset", privacyStatus: "unlisted" });
    expect((await call("POST", "/api/action/preset", { presetId: id })).body.success).toBe(true);
    expect(await prepared()).toMatchObject({ title: "From the preset", privacyStatus: "unlisted" });
  });

  it("takes a privacy change, and Undo puts the record back with the broadcast", async () => {
    expect((await call("POST", "/api/action/update", { title: "Renamed" })).body.success).toBe(true);
    expect(await prepared()).toMatchObject({ title: "Renamed" });
    expect((await call("POST", "/api/action/privacy", { status: "unlisted" })).body.success).toBe(true);
    expect(await prepared()).toMatchObject({ title: "Renamed", privacyStatus: "unlisted" });
    expect((await call("POST", "/api/action/undo", {})).body.success).toBe(true);
    expect(await prepared()).toMatchObject({ title: "Renamed", privacyStatus: "private" });
  });

  it("names the broadcast in the state push by its new title", async () => {
    h.state.broadcast = { ...liveBroadcast(), status: { privacyStatus: "private", lifeCycleStatus: "ready" } };
    h.state.upcoming = [h.state.broadcast];
    await call("POST", "/api/action/update", { title: "Renamed" });
    const state = await call("GET", "/api/dashboard/state");
    expect(state.body.prepared.title).toBe("Renamed");
  });

  it("creates no record for a broadcast this app did not make", async () => {
    await h.store.update((s) => {
      s.preparedBroadcasts = [record("other", "Someone else")];
    });
    await call("POST", "/api/action/update", { title: "Renamed" });
    expect((await call("GET", "/api/dashboard/broadcasts/prepared")).body.map((p: { id: string }) => p.id)).toEqual(["other"]);
  });
});

/**
 * PRD-18. Mounted beside the broadcasts router, so what only shows up here is that the path
 * reaches its own handler rather than a broadcasts `/:id` route. The fake's list never shows the
 * bind, as YouTube's can lag it, so the second press also proves a sequential press reuses.
 */
describe("prepare and go through the real route table (PRD-18)", () => {
  it("makes one broadcast on the first press and reuses it on the second", async () => {
    h.state.broadcast = null; // idle: nothing on air, so the press has something to prepare
    await call("PUT", "/api/dashboard/settings", { defaultCategory: null, defaultStreamBoundId: "s1" });
    const id = await createPreset({ title: "Tonight", privacyStatus: "unlisted" });

    const first = await call("POST", "/api/dashboard/broadcasts/prepare-and-go", { presetId: id });
    expect(first.status).toBe(200);
    expect(first.body.go).toMatchObject({ state: "ready", reused: false, broadcast: { id: "made-1" } });

    const second = await call("POST", "/api/dashboard/broadcasts/prepare-and-go", { presetId: id });
    expect(second.body.go).toMatchObject({ state: "ready", reused: true, broadcast: { id: "made-1" } });
    expect(h.state.inserts).toHaveLength(1);
  });
});

/**
 * The "Companion address" setting (owner's decision, 2026-12-07): where the fill page may send the
 * operator back to. Through the real route table, because the split it draws lives in the
 * mounting — any session reads it (the fill page checks redirects against it), only an admin
 * changes it.
 */
describe("the Companion address setting", () => {
  const ADMIN = { name: "operator", password: "a-long-enough-secret" };
  const USER = { name: "camera", password: "another-long-secret", role: "user" as const };

  async function cookieOf(who: { name: string; password: string }): Promise<string> {
    const res = await fetch(`${h.url}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: who.name, password: who.password }),
    });
    expect(res.status).toBe(200);
    return res.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`))!.split(";")[0];
  }

  async function as(
    cookie: string,
    method: "GET" | "PUT",
    route: string,
    body?: unknown,
  ): Promise<{ status: number; body: any }> {
    const res = await fetch(`${h.url}${route}`, {
      method,
      headers: { cookie, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  const ROUTE = "/api/dashboard/companion-address";

  it("starts unset", async () => {
    const res = await call("GET", ROUTE);
    expect(res).toEqual({ status: 200, body: { companionAddress: null } });
  });

  it("saves the origin, normalised, and reads it back", async () => {
    const put = await call("PUT", ROUTE, { companionAddress: " http://Companion.HamzaCami.org:8000/ " });
    expect(put).toEqual({ status: 200, body: { companionAddress: "http://companion.hamzacami.org:8000" } });
    expect((await call("GET", ROUTE)).body).toEqual({ companionAddress: "http://companion.hamzacami.org:8000" });
    expect(h.store.get().companionAddress).toBe("http://companion.hamzacami.org:8000");
  });

  it("clears it with an empty value or null", async () => {
    await call("PUT", ROUTE, { companionAddress: "http://companion.local:8000" });
    expect((await call("PUT", ROUTE, { companionAddress: "" })).body).toEqual({ companionAddress: null });
    await call("PUT", ROUTE, { companionAddress: "http://companion.local:8000" });
    expect((await call("PUT", ROUTE, { companionAddress: null })).body).toEqual({ companionAddress: null });
  });

  it("refuses anything but an origin with the reason, and keeps what was saved", async () => {
    await call("PUT", ROUTE, { companionAddress: "http://companion.local:8000" });
    const res = await call("PUT", ROUTE, { companionAddress: "http://companion.local:8000/tablet" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_REQUEST");
    expect(res.body.error.message).toMatch(/without a path/i);
    expect(h.store.get().companionAddress).toBe("http://companion.local:8000");
  });

  it("refuses a body that does not name the field, rather than reading it as a clear", async () => {
    await call("PUT", ROUTE, { companionAddress: "http://companion.local:8000" });
    const res = await call("PUT", ROUTE, {});
    expect(res.status).toBe(400);
    expect(h.store.get().companionAddress).toBe("http://companion.local:8000");
  });

  it("lets any session read it but only an admin change it", async () => {
    await h.auth.seed(ADMIN);
    await createAccount(h.store, USER);
    const admin = await cookieOf(ADMIN);
    const user = await cookieOf(USER);

    expect((await as(admin, "PUT", ROUTE, { companionAddress: "http://companion.local:8000" })).status).toBe(200);
    // The fill page runs under whoever opened the link — often the user account on a phone.
    expect(await as(user, "GET", ROUTE)).toEqual({
      status: 200,
      body: { companionAddress: "http://companion.local:8000" },
    });
    const refused = await as(user, "PUT", ROUTE, { companionAddress: "https://evil.example" });
    expect(refused.status).toBe(403);
    expect(h.store.get().companionAddress).toBe("http://companion.local:8000");
    // And a signed-out caller reads nothing.
    expect((await call("GET", ROUTE)).status).toBe(401);
  });

  it("records who changed it, and to what, in the audit log", async () => {
    await h.auth.seed(ADMIN);
    const admin = await cookieOf(ADMIN);
    await as(admin, "PUT", ROUTE, { companionAddress: "http://companion.local:8000" });
    await as(admin, "PUT", ROUTE, { companionAddress: "" });
    await new Promise((r) => setImmediate(r));
    await h.audit.settled();

    const log = await as(admin, "GET", "/api/dashboard/audit");
    // Newest first. Same path both times: the note is what tells setting from clearing.
    const [cleared, set] = log.body.entries;
    expect(cleared).toMatchObject({ action: "cleared the Companion address", notable: true });
    expect(set).toMatchObject({
      action: "set the Companion address",
      target: "http://companion.local:8000",
      notable: true,
      actor: { name: "operator" },
    });
  });

  it("logs a refused attempt as an attempt, not as a change", async () => {
    await h.auth.seed(ADMIN);
    await createAccount(h.store, USER);
    const admin = await cookieOf(ADMIN);
    const user = await cookieOf(USER);
    await as(admin, "PUT", ROUTE, { companionAddress: "http://companion.local:8000/tablet" });
    await as(user, "PUT", ROUTE, { companionAddress: "https://evil.example" });
    await new Promise((r) => setImmediate(r));
    await h.audit.settled();

    const log = await as(admin, "GET", "/api/dashboard/audit");
    const [forbidden, invalid] = log.body.entries;
    expect(forbidden).toMatchObject({ action: "tried to change the Companion address", outcome: "refused", status: 403 });
    expect(invalid).toMatchObject({ action: "tried to change the Companion address", outcome: "failed", status: 400 });
    for (const entry of [forbidden, invalid]) expect(entry.action).not.toMatch(/^(changed|set|cleared)\b/);
  });
});

/**
 * Who may change presets (owner's decision, 2026-12-10). Reading them stays open to any session
 * and to a device token — Companion builds its dropdowns and Presets tab from the list — and so
 * does applying one, which is an action route, not a presets route. Creating, editing, deleting
 * and importing are an admin's. With no accounts, the operator is the admin.
 */
describe("who may change presets", () => {
  const ADMIN = { name: "operator", password: "a-long-enough-secret" };
  const USER = { name: "camera", password: "another-long-secret", role: "user" as const };
  const SEEDED = {
    id: "seeded01",
    title: "Friday Khutbah",
    slug: "",
    description: "",
    privacyStatus: "unlisted" as const,
    category: null,
    streamBoundId: null,
    keepStream: false,
    titleFallback: null,
    descriptionFallback: null,
  };

  async function cookieOf(who: { name: string; password: string }): Promise<string> {
    const res = await fetch(`${h.url}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: who.name, password: who.password }),
    });
    expect(res.status).toBe(200);
    return res.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`))!.split(";")[0];
  }

  async function mint(): Promise<string> {
    const admin = h.store.get().accounts.find((a) => a.role === "admin")!;
    return (await h.auth.devices.create({ name: "companion machine", createdBy: admin.id })).token;
  }

  async function as(
    headers: Record<string, string>,
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    route: string,
    body?: unknown,
  ): Promise<{ status: number; body: any }> {
    const res = await fetch(`${h.url}${route}`, {
      method,
      headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  /** Every write the presets route takes, each one a change from the seeded list. */
  const WRITES: ReadonlyArray<{ method: "POST" | "PUT" | "PATCH" | "DELETE"; route: string; body?: unknown }> = [
    { method: "POST", route: "/api/dashboard/presets", body: { title: "Planted", privacyStatus: "private" } },
    { method: "PUT", route: `/api/dashboard/presets/${SEEDED.id}`, body: { title: "Renamed", privacyStatus: "private" } },
    { method: "DELETE", route: `/api/dashboard/presets/${SEEDED.id}` },
    {
      method: "POST",
      route: "/api/dashboard/presets/import",
      body: { presets: [{ title: "Merged", privacyStatus: "private" }], mode: "merge" },
    },
    {
      method: "POST",
      route: "/api/dashboard/presets/import",
      body: { presets: [{ id: "swap", title: "Replaced", privacyStatus: "private" }], mode: "replace" },
    },
    // A method or path the router does not serve is refused at the mount, before it can 404.
    { method: "PATCH", route: `/api/dashboard/presets/${SEEDED.id}`, body: { title: "Patched" } },
  ];

  const saved = () => JSON.stringify(h.store.get().presets);

  beforeEach(async () => {
    await h.store.update((s) => {
      s.presets = [{ ...SEEDED }];
    });
  });

  describe("with accounts", () => {
    beforeEach(async () => {
      await h.auth.seed(ADMIN);
      await createAccount(h.store, USER);
    });

    it("lets an admin create, edit, import and delete", async () => {
      const cookie = { cookie: await cookieOf(ADMIN) };
      const created = await as(cookie, "POST", "/api/dashboard/presets", { title: "Planted", privacyStatus: "private" });
      expect(created.status).toBe(201);
      const edited = await as(cookie, "PUT", `/api/dashboard/presets/${SEEDED.id}`, { title: "Renamed", privacyStatus: "private" });
      expect(edited.status).toBe(200);
      const merged = await as(cookie, "POST", "/api/dashboard/presets/import", {
        presets: [{ title: "Merged", privacyStatus: "private" }],
        mode: "merge",
      });
      expect(merged.status).toBe(200);
      expect(h.store.get().presets.map((p) => p.title)).toEqual(["Renamed", "Planted", "Merged"]);
      expect((await as(cookie, "DELETE", `/api/dashboard/presets/${created.body.id}`)).status).toBe(200);
      const replaced = await as(cookie, "POST", "/api/dashboard/presets/import", {
        presets: [{ id: "swap", title: "Replaced", privacyStatus: "private" }],
        mode: "replace",
      });
      expect(replaced.status).toBe(200);
      expect(h.store.get().presets.map((p) => [p.id, p.title])).toEqual([["swap", "Replaced"]]);
    });

    it("refuses a user with FORBIDDEN and says what was refused, and nothing is written", async () => {
      const cookie = { cookie: await cookieOf(USER) };
      const before = saved();
      for (const w of WRITES) {
        const res = await as(cookie, w.method, w.route, w.body);
        expect(res.status, `${w.method} ${w.route}`).toBe(403);
        expect(res.body.error, `${w.method} ${w.route}`).toEqual({ code: "FORBIDDEN", message: PRESETS_REFUSAL });
      }
      expect(saved()).toBe(before);
    });

    it("refuses a device token, and nothing is written", async () => {
      const bearer = { authorization: `Bearer ${await mint()}` };
      const before = saved();
      for (const w of WRITES) {
        const res = await as(bearer, w.method, w.route, w.body);
        expect(res.status, `${w.method} ${w.route}`).toBe(403);
        expect(res.body.error.code, `${w.method} ${w.route}`).toBe("FORBIDDEN");
      }
      expect(saved()).toBe(before);
    });

    it("refuses a caller with no credential with a 401, not a 403", async () => {
      for (const w of WRITES) {
        expect((await as({}, w.method, w.route, w.body)).status, `${w.method} ${w.route}`).toBe(401);
      }
      expect(h.store.get().presets).toEqual([SEEDED]);
    });

    it("still lets a user and a device token read the list and the export", async () => {
      const callers: Array<Record<string, string>> = [{ cookie: await cookieOf(USER) }, { authorization: `Bearer ${await mint()}` }];
      for (const headers of callers) {
        const list = await as(headers, "GET", "/api/dashboard/presets");
        expect(list).toEqual({ status: 200, body: [SEEDED] });
        const exported = await as(headers, "GET", "/api/dashboard/presets/export");
        expect(exported.status).toBe(200);
        expect(exported.body.presets).toEqual([SEEDED]);
      }
    });

    it("still lets a user and a device token apply a preset", async () => {
      const user = { cookie: await cookieOf(USER) };
      const applied = await as(user, "POST", "/api/dashboard/action/preset", { presetId: SEEDED.id });
      expect(applied.status).toBe(200);
      expect(applied.body).toMatchObject({ success: true, status: { title: "Friday Khutbah", privacyStatus: "unlisted" } });
      expect(h.state.broadcast?.snippet?.title).toBe("Friday Khutbah");

      await h.store.update((s) => {
        s.presets[0].title = "Lesson";
      });
      const bearer = { authorization: `Bearer ${await mint()}` };
      const pressed = await as(bearer, "POST", "/api/action/preset", { presetId: SEEDED.id });
      expect(pressed.status).toBe(200);
      expect(pressed.body).toMatchObject({ success: true, status: { title: "Lesson" } });
      expect(h.state.broadcast?.snippet?.title).toBe("Lesson");
    });
  });

  describe("with no accounts — the desktop and LAN install", () => {
    it("lets the operator change them as before: with no accounts there is no one else to be admin", async () => {
      expect(h.auth.required).toBe(false);
      const created = await call("POST", "/api/dashboard/presets", { title: "Planted", privacyStatus: "private" });
      expect(created.status).toBe(201);
      expect((await call("PUT", `/api/dashboard/presets/${SEEDED.id}`, { title: "Renamed", privacyStatus: "private" })).status).toBe(200);
      expect((await call("DELETE", `/api/dashboard/presets/${created.body.id}`)).status).toBe(200);
      const imported = await call("POST", "/api/dashboard/presets/import", {
        presets: [{ title: "Merged", privacyStatus: "private" }],
        mode: "merge",
      });
      expect(imported.status).toBe(200);
      expect(h.store.get().presets.map((p) => p.title)).toEqual(["Renamed", "Merged"]);
    });
  });
});

/**
 * What a tester found pressing the real keys (December 2026). Each block is the tester's repro.
 */
describe("a preset whose template is missing a value", () => {
  it("uses the fallback title when the description needs the same missing value", async () => {
    // The tester's preset: the lesson number in the title and in the description, a fallback for
    // the title only. The description's missing value used to refuse the whole press, so the
    // fallback title never landed.
    const id = await createPreset({
      title: "Lesson {lessonNum}",
      titleFallback: "Weekly lesson",
      description: "Lesson {lessonNum} of the series",
      privacyStatus: "private",
    });

    const res = await call("POST", "/api/action/preset", { presetId: id });

    expect(res.body).toMatchObject({ success: true, status: { title: "Weekly lesson" } });
    // Said on the press itself too, so Companion can put it on a key.
    expect(res.body.warning).toMatch(/description/i);
    expect(res.body.warning).toMatch(/kept|as it was/i);
    expect(res.body.warning).toContain("lessonNum");
    expect(h.state.broadcast?.snippet?.title).toBe("Weekly lesson");
    // Nothing usable for the description, so it is left as it was rather than blanked.
    expect(h.state.broadcast?.snippet?.description).toBe("desc");
    const feed = (await call("GET", "/api/dashboard/logs")).body as Array<{ level: string; message: string }>;
    expect(feed.some((e) => e.level === "warn" && /description/i.test(e.message) && e.message.includes("lessonNum"))).toBe(
      true,
    );
  });

  it("fails out loud, on the press and on the activity feed, when no title can be built", async () => {
    const id = await createPreset({ title: "Lesson {lessonNum}", description: "", privacyStatus: "private" });

    const res = await call("POST", "/api/action/preset", { presetId: id });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe("MISSING_TEMPLATE_VARS");
    expect(res.body.error.message).toContain("lessonNum");
    expect(res.body.error.message).toMatch(/fallback title/);
    expect(res.body.error.message).toMatch(/nothing changed/i);
    expect(h.state.broadcast?.snippet?.title).toBe("Original title");
    const feed = (await call("GET", "/api/dashboard/logs")).body as Array<{ code: string | null; message: string }>;
    expect(feed.some((e) => e.code === "MISSING_TEMPLATE_VARS" && e.message.includes("lessonNum"))).toBe(true);
  });
});

describe("Update: keep the current key (keepStream)", () => {
  beforeEach(async () => {
    h.state.binds = [];
    await call("PUT", "/api/dashboard/settings", { defaultCategory: null, defaultStreamBoundId: "s-laptop" });
  });

  it("still binds the default key when the option is absent", async () => {
    const res = await call("POST", "/api/action/update", { title: "Ad hoc" });
    expect(res.body.success).toBe(true);
    expect(h.state.binds).toEqual(["s-laptop"]);
  });

  it("leaves the bound stream alone when asked to, on both bases", async () => {
    for (const base of ["/api/action", "/api/dashboard/action"]) {
      const res = await call("POST", `${base}/update`, { title: `Kept ${base}`, keepStream: true });
      expect(res.body, base).toMatchObject({ success: true, status: { title: `Kept ${base}` } });
    }
    expect(h.state.binds).toEqual([]);
  });

  it("refuses keepStream together with a stream to bind, writing nothing", async () => {
    const res = await call("POST", "/api/action/update", { title: "Both", keepStream: true, streamBoundId: "s2" });
    expect(res.body).toMatchObject({ success: false, error: { code: "INVALID_REQUEST" } });
    expect(res.body.error.message).toMatch(/keepStream/);
    expect(h.state.broadcast?.snippet?.title).toBe("Original title");
    expect(h.state.binds).toEqual([]);
  });

  it("rejects a keepStream that is not true or false", async () => {
    const res = await call("POST", "/api/action/update", { title: "x", keepStream: "yes" });
    expect(res.body).toMatchObject({ success: false, error: { code: "INVALID_REQUEST" } });
  });
});

describe("Undo after a manual edit on the Broadcasts page", () => {
  it("reverts the manual edit, not the change before it", async () => {
    await call("POST", "/api/action/update", { title: "Ad hoc" });
    const edit = await call("PATCH", "/api/dashboard/broadcasts/bc1", {
      title: "Fixed by hand",
      privacyStatus: "unlisted",
    });
    expect(edit.status).toBe(200);
    expect(h.state.broadcast?.snippet?.title).toBe("Fixed by hand");
    // The dashboard's Undo now names the state the edit replaced.
    const shown = (await call("GET", "/api/dashboard/state")).body.undo;
    expect(shown).toMatchObject({ label: "Ad hoc", privacy: "private" });

    const res = await call("POST", "/api/action/undo");

    expect(res.body).toMatchObject({ success: true, status: { title: "Ad hoc", privacyStatus: "private" } });
    expect(h.state.broadcast?.snippet?.title).toBe("Ad hoc");
    expect(h.state.broadcast?.status?.privacyStatus).toBe("private");
  });

  it("leaves the undo point alone when the edit is on another broadcast", async () => {
    h.state.upcoming = [
      {
        id: "bc9",
        snippet: { title: "Next week", description: "", scheduledStartTime: new Date(Date.now() + 7 * 86400_000).toISOString() },
        status: { privacyStatus: "private", lifeCycleStatus: "ready" },
        contentDetails: { boundStreamId: "s1" },
      },
    ];
    await call("POST", "/api/action/update", { title: "Ad hoc" });
    const before = (await call("GET", "/api/dashboard/state")).body.undo;

    expect((await call("PATCH", "/api/dashboard/broadcasts/bc9", { title: "Next week, renamed" })).status).toBe(200);

    expect((await call("GET", "/api/dashboard/state")).body.undo).toEqual(before);
    const res = await call("POST", "/api/action/undo");
    expect(res.body).toMatchObject({ success: true, status: { title: "Original title" } });
  });

  it("drops the go-live latch for the broadcast it edited", async () => {
    // Idle: an action latches its intent for the broadcast YouTube may mint at go-live.
    const idle = {
      id: "bc5",
      snippet: { title: "Tonight", description: "", scheduledStartTime: new Date(Date.now() + 3600_000).toISOString() },
      status: { privacyStatus: "private", lifeCycleStatus: "ready" },
      contentDetails: { boundStreamId: "s1" },
    };
    h.state.broadcast = null;
    h.state.upcoming = [idle];
    await call("POST", "/api/action/update", { title: "Tonight, lesson 4" });
    expect(h.store.get().cache.pendingMetadata?.targetId).toBe("bc5");

    expect((await call("PATCH", "/api/dashboard/broadcasts/bc5", { title: "Tonight, lesson 5" })).status).toBe(200);

    expect(h.store.get().cache.pendingMetadata).toBeNull();
  });
});

describe("Undo puts the active preset back", () => {
  it("lights the preset that was active before the undone change", async () => {
    const id = await createPreset({ title: "Jumu'ah", privacyStatus: "private" });
    await call("POST", "/api/action/preset", { presetId: id });
    expect((await call("GET", "/api/dashboard/state")).body.activePresetId).toBe(id);
    await call("POST", "/api/action/update", { title: "Ad hoc" });
    expect((await call("GET", "/api/dashboard/state")).body.activePresetId).toBeNull();

    const res = await call("POST", "/api/action/undo");

    expect(res.body).toMatchObject({ success: true, status: { title: "Jumu'ah" } });
    expect((await call("GET", "/api/dashboard/state")).body.activePresetId).toBe(id);
  });

  it("leaves no preset lit when none was active before the undone change", async () => {
    const id = await createPreset({ title: "Jumu'ah", privacyStatus: "private" });
    await call("POST", "/api/action/preset", { presetId: id });

    await call("POST", "/api/action/undo");

    expect((await call("GET", "/api/dashboard/state")).body.activePresetId).toBeNull();
  });
});

describe("review of #101: an edit's undo point never makes a broadcast public", () => {
  it("live: public key, then the broadcast is hidden on the Broadcasts page, then Undo — it stays hidden", async () => {
    expect((await call("POST", "/api/action/privacy", { status: "public" })).body.success).toBe(true);
    expect(h.state.broadcast?.status?.privacyStatus).toBe("public");
    expect((await call("PATCH", "/api/dashboard/broadcasts/bc1", { privacyStatus: "private" })).status).toBe(200);

    const res = await call("POST", "/api/action/undo");

    expect(res.body.success).toBe(true);
    expect(h.state.broadcast?.status?.privacyStatus).toBe("private");
  });

  it("off air, on the broadcast prepared here: the same press, edit and Undo leave it private", async () => {
    const start = new Date(Date.now() + 3600_000).toISOString();
    h.state.broadcast = null;
    h.state.upcoming = [
      {
        id: "made-1",
        snippet: { title: "Tonight", description: "", scheduledStartTime: start },
        status: { privacyStatus: "private", lifeCycleStatus: "ready" },
        contentDetails: { boundStreamId: "s1" },
      },
    ];
    await h.store.update((s) => {
      s.preparedBroadcasts = [
        {
          id: "made-1",
          title: "Tonight",
          privacyStatus: "private",
          scheduledStartTime: start,
          streamId: "s1",
          watchUrl: "https://youtube.com/watch?v=made-1",
          createdAt: new Date().toISOString(),
          presetId: null,
          airedAt: null,
          retiredAt: null,
          retiredReason: null,
          intendedStreamId: null,
        },
      ];
    });
    expect((await call("POST", "/api/action/privacy", { status: "public" })).body.success).toBe(true);
    expect(h.state.upcoming[0].status?.privacyStatus).toBe("public");
    expect((await call("PATCH", "/api/dashboard/broadcasts/made-1", { privacyStatus: "private" })).status).toBe(200);

    const res = await call("POST", "/api/action/undo");

    expect(res.body.success).toBe(true);
    expect(h.state.upcoming[0].status?.privacyStatus).toBe("private");
  });

  it("still restores a privacy that was not public before the edit", async () => {
    await call("POST", "/api/action/update", { title: "Ad hoc" });
    await call("PATCH", "/api/dashboard/broadcasts/bc1", { privacyStatus: "unlisted" });
    await call("POST", "/api/action/undo");
    expect(h.state.broadcast?.status?.privacyStatus).toBe("private");
  });
});

describe("review of #101: every edit and delete waits its turn in the action queue", () => {
  /** Fills the action queue (one running, one waiting) with actions that hold it until released. */
  function holdQueue() {
    const releases: Array<() => void> = [];
    const enqueue = (h.runner as unknown as { enqueue: (t: () => Promise<void>) => Promise<void> }).enqueue.bind(h.runner);
    const held = [0, 1].map(() => enqueue(() => new Promise<void>((r) => releases.push(r))));
    return async () => {
      // The waiting one only gets its release once it runs.
      while (releases.length > 0 || h.runner.isBusy()) {
        releases.shift()?.();
        await new Promise((r) => setTimeout(r, 0));
      }
      await Promise.all(held);
    };
  }

  /** Holds the next broadcast write until the returned release is called. */
  function holdNextWrite() {
    let release!: () => void;
    h.state.holdNextUpdate = { until: new Promise<void>((r) => (release = r)), reached: false };
    return release;
  }
  const writeHeld = () => vi.waitFor(() => expect(h.state.holdNextUpdate?.reached).toBe(true), WAIT);
  /** Long enough for a request that is not waiting on the queue to have run to its end. */
  const settle = () => new Promise((r) => setTimeout(r, 50));

  const nextWeek = () => ({
    id: "bc9",
    snippet: { title: "Next week", description: "", scheduledStartTime: new Date(Date.now() + 7 * 86400_000).toISOString() },
    status: { privacyStatus: "private", lifeCycleStatus: "ready" },
    contentDetails: { boundStreamId: "s1" },
  });

  it("action then edit: hiding a public broadcast mid-press stays hidden", async () => {
    // Verified on the fake server: the edit landed while the press was between its read and its
    // write, and the press's PUT of the whole resource put the broadcast back to public.
    h.state.broadcast = { ...liveBroadcast(), status: { privacyStatus: "public", lifeCycleStatus: "live" } };
    const release = holdNextWrite();
    const press = call("POST", "/api/action/update", { title: "Ad hoc" });
    await writeHeld();

    const edit = call("PATCH", "/api/dashboard/broadcasts/bc1", { privacyStatus: "private" });
    await settle();
    release();
    const [pressed, edited] = await Promise.all([press, edit]);

    expect(pressed.body.success).toBe(true);
    expect(edited.status).toBe(200);
    expect(h.state.broadcast?.status?.privacyStatus).toBe("private");
    expect(h.state.broadcast?.snippet?.title).toBe("Ad hoc");
  });

  it("edit then action: the press does not write back what the edit just changed", async () => {
    const release = holdNextWrite();
    const edit = call("PATCH", "/api/dashboard/broadcasts/bc1", { description: "Fixed by hand" });
    await writeHeld();

    const press = call("POST", "/api/action/update", { title: "Ad hoc" });
    await settle();
    release();
    const [edited, pressed] = await Promise.all([edit, press]);

    expect(edited.status).toBe(200);
    expect(pressed.body.success).toBe(true);
    expect(h.state.broadcast?.snippet?.description).toBe("Fixed by hand");
    expect(h.state.broadcast?.snippet?.title).toBe("Ad hoc");
  });

  it("an edit waits however full the queue is, rather than being refused", async () => {
    h.state.upcoming = [nextWeek()];
    const release = holdQueue();
    await vi.waitFor(() => expect(h.runner.isBusy()).toBe(true), WAIT);

    const edit = call("PATCH", "/api/dashboard/broadcasts/bc9", { title: "Next week, renamed" });
    await settle();
    // Still waiting: nothing written yet.
    expect(h.state.upcoming[0].snippet?.title).toBe("Next week");
    await release();

    const res = await edit;
    expect(res.status).toBe(200);
    expect(h.state.upcoming[0].snippet?.title).toBe("Next week, renamed");
  });

  it("the one-waiting cap still counts actions, and never the edits waiting with them", async () => {
    let open!: () => void;
    h.state.gate = new Promise<void>((r) => (open = r));
    const first = call("POST", "/api/action/update", { title: "a" });
    await vi.waitFor(() => expect(h.runner.isBusy()).toBe(true), WAIT);
    const edits = [0, 1].map(() => call("PATCH", "/api/dashboard/broadcasts/bc1", { description: "by hand" }));
    await settle();
    // Two edits wait, and an action may still wait behind them.
    const second = call("POST", "/api/action/update", { title: "b" });
    await vi.waitFor(() => {
      expect((h.runner as unknown as { queued: unknown }).queued).not.toBeNull();
    }, WAIT);
    // A third action is one too many, as always.
    const third = await call("POST", "/api/action/update", { title: "c" });
    expect(third.body.error.code).toBe("BUSY_TRY_AGAIN");
    open();
    const answers = await Promise.all([first, ...edits, second]);
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200, 200]);
    expect(h.state.broadcast?.snippet?.title).toBe("b");
    expect(h.state.broadcast?.snippet?.description).toBe("by hand");
  });

  it("a go-live replay waiting behind an edit does not take the action's place: a press is still let wait", async () => {
    // The operator's public press once live is exactly the press that must not be refused.
    let finishEdit!: () => void;
    const edit = h.runner.runBroadcastEdit("bc1", () => new Promise<void>((r) => (finishEdit = r)));
    await vi.waitFor(() => expect(h.runner.isBusy()).toBe(true), WAIT);
    const replay = h.runner.replayPending(
      { targetId: "bc0", payload: { title: "Latched" }, capturedAt: new Date(Date.now() - 1000).toISOString(), boundStreamId: "s1" } as never,
      "bc1",
    ).catch((e: unknown) => e);
    await settle();

    const press = call("POST", "/api/action/privacy", { status: "public" });
    await settle();
    finishEdit();
    const pressed = await press;
    await Promise.all([edit, replay]);

    expect(pressed.body.error?.code).not.toBe("BUSY_TRY_AGAIN");
    expect(pressed.body.success).toBe(true);
  });

  it("an edit of a broadcast Undo and the latch know nothing of records nothing", async () => {
    h.state.upcoming = [nextWeek()];
    await call("POST", "/api/action/update", { title: "Ad hoc" });
    const point = h.store.get().cache.undoSnapshot;

    expect((await call("PATCH", "/api/dashboard/broadcasts/bc9", { title: "Next week, renamed" })).status).toBe(200);

    expect(h.store.get().cache.undoSnapshot).toEqual(point);
  });

  it("an edit of the broadcast the go-live latch is for drops the latch", async () => {
    const idle = {
      id: "bc5",
      snippet: { title: "Tonight", description: "", scheduledStartTime: new Date(Date.now() + 3600_000).toISOString() },
      status: { privacyStatus: "private", lifeCycleStatus: "ready" },
      contentDetails: { boundStreamId: "s1" },
    };
    h.state.broadcast = null;
    h.state.upcoming = [idle];
    await call("POST", "/api/action/update", { title: "Tonight, lesson 4" });
    // The undo point is elsewhere: the latch alone ties this broadcast to the edit.
    await h.store.update((s) => {
      s.cache.undoSnapshot = null;
    });

    expect((await call("PATCH", "/api/dashboard/broadcasts/bc5", { title: "Tonight, lesson 5" })).status).toBe(200);

    expect(h.store.get().cache.pendingMetadata).toBeNull();
  });

  it("answers 500 when the queued edit fails for a reason of this app's own", async () => {
    vi.spyOn(h.runner, "runBroadcastEdit").mockRejectedValueOnce(new Error("disk full"));

    const res = await call("PATCH", "/api/dashboard/broadcasts/bc1", { title: "Fixed by hand" });

    expect(res.status).toBe(500);
  });

  it("a delete waits for a press already on its broadcast, then forgets the latch that press armed", async () => {
    const test = {
      id: "bc7",
      snippet: { title: "Test", description: "", scheduledStartTime: new Date(Date.now() + 3600_000).toISOString() },
      status: { privacyStatus: "private", lifeCycleStatus: "ready" },
      contentDetails: { boundStreamId: "s-vertical" },
    };
    h.state.broadcast = null;
    h.state.upcoming = [test];
    const release = holdNextWrite();
    const press = call("POST", "/api/action/update", { title: "TEST QA — delete me" });
    await writeHeld();

    const removal = call("DELETE", "/api/dashboard/broadcasts/bc7", { confirm: true });
    await settle();
    release();
    const [, removed] = await Promise.all([press, removal]);

    expect(removed.status).toBe(200);
    expect(h.store.get().cache.pendingMetadata).toBeNull();
    expect(h.store.get().cache.undoSnapshot).toBeNull();
  });
});

describe("review of #101: the edits that leave the undo point alone, and the ones that do not", () => {
  it("a retime-only edit keeps the undo point, so the change before it can still be undone", async () => {
    await call("POST", "/api/action/update", { title: "Ad hoc" });
    const before = h.store.get().cache.undoSnapshot;

    const retime = new Date(Date.now() + 2 * 3600_000).toISOString();
    expect((await call("PATCH", "/api/dashboard/broadcasts/bc1", { scheduledStartTime: retime })).status).toBe(200);

    expect(h.store.get().cache.undoSnapshot).toEqual(before);
    expect((await call("POST", "/api/action/undo")).body.status.title).toBe("Original title");
  });

  it("a rebind-only edit replaces the undo point, so Undo puts the key back", async () => {
    h.state.binds = [];
    h.state.broadcast = null;
    h.state.upcoming = [
      {
        id: "bc5",
        snippet: { title: "Tonight", description: "", scheduledStartTime: new Date(Date.now() + 3600_000).toISOString() },
        status: { privacyStatus: "private", lifeCycleStatus: "ready" },
        contentDetails: { boundStreamId: "s1" },
      },
    ];
    await call("POST", "/api/action/update", { title: "Tonight, lesson 4", keepStream: true });

    expect((await call("PATCH", "/api/dashboard/broadcasts/bc5", { streamId: "s2" })).status).toBe(200);
    expect(h.store.get().cache.undoSnapshot?.label).toBe("Tonight, lesson 4");

    await call("POST", "/api/action/undo");
    expect(h.state.binds).toEqual(["s2", "s1"]);
    expect(h.state.upcoming[0].snippet?.title).toBe("Tonight, lesson 4");
  });
});

describe("review of #101: deleting a broadcast forgets what was waiting for it", () => {
  it("drops the go-live latch and the undo point that name the deleted broadcast", async () => {
    // The tester's repro: a test broadcast renamed while idle, then deleted. Its title stayed
    // armed for the next broadcast YouTube starts on that key.
    const test = {
      id: "bc7",
      snippet: { title: "Test", description: "", scheduledStartTime: new Date(Date.now() + 3600_000).toISOString() },
      status: { privacyStatus: "private", lifeCycleStatus: "ready" },
      contentDetails: { boundStreamId: "s-vertical" },
    };
    h.state.broadcast = null;
    h.state.upcoming = [test];
    await call("POST", "/api/action/update", { title: "TEST QA — delete me" });
    expect(h.store.get().cache.pendingMetadata?.targetId).toBe("bc7");
    expect(h.store.get().cache.undoSnapshot?.targetId).toBe("bc7");

    const res = await call("DELETE", "/api/dashboard/broadcasts/bc7", { confirm: true });

    expect(res.status).toBe(200);
    expect(h.store.get().cache.pendingMetadata).toBeNull();
    expect(h.store.get().cache.undoSnapshot).toBeNull();
  });

  it("keeps a latch and an undo point that name another broadcast", async () => {
    h.state.upcoming = [
      {
        id: "bc8",
        snippet: { title: "Spare", description: "", scheduledStartTime: new Date(Date.now() + 86400_000).toISOString() },
        status: { privacyStatus: "private", lifeCycleStatus: "ready" },
        contentDetails: { boundStreamId: "s1" },
      },
    ];
    await call("POST", "/api/action/update", { title: "Ad hoc" });
    const point = h.store.get().cache.undoSnapshot;

    expect((await call("DELETE", "/api/dashboard/broadcasts/bc8", { confirm: true })).status).toBe(200);

    expect(h.store.get().cache.undoSnapshot).toEqual(point);
  });

  /** A broadcast this app made, renamed while idle: its latch and undo point name it. */
  async function madeAndRenamed() {
    const made = {
      id: "made-1",
      snippet: { title: "Tonight", description: "", scheduledStartTime: new Date(Date.now() + 3600_000).toISOString() },
      status: { privacyStatus: "private", lifeCycleStatus: "ready" },
      contentDetails: { boundStreamId: "s1" },
    };
    h.state.broadcast = null;
    h.state.upcoming = [made];
    await h.store.update((s) => {
      s.preparedBroadcasts = [
        {
          id: "made-1",
          title: "Tonight",
          privacyStatus: "private",
          scheduledStartTime: made.snippet.scheduledStartTime,
          streamId: "s1",
          watchUrl: "https://youtube.com/watch?v=made-1",
          createdAt: new Date().toISOString(),
          presetId: null,
          airedAt: null,
          retiredAt: null,
          retiredReason: null,
          intendedStreamId: null,
        },
      ];
    });
    await call("POST", "/api/action/update", { title: "TEST QA — delete me" });
    expect(h.store.get().cache.pendingMetadata?.targetId).toBe("made-1");
    expect(h.store.get().cache.undoSnapshot?.targetId).toBe("made-1");
  }

  /** Fails store writes once YouTube no longer has the broadcast: every one, or only the first. */
  function failWritesAfterTheDelete(which: "first" | "every") {
    const update = h.store.update.bind(h.store);
    const failures = { count: 0 };
    vi.spyOn(h.store, "update").mockImplementation(async (fn, opts) => {
      if (h.state.upcoming?.length === 0 && (which === "every" || failures.count === 0)) {
        failures.count++;
        throw new Error("disk full");
      }
      return update(fn, opts);
    });
    return failures;
  }

  it("still forgets them when recording the deletion fails after YouTube deleted it, and says which part failed", async () => {
    await madeAndRenamed();
    // The first store write after YouTube's delete is the retired stamp: that one fails.
    const failures = failWritesAfterTheDelete("first");

    const res = await call("DELETE", "/api/dashboard/broadcasts/made-1", { confirm: true });

    expect(failures.count).toBe(1);
    expect(h.state.upcoming).toEqual([]);
    expect(res.status).toBe(200);
    expect(res.body.warning).toMatch(/from YouTube, but the app could not record it/);
    expect(res.body.warning).toMatch(/disk full/);
    // Not stamped retired, so the reply does not say it was.
    expect(res.body.retired).toBeNull();
    expect(h.store.get().cache.pendingMetadata).toBeNull();
    expect(h.store.get().cache.undoSnapshot).toBeNull();
    expect(h.logger.list().some((e) => e.level === "error" && /disk full/.test(e.message))).toBe(true);
  });

  it("on a full disk, never replays or undoes onto the deleted broadcast, though its latch and point stay on disk", async () => {
    await madeAndRenamed();
    const pending = h.store.get().cache.pendingMetadata!;
    failWritesAfterTheDelete("every");

    const res = await call("DELETE", "/api/dashboard/broadcasts/made-1", { confirm: true });

    expect(h.state.upcoming).toEqual([]);
    expect(res.status).toBe(200);
    expect(res.body.retired).toBeNull();
    expect(res.body.warning).toMatch(/could not clear/);
    expect(res.body.warning).toMatch(/will not be applied/);
    // Every write failed, so both are still in the store...
    expect(h.store.get().cache.pendingMetadata?.targetId).toBe("made-1");
    expect(h.store.get().cache.undoSnapshot?.targetId).toBe("made-1");

    // ...and neither is ever applied. The show goes live on the same key:
    const show = { ...liveBroadcast(), id: "show-1", snippet: { title: "The real show", description: "" } };
    show.contentDetails = { boundStreamId: "s1" };
    h.state.broadcast = show;
    expect(await h.runner.replayPending(pending, "show-1")).toBeNull();
    const undo = await call("POST", "/api/action/undo", {});
    expect(undo.body.success).toBe(false);
    expect(undo.body.error.code).toBe("NO_UNDO_AVAILABLE");
    expect(h.state.broadcast?.snippet?.title).toBe("The real show");
  });
});

describe("review of #101: keepStream and the default category; Undo and the active preset", () => {
  it("keepStream still applies the default category", async () => {
    h.state.binds = [];
    await call("PUT", "/api/dashboard/settings", { defaultCategory: "20", defaultStreamBoundId: "s-laptop" });

    const res = await call("POST", "/api/action/update", { title: "Kept", keepStream: true });

    expect(res.body.success).toBe(true);
    expect(h.state.binds).toEqual([]);
    expect((h.state.broadcast?.snippet as { categoryId?: string } | undefined)?.categoryId).toBe("20");
  });

  it("lights no preset when the one active before has been deleted since", async () => {
    const id = await createPreset({ title: "Jumu'ah", privacyStatus: "private" });
    await call("POST", "/api/action/preset", { presetId: id });
    await call("POST", "/api/action/update", { title: "Ad hoc" });
    expect((await call("DELETE", `/api/dashboard/presets/${id}`)).status).toBeLessThan(300);

    const res = await call("POST", "/api/action/undo");

    expect(res.body).toMatchObject({ success: true, status: { title: "Jumu'ah" } });
    expect((await call("GET", "/api/dashboard/state")).body.activePresetId).toBeNull();
  });

  it("undoes a point saved before points carried the active preset, lighting none", async () => {
    const id = await createPreset({ title: "Jumu'ah", privacyStatus: "private" });
    await call("POST", "/api/action/preset", { presetId: id });
    await call("POST", "/api/action/update", { title: "Ad hoc" });
    await h.store.update((s) => {
      delete (s.cache.undoSnapshot as { activePreset?: unknown }).activePreset;
    });

    const res = await call("POST", "/api/action/undo");

    expect(res.body).toMatchObject({ success: true, status: { title: "Jumu'ah" } });
    expect((await call("GET", "/api/dashboard/state")).body.activePresetId).toBeNull();
  });
});

describe("the state push says when the preset list changed", () => {
  it("carries a presetsVersion that moves when a preset is added, edited or removed, and only then", async () => {
    const first = (await call("GET", "/api/dashboard/state")).body.presetsVersion;
    expect(typeof first).toBe("string");
    expect((await call("GET", "/api/dashboard/state")).body.presetsVersion).toBe(first);

    const id = await createPreset({ title: "Jumu'ah", privacyStatus: "private" });
    const added = (await call("GET", "/api/dashboard/state")).body.presetsVersion;
    expect(added).not.toBe(first);

    expect((await call("PUT", `/api/dashboard/presets/${id}`, { title: "Jumu'ah khutbah", privacyStatus: "private" })).status).toBe(200);
    const edited = (await call("GET", "/api/dashboard/state")).body.presetsVersion;
    expect(edited).not.toBe(added);

    await call("DELETE", `/api/dashboard/presets/${id}`);
    expect((await call("GET", "/api/dashboard/state")).body.presetsVersion).toBe(first);
  });
});

/**
 * "Keep the broadcast's key" on a preset (owner's decision, 2026-12-11). A preset with no key of
 * its own used to bind the default key from Settings, so applying it to a broadcast on another key
 * (Vertical) moved that broadcast onto the encoder's. `keepStream` leaves the key alone on every
 * path that edits a broadcast; a prepare makes a new one, which has no key to keep, so it takes the
 * default key as a preset with no key always has.
 */
describe("a preset that keeps the broadcast's key (keepStream)", () => {
  const vertical = () => ({
    id: "bc-v",
    snippet: { title: "Vertical test", description: "", scheduledStartTime: new Date(Date.now() + 3600_000).toISOString() },
    status: { privacyStatus: "private", lifeCycleStatus: "ready" },
    contentDetails: { boundStreamId: "s-vertical" },
  });
  const keyOf = () => h.state.upcoming?.find((b) => b.id === "bc-v")?.contentDetails?.boundStreamId;
  /**
   * Pinned, for a Default preset: it reuses only on the default key, so a press would otherwise
   * leave bc-v alone and create a broadcast (presetPress.ts). A pin always wins. A Keep preset
   * needs none: it reuses a broadcast waiting on any key.
   */
  const pin = (id: string) =>
    h.store.update((s) => {
      s.targetPin = { id, label: null, pinnedAt: new Date().toISOString() };
    });

  beforeEach(async () => {
    h.state.binds = [];
    h.state.broadcast = null;
    h.state.upcoming = [vertical()];
    await call("PUT", "/api/dashboard/settings", { defaultCategory: null, defaultStreamBoundId: "s-laptop" });
  });

  it("is false on a preset created through the API without it, which then keeps to the default key", async () => {
    await pin("bc-v");
    const id = await createPreset({ title: "Old way", privacyStatus: "private" });
    expect(h.store.get().presets.find((p) => p.id === id)?.keepStream).toBe(false);

    // The pin is on another key, so it is that key's show (seventh review of #121, item 3): the
    // press leaves it as it is and makes its own on the default key.
    expect((await call("POST", "/api/action/preset", { presetId: id })).body.press).toMatchObject({ action: "created" });
    expect(h.state.binds).toEqual(["s-laptop"]);
    expect(keyOf()).toBe("s-vertical");
  });

  it("retitles a broadcast waiting on another key, unpinned, as it did before presses created (second review of #121, C)", async () => {
    h.state.upcoming = [{ ...vertical(), snippet: { ...vertical().snippet, scheduledStartTime: new Date(Date.now() + 10 * 60_000).toISOString() } }];
    const id = await createPreset({ title: "Kept", privacyStatus: "private", keepStream: true });
    expect((await call("POST", "/api/action/preset", { presetId: id })).body).toMatchObject({ success: true, press: { action: "updated", id: "bc-v" } });
    expect(h.state.inserts).toHaveLength(0);
    expect(keyOf()).toBe("s-vertical");
  });

  it("leaves the key alone on the action bus, the dashboard and the fill step", async () => {
    const id = await createPreset({ title: "Lesson {n|1}", privacyStatus: "private", keepStream: true });

    expect((await call("POST", "/api/action/preset", { presetId: id })).body).toMatchObject({ success: true, status: { title: "Lesson 1" } });
    expect((await call("POST", "/api/dashboard/action/preset", { presetId: id })).body.success).toBe(true);
    // The fill step and the phone's fill page send the values they asked for to the same route.
    const filled = await call("POST", "/api/dashboard/action/preset", { presetId: id, vars: { n: "4" }, expectTargetId: "bc-v" });
    expect(filled.body).toMatchObject({ success: true, status: { title: "Lesson 4" } });

    expect(h.state.binds).toEqual([]);
    expect(keyOf()).toBe("s-vertical");
  });

  it("still binds the default key with a Default preset, on the same broadcast", async () => {
    await pin("bc-v");
    const id = await createPreset({ title: "Default key", privacyStatus: "private", keepStream: false });
    expect((await call("POST", "/api/action/preset", { presetId: id })).body.success).toBe(true);
    expect(h.state.binds).toEqual(["s-laptop"]);
  });

  it("still applies the default category", async () => {
    await call("PUT", "/api/dashboard/settings", { defaultCategory: "20", defaultStreamBoundId: "s-laptop" });
    const id = await createPreset({ title: "Kept", privacyStatus: "private", keepStream: true });
    expect((await call("POST", "/api/action/preset", { presetId: id })).body.success).toBe(true);
    expect(h.state.binds).toEqual([]);
    expect((h.state.upcoming?.[0]?.snippet as { categoryId?: string } | undefined)?.categoryId).toBe("20");
  });

  it("Undo puts the title back and leaves the key where it was", async () => {
    const id = await createPreset({ title: "Kept", privacyStatus: "private", keepStream: true });
    await call("POST", "/api/action/preset", { presetId: id });

    const res = await call("POST", "/api/action/undo", {});

    expect(res.body).toMatchObject({ success: true, status: { title: "Vertical test" } });
    expect(h.state.binds).toEqual([]);
    expect(keyOf()).toBe("s-vertical");
  });

  it("latches no key, and keeps the latch on the broadcast's own key", async () => {
    const id = await createPreset({ title: "Kept", privacyStatus: "private", keepStream: true });
    await call("POST", "/api/action/preset", { presetId: id });

    const latch = h.store.get().cache.pendingMetadata;
    expect(latch).toMatchObject({ targetId: "bc-v", boundStreamId: "s-vertical", payload: { title: "Kept" } });
    expect(latch?.payload).not.toHaveProperty("streamBoundId");
  });

  it("refuses keepStream with a key of its own, on create, edit and import", async () => {
    const both = { title: "Both", privacyStatus: "private", keepStream: true, streamBoundId: "s2" };
    const created = await call("POST", "/api/dashboard/presets", both);
    expect(created.status).toBe(400);
    expect(created.body.error.message).toMatch(/keep/i);

    const id = await createPreset({ title: "One", privacyStatus: "private" });
    expect((await call("PUT", `/api/dashboard/presets/${id}`, both)).status).toBe(400);
    expect((await call("POST", "/api/dashboard/presets/import", { presets: [both], mode: "merge" })).status).toBe(400);
    expect(h.store.get().presets.map((p) => p.title)).toEqual(["One"]);
  });

  it("survives an export and a restore, and an old backup imports as Default", async () => {
    await createPreset({ title: "Kept", privacyStatus: "private", keepStream: true });
    await createPreset({ title: "Default", privacyStatus: "private" });
    const exported = (await call("GET", "/api/dashboard/presets/export")).body;

    const restored = await call("POST", "/api/dashboard/presets/import", { presets: exported.presets, mode: "replace" });
    expect(restored.status).toBe(200);
    expect(h.store.get().presets.map((p) => [p.title, p.keepStream])).toEqual([
      ["Kept", true],
      ["Default", false],
    ]);

    // A backup written before the field: no keepStream, so it keeps binding the default key.
    const old = await call("POST", "/api/dashboard/presets/import", {
      presets: [{ title: "Old backup", slug: "", description: "", privacyStatus: "private", category: null, streamBoundId: null }],
      mode: "replace",
    });
    expect(old.status).toBe(200);
    expect(h.store.get().presets[0]).toMatchObject({ title: "Old backup", keepStream: false });
  });

  // Review of #119: "keep" keeps the key a broadcast has. One with none has nothing to keep, so it
  // gets the default key, as before; left unbound, its latch could never replay.
  describe("on a broadcast with no key", () => {
    const unbound = () => ({ ...vertical(), id: "bc-u", contentDetails: {} });
    const unboundKey = () => h.state.upcoming?.find((b) => b.id === "bc-u")?.contentDetails?.boundStreamId;

    beforeEach(async () => {
      h.state.upcoming = [unbound()];
    });

    it("a Keep preset binds the default key, and the latch holds that key", async () => {
      const id = await createPreset({ title: "Kept", privacyStatus: "private", keepStream: true });
      expect((await call("POST", "/api/action/preset", { presetId: id })).body.success).toBe(true);
      expect(h.state.binds).toEqual(["s-laptop"]);
      expect(unboundKey()).toBe("s-laptop");
      expect(h.store.get().cache.pendingMetadata).toMatchObject({ targetId: "bc-u", boundStreamId: "s-laptop" });
    });

    it("Update with keepStream does the same", async () => {
      expect((await call("POST", "/api/action/update", { title: "Kept", keepStream: true })).body.success).toBe(true);
      expect(h.state.binds).toEqual(["s-laptop"]);
      expect(h.store.get().cache.pendingMetadata).toMatchObject({ targetId: "bc-u", boundStreamId: "s-laptop" });
    });

    it("a Keep preset on a broadcast with a key still leaves it alone", async () => {
      h.state.upcoming = [vertical()];
      const id = await createPreset({ title: "Kept", privacyStatus: "private", keepStream: true });
      expect((await call("POST", "/api/action/preset", { presetId: id })).body.success).toBe(true);
      expect(h.state.binds).toEqual([]);
      expect(keyOf()).toBe("s-vertical");
    });
  });

  it("prepares a new broadcast on the default key: a new one has no key to keep", async () => {
    const id = await createPreset({ title: "Tonight", privacyStatus: "unlisted", keepStream: true });

    const res = await call("POST", "/api/dashboard/broadcasts/prepare", {
      presetId: id,
      scheduledStartTime: new Date(Date.now() + 7200_000).toISOString(),
    });

    expect(res.status).toBe(200);
    expect(h.state.inserts).toHaveLength(1);
    expect(h.state.binds).toEqual(["s-laptop"]);
    expect(keyOf()).toBe("s-vertical");
  });

  it("prepare and go makes tonight's on the default key, leaving the broadcast on another key alone", async () => {
    const id = await createPreset({ title: "Tonight", privacyStatus: "unlisted", keepStream: true });

    const res = await call("POST", "/api/dashboard/broadcasts/prepare-and-go", { presetId: id });

    expect(res.status).toBe(200);
    expect(res.body.go).toMatchObject({ state: "ready", reused: false });
    expect(h.state.binds).toEqual(["s-laptop"]);
    expect(keyOf()).toBe("s-vertical");
  });
});

/**
 * One preset press updates the broadcast that will air, or creates one when none will (owner's
 * decision, 2026-12-13; shared/presetPress.ts). Through the real routes, with the prepare flow
 * wired as server.ts wires it.
 */
describe("a preset press updates the broadcast that will air, or creates one", () => {
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const at = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();
  /** Waiting on the OBS key with auto-start on, starting `offsetMs` from now. */
  const waiting = (id: string, offsetMs: number, contentDetails: Record<string, unknown> = {}): youtube_v3.Schema$LiveBroadcast => ({
    id,
    snippet: { title: `Title of ${id}`, description: "", scheduledStartTime: at(offsetMs), publishedAt: at(-24 * HOUR) },
    status: { privacyStatus: "private", lifeCycleStatus: "ready" },
    contentDetails: { boundStreamId: "s-obs", enableAutoStart: true, ...contentDetails },
  });
  const press = (presetId: string, extra: Record<string, unknown> = {}, base = "/api/action") =>
    call("POST", `${base}/preset`, { presetId, ...extra });
  const titleOf = (id: string) => h.state.upcoming?.find((b) => b.id === id)?.snippet?.title;

  beforeEach(async () => {
    h.state.broadcast = null;
    h.state.upcoming = [];
    h.state.binds = [];
    await call("PUT", "/api/dashboard/settings", { defaultCategory: null, defaultStreamBoundId: "s-obs" });
  });
  afterEach(async () => {
    await h.refreshesSettled();
  });

  it("creates a broadcast starting now when the channel has nothing, bound to the OBS key with auto-start", async () => {
    const id = await createPreset({ title: "Tonight's lesson", description: "Weekly class", privacyStatus: "unlisted" });

    const res = await press(id);

    expect(res.body).toMatchObject({
      success: true,
      target: { id: "made-1", isLive: false },
      status: { title: "Tonight's lesson", privacyStatus: "unlisted" },
      press: { action: "created", id: "made-1", title: "Tonight's lesson", url: "https://www.youtube.com/watch?v=made-1" },
    });
    expect(h.state.inserts).toHaveLength(1);
    const body = h.state.inserts[0];
    expect(body.snippet).toMatchObject({ title: "Tonight's lesson", description: "Weekly class" });
    expect(Math.abs(Date.parse(body.snippet!.scheduledStartTime!) - Date.now())).toBeLessThan(10_000);
    expect(body.status?.privacyStatus).toBe("unlisted");
    expect(body.contentDetails).toMatchObject({ enableAutoStart: true, enableAutoStop: true });
    expect(h.state.binds).toEqual(["s-obs"]);
    expect(h.store.get().preparedBroadcasts.map((p) => p.id)).toEqual(["made-1"]);
    expect(h.logger.list().some((e) => e.message.includes("Created by the preset"))).toBe(true);
  });

  it("updates the one it made on the next press, and never makes a second", async () => {
    const id = await createPreset({ title: "First", privacyStatus: "private" });
    await press(id);
    const again = await press(id);
    expect(again.body).toMatchObject({ success: true, press: { action: "updated", id: "made-1" } });
    expect(h.state.inserts).toHaveLength(1);
  });

  it("makes one broadcast for presets A then B pressed together, and B's title is on it", async () => {
    const a = await createPreset({ title: "Preset A", privacyStatus: "private" });
    const b = await createPreset({ title: "Preset B", privacyStatus: "private" });

    const [ra, rb] = await Promise.all([press(a), press(b)]);

    expect(ra.body.press).toMatchObject({ action: "created", id: "made-1" });
    expect(rb.body.press).toMatchObject({ action: "updated", id: "made-1" });
    expect(h.state.inserts).toHaveLength(1);
    expect(titleOf("made-1")).toBe("Preset B");
  });

  it("finds the broadcast it made even while YouTube's upcoming list does not show it yet", async () => {
    const id = await createPreset({ title: "First", privacyStatus: "private" });
    await press(id);
    await h.refreshesSettled();
    // The list lags the insert: only a read by id finds it.
    const made = h.state.upcoming!.find((x) => x.id === "made-1")!;
    h.state.upcoming = [];
    h.state.completed = [{ ...made, status: { ...made.status, lifeCycleStatus: "ready" } }];

    const again = await press(id);

    expect(again.body).toMatchObject({ success: true, press: { action: "updated", id: "made-1" } });
    expect(h.state.inserts).toHaveLength(1);
  });

  it("updates one waiting on the OBS key within the reuse window", async () => {
    h.state.upcoming = [waiting("soon", 90 * MIN)];
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    const res = await press(id);
    expect(res.body).toMatchObject({ success: true, press: { action: "updated", id: "soon" } });
    expect(h.state.inserts).toHaveLength(0);
    expect(titleOf("soon")).toBe("Tonight");
  });

  it("leaves Friday's broadcast alone and creates one that airs first", async () => {
    h.state.upcoming = [waiting("friday", 3 * 24 * HOUR)];
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    const res = await press(id);
    expect(res.body.press).toMatchObject({ action: "created", id: "made-1" });
    expect(titleOf("friday")).toBe("Title of friday");
  });

  it("follows the reuse window in Settings", async () => {
    await call("PATCH", "/api/dashboard/settings", { reuseWindowMinutes: 0 });
    h.state.upcoming = [waiting("soon", 10 * MIN)];
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    expect((await press(id)).body.press).toMatchObject({ action: "created" });
    expect(titleOf("soon")).toBe("Title of soon");
  });

  it("reuses one 5 hours overdue, moving its start to now in the same write", async () => {
    h.state.upcoming = [waiting("late", -5 * HOUR)];
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    const res = await press(id);
    expect(res.body.press).toMatchObject({ action: "updated", id: "late" });
    const moved = h.state.upcoming!.find((x) => x.id === "late")!.snippet!.scheduledStartTime!;
    expect(Math.abs(Date.parse(moved) - Date.now())).toBeLessThan(10_000);
  });

  it("leaves alone one on another key, one with auto-start off, and one over 12 hours old", async () => {
    h.state.upcoming = [
      waiting("vertical", 10 * MIN, { boundStreamId: "s-vertical" }),
      waiting("set-aside", 10 * MIN, { enableAutoStart: false }),
      waiting("old", -13 * HOUR),
    ];
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    expect((await press(id)).body.press).toMatchObject({ action: "created" });
    for (const other of ["vertical", "set-aside", "old"]) expect(titleOf(other)).toBe(`Title of ${other}`);
  });

  it("updates a pinned broadcast on its key, wherever it is scheduled", async () => {
    h.state.upcoming = [waiting("friday", 3 * 24 * HOUR)];
    await h.store.update((s) => {
      s.targetPin = { id: "friday", label: null, pinnedAt: new Date().toISOString() };
    });
    const id = await createPreset({ title: "Pinned", privacyStatus: "private" });
    expect((await press(id)).body.press).toMatchObject({ action: "updated", id: "friday" });
    expect(h.state.inserts).toHaveLength(0);
  });

  it("updates the live broadcast on its key and never creates beside it", async () => {
    h.state.broadcast = { ...liveBroadcast(), contentDetails: { boundStreamId: "s-obs" } };
    const id = await createPreset({ title: "On air", privacyStatus: "private" });
    expect((await press(id)).body).toMatchObject({ success: true, press: { action: "updated", id: "bc1" } });
    expect(h.state.inserts).toHaveLength(0);
  });

  it("refuses with a plain sentence when there is no key to create with, and creates nothing", async () => {
    await call("PUT", "/api/dashboard/settings", { defaultCategory: null, defaultStreamBoundId: null });
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    const res = await press(id);
    expect(res.body).toMatchObject({ success: false, error: { code: "INVALID_REQUEST" } });
    expect(res.body.error.message).toMatch(/Set the key OBS uses in Settings/);
    expect(h.state.inserts).toHaveLength(0);

    // A preset with its own key still creates, on that key.
    const own = await createPreset({ title: "Own key", privacyStatus: "private", streamBoundId: "s-own" });
    expect((await press(own)).body.press).toMatchObject({ action: "created" });
    expect(h.state.binds).toEqual(["s-own"]);
  });

  it("checks the dashboard's expectation against the decision: null for a press that creates", async () => {
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    const wrong = await press(id, { expectTargetId: "somewhere" }, "/api/dashboard/action");
    expect(wrong.body).toMatchObject({ success: false, error: { code: "TARGET_CHANGED" } });
    expect(h.state.inserts).toHaveLength(0);

    const created = await press(id, { expectTargetId: null }, "/api/dashboard/action");
    expect(created.body.press).toMatchObject({ action: "created", id: "made-1" });

    // A second "create" from a page that has not seen the first is refused, not a second broadcast.
    const stale = await press(id, { expectTargetId: null }, "/api/dashboard/action");
    expect(stale.body).toMatchObject({ success: false, error: { code: "TARGET_CHANGED" } });
    expect(h.state.inserts).toHaveLength(1);
  });

  it("still refuses a preset whose title needs a value nobody sent, creating nothing", async () => {
    const id = await createPreset({ title: "Lesson {n}", privacyStatus: "private" });
    const res = await press(id);
    expect(res.body.error.code).toBe("MISSING_TEMPLATE_VARS");
    expect(h.state.inserts).toHaveLength(0);
  });

  it("leaves Update metadata as it was: it never creates", async () => {
    const res = await call("POST", "/api/action/update", { title: "x" });
    expect(res.body.error.code).toBe("NO_TARGET_FOUND");
    expect(h.state.inserts).toHaveLength(0);
  });

  it("says what the next press will do on the state push", async () => {
    await call("POST", "/api/action/refresh");
    expect((await call("GET", "/api/dashboard/state")).body.nextPress).toEqual({
      action: "create",
      id: null,
      title: null,
      why: null,
      reason: null,
    });

    h.state.upcoming = [waiting("soon", 30 * MIN)];
    await call("POST", "/api/action/refresh");
    expect((await call("GET", "/api/dashboard/state")).body.nextPress).toMatchObject({
      action: "update",
      id: "soon",
      title: "Title of soon",
      why: "waiting",
    });

    await call("PUT", "/api/dashboard/service", { apiEnabled: false });
    expect((await call("GET", "/api/dashboard/state")).body.nextPress).toMatchObject({ action: "none", reason: expect.stringMatching(/paused/) });
  });

  it("says update for the broadcast a press just made, before any refresh lists it", async () => {
    await call("POST", "/api/action/refresh");
    const id = await createPreset({ title: "Made now", privacyStatus: "private" });
    await press(id);
    expect((await call("GET", "/api/dashboard/state")).body.nextPress).toMatchObject({ action: "update", id: "made-1" });
  });
});

describe("the next-press readout after a press updates", () => {
  it("names the broadcast by the title the press just wrote, before any refresh", async () => {
    h.state.broadcast = null;
    h.state.upcoming = [];
    h.state.binds = [];
    await call("PUT", "/api/dashboard/settings", { defaultCategory: null, defaultStreamBoundId: "s-obs" });
    await call("POST", "/api/action/refresh");
    const first = await createPreset({ title: "First title", privacyStatus: "private" });
    const second = await createPreset({ title: "Second title", privacyStatus: "private" });
    expect((await call("POST", "/api/action/preset", { presetId: first })).body.press).toMatchObject({ action: "created" });
    expect((await call("POST", "/api/action/preset", { presetId: second })).body.press).toMatchObject({ action: "updated" });
    expect((await call("GET", "/api/dashboard/state")).body.nextPress).toMatchObject({ action: "update", title: "Second title" });
    await h.refreshesSettled();
  });
});

/** Review of #121: three ways a press could make a second broadcast, or fail without a word. */
describe("a preset press after review of #121", () => {
  beforeEach(async () => {
    h.state.broadcast = null;
    h.state.upcoming = [];
    h.state.binds = [];
    await call("PUT", "/api/dashboard/settings", { defaultCategory: null, defaultStreamBoundId: "s-obs" });
  });
  afterEach(async () => {
    await h.refreshesSettled();
  });
  const press = (presetId: string) => call("POST", "/api/action/preset", { presetId });

  it("makes one broadcast for a preset with its own key pressed twice, on that key", async () => {
    const id = await createPreset({ title: "Women's section", privacyStatus: "private", streamBoundId: "s-vertical" });
    expect((await press(id)).body.press).toMatchObject({ action: "created", id: "made-1" });
    expect((await press(id)).body.press).toMatchObject({ action: "updated", id: "made-1" });
    expect(h.state.inserts).toHaveLength(1);
    expect(h.state.binds).toEqual(["s-vertical"]);
  });

  it("updates the broadcast whose bind failed, binding it again, and never creates a second", async () => {
    h.state.bindError = httpError(500);
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    const first = await press(id);
    expect(first.body).toMatchObject({ success: true, press: { action: "created", id: "made-1" } });
    // Said plainly (tenth review of #121): created, not on the OBS key, so it won't air; press again.
    expect(first.body.warning).toBe(
      "“\u2068Tonight\u2069” was created, but it isn't on the OBS key yet, so it won't air when OBS starts. Press the preset again to retry the bind.",
    );

    // The bind fails again: the press still lands on it, and says so.
    const second = await press(id);
    expect(second.body).toMatchObject({ success: true, press: { action: "updated", id: "made-1" } });
    expect(second.body.warning).toBe(
      "“\u2068Tonight\u2069” was updated, but it isn't on the OBS key yet, so it won't air when OBS starts. Press the preset again to retry the bind.",
    );
    expect(h.state.upcoming!.find((b) => b.id === "made-1")!.snippet!.title).toBe("Tonight");

    // YouTube takes the bind now: the same broadcast ends up on the key.
    h.state.bindError = undefined;
    const third = await press(id);
    expect(third.body).toMatchObject({ success: true, press: { action: "updated", id: "made-1" } });
    expect(third.body.warning).toBeUndefined();
    expect(h.state.inserts).toHaveLength(1);
    expect(h.state.binds).toEqual(["s-obs", "s-obs", "s-obs"]);
    expect(h.state.upcoming!.find((b) => b.id === "made-1")!.contentDetails?.boundStreamId).toBe("s-obs");
  });

  it("says a failed create on the activity feed once", async () => {
    h.state.insertError = httpError(403, "quotaExceeded");
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    const res = await press(id);
    expect(res.body.success).toBe(false);
    const code = res.body.error.code as string;
    expect(h.logger.list().filter((e) => e.code === code)).toHaveLength(1);
    expect(h.state.inserts).toHaveLength(0);
  });
});

/** Second review of #121: each preset reads with its own keys, on the server and on the push. */
describe("a preset press after the second review of #121", () => {
  const MIN = 60_000;
  const waitingOn = (id: string, key: string, inMs: number): youtube_v3.Schema$LiveBroadcast => ({
    id,
    snippet: { title: `Title of ${id}`, description: "", scheduledStartTime: new Date(Date.now() + inMs).toISOString() },
    status: { privacyStatus: "private", lifeCycleStatus: "ready" },
    contentDetails: { boundStreamId: key, enableAutoStart: true },
  });
  const state = async () => (await call("GET", "/api/dashboard/state")).body;

  beforeEach(async () => {
    h.state.broadcast = null;
    h.state.upcoming = [];
    h.state.binds = [];
    await call("PUT", "/api/dashboard/settings", { defaultCategory: null, defaultStreamBoundId: "s-obs" });
  });
  afterEach(async () => {
    await h.refreshesSettled();
  });

  it("A1: a preset on its own key, pressed from the dashboard with X waiting on the default key, creates on its key", async () => {
    h.state.upcoming = [waitingOn("x", "s-obs", 10 * MIN)];
    const own = await createPreset({ title: "Women's section", privacyStatus: "private", streamBoundId: "s-vertical" });
    const plain = await createPreset({ title: "Main hall", privacyStatus: "private" });
    await call("POST", "/api/action/refresh");

    const s = await state();
    expect(s.nextPress).toMatchObject({ action: "update", id: "x" });
    expect(s.presetPress[plain]).toMatchObject({ action: "update", id: "x" });
    expect(s.presetPress[own]).toMatchObject({ action: "create" });

    // The dashboard sends what the push said for this preset: null, a create.
    const res = await call("POST", "/api/dashboard/action/preset", { presetId: own, expectTargetId: null });
    expect(res.body).toMatchObject({ success: true, press: { action: "created" } });
    expect(h.state.binds).toEqual(["s-vertical"]);
    expect(h.state.upcoming!.find((b) => b.id === "x")!.snippet!.title).toBe("Title of x");
  });

  it("A2: with no default key, a preset with its own key can still be pressed, and says it creates", async () => {
    await call("PUT", "/api/dashboard/settings", { defaultCategory: null, defaultStreamBoundId: null });
    const own = await createPreset({ title: "Women's section", privacyStatus: "private", streamBoundId: "s-vertical" });
    const plain = await createPreset({ title: "Main hall", privacyStatus: "private" });
    await call("POST", "/api/action/refresh");

    const s = await state();
    expect(s.presetPress[own]).toMatchObject({ action: "create" });
    expect(s.presetPress[plain]).toMatchObject({ action: "none", reason: expect.stringMatching(/Settings/) });
    expect(s.nextPress).toMatchObject({ action: "none" });
    expect((await call("POST", "/api/dashboard/action/preset", { presetId: own, expectTargetId: null })).body.press).toMatchObject({
      action: "created",
    });
  });

  it("B: with no key to create with, lands on the target as before, and is refused only with nothing to land on", async () => {
    await call("PUT", "/api/dashboard/settings", { defaultCategory: null, defaultStreamBoundId: null });
    h.state.upcoming = [waitingOn("friday", "s-vertical", 3 * 24 * 60 * MIN)];
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    await call("POST", "/api/action/refresh");
    expect((await state()).presetPress[id]).toMatchObject({ action: "update", id: "friday", why: "target" });

    const res = await call("POST", "/api/action/preset", { presetId: id });
    expect(res.body).toMatchObject({ success: true, press: { action: "updated", id: "friday" } });
    expect(h.state.inserts).toHaveLength(0);

    h.state.upcoming = [];
    const refused = await call("POST", "/api/action/preset", { presetId: id });
    expect(refused.body.error.message).toMatch(/Set the key OBS uses in Settings/);
    expect(h.state.inserts).toHaveLength(0);
  });

  it("E: a Public preset whose press creates makes the broadcast public, as the preset says (owner's decision)", async () => {
    const id = await createPreset({ title: "Jumu'ah", privacyStatus: "public" });
    // Companion's press, which names no broadcast: a broadcast it creates is named by the press.
    const res = await call("POST", "/api/action/preset", { presetId: id });
    expect(res.body).toMatchObject({ success: true, press: { action: "created" }, status: { privacyStatus: "public" } });
    expect(h.state.inserts[0]!.status?.privacyStatus).toBe("public");
  });

  it("E: still refuses to make a guessed existing broadcast public from Companion", async () => {
    // Not prepared here and not pinned: an inferred target, off air.
    h.state.upcoming = [waitingOn("guess", "s-obs", 10 * MIN)];
    const id = await createPreset({ title: "Jumu'ah", privacyStatus: "public" });
    const res = await call("POST", "/api/action/preset", { presetId: id });
    expect(res.body).toMatchObject({ success: false, error: { code: "PUBLIC_NEEDS_NAMED_TARGET" } });
    expect(h.state.inserts).toHaveLength(0);
  });
});

/** Third review of #121. */
describe("a preset press after the third review of #121", () => {
  const MIN = 60_000;
  const on = (id: string, key: string, inMs: number, life = "ready"): youtube_v3.Schema$LiveBroadcast => ({
    id,
    snippet: {
      title: `Title of ${id}`,
      description: "",
      scheduledStartTime: new Date(Date.now() + inMs).toISOString(),
      // Made two days ago: a broadcast moved to now is not then mistaken for an auto-start mint.
      publishedAt: new Date(Date.now() - 2 * 24 * 60 * MIN).toISOString(),
    },
    status: { privacyStatus: "private", lifeCycleStatus: life },
    contentDetails: { boundStreamId: key, enableAutoStart: true },
  });
  const state = async () => (await call("GET", "/api/dashboard/state")).body;
  const pinTo = (id: string | null) =>
    h.store.update((s) => {
      s.targetPin = id ? { id, label: null, pinnedAt: new Date().toISOString() } : null;
    });
  /** Takes `id` out of the status lists, as a lagging list or a starting broadcast does, keeping it findable by id. */
  const offTheList = (id: string, life: string) => {
    const b = h.state.upcoming!.find((u) => u.id === id)!;
    h.state.upcoming = h.state.upcoming!.filter((u) => u.id !== id);
    h.state.completed = [{ ...b, status: { ...b.status, lifeCycleStatus: life } }];
  };

  beforeEach(async () => {
    h.state.broadcast = null;
    h.state.upcoming = [];
    h.state.completed = [];
    h.state.binds = [];
    await call("PUT", "/api/dashboard/settings", { defaultCategory: null, defaultStreamBoundId: "s-obs" });
  });
  afterEach(async () => {
    await h.refreshesSettled();
  });

  it("1: a create replaces an older go-live latch, so it cannot replay over the new broadcast", async () => {
    h.state.upcoming = [on("x", "s-obs", 3 * 24 * 60 * MIN)];
    const a = await createPreset({ title: "Preset A", privacyStatus: "private" });
    const b = await createPreset({ title: "Preset B", privacyStatus: "private" });
    await pinTo("x");
    expect((await call("POST", "/api/action/preset", { presetId: a })).body.press).toMatchObject({ action: "updated", id: "x" });
    expect(h.store.get().cache.pendingMetadata).toMatchObject({ targetId: "x", payload: { title: "Preset A" } });
    await pinTo(null);

    expect((await call("POST", "/api/action/preset", { presetId: b })).body.press).toMatchObject({ action: "created", id: "made-1" });
    expect(h.store.get().cache.pendingMetadata).toMatchObject({ targetId: "made-1", payload: { title: "Preset B" } });
  });

  it("2: moving an overdue broadcast's start to now is no drift", async () => {
    // The target is "main" (45 minutes out). "late" is on the women's key, 100 minutes overdue, so
    // further from now: a press of a preset on that key moves its start to now, and with that it
    // becomes the target. The app did that, so it is no drift.
    h.state.upcoming = [on("main", "s-obs", 45 * MIN), on("late", "s-vertical", -100 * MIN)];
    const id = await createPreset({ title: "Tonight", privacyStatus: "private", streamBoundId: "s-vertical" });
    await call("POST", "/api/action/refresh");
    await call("POST", "/api/action/refresh");
    expect((await state()).status.broadcastId).toBe("main");

    const res = await call("POST", "/api/action/preset", { presetId: id });
    expect(res.body.press).toMatchObject({ action: "updated", id: "late" });
    await h.refreshesSettled();
    // No second refresh: the one the press started is where a banner would appear (the next one
    // records the new target and clears it). Two upcoming broadcasts are left, so the refresh says
    // that ambiguity, which drift never overrides; and nothing says the operator's show drifted.
    const after = await state();
    expect(after.status.broadcastId).toBe("late");
    expect(after.targetConflict?.code ?? null).not.toBe("TARGET_DRIFT");
  });

  it("2: creating a broadcast while another is the target is no drift either", async () => {
    h.state.upcoming = [on("friday", "s-obs", 3 * 24 * 60 * MIN)];
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    await call("POST", "/api/action/refresh");
    await call("POST", "/api/action/refresh");
    expect((await call("POST", "/api/action/preset", { presetId: id })).body.press).toMatchObject({ action: "created" });
    await h.refreshesSettled();
    await call("POST", "/api/action/refresh");
    const after = await state();
    expect(after.status.broadcastId).toBe("made-1");
    expect(after.targetConflict?.code ?? null).not.toBe("TARGET_DRIFT");
  });

  it.each(["testStarting", "testing"])("3: a second press while the first broadcast is %s updates it", async (life) => {
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    expect((await call("POST", "/api/action/preset", { presetId: id })).body.press).toMatchObject({ action: "created", id: "made-1" });
    offTheList("made-1", life);
    expect((await call("POST", "/api/action/preset", { presetId: id })).body.press).toMatchObject({ action: "updated", id: "made-1" });
    expect(h.state.inserts).toHaveLength(1);
  });

  it("3: a second press while the first broadcast is starting live updates it as live", async () => {
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    await call("POST", "/api/action/preset", { presetId: id });
    offTheList("made-1", "liveStarting");
    const res = await call("POST", "/api/action/preset", { presetId: id });
    expect(res.body).toMatchObject({ success: true, press: { action: "updated", id: "made-1" } });
    expect(h.state.inserts).toHaveLength(1);
  });

  it("4: the readout keeps a remembered broadcast a list showed once and then missed, as the press does", async () => {
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    await call("POST", "/api/action/preset", { presetId: id });
    await call("POST", "/api/action/refresh");
    expect((await state()).presetPress[id]).toMatchObject({ action: "update", id: "made-1" });

    offTheList("made-1", "ready");
    await call("POST", "/api/action/refresh");
    expect((await state()).presetPress[id]).toMatchObject({ action: "update", id: "made-1" });
    // And the dashboard's press, expecting that, is not refused.
    const res = await call("POST", "/api/dashboard/action/preset", { presetId: id, expectTargetId: "made-1" });
    expect(res.body).toMatchObject({ success: true, press: { action: "updated", id: "made-1" } });
  });

  it("5: a press on a broadcast that is not the target keeps the undo point of the change before", async () => {
    h.state.upcoming = [on("x", "s-obs", 10 * MIN), on("y", "s-vertical", 20 * MIN)];
    const plain = await createPreset({ title: "Main hall", privacyStatus: "private" });
    const own = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    await call("POST", "/api/action/refresh");
    expect((await call("POST", "/api/action/preset", { presetId: plain })).body.press).toMatchObject({ id: "x" });
    expect((await call("POST", "/api/action/preset", { presetId: own })).body.press).toMatchObject({ id: "y" });
    await h.refreshesSettled();

    expect(h.store.get().cache.undoSnapshot).toMatchObject({ targetId: "x" });
    expect((await state()).undo).not.toBeNull();
    const undo = await call("POST", "/api/action/undo", {});
    expect(undo.body).toMatchObject({ success: true, status: { title: "Title of x" } });
    expect(h.state.upcoming!.find((b) => b.id === "y")!.snippet!.title).toBe("Women");
  });

  // Caveat rules, 2026-12-15: Undo still reverts the target's earlier change, but now says so, and
  // names the press it cannot undo. A later change on the target makes the note go away.
  it("5: after a press off the target, the undo readout names both, and the press says it was off the target", async () => {
    h.state.upcoming = [on("x", "s-obs", 10 * MIN), on("y", "s-vertical", 20 * MIN)];
    const plain = await createPreset({ title: "Main hall", privacyStatus: "private" });
    const own = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    await call("POST", "/api/action/refresh");
    const first = await call("POST", "/api/action/preset", { presetId: plain });
    expect(first.body.press.offTarget ?? false).toBe(false);
    expect((await state()).undo?.elsewhere ?? null).toBeNull();
    const second = await call("POST", "/api/action/preset", { presetId: own });
    expect(second.body.press).toMatchObject({ id: "y", offTarget: true });
    await h.refreshesSettled();

    expect((await state()).undo).toMatchObject({ targetTitle: "Main hall", elsewhere: { id: "y", title: "Women" } });

    // A later change on the target is what Undo undoes now: the note goes.
    await call("POST", "/api/action/preset", { presetId: plain });
    await h.refreshesSettled();
    expect((await state()).undo?.elsewhere ?? null).toBeNull();
  });

  // Fourth review of #124, item 4: the title landed on the other broadcast and the category step
  // then failed. Undo still reverts the target's earlier change, so it has to say so here too.
  it("5: a press off the target that only half landed is named by the undo readout", async () => {
    h.state.upcoming = [on("x", "s-obs", 10 * MIN), on("y", "s-vertical", 20 * MIN)];
    const plain = await createPreset({ title: "Main hall", privacyStatus: "private" });
    const own = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical", category: "27" });
    await call("POST", "/api/action/refresh");
    await call("POST", "/api/action/preset", { presetId: plain });
    h.state.videoError = httpError(500);
    const res = await call("POST", "/api/action/preset", { presetId: own });
    expect(res.body.success).toBe(false);
    expect(h.state.upcoming!.find((b) => b.id === "y")!.snippet!.title).toBe("Women");
    await h.refreshesSettled();
    expect((await state()).undo).toMatchObject({ targetTitle: "Main hall", elsewhere: { id: "y", title: "Women" } });
  });

  it("5: a press off the target that YouTube refused whole leaves the undo readout as it was", async () => {
    h.state.upcoming = [on("x", "s-obs", 10 * MIN), on("y", "s-vertical", 20 * MIN)];
    const plain = await createPreset({ title: "Main hall", privacyStatus: "private" });
    const own = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    await call("POST", "/api/action/refresh");
    await call("POST", "/api/action/preset", { presetId: plain });
    await h.refreshesSettled();
    const update = h.yt.liveBroadcasts.update;
    (h.yt.liveBroadcasts as any).update = async () => {
      throw httpError(500);
    };
    expect((await call("POST", "/api/action/preset", { presetId: own })).body.success).toBe(false);
    (h.yt.liveBroadcasts as any).update = update;
    await h.refreshesSettled();
    expect((await state()).undo?.elsewhere ?? null).toBeNull();
  });

  it("5: a half-landed press on the target itself is not called elsewhere", async () => {
    h.state.upcoming = [on("x", "s-obs", 10 * MIN)];
    const plain = await createPreset({ title: "Main hall", privacyStatus: "private", category: "27" });
    await call("POST", "/api/action/refresh");
    h.state.videoError = httpError(500);
    expect((await call("POST", "/api/action/preset", { presetId: plain })).body.success).toBe(false);
    await h.refreshesSettled();
    expect(h.store.get().cache.lastPressElsewhere ?? null).toBeNull();
  });

  // Review of #124, item 1: a broadcast the press makes that will be the target once the refresh
  // reads it (one starting now, beside Friday's three days out) is not "not the target".
  it("5: a create starting now beside a target days out is not called off the target", async () => {
    h.state.upcoming = [on("friday", "s-obs", 3 * 24 * 60 * MIN)];
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    await call("POST", "/api/action/refresh");
    expect((await state()).status.broadcastId).toBe("friday");
    const res = await call("POST", "/api/action/preset", { presetId: id });
    expect(res.body.press).toMatchObject({ action: "created", id: "made-1" });
    expect(res.body.press.offTarget ?? false).toBe(false);
    await h.refreshesSettled();
    expect((await state()).undo?.elsewhere ?? null).toBeNull();
  });

  // Fifth review of #124, item 2: the women's broadcast, starting now, is the target for a while,
  // then the main hall's is again. Undo would revert the main hall's earlier change, so the readout
  // has to name the press it cannot undo, though that press was not "not the target" when made.
  describe("5: a press on a broadcast that is the target for a while", () => {
    const backToX = async () => {
      h.state.upcoming = [on("x", "s-obs", 60 * MIN)];
      const main = await createPreset({ title: "Main hall", privacyStatus: "private" });
      const women = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
      await call("POST", "/api/action/refresh");
      expect((await call("POST", "/api/action/preset", { presetId: main })).body.press).toMatchObject({ action: "updated", id: "x" });
      await h.refreshesSettled();
      const press = (await call("POST", "/api/action/preset", { presetId: women })).body.press;
      expect(press).toMatchObject({ action: "created", id: "made-1" });
      expect(press.offTarget ?? false).toBe(false);
      await h.refreshesSettled();
      await call("POST", "/api/action/refresh");
      expect(await state()).toMatchObject({ status: { broadcastId: "made-1" }, undo: null });
      // Half an hour on: the women's start has passed and x is the nearer one.
      const made = h.state.upcoming!.find((b) => b.id === "made-1")!;
      made.snippet = {
        ...made.snippet,
        scheduledStartTime: new Date(Date.now() - 90 * MIN).toISOString(),
        publishedAt: new Date(Date.now() - 90 * MIN).toISOString(),
      };
      h.state.upcoming!.find((b) => b.id === "x")!.snippet!.scheduledStartTime = new Date(Date.now() + 10 * MIN).toISOString();
      await call("POST", "/api/action/refresh");
      expect((await state()).status.broadcastId).toBe("x");
      return { main };
    };

    it("is named by the undo readout once the target is the first one again", async () => {
      await backToX();
      expect((await state()).undo).toMatchObject({ targetTitle: "Main hall", elsewhere: { id: "made-1", title: "Women" } });
    });

    it("is no longer named after a later press on the target", async () => {
      const { main } = await backToX();
      expect((await call("POST", "/api/action/preset", { presetId: main })).body.press).toMatchObject({ id: "x" });
      await h.refreshesSettled();
      expect((await state()).undo).toMatchObject({ elsewhere: null });
      expect(h.store.get().cache.lastPressElsewhere).toBeNull();
    });

    it("is no longer named after a later edit on the target, whatever the clock says", async () => {
      await backToX();
      // A clock set back since the press: the edit's point looks older than the press.
      await h.store.update((s) => {
        s.cache.lastPressElsewhere!.at = new Date(Date.now() + 60 * MIN).toISOString();
      });
      const edit = await call("POST", "/api/action/update", { title: "Main hall, part 2", privacyStatus: "private" });
      expect(edit.body.success).toBe(true);
      await h.refreshesSettled();
      expect((await state()).undo).toMatchObject({ targetTitle: "Main hall, part 2", elsewhere: null });
      expect(h.store.get().cache.lastPressElsewhere).toBeNull();
    });
  });

  it("5: the same for a press that updates a broadcast by moving its start to now", async () => {
    h.state.upcoming = [on("x", "s-obs", 45 * MIN), on("late", "s-vertical", -100 * MIN)];
    const main = await createPreset({ title: "Main hall", privacyStatus: "private" });
    const women = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    await call("POST", "/api/action/refresh");
    expect((await call("POST", "/api/action/preset", { presetId: main })).body.press).toMatchObject({ id: "x" });
    await h.refreshesSettled();
    const press = (await call("POST", "/api/action/preset", { presetId: women })).body.press;
    expect(press).toMatchObject({ action: "updated", id: "late" });
    expect(press.offTarget ?? false).toBe(false);
    await h.refreshesSettled();
    expect(await state()).toMatchObject({ status: { broadcastId: "late" }, undo: null });
    h.state.upcoming!.find((b) => b.id === "late")!.snippet!.scheduledStartTime = new Date(Date.now() - 100 * MIN).toISOString();
    await call("POST", "/api/action/refresh");
    expect((await state()).undo).toMatchObject({ targetTitle: "Main hall", elsewhere: { id: "late", title: "Women" } });
  });

  // Second review of #124, item 3: the key this write binds counts. An unbound broadcast a press
  // made, bound to the OBS key by the next press, becomes the target and is not "not the target".
  it("5b: a press that binds an unbound broadcast it made to the OBS key is not called off the target", async () => {
    h.state.upcoming = [on("friday", "s-obs", 3 * 24 * 60 * MIN)];
    h.state.bindError = httpError(500);
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    await call("POST", "/api/action/refresh");
    expect((await call("POST", "/api/action/preset", { presetId: id })).body.press).toMatchObject({ action: "created", id: "made-1" });
    await h.refreshesSettled();
    // Made a while ago, starting in 10 minutes: not the mint, so its key decides. Beside it, a bound
    // broadcast about as close on the OBS key, which is the target while made-1 is a stub.
    const made = h.state.upcoming!.find((b) => b.id === "made-1")!;
    made.snippet = { ...made.snippet, publishedAt: new Date(Date.now() - 2 * 60 * MIN).toISOString(), scheduledStartTime: new Date(Date.now() + 10 * MIN).toISOString() };
    h.state.upcoming!.push(on("evening", "s-obs", 12 * MIN));
    await call("POST", "/api/action/refresh");
    expect((await state()).status.broadcastId).toBe("evening");
    h.state.bindError = undefined;
    const res = await call("POST", "/api/action/preset", { presetId: id });
    expect(res.body.press).toMatchObject({ action: "updated", id: "made-1" });
    expect(h.state.upcoming!.find((b) => b.id === "made-1")!.contentDetails?.boundStreamId).toBe("s-obs");
    expect(res.body.press.offTarget ?? false).toBe(false);
    await h.refreshesSettled();
    await call("POST", "/api/action/refresh");
    expect((await state()).status.broadcastId).toBe("made-1");
    expect((await state()).undo?.elsewhere ?? null).toBeNull();
  });

  it("6: a deleted broadcast a press made is forgotten at once", async () => {
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    await call("POST", "/api/action/preset", { presetId: id });
    const del = await call("DELETE", "/api/dashboard/broadcasts/made-1", { confirm: true });
    expect(del.status).toBe(200);
    await h.refreshesSettled();
    await call("POST", "/api/action/refresh");
    expect((await state()).presetPress[id]).toMatchObject({ action: "create" });
  });
});

/** Fourth review of #121. */
describe("a preset press after the fourth review of #121", () => {
  const state = async () => (await call("GET", "/api/dashboard/state")).body;

  beforeEach(async () => {
    h.state.broadcast = null;
    h.state.upcoming = [];
    h.state.completed = [];
    h.state.binds = [];
    await call("PUT", "/api/dashboard/settings", { defaultCategory: null, defaultStreamBoundId: "s-obs" });
  });
  afterEach(async () => {
    await h.refreshesSettled();
  });

  it.each([
    ["deleted in Studio", () => (h.state.upcoming = [])],
    [
      "completed",
      () => {
        const made = h.state.upcoming!.find((b) => b.id === "made-1")!;
        h.state.upcoming = [];
        h.state.completed = [{ ...made, status: { ...made.status, lifeCycleStatus: "complete" } }];
      },
    ],
    [
      "revoked",
      () => {
        const made = h.state.upcoming!.find((b) => b.id === "made-1")!;
        h.state.upcoming = [];
        h.state.completed = [{ ...made, status: { ...made.status, lifeCycleStatus: "revoked" } }];
      },
    ],
  ])("1: a refresh forgets a broadcast a press made once it is %s, as the press does", async (_, gone) => {
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    await call("POST", "/api/action/preset", { presetId: id });
    await call("POST", "/api/action/refresh");
    expect((await state()).presetPress[id]).toMatchObject({ action: "update", id: "made-1" });

    gone();
    // Made over two minutes ago: missing then is gone, not YouTube lagging the insert (review 5).
    await h.store.update((s) => {
      s.preparedBroadcasts = s.preparedBroadcasts.map((r) => ({ ...r, createdAt: new Date(Date.now() - 3 * 60_000).toISOString() }));
    });
    await call("POST", "/api/action/refresh");
    expect((await state()).presetPress[id]).toMatchObject({ action: "create" });
    // The dashboard's press, expecting that, is not refused.
    const res = await call("POST", "/api/dashboard/action/preset", { presetId: id, expectTargetId: null });
    expect(res.body).toMatchObject({ success: true, press: { action: "created", id: "made-2" } });
  });

  it("1: a refresh keeps one a list lags behind on, still not aired", async () => {
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    await call("POST", "/api/action/preset", { presetId: id });
    const made = h.state.upcoming!.find((b) => b.id === "made-1")!;
    h.state.upcoming = [];
    h.state.completed = [made];
    await call("POST", "/api/action/refresh");
    expect((await state()).presetPress[id]).toMatchObject({ action: "update", id: "made-1" });
  });

  it("2: a broadcast is remembered from the moment the insert answers, so a later failure makes no second one", async () => {
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    const update = h.store.update.bind(h.store);
    let failed = false;
    h.store.update = (async (...args: Parameters<typeof update>) => {
      // The first store write after the insert: the "Made here" record, before the bind.
      if (h.state.inserts.length === 1 && !failed) {
        failed = true;
        throw new Error("disk full");
      }
      return update(...args);
    }) as typeof h.store.update;
    try {
      const first = await call("POST", "/api/action/preset", { presetId: id });
      expect(first.body.success).toBe(false);
      expect(failed).toBe(true);
    } finally {
      h.store.update = update;
    }
    expect(h.state.inserts).toHaveLength(1);

    const second = await call("POST", "/api/action/preset", { presetId: id });
    expect(second.body).toMatchObject({ success: true, press: { action: "updated", id: "made-1" } });
    expect(h.state.inserts).toHaveLength(1);
  });
});

/** Fifth review of #121. */
describe("a preset press after the fifth review of #121", () => {
  const MIN = 60_000;
  const state = async () => (await call("GET", "/api/dashboard/state")).body;
  const on = (id: string, key: string, inMs: number): youtube_v3.Schema$LiveBroadcast => ({
    id,
    snippet: {
      title: `Title of ${id}`,
      description: "",
      scheduledStartTime: new Date(Date.now() + inMs).toISOString(),
      publishedAt: new Date(Date.now() - 2 * 24 * 60 * MIN).toISOString(),
    },
    status: { privacyStatus: "private", lifeCycleStatus: "ready" },
    contentDetails: { boundStreamId: key, enableAutoStart: true },
  });

  beforeEach(async () => {
    h.state.broadcast = null;
    h.state.upcoming = [];
    h.state.completed = [];
    h.state.binds = [];
    await call("PUT", "/api/dashboard/settings", { defaultCategory: null, defaultStreamBoundId: "s-obs" });
  });
  afterEach(async () => {
    await h.refreshesSettled();
  });

  it("1: a broadcast just created that YouTube does not show yet, even by id, is not forgotten: no second one", async () => {
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    expect((await call("POST", "/api/action/preset", { presetId: id })).body.press).toMatchObject({ action: "created", id: "made-1" });
    // YouTube lags right after the insert: neither the list nor a read by id shows it yet.
    const made = h.state.upcoming!.find((b) => b.id === "made-1")!;
    h.state.upcoming = [];

    await call("POST", "/api/action/refresh");
    await h.refreshesSettled();
    // Not known while unseen, as the press refuses over it (fifteenth review, item 2): it no
    // longer reads "updates" a broadcast the press will not touch yet.
    expect((await state()).presetPress[id]).toMatchObject({ action: "none", reason: PRESS_NOT_KNOWN });
    const second = await call("POST", "/api/action/preset", { presetId: id });
    expect(second.body.success).toBe(false);
    expect(second.body.error.message).toMatch(/Press again in a moment/);
    expect(h.state.inserts).toHaveLength(1);

    // Once YouTube shows it, the next press updates it.
    h.state.upcoming = [made];
    expect((await call("POST", "/api/action/preset", { presetId: id })).body.press).toMatchObject({ action: "updated", id: "made-1" });
    expect(h.state.inserts).toHaveLength(1);
  });

  it("2: one a press made whose bind failed is reused and bound, across a restart", async () => {
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    h.state.bindError = httpError(500, "backendError");
    expect((await call("POST", "/api/action/preset", { presetId: id })).body.press).toMatchObject({ action: "created", id: "made-1" });
    h.state.bindError = undefined;

    await restart();
    h.state.binds = [];
    await call("POST", "/api/action/refresh");
    expect((await state()).presetPress[id]).toMatchObject({ action: "update", id: "made-1" });
    const res = await call("POST", "/api/action/preset", { presetId: id });
    expect(res.body).toMatchObject({ success: true, press: { action: "updated", id: "made-1" } });
    expect(h.state.inserts).toHaveLength(1);
    expect(h.state.binds).toEqual(["s-obs"]);
  });

  it("3: a press on another key leaves the latch for the OBS key's broadcast alone, updating or creating", async () => {
    h.state.upcoming = [on("x", "s-obs", 10 * MIN), on("y", "s-vertical", 20 * MIN)];
    const main = await createPreset({ title: "Main hall", privacyStatus: "private" });
    const women = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    const vertical = await createPreset({ title: "Vertical", privacyStatus: "private", streamBoundId: "s-backup" });
    await call("POST", "/api/action/refresh");
    expect((await call("POST", "/api/action/preset", { presetId: main })).body.press).toMatchObject({ id: "x" });
    expect(h.store.get().cache.pendingMetadata).toMatchObject({ targetId: "x", boundStreamId: "s-obs" });

    expect((await call("POST", "/api/action/preset", { presetId: women })).body.press).toMatchObject({ action: "updated", id: "y" });
    expect(h.store.get().cache.pendingMetadata).toMatchObject({ targetId: "x", boundStreamId: "s-obs", payload: { title: "Main hall" } });

    expect((await call("POST", "/api/action/preset", { presetId: vertical })).body.press).toMatchObject({ action: "created" });
    expect(h.store.get().cache.pendingMetadata).toMatchObject({ targetId: "x", boundStreamId: "s-obs", payload: { title: "Main hall" } });
  });
});

/** Sixth review of #121. */
describe("a preset press after the sixth review of #121", () => {
  const MIN = 60_000;
  const state = async () => (await call("GET", "/api/dashboard/state")).body;
  const on = (id: string, key: string, inMs: number): youtube_v3.Schema$LiveBroadcast => ({
    id,
    snippet: {
      title: `Title of ${id}`,
      description: "",
      scheduledStartTime: new Date(Date.now() + inMs).toISOString(),
      publishedAt: new Date(Date.now() - 2 * 24 * 60 * MIN).toISOString(),
    },
    status: { privacyStatus: "private", lifeCycleStatus: "ready" },
    contentDetails: { boundStreamId: key, enableAutoStart: true },
  });
  const age = (minutes: number) =>
    h.store.update((s) => {
      s.preparedBroadcasts = s.preparedBroadcasts.map((r) => ({ ...r, createdAt: new Date(Date.now() - minutes * MIN).toISOString() }));
    });
  const record = (id: string) => h.store.get().preparedBroadcasts.find((r) => r.id === id)!;

  beforeEach(async () => {
    h.state.broadcast = null;
    h.state.upcoming = [];
    h.state.completed = [];
    h.state.binds = [];
    await call("PUT", "/api/dashboard/settings", { defaultCategory: null, defaultStreamBoundId: "s-obs" });
  });
  afterEach(async () => {
    await h.refreshesSettled();
  });

  it("1: a read by id that answers none of the ids asked never retires it, and the press mark heals when it shows again", async () => {
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    await call("POST", "/api/action/preset", { presetId: id });
    await age(40);
    // Reconnected to another channel: nothing this app made is there, and nothing else answers.
    const made = h.state.upcoming!.find((b) => b.id === "made-1")!;
    h.state.upcoming = [];
    await call("POST", "/api/action/refresh");
    expect(record("made-1")).toMatchObject({ retiredAt: null, airedAt: null });
    // Back on the first channel: the press finds it again (seventh review, item 5).
    h.state.upcoming = [made];
    await call("POST", "/api/action/refresh");
    expect(record("made-1").pressEndedAt ?? null).toBeNull();
    expect((await call("POST", "/api/action/preset", { presetId: id })).body.press).toMatchObject({ action: "updated", id: "made-1" });
    expect(h.state.inserts).toHaveLength(1);
  });

  it("1: missing for under 30 minutes is not reused, and not stamped; past that it ends for presses only, the sweep keeps it", async () => {
    h.state.upcoming = [on("other", "s-vertical", 3 * 24 * 60 * MIN)];
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    await call("POST", "/api/action/preset", { presetId: id });
    h.state.upcoming = h.state.upcoming!.filter((b) => b.id !== "made-1");
    await age(10);
    await call("POST", "/api/action/refresh");
    expect((await state()).presetPress[id]).toMatchObject({ action: "create" });
    expect(record("made-1")).toMatchObject({ retiredAt: null });
    expect(record("made-1").pressEndedAt ?? null).toBeNull();

    await age(40);
    await call("POST", "/api/action/refresh");
    expect(record("made-1").pressEndedAt).toEqual(expect.any(String));
    // Retiring it is the sweep's call, not a preset press's.
    expect(record("made-1")).toMatchObject({ retiredAt: null, airedAt: null });

    // It shows again (a wrong finding): the mark goes, and the press reuses it.
    h.state.upcoming!.push(on("made-1", "s-obs", 20 * MIN));
    await call("POST", "/api/action/refresh");
    expect(record("made-1").pressEndedAt ?? null).toBeNull();
    expect((await state()).presetPress[id]).toMatchObject({ action: "update", id: "made-1" });
  });

  it("2: a press reads by id only what it made for its own key, and a failed read is not its failure", async () => {
    const women = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    const main = await createPreset({ title: "Main hall", privacyStatus: "private" });
    await call("POST", "/api/action/preset", { presetId: women });
    // The women's broadcast is off the list, and a read by id fails.
    h.state.upcoming = [];
    h.state.byIdError = httpError(500, "backendError");
    const res = await call("POST", "/api/action/preset", { presetId: main });
    expect(res.body).toMatchObject({ success: true, press: { action: "created", id: "made-2" } });

    // For its own key a failed read is "not readable yet": nothing is sent, nothing made.
    const again = await call("POST", "/api/action/preset", { presetId: women });
    expect(again.body.success).toBe(false);
    expect(again.body.error.message).toMatch(/Press again in a moment/);
    h.state.byIdError = undefined;
    expect(h.state.inserts).toHaveLength(2);
  });

  it("3: a preset on its own key leaves another key's live show alone and creates on its key", async () => {
    h.state.broadcast = { ...liveBroadcast(), contentDetails: { boundStreamId: "s-obs" } };
    const women = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    const main = await createPreset({ title: "Main hall", privacyStatus: "private" });
    await call("POST", "/api/action/refresh");
    const s = await state();
    expect(s.presetPress[main]).toMatchObject({ action: "update", id: "bc1", why: "live" });
    expect(s.presetPress[women]).toMatchObject({ action: "create" });

    const res = await call("POST", "/api/dashboard/action/preset", { presetId: women, expectTargetId: null });
    expect(res.body).toMatchObject({ success: true, press: { action: "created", id: "made-1" } });
    expect(h.state.broadcast!.snippet!.title).toBe("Original title");
    expect(h.state.binds).toEqual(["s-vertical"]);
  });

  it("3: and updates the one waiting on its key, which the readout names while the show is live", async () => {
    h.state.broadcast = { ...liveBroadcast(), contentDetails: { boundStreamId: "s-obs" } };
    h.state.upcoming = [on("y", "s-vertical", 20 * MIN)];
    const women = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    await call("POST", "/api/action/refresh");
    expect((await state()).presetPress[women]).toMatchObject({ action: "update", id: "y" });
    const res = await call("POST", "/api/dashboard/action/preset", { presetId: women, expectTargetId: "y" });
    expect(res.body).toMatchObject({ success: true, press: { action: "updated", id: "y" } });
    expect(h.state.broadcast!.snippet!.title).toBe("Original title");
  });
});

/** Seventh review of #121. */
describe("a preset press after the seventh review of #121", () => {
  const MIN = 60_000;
  const state = async () => (await call("GET", "/api/dashboard/state")).body;
  const on = (id: string, key: string, inMs: number): youtube_v3.Schema$LiveBroadcast => ({
    id,
    snippet: {
      title: `Title of ${id}`,
      description: "",
      scheduledStartTime: new Date(Date.now() + inMs).toISOString(),
      publishedAt: new Date(Date.now() - 2 * 24 * 60 * MIN).toISOString(),
    },
    status: { privacyStatus: "private", lifeCycleStatus: "ready" },
    contentDetails: { boundStreamId: key, enableAutoStart: true },
  });
  const pin = (id: string) =>
    h.store.update((s) => {
      s.targetPin = { id, label: null, pinnedAt: new Date().toISOString() };
    });
  const press = (presetId: string) => call("POST", "/api/action/preset", { presetId });

  beforeEach(async () => {
    h.state.broadcast = null;
    h.state.upcoming = [];
    h.state.completed = [];
    h.state.binds = [];
    h.state.byIdReads = undefined;
    await call("PUT", "/api/dashboard/settings", { defaultCategory: null, defaultStreamBoundId: "s-obs" });
    await h.store.update((s) => {
      s.targetPin = null;
    });
  });
  afterEach(async () => {
    await h.refreshesSettled();
  });

  it("1: the main hall's latch still replays when OBS starts after a press on another key", async () => {
    h.state.upcoming = [on("x", "s-obs", 10 * MIN), on("y", "s-vertical", 20 * MIN)];
    const main = await createPreset({ title: "Main hall", privacyStatus: "private" });
    const women = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    const backup = await createPreset({ title: "Backup", privacyStatus: "private", streamBoundId: "s-backup" });
    await call("POST", "/api/action/refresh");
    expect((await press(main)).body.press).toMatchObject({ id: "x" });
    await new Promise((r) => setTimeout(r, 5));
    expect((await press(women)).body.press).toMatchObject({ action: "updated", id: "y" });
    expect((await press(backup)).body.press).toMatchObject({ action: "created" });
    const latch = h.store.get().cache.pendingMetadata!;
    expect(latch).toMatchObject({ targetId: "x", payload: { title: "Main hall" } });
    await h.refreshesSettled();

    // OBS starts on the main hall's key, and YouTube airs a fresh broadcast with its placeholder:
    // the refresh hands the latch to the runner's replay.
    h.state.upcoming = h.state.upcoming!.filter((b) => b.id !== "x");
    h.state.broadcast = {
      id: "z",
      snippet: { title: "Live stream", description: "" },
      status: { privacyStatus: "private", lifeCycleStatus: "live" },
      contentDetails: { boundStreamId: "s-obs" },
    };
    expect(await h.runner.replayPending(latch, "z")).not.toBeNull();
    expect(h.state.broadcast!.snippet!.title).toBe("Main hall");
  });

  it("2: a press on the live show keeps its key, so other keys' readouts stay their own", async () => {
    h.state.broadcast = { ...liveBroadcast(), contentDetails: { boundStreamId: "s-obs" } };
    const main = await createPreset({ title: "Main hall", privacyStatus: "private" });
    const women = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    await call("POST", "/api/action/refresh");
    expect((await press(main)).body.press).toMatchObject({ action: "updated", id: "bc1" });
    const s = await state();
    expect(s.presetPress[main]).toMatchObject({ action: "update", id: "bc1", why: "live" });
    expect(s.presetPress[women]).toMatchObject({ action: "create" });
  });

  it("3: a pin on another key does not take a press for its own key, live or not", async () => {
    h.state.upcoming = [on("p", "s-obs", 3 * 24 * 60 * MIN)];
    await pin("p");
    const main = await createPreset({ title: "Main hall", privacyStatus: "private" });
    const women = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    h.state.broadcast = { ...liveBroadcast(), contentDetails: { boundStreamId: "s-obs" } };
    await call("POST", "/api/action/refresh");
    expect((await state()).presetPress[women]).toMatchObject({ action: "create" });
    const res = await call("POST", "/api/dashboard/action/preset", { presetId: women, expectTargetId: null });
    expect(res.body).toMatchObject({ success: true, press: { action: "created", id: "made-1" } });
    const p = h.state.upcoming!.find((b) => b.id === "p")!;
    expect(p.snippet!.title).toBe("Title of p");
    expect(p.contentDetails!.boundStreamId).toBe("s-obs");
    expect(h.state.binds).toEqual(["s-vertical"]);

    // Nothing live: the pin still takes a press on its own key, and still not the Women's.
    h.state.broadcast = null;
    await call("POST", "/api/action/refresh");
    expect((await state()).presetPress[main]).toMatchObject({ action: "update", id: "p", why: "pinned" });
    expect((await state()).presetPress[women]).toMatchObject({ action: "update", id: "made-1" });
  });

  it("4: a press that lands off the target leaves the lit preset as it is", async () => {
    h.state.upcoming = [on("x", "s-obs", 10 * MIN), on("y", "s-vertical", 20 * MIN)];
    const main = await createPreset({ title: "Main hall", privacyStatus: "private" });
    const women = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    const backup = await createPreset({ title: "Backup", privacyStatus: "private", streamBoundId: "s-backup" });
    await call("POST", "/api/action/refresh");
    await press(main);
    expect((await state()).activePresetId).toBe(main);
    expect((await press(women)).body.press).toMatchObject({ action: "updated", id: "y" });
    expect((await state()).activePresetId).toBe(main);
    expect((await press(backup)).body.press).toMatchObject({ action: "created" });
    await h.refreshesSettled();
    // Still the main hall's, on its broadcast. (The new one starts now, so it is the target for
    // now, and the lit preset is only reported on its own broadcast.)
    expect(h.store.get().cache).toMatchObject({ activePresetId: main, activePresetTargetId: "x" });
  });

  it("4: a create on the target's key, or with no target, is the lit preset", async () => {
    const women = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    await press(women);
    expect(h.store.get().cache.activePresetId).toBe(women);

    // Friday on the main hall is the target, beyond the reuse window: the press creates beside it.
    h.state.upcoming = [on("friday", "s-obs", 18 * 60 * MIN)];
    const main = await createPreset({ title: "Main hall", privacyStatus: "private" });
    await call("POST", "/api/action/refresh");
    expect((await press(main)).body.press).toMatchObject({ action: "created" });
    expect(h.store.get().cache.activePresetId).toBe(main);
  });

  it("5: one a press made and Studio deleted is not read by id on every refresh", async () => {
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    await press(id);
    await h.refreshesSettled();
    h.state.upcoming = [];
    await h.store.update((s) => {
      s.preparedBroadcasts = s.preparedBroadcasts.map((r) => ({ ...r, createdAt: new Date(Date.now() - 40 * MIN).toISOString() }));
    });
    await call("POST", "/api/action/refresh");
    // From here on, no refresh reads it by id again (it was, on every one, for 12 hours).
    h.state.byIdReads = 0;
    for (let i = 0; i < 3; i++) await call("POST", "/api/action/refresh");
    expect(h.state.byIdReads).toBe(0);
    expect(h.store.get().preparedBroadcasts.find((r) => r.id === "made-1")).toMatchObject({ retiredAt: null, airedAt: null });
    expect((await state()).presetPress[id]).toMatchObject({ action: "create" });
  });
});

/** Eighth review of #121: Companion's "Only when on air" reaches the server. */
describe("a preset press asked to happen only on air (eighth review of #121)", () => {
  const MIN = 60_000;
  const on = (id: string, key: string, inMs: number): youtube_v3.Schema$LiveBroadcast => ({
    id,
    snippet: {
      title: `Title of ${id}`,
      description: "",
      scheduledStartTime: new Date(Date.now() + inMs).toISOString(),
      publishedAt: new Date(Date.now() - 2 * 24 * 60 * MIN).toISOString(),
    },
    status: { privacyStatus: "private", lifeCycleStatus: "ready" },
    contentDetails: { boundStreamId: key, enableAutoStart: true },
  });
  const press = (presetId: string) => call("POST", "/api/action/preset", { presetId, onAirOnly: true });

  beforeEach(async () => {
    h.state.broadcast = null;
    h.state.upcoming = [];
    h.state.completed = [];
    h.state.binds = [];
    await call("PUT", "/api/dashboard/settings", { defaultCategory: null, defaultStreamBoundId: "s-obs" });
    await h.store.update((s) => {
      s.targetPin = null;
    });
  });
  afterEach(async () => {
    await h.refreshesSettled();
  });

  it("refuses a press that would create, saying so, and sends nothing", async () => {
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    const res = await press(id);
    expect(res.body).toMatchObject({ success: false, error: { code: "NOT_ON_AIR" } });
    expect(res.body.error.message).toMatch(/would have created a new broadcast/);
    expect(h.state.inserts).toHaveLength(0);
  });

  it("refuses a press that would update a broadcast that is not on air, naming it", async () => {
    h.state.upcoming = [on("x", "s-obs", 10 * MIN)];
    const id = await createPreset({ title: "Tonight", privacyStatus: "private" });
    const res = await press(id);
    expect(res.body).toMatchObject({ success: false, error: { code: "NOT_ON_AIR" } });
    expect(res.body.error.message).toMatch(/would have updated “\u2068?Title of x\u2069?”/);
    expect(h.state.upcoming![0].snippet!.title).toBe("Title of x");
  });

  it("refuses a press on another key while a show is live, and lets the live show's own press through", async () => {
    h.state.broadcast = { ...liveBroadcast(), contentDetails: { boundStreamId: "s-obs" } };
    const women = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    const main = await createPreset({ title: "Main hall", privacyStatus: "private" });
    const refused = await press(women);
    expect(refused.body).toMatchObject({ success: false, error: { code: "NOT_ON_AIR" } });
    expect(h.state.inserts).toHaveLength(0);
    expect(h.state.broadcast!.snippet!.title).toBe("Original title");

    expect((await press(main)).body).toMatchObject({ success: true, press: { action: "updated", id: "bc1" } });
    expect(h.state.broadcast!.snippet!.title).toBe("Main hall");
  });
});

/** Ninth review of #121. */
describe("a preset press after the ninth review of #121", () => {
  const MIN = 60_000;
  const state = async () => (await call("GET", "/api/dashboard/state")).body;
  const on = (id: string, key: string, inMs: number): youtube_v3.Schema$LiveBroadcast => ({
    id,
    snippet: {
      title: `Title of ${id}`,
      description: "",
      scheduledStartTime: new Date(Date.now() + inMs).toISOString(),
      publishedAt: new Date(Date.now() - 2 * 24 * 60 * MIN).toISOString(),
    },
    status: { privacyStatus: "private", lifeCycleStatus: "ready" },
    contentDetails: { boundStreamId: key, enableAutoStart: true },
  });
  const press = (presetId: string) => call("POST", "/api/action/preset", { presetId });

  beforeEach(async () => {
    h.state.broadcast = null;
    h.state.upcoming = [];
    h.state.completed = [];
    h.state.binds = [];
    h.state.holdList = undefined;
    await call("PUT", "/api/dashboard/settings", { defaultCategory: null, defaultStreamBoundId: "s-obs" });
    await h.store.update((s) => {
      s.targetPin = null;
    });
  });
  afterEach(async () => {
    h.state.holdList = undefined;
    await h.refreshesSettled();
  });

  it("1: a Keep press is not refused over another key's broadcast that YouTube does not show yet", async () => {
    const women = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    const keep = await createPreset({ title: "Keep", privacyStatus: "private", keepStream: true });
    expect((await press(women)).body.press).toMatchObject({ action: "created", id: "made-1" });
    await h.refreshesSettled();
    // Just made, and YouTube lags: neither the list nor a read by id shows it yet.
    h.state.upcoming = [on("w", "s-backup", 10 * MIN)];
    const res = await press(keep);
    expect(res.body).toMatchObject({ success: true, press: { action: "updated", id: "w" } });
    expect(h.state.inserts).toHaveLength(1);
  });

  it("1: one on the key the Keep press would create on still holds it back", async () => {
    const main = await createPreset({ title: "Main", privacyStatus: "private" });
    const keep = await createPreset({ title: "Keep", privacyStatus: "private", keepStream: true });
    expect((await press(main)).body.press).toMatchObject({ action: "created", id: "made-1" });
    await h.refreshesSettled();
    h.state.upcoming = [];
    const res = await press(keep);
    expect(res.body.success).toBe(false);
    expect(res.body.error.message).toMatch(/Press again in a moment/);
    expect(h.state.inserts).toHaveLength(1);
  });

  it("2: a press-made broadcast moved to another key by Update metadata stays there, and follows its new key", async () => {
    const main = await createPreset({ title: "Main", privacyStatus: "private" });
    const women = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    expect((await press(main)).body.press).toMatchObject({ action: "created", id: "made-1" });
    await h.refreshesSettled();
    const moved = await call("POST", "/api/action/update", { title: "Moved", streamBoundId: "s-vertical" });
    expect(moved.body.success).toBe(true);
    expect(h.state.upcoming!.find((b) => b.id === "made-1")!.contentDetails!.boundStreamId).toBe("s-vertical");
    expect(h.store.get().preparedBroadcasts.find((r) => r.id === "made-1")!.intendedStreamId).toBe("s-vertical");
    await call("POST", "/api/action/refresh");
    expect((await state()).presetPress[main]).toMatchObject({ action: "create" });

    h.state.binds = [];
    expect((await press(main)).body.press).toMatchObject({ action: "created", id: "made-2" });
    expect(h.state.upcoming!.find((b) => b.id === "made-1")!.contentDetails!.boundStreamId).toBe("s-vertical");
    // The Women preset now finds it as one made for its key.
    expect((await press(women)).body.press).toMatchObject({ action: "updated", id: "made-1" });
    expect(h.state.binds).toEqual(["s-obs"]);
  });

  it("2: one moved in Studio is left on its new key, and the press makes its own", async () => {
    const main = await createPreset({ title: "Main", privacyStatus: "private" });
    expect((await press(main)).body.press).toMatchObject({ action: "created", id: "made-1" });
    await h.refreshesSettled();
    h.state.upcoming!.find((b) => b.id === "made-1")!.contentDetails = { boundStreamId: "s-backup", enableAutoStart: true };
    await call("POST", "/api/action/refresh");
    expect((await state()).presetPress[main]).toMatchObject({ action: "create" });
    h.state.binds = [];
    expect((await press(main)).body.press).toMatchObject({ action: "created", id: "made-2" });
    expect(h.state.upcoming!.find((b) => b.id === "made-1")!.contentDetails!.boundStreamId).toBe("s-backup");
    expect(h.state.binds).toEqual(["s-obs"]);
  });

  it("3: a slow read for the press readout does not hold up the refresh's own write", async () => {
    const main = await createPreset({ title: "Main", privacyStatus: "private" });
    expect((await press(main)).body.press).toMatchObject({ action: "created", id: "made-1" });
    await h.refreshesSettled();
    // made-1 is off the list, so the refresh reads it by id for the readout: that read is slow.
    h.state.upcoming = [on("x", "s-obs", 30 * MIN)];
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    h.state.holdList = (params) => (params.id?.includes("made-1") ? slow : undefined);
    const refreshing = call("POST", "/api/action/refresh");
    try {
      await vi.waitFor(async () => expect((await state()).status).toMatchObject({ broadcastId: "x", title: "Title of x" }), WAIT);
      expect((await state()).health).toBe("ok");
    } finally {
      release();
      await refreshing;
    }
  });

  it("3: so does a slow upcoming read while live", async () => {
    h.state.broadcast = { ...liveBroadcast(), contentDetails: { boundStreamId: "s-obs" } };
    await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    await call("POST", "/api/action/refresh");
    h.state.broadcast = { ...h.state.broadcast, snippet: { title: "Renamed in Studio", description: "" } };
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    h.state.holdList = (params) => (params.broadcastStatus === "upcoming" ? slow : undefined);
    const refreshing = call("POST", "/api/action/refresh");
    try {
      await vi.waitFor(async () => expect((await state()).status.title).toBe("Renamed in Studio"), WAIT);
    } finally {
      release();
      await refreshing;
    }
  });
});

describe("a preset press after the eleventh review of #121", () => {
  const MIN = 60_000;
  const state = async () => (await call("GET", "/api/dashboard/state")).body;
  const on = (id: string, key: string, inMs: number): youtube_v3.Schema$LiveBroadcast => ({
    id,
    snippet: {
      title: `Title of ${id}`,
      description: "",
      scheduledStartTime: new Date(Date.now() + inMs).toISOString(),
      publishedAt: new Date(Date.now() - 2 * 24 * 60 * MIN).toISOString(),
    },
    status: { privacyStatus: "private", lifeCycleStatus: "ready" },
    contentDetails: { boundStreamId: key, enableAutoStart: true },
  });
  const press = (presetId: string) => call("POST", "/api/action/preset", { presetId });
  const refused = () => Promise.reject(Object.assign(new Error("backendError"), { code: 500 }));

  beforeEach(async () => {
    h.state.broadcast = null;
    h.state.upcoming = [];
    h.state.completed = [];
    h.state.binds = [];
    h.state.holdList = undefined;
    await call("PUT", "/api/dashboard/settings", { defaultCategory: null, defaultStreamBoundId: "s-obs" });
    await h.store.update((s) => {
      s.targetPin = null;
    });
  });
  afterEach(async () => {
    h.state.holdList = undefined;
    await h.refreshesSettled();
  });

  it("1: a press-made broadcast going live on another key does not hide this key's waiting one", async () => {
    const women = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    expect((await press(women)).body.press).toMatchObject({ action: "created", id: "made-1" });
    await h.refreshesSettled();
    // Moved to the main hall's key in Studio and going live there, before the active list shows it;
    // the women's key has its own broadcast waiting.
    const made = h.state.upcoming!.find((b) => b.id === "made-1")!;
    h.state.completed = [
      { ...made, status: { ...made.status, lifeCycleStatus: "liveStarting" }, contentDetails: { ...made.contentDetails, boundStreamId: "s-obs" } },
    ];
    h.state.upcoming = [on("w", "s-vertical", 10 * MIN)];
    const res = await press(women);
    expect(res.body).toMatchObject({ success: true, press: { action: "updated", id: "w" } });
    expect(h.state.inserts).toHaveLength(1);
  });

  it("2: a failed upcoming read while live still takes the refresh's own live show, and says not known for the rest", async () => {
    const main = await createPreset({ title: "Main hall", privacyStatus: "private" });
    const women = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    h.state.upcoming = [on("x", "s-obs", 10 * MIN)];
    await call("POST", "/api/action/refresh");
    await h.refreshesSettled();
    expect((await state()).presetPress[main]).toMatchObject({ action: "update", id: "x" });

    // OBS starts: the main hall is live. The readout's own upcoming read fails.
    h.state.broadcast = { ...liveBroadcast(), contentDetails: { boundStreamId: "s-obs" } };
    h.state.holdList = (p) => (p.broadcastStatus === "upcoming" ? refused() : undefined);
    await call("POST", "/api/action/refresh");
    await h.refreshesSettled();
    const s = await state();
    expect(s.presetPress[main]).toMatchObject({ action: "update", id: "bc1", why: "live" });
    expect(s.presetPress[women]).toMatchObject({ action: "none", reason: PRESS_NOT_KNOWN });
  });

  it("2: so does an upcoming read that does not finish in time", async () => {
    const main = await createPreset({ title: "Main hall", privacyStatus: "private" });
    const women = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    h.state.upcoming = [on("x", "s-obs", 10 * MIN)];
    await call("POST", "/api/action/refresh");
    await h.refreshesSettled();
    h.state.broadcast = { ...liveBroadcast(), contentDetails: { boundStreamId: "s-obs" } };
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    h.state.holdList = (p) => (p.broadcastStatus === "upcoming" ? slow : undefined);
    try {
      await call("POST", "/api/action/refresh");
      await h.refreshesSettled();
      const s = await state();
      expect(s.presetPress[main]).toMatchObject({ action: "update", id: "bc1", why: "live" });
      expect(s.presetPress[women]).toMatchObject({ action: "none", reason: PRESS_NOT_KNOWN });
    } finally {
      release();
    }
  });

  it("2: a failed read by id keeps the refresh's own lists, and says not known only where it mattered", async () => {
    const main = await createPreset({ title: "Main hall", privacyStatus: "private" });
    const women = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    expect((await press(women)).body.press).toMatchObject({ action: "created", id: "made-1" });
    await h.refreshesSettled();
    expect((await state()).presetPress[main]).toMatchObject({ action: "create" });

    // The list lags the women's broadcast, and reading it by id fails; a main-hall broadcast is new.
    h.state.upcoming = [on("x", "s-obs", 10 * MIN)];
    h.state.holdList = (p) => (p.id != null && String(p.id).includes("made-1") ? refused() : undefined);
    await call("POST", "/api/action/refresh");
    await h.refreshesSettled();
    const s = await state();
    expect(s.presetPress[main]).toMatchObject({ action: "update", id: "x" });
    expect(s.presetPress[women]).toMatchObject({ action: "none", reason: PRESS_NOT_KNOWN });
  });
});

describe("a preset press after the twelfth review of #121", () => {
  const MIN = 60_000;
  const state = async () => (await call("GET", "/api/dashboard/state")).body;
  const on = (id: string, key: string, inMs: number): youtube_v3.Schema$LiveBroadcast => ({
    id,
    snippet: {
      title: `Title of ${id}`,
      description: "",
      scheduledStartTime: new Date(Date.now() + inMs).toISOString(),
      publishedAt: new Date(Date.now() - 2 * 24 * 60 * MIN).toISOString(),
    },
    status: { privacyStatus: "private", lifeCycleStatus: "ready" },
    contentDetails: { boundStreamId: key, enableAutoStart: true },
  });
  const press = (presetId: string) => call("POST", "/api/action/preset", { presetId });

  beforeEach(async () => {
    h.state.broadcast = null;
    h.state.upcoming = [];
    h.state.completed = [];
    h.state.binds = [];
    h.state.holdList = undefined;
    h.state.upcomingCutShort = undefined;
    await call("PUT", "/api/dashboard/settings", { defaultCategory: null, defaultStreamBoundId: "s-obs" });
    await h.store.update((s) => {
      s.targetPin = null;
      s.cache.undoSnapshot = null;
    });
  });
  afterEach(async () => {
    h.state.holdList = undefined;
    h.state.upcomingCutShort = undefined;
    await h.refreshesSettled();
  });

  it("1: a press on an upcoming list cut short by paging creates nothing, and the readout agrees", async () => {
    const main = await createPreset({ title: "Main hall", privacyStatus: "private" });
    h.state.upcomingCutShort = true;
    await call("POST", "/api/action/refresh");
    await h.refreshesSettled();
    expect((await state()).presetPress[main]).toMatchObject({ action: "none", reason: PRESS_NOT_KNOWN });
    const res = await press(main);
    expect(res.body).toMatchObject({ success: false, error: { code: "BUSY_TRY_AGAIN" } });
    expect(res.body.error.message).toMatch(/too many|more broadcasts/i);
    expect(h.state.inserts).toHaveLength(0);
  });

  it("1: a pinned broadcast found on a list cut short is still updated", async () => {
    const main = await createPreset({ title: "Main hall", privacyStatus: "private" });
    h.state.upcoming = [on("p", "s-obs", 60 * MIN)];
    await h.store.update((s) => {
      s.targetPin = { id: "p", label: null, pinnedAt: new Date().toISOString() };
    });
    h.state.upcomingCutShort = true;
    await call("POST", "/api/action/refresh");
    await h.refreshesSettled();
    expect((await state()).presetPress[main]).toMatchObject({ action: "update", id: "p", why: "pinned" });
    expect((await press(main)).body).toMatchObject({ success: true, press: { action: "updated", id: "p" } });
  });

  it("2: a press off the target saves no undo point when none was saved", async () => {
    h.state.upcoming = [on("x", "s-obs", 10 * MIN), on("y", "s-vertical", 20 * MIN)];
    const women = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    await call("POST", "/api/action/refresh");
    await h.refreshesSettled();
    expect((await press(women)).body.press).toMatchObject({ action: "updated", id: "y" });
    await h.refreshesSettled();
    expect(h.store.get().cache.undoSnapshot ?? null).toBeNull();
    expect((await state()).undo ?? null).toBeNull();
  });

  it("3: a readout read that timed out changes nothing when it finishes late", async () => {
    const women = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    expect((await press(women)).body.press).toMatchObject({ action: "created", id: "made-1" });
    await h.refreshesSettled();
    // It ended, and the list no longer shows it: only a read by id says so, and that read is slow.
    const made = h.state.upcoming!.find((b) => b.id === "made-1")!;
    h.state.upcoming = [];
    h.state.completed = [{ ...made, status: { ...made.status, lifeCycleStatus: "complete" } }];
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    // The readout's read by id only, not the refresh's own check of what the latch names.
    h.state.holdList = (p) => (p.id != null && String(p.id).includes("made-1") && p.part?.includes("snippet") ? slow : undefined);
    await call("POST", "/api/action/refresh");
    await h.refreshesSettled();
    release();
    await new Promise((r) => setTimeout(r, 50));
    const record = h.store.get().preparedBroadcasts.find((r) => r.id === "made-1")!;
    expect(record.pressEndedAt ?? null).toBeNull();
  });
});

describe("a preset press after the thirteenth review of #121", () => {
  const state = async () => (await call("GET", "/api/dashboard/state")).body;
  const press = (presetId: string) => call("POST", "/api/action/preset", { presetId });
  const onAir = (id: string, key: string, startedAt: string): youtube_v3.Schema$LiveBroadcast => ({
    id,
    snippet: { title: `Live ${id}`, description: "", scheduledStartTime: startedAt, actualStartTime: startedAt },
    status: { privacyStatus: "private", lifeCycleStatus: "live" },
    contentDetails: { boundStreamId: key },
  });

  beforeEach(async () => {
    h.state.upcoming = [];
    h.state.completed = [];
    h.state.binds = [];
    h.state.holdList = undefined;
    await call("PUT", "/api/dashboard/settings", { defaultCategory: null, defaultStreamBoundId: "s-obs" });
    await h.store.update((s) => {
      s.targetPin = null;
      s.cache.undoSnapshot = null;
    });
    // The main hall live on the default key since 19:00, the women's section on its own since 19:05.
    h.state.broadcast = onAir("main-live", "s-obs", "2026-12-15T19:00:00.000Z");
    h.state.liveToo = [onAir("women-live", "s-vertical", "2026-12-15T19:05:00.000Z")];
  });
  afterEach(async () => {
    h.state.liveToo = undefined;
    h.state.broadcast = null;
    await h.refreshesSettled();
  });

  it("1: with two shows live on two keys, each preset updates its own key's show and creates nothing", async () => {
    const main = await createPreset({ title: "Main hall", privacyStatus: "private" });
    const women = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    await call("POST", "/api/action/refresh");
    await h.refreshesSettled();
    const s = await state();
    expect(s.presetPress[main]).toMatchObject({ action: "update", id: "main-live", why: "live" });
    expect(s.presetPress[women]).toMatchObject({ action: "update", id: "women-live", why: "live" });

    expect((await press(women)).body).toMatchObject({ success: true, press: { action: "updated", id: "women-live" } });
    expect((await press(main)).body).toMatchObject({ success: true, press: { action: "updated", id: "main-live" } });
    expect(h.state.inserts).toHaveLength(0);
    expect(h.state.liveToo![0].snippet!.title).toBe("Women");
    expect(h.state.broadcast!.snippet!.title).toBe("Main hall");
    // The lit preset is the one on the target's show: the other key's press leaves it alone.
    await h.refreshesSettled();
    const after = await state();
    expect(after.activePresetId).toBe(after.status.broadcastId === "main-live" ? main : women);
    expect(after.status.broadcastId).toBe(s.status.broadcastId);
  });

  it("1: \"Only when on air\" lets each press update its own key's live show, whichever is the target", async () => {
    const main = await createPreset({ title: "Main hall", privacyStatus: "private" });
    const women = await createPreset({ title: "Women", privacyStatus: "private", streamBoundId: "s-vertical" });
    await call("POST", "/api/action/refresh");
    for (const [presetId, id] of [[main, "main-live"], [women, "women-live"]] as const) {
      const res = await call("POST", "/api/action/preset", { presetId, onAirOnly: true });
      expect(res.body).toMatchObject({ success: true, press: { action: "updated", id } });
    }
    expect(h.state.inserts).toHaveLength(0);
  });
});

describe("a preset press after the QA walkthrough of #121", () => {
  const MIN = 60_000;
  const state = async () => (await call("GET", "/api/dashboard/state")).body;
  const on = (id: string, key: string, inMs: number): youtube_v3.Schema$LiveBroadcast => ({
    id,
    snippet: {
      title: `Title of ${id}`,
      description: "",
      scheduledStartTime: new Date(Date.now() + inMs).toISOString(),
      publishedAt: new Date(Date.now() - 2 * 24 * 60 * MIN).toISOString(),
    },
    status: { privacyStatus: "private", lifeCycleStatus: "ready" },
    contentDetails: { boundStreamId: key, enableAutoStart: true },
  });
  const press = (presetId: string) => call("POST", "/api/action/preset", { presetId });

  beforeEach(async () => {
    h.state.broadcast = null;
    h.state.liveToo = undefined;
    h.state.upcoming = [];
    h.state.completed = [];
    h.state.binds = [];
    await call("PUT", "/api/dashboard/settings", { defaultCategory: null, defaultStreamBoundId: "s-obs" });
    await h.store.update((s) => {
      s.targetPin = null;
      s.cache.undoSnapshot = null;
    });
  });
  afterEach(async () => {
    await h.refreshesSettled();
  });

  it("bug 1: Undo puts the readout back at once, as a press does", async () => {
    h.state.upcoming = [on("x", "s-obs", 30 * MIN)];
    const main = await createPreset({ title: "Isha talk", privacyStatus: "private" });
    await call("POST", "/api/action/refresh");
    await h.refreshesSettled();
    expect((await press(main)).body.press).toMatchObject({ action: "updated", id: "x" });
    expect((await state()).presetPress[main]).toMatchObject({ id: "x", title: "Isha talk" });
    expect((await call("POST", "/api/action/undo", {})).body).toMatchObject({ success: true });
    // No refresh in between.
    expect((await state()).presetPress[main]).toMatchObject({ id: "x", title: "Title of x" });
  });

  it("UX 6: the answer and the Activity entry name the broadcast it retitled, and a start moved to now", async () => {
    h.state.upcoming = [on("x", "s-obs", -30 * MIN)];
    const main = await createPreset({ title: "Isha talk", privacyStatus: "private" });
    await call("POST", "/api/action/refresh");
    await h.refreshesSettled();
    const res = await press(main);
    expect(res.body.press).toMatchObject({ action: "updated", id: "x", title: "Isha talk", was: "Title of x", movedStart: true });
    const line = h.logger.list().find((e) => e.message.startsWith("Updated broadcast"))!;
    expect(line.message).toContain("Isha talk");
    expect(line.message).toContain("was “⁨Title of x⁩”");
    expect(line.message).toMatch(/start moved to now/);
  });

  // Coordinator, after the QA walkthrough: a start only just past (2 minutes) is left as it is,
  // and nothing says it moved. Over 5 minutes (AUTO_START_MINT_MS) is the test above.
  it("leaves a start only minutes past as it is, and says nothing moved", async () => {
    h.state.upcoming = [on("x", "s-obs", -2 * MIN)];
    const startBefore = h.state.upcoming[0]!.snippet!.scheduledStartTime;
    const main = await createPreset({ title: "Isha talk", privacyStatus: "private" });
    await call("POST", "/api/action/refresh");
    await h.refreshesSettled();
    const res = await press(main);
    expect(res.body.press).toMatchObject({ action: "updated", id: "x", movedStart: false });
    expect(h.state.upcoming.find((b) => b.id === "x")?.snippet?.scheduledStartTime).toBe(startBefore);
    const line = h.logger.list().filter((e) => e.message.startsWith("Updated broadcast")).at(-1)!;
    expect(line.message).not.toMatch(/start moved/);
  });

  // Fifteenth review, item 2: a press-made broadcast the list lags and a read by id cannot find yet
  // (inside the grace) is unseen. The press refuses (MADE_NOT_READABLE); the readout said "updates".
  it("15.2: the readout says not known while a press-made broadcast is unseen, as the press refuses", async () => {
    const main = await createPreset({ title: "Fajr lesson", privacyStatus: "private" });
    expect((await press(main)).body.press).toMatchObject({ action: "created", id: "made-1" });
    await h.refreshesSettled();
    h.state.upcoming = [];
    await call("POST", "/api/action/refresh");
    await h.refreshesSettled();
    expect((await state()).presetPress[main]).toMatchObject({ action: "none", reason: PRESS_NOT_KNOWN });
    expect((await press(main)).body).toMatchObject({ success: false, error: { code: "BUSY_TRY_AGAIN" } });
  });

  // Fifteenth review, item 5: the bookkeeping after a create (the latch, the lit preset, the
  // status) failing turned a broadcast YouTube made into a failure answer, with no link.
  it("15.5: a create whose bookkeeping writes fail still answers created, with its link", async () => {
    const cache = (h.runner as unknown as { cache: StateCache }).cache;
    const spies = [
      vi.spyOn(cache, "setPendingMetadata").mockRejectedValueOnce(new Error("disk full")),
      vi.spyOn(cache, "setActivePreset").mockRejectedValueOnce(new Error("disk full")),
      vi.spyOn(cache, "writeCache").mockRejectedValueOnce(new Error("disk full")),
    ];
    try {
      const main = await createPreset({ title: "Fajr lesson", privacyStatus: "private" });
      const res = await press(main);
      expect(res.body).toMatchObject({
        success: true,
        press: { action: "created", id: "made-1", url: "https://www.youtube.com/watch?v=made-1" },
      });
      expect(h.state.inserts).toHaveLength(1);
      expect(h.logger.list().some((e) => e.level === "warn" && /disk full/.test(e.message))).toBe(true);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });

  it("UX 7: Undo after a create points to deleting it on the Broadcasts page", async () => {
    const main = await createPreset({ title: "Fajr lesson", privacyStatus: "private" });
    expect((await press(main)).body.press).toMatchObject({ action: "created", id: "made-1" });
    await h.refreshesSettled();
    expect((await state()).lastPressCreated).toMatchObject({ id: "made-1", title: "Fajr lesson" });
    const undo = await call("POST", "/api/action/undo", {});
    expect(undo.body).toMatchObject({ success: false, error: { code: "NO_UNDO_AVAILABLE" } });
    expect(undo.body.error.message).toMatch(/created “⁨Fajr lesson⁩”.*delete it on the Broadcasts page/);
  });
});
