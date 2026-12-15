#!/usr/bin/env node
// @ts-check
/**
 * DEV ONLY — the dashboard against a fake YouTube channel, so every screen can be looked at with
 * realistic data and no credentials.
 *
 * Boots the real route table from the BUILT server (`packages/server/dist`) exactly as server.ts
 * wires it, but hands it an in-memory YouTube client instead of googleapis. Nothing leaves this
 * machine: there is no OAuth client, no token and no network call to Google, so it cannot spend
 * quota, touch a channel or put anything on air.
 *
 * Never part of a production build. The Docker runtime stage copies only `dist`, `public` and
 * `assets`, and electron-builder packs only the paths in its `files:` list — `scripts/` is in
 * neither. It also refuses to run with NODE_ENV=production, and only when FAKE_YOUTUBE=1 is set,
 * so it cannot start by accident.
 *
 * Run (from the repo root, after `npm run build:all`):
 *   FAKE_YOUTUBE=1 PORT=18081 DATA_DIR=/tmp/ytc-fake node packages/server/scripts/dev-fake-youtube.mjs
 *
 * Knobs (all optional):
 *   FAKE_LIVE=1     one broadcast is on air, its key receiving video
 *   FAKE_EMPTY=1    the channel has no broadcasts at all
 *   FAKE_RIDING=1   YouTube refuses inserts (riding mode)
 *   FAKE_LATENCY_REFUSE=1  YouTube refuses an insert that asks for a latency (400
 *                   invalidLatencyPreferenceOptions), so the retry without it can be seen
 *   FAKE_BIND_REFUSE=1  YouTube refuses to bind a key (500 backendError), so a press's "isn't on the
 *                   OBS key yet" warning can be seen
 *   FAKE_LATENCY=ms delay every fake API call (default 250) — to see loading states
 *   FAKE_FAIL=offline|auth|rate  every call fails as a network fault, a revoked token, or
 *                    YouTube's rate limit (RATE_LIMITED)
 *   ADMIN_USERNAME + ADMIN_PASSWORD  turn sign-in on, as on a hosted deployment
 */
import express from "express";
import http from "node:http";
import path from "node:path";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";

if (process.env.FAKE_YOUTUBE !== "1") {
  console.error("[fake] refusing to start: set FAKE_YOUTUBE=1 to boot against a fake YouTube.");
  process.exit(1);
}
if (process.env.NODE_ENV === "production") {
  console.error("[fake] refusing to start under NODE_ENV=production.");
  process.exit(1);
}
if (!process.env.DATA_DIR) {
  console.error("[fake] refusing to start without DATA_DIR — it would write the real store.");
  process.exit(1);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, "../dist");
const imp = (/** @type {string} */ p) => import(path.join(dist, p));

const { JsonStore } = await imp("storage/jsonStore.js");
const { instrumentQuota } = await imp("core/quota.js");
const { mountApiRoutes, mountBootRoutes, mountErrorHandler, mountWebApp } = await imp("app.js");
const { mountRequestGuards, startServices } = await imp("runtime.js");
const { mountDocsRoutes } = await imp("routes/docs.js");
const { attachStateSocket, closeServer } = await imp("routes/socket.js");
const { Auth } = await imp("auth/actor.js");
const { AuditLog } = await imp("audit/log.js");
const { loadChangelog } = await imp("core/changelog.js");
const { refreshIntervalMsFromEnv } = await imp("envNumbers.js");

const port = Number.parseInt(process.env.PORT ?? "18081", 10);
const dataDir = path.resolve(process.env.DATA_DIR);
const latency = Number.parseInt(process.env.FAKE_LATENCY ?? "250", 10);
const live = process.env.FAKE_LIVE === "1";
const empty = process.env.FAKE_EMPTY === "1";
const riding = process.env.FAKE_RIDING === "1";
const refuseLatency = process.env.FAKE_LATENCY_REFUSE === "1";
const refuseBind = process.env.FAKE_BIND_REFUSE === "1";
const fail = process.env.FAKE_FAIL ?? "";

// ---------------------------------------------------------------------------------------------
// The fake channel. Real-length titles, Arabic included, because that is what the screens carry.
// ---------------------------------------------------------------------------------------------

const HOUR = 3_600_000;
const iso = (/** @type {number} */ offsetMs) => new Date(Date.now() + offsetMs).toISOString();

/** @type {any[]} */
const streams = [
  {
    id: "stream-main-hall",
    snippet: { title: "Main hall — OBS (reusable key)" },
    cdn: { ingestionInfo: { streamName: "abcd-efgh-ijkl-mnop" } },
    status: {
      streamStatus: live ? "active" : "ready",
      healthStatus: live
        ? {
            status: "ok",
            configurationIssues: [
              {
                severity: "info",
                reason: "bitrateLow",
                description:
                  "The stream's current bitrate (2500.00 Kbps) is lower than the recommended bitrate.",
              },
            ],
          }
        : { status: "noData", configurationIssues: [] },
    },
  },
  {
    id: "stream-backup",
    snippet: { title: "Backup encoder (laptop)" },
    status: { streamStatus: "inactive", healthStatus: { status: "noData" } },
  },
  {
    id: "stream-womens-section",
    snippet: { title: "مصلى النساء — البث الاحتياطي" },
    status: { streamStatus: "inactive", healthStatus: { status: "noData" } },
  },
];

let seq = 0;
/** @param {any} over */
function broadcast(over) {
  seq += 1;
  const { snippet = {}, status = {}, contentDetails = {}, ...rest } = over;
  return {
    id: `fake${String(seq).padStart(7, "0")}`,
    kind: "youtube#liveBroadcast",
    ...rest,
    snippet: {
      title: "Untitled",
      description: "",
      publishedAt: iso(-48 * HOUR),
      channelId: "UCfakechannel",
      ...snippet,
    },
    status: {
      lifeCycleStatus: "ready",
      privacyStatus: "public",
      recordingStatus: "notRecording",
      selfDeclaredMadeForKids: false,
      ...status,
    },
    contentDetails: {
      enableAutoStart: false,
      enableAutoStop: false,
      enableDvr: true,
      monitorStream: { enableMonitorStream: true, broadcastStreamDelayMs: 0 },
      ...contentDetails,
    },
  };
}

/** @type {any[]} */
const broadcasts = empty
  ? []
  : [
      ...(live
        ? [
            broadcast({
              snippet: {
                title: "صلاة التراويح — الليلة السابعة عشرة | تلاوة الشيخ محمد الأحمد",
                description: "بث مباشر من المسجد",
                scheduledStartTime: iso(-1 * HOUR),
                actualStartTime: iso(-0.9 * HOUR),
              },
              status: { lifeCycleStatus: "live", privacyStatus: "public" },
              contentDetails: {
                boundStreamId: "stream-main-hall",
                enableAutoStart: true,
                enableAutoStop: true,
              },
            }),
          ]
        : []),
      broadcast({
        snippet: {
          title: "خطبة الجمعة: الصبر عند البلاء وفضل الاحتساب — الشيخ عبد الرحمن بن يوسف",
          description: "خطبة وصلاة الجمعة من القاعة الرئيسية.\nJumu'ah khutbah and prayer.",
          scheduledStartTime: iso(18 * HOUR),
        },
        status: { privacyStatus: "public" },
        contentDetails: {
          boundStreamId: "stream-main-hall",
          enableAutoStart: true,
          enableAutoStop: true,
        },
      }),
      broadcast({
        snippet: {
          title:
            "Tafsir of Surah Al-Kahf — Week 12: The People of the Cave (Ayat 9–26), followed by open Q&A",
          description: "Weekly tafsir circle. Sisters' section open.",
          scheduledStartTime: iso(42 * HOUR),
        },
        status: { privacyStatus: "unlisted" },
        contentDetails: { boundStreamId: "stream-backup", enableAutoStart: false },
      }),
      broadcast({
        snippet: {
          title: "درس الفقه: أحكام الصيام",
          scheduledStartTime: iso(-3 * HOUR),
        },
        status: { privacyStatus: "private", lifeCycleStatus: "created" },
        contentDetails: {},
      }),
      // A Studio leftover: scheduled days ago, never aired.
      broadcast({
        snippet: {
          title: "Live stream",
          scheduledStartTime: iso(-76 * HOUR),
          publishedAt: iso(-80 * HOUR),
        },
        status: { privacyStatus: "unlisted" },
        contentDetails: { boundStreamId: "stream-main-hall", enableAutoStart: true },
      }),
    ];

/** Video-side metadata the broadcast resource does not carry (category). */
/** @type {Map<string, string>} */
const videoCategory = new Map(broadcasts.map((b) => [b.id, "29"]));

const categories = [
  ["1", "Film & Animation"],
  ["10", "Music"],
  ["22", "People & Blogs"],
  ["24", "Entertainment"],
  ["25", "News & Politics"],
  ["27", "Education"],
  ["29", "Nonprofits & Activism"],
].map(([id, title]) => ({ id, snippet: { title, assignable: true } }));

const wait = async () => {
  await new Promise((r) => setTimeout(r, latency));
  if (fail === "offline") throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
  if (fail === "auth") throw apiError(401, "authError", "Invalid Credentials");
  if (fail === "rate") throw apiError(403, "rateLimitExceeded", "Rate Limit Exceeded");
};
const clone = (/** @type {any} */ x) => JSON.parse(JSON.stringify(x));
/** A googleapis-shaped HTTP error, the shape mapYouTubeError reads. */
const apiError = (/** @type {number} */ status, /** @type {string} */ reason, message = reason) =>
  Object.assign(new Error(message), {
    response: { status, data: { error: { message, errors: [{ reason, message }] } } },
  });

const fakeYouTube = {
  liveBroadcasts: {
    list: async (/** @type {any} */ p) => {
      await wait();
      let items = broadcasts;
      if (p.id) {
        const ids = Array.isArray(p.id) ? p.id : String(p.id).split(",");
        items = broadcasts.filter((b) => ids.includes(b.id));
      } else if (p.broadcastType === "persistent") {
        items = [];
      } else if (p.broadcastStatus === "active") {
        items = broadcasts.filter((b) =>
          ["live", "testing", "liveStarting", "testStarting"].includes(b.status.lifeCycleStatus),
        );
      } else if (p.broadcastStatus === "upcoming") {
        items = broadcasts.filter((b) => ["created", "ready"].includes(b.status.lifeCycleStatus));
      } else if (p.broadcastStatus === "completed") {
        items = broadcasts.filter((b) => b.status.lifeCycleStatus === "complete");
      }
      return { data: { items: clone(items) } };
    },
    insert: async (/** @type {any} */ p) => {
      await wait();
      if (riding) {
        throw apiError(403, "liveStreamingNotEnabled", "The user is not enabled for live streaming.");
      }
      const body = p.requestBody ?? {};
      if (refuseLatency && body.contentDetails?.latencyPreference) {
        throw apiError(400, "invalidLatencyPreferenceOptions", "Not all settings are supported with the chosen latency preference.");
      }
      const created = broadcast({
        snippet: { ...body.snippet, publishedAt: iso(0) },
        status: { ...body.status, lifeCycleStatus: "created" },
        contentDetails: { ...body.contentDetails },
      });
      broadcasts.push(created);
      videoCategory.set(created.id, "22");
      return { data: clone(created) };
    },
    update: async (/** @type {any} */ p) => {
      await wait();
      const body = p.requestBody;
      const i = broadcasts.findIndex((b) => b.id === body.id);
      if (i < 0) throw apiError(404, "liveBroadcastNotFound");
      // A PUT: what the body omits is gone, except the read-only parts YouTube keeps, and the
      // privacy, which the update reference says an omitted `status.privacyStatus` preserves.
      const prev = broadcasts[i];
      broadcasts[i] = {
        ...prev,
        snippet: { ...body.snippet, publishedAt: prev.snippet.publishedAt },
        status: {
          privacyStatus: prev.status.privacyStatus,
          ...body.status,
          lifeCycleStatus: prev.status.lifeCycleStatus,
        },
        contentDetails: { ...body.contentDetails, boundStreamId: prev.contentDetails.boundStreamId },
      };
      return { data: clone(broadcasts[i]) };
    },
    bind: async (/** @type {any} */ p) => {
      await wait();
      const b = broadcasts.find((x) => x.id === p.id);
      if (!b) throw apiError(404, "liveBroadcastNotFound");
      if (refuseBind && p.streamId) throw apiError(500, "backendError", "Backend Error");
      b.contentDetails.boundStreamId = p.streamId ?? undefined;
      // As YouTube does: binding a key moves a `created` broadcast to `ready`, and unbinding moves
      // a `ready` one back. Leaving it `created` made every broadcast prepared here lose the
      // readiness tiebreak to the seeded ones, which no real channel would show.
      if (p.streamId && b.status.lifeCycleStatus === "created") b.status.lifeCycleStatus = "ready";
      else if (!p.streamId && b.status.lifeCycleStatus === "ready") b.status.lifeCycleStatus = "created";
      return { data: clone(b) };
    },
    delete: async (/** @type {any} */ p) => {
      await wait();
      const i = broadcasts.findIndex((b) => b.id === p.id);
      if (i < 0) throw apiError(404, "liveBroadcastNotFound");
      broadcasts.splice(i, 1);
      return { data: {} };
    },
  },
  videos: {
    list: async (/** @type {any} */ p) => {
      await wait();
      const ids = Array.isArray(p.id) ? p.id : [p.id];
      const items = broadcasts
        .filter((b) => ids.includes(b.id))
        .map((b) => ({
          id: b.id,
          snippet: {
            title: b.snippet.title,
            description: b.snippet.description,
            categoryId: videoCategory.get(b.id) ?? "22",
          },
        }));
      return { data: { items } };
    },
    update: async (/** @type {any} */ p) => {
      await wait();
      const body = p.requestBody;
      const b = broadcasts.find((x) => x.id === body.id);
      if (!b) throw apiError(404, "videoNotFound");
      if (body.snippet?.categoryId) videoCategory.set(b.id, body.snippet.categoryId);
      if (body.snippet?.title) b.snippet.title = body.snippet.title;
      return { data: body };
    },
  },
  liveStreams: {
    list: async (/** @type {any} */ p) => {
      await wait();
      const ids = p.id ? (Array.isArray(p.id) ? p.id : [p.id]) : null;
      const items = ids ? streams.filter((s) => ids.includes(s.id)) : streams;
      return { data: { items: clone(items) } };
    },
  },
  videoCategories: {
    list: async () => {
      await wait();
      return { data: { items: clone(categories) } };
    },
  },
};

// ---------------------------------------------------------------------------------------------
// Wiring — server.ts's configured branch, with the fake client in place of googleapis.
// ---------------------------------------------------------------------------------------------

await fs.mkdir(dataDir, { recursive: true });
const store = new JsonStore(path.join(dataDir, "store.json"));
await store.init();
const auth = new Auth(store);
// Same switch as the real server: both set turns sign-in on, neither leaves it off.
if (process.env.ADMIN_USERNAME && process.env.ADMIN_PASSWORD) {
  await auth.seed({ name: process.env.ADMIN_USERNAME, password: process.env.ADMIN_PASSWORD });
}
const audit = new AuditLog(path.join(dataDir, "audit.log"));
// The same wiring as server.ts (runtime.ts), so the fake announces store writes to the sockets,
// fires webhooks, and counts the cross-site guard once, as the real server does.
const services = startServices({
  store,
  auth,
  audit,
  quotaLimit: 10_000,
  // The same checked reader as the real server, so a value it refuses is refused here too.
  refresh: { refreshIntervalMs: refreshIntervalMsFromEnv(), healthFailureThreshold: 3 },
  regionCode: "US",
  youtube: (/** @type {any} */ quota) => instrumentQuota(/** @type {any} */ (fakeYouTube), quota),
});
const { ctx, logger } = services;

const app = express();
mountRequestGuards(app, { auth, audit });
mountBootRoutes(app, {
  auth,
  setup: { store, configured: true, requestRestart: () => {} },
  appInfo: {
    version: "0.0.0-fake",
    changelog: loadChangelog(path.resolve(here, "../../../CHANGELOG.md")),
  },
});
mountApiRoutes(app, ctx);
mountDocsRoutes(app, path.resolve(here, "../public"));
mountWebApp(app, path.resolve(here, "../../web/dist"));
mountErrorHandler(app);

const server = http.createServer(app);
const wss = attachStateSocket(server, ctx);
// The same graceful shutdown as server.ts, so a restart of the fake drops Companion's socket the
// way a restart of the app does: a 1012 close, then the port is free for the next one.
// A second Ctrl+C (or SIGTERM) while that is under way exits at once.
let stopping = false;
const shutdown = () => {
  if (stopping) {
    console.log("[fake] second signal: exiting now");
    process.exit(1);
  }
  stopping = true;
  services.stop();
  void closeServer(server, wss)
    .then(() => Promise.all([audit.settled(), store.settled()]))
    .then(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
server.listen(port, () => {
  services.start();
  logger.push({ level: "info", category: "system", code: null, message: "Fake YouTube channel started" });
  console.log(`[fake] dashboard on http://127.0.0.1:${port} — FAKE YouTube, nothing leaves this machine`);
  console.log(`[fake] data store: ${path.join(dataDir, "store.json")}`);
});
