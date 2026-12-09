import express from "express";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import type { youtube_v3 } from "googleapis";
import { loadConfig, resolveCredentials, isConfigured, type AppConfig } from "./config.js";
import type { CredentialsState } from "./storage/schema.js";
import { JsonStore } from "./storage/jsonStore.js";
import { createYouTubeClient } from "./youtube/client.js";
import { connectYouTube } from "./youtube/connect.js";
import { HostedOAuth } from "./youtube/hostedOAuth.js";
import { StateCache } from "./core/stateCache.js";
import { ActionRunner } from "./core/actionRunner.js";
import { QuotaTracker, instrumentQuota } from "./core/quota.js";
import { StateEvents, announceStoreWrites } from "./core/events.js";
import { Logger } from "./core/logger.js";
import { WebhookDispatcher } from "./core/webhook.js";
import { FillRequests } from "./core/fillRequests.js";
import type { AppContext } from "./routes/context.js";
import {
  mountApiRoutes,
  mountAuditTrail,
  mountBootRoutes,
  mountCrossSiteGuard,
  mountErrorHandler,
  mountWebApp,
} from "./app.js";
import { type UpdateHost } from "./routes/appInfo.js";
import { loadChangelog } from "./core/changelog.js";
import { mountDocsRoutes } from "./routes/docs.js";
import { attachStateSocket } from "./routes/socket.js";
import { Auth } from "./auth/actor.js";
import { AuditLog } from "./audit/log.js";

/** A running HTTP server that can be gracefully torn down (used for restart-on-setup). */
interface BootHandle {
  close(): Promise<void>;
}

/**
 * Capabilities the host process injects. The Electron main process supplies these so the in-app
 * OAuth flow (PRD-03 §2) can open the system browser; a headless/Docker boot omits them and the
 * flow is unavailable (operators use env/CLI instead).
 */
export interface StartServerOptions {
  /** Opens a URL in the system browser (shell.openExternal under Electron). */
  openBrowser?: (url: string) => void | Promise<void>;
  /** Build-time bundled OAuth client, if the shipped binary carries one (PRD-03 §1.1). */
  bundledClient?: { clientId: string; clientSecret: string };
  /** Version of the host app, shown in What's New. Falls back to the server's own (PRD-09 §B.2). */
  appVersion?: string;
  /** Where the bundled CHANGELOG.md lives; the Electron host points at the copy in the asar. */
  changelogPath?: string;
  /** The desktop updater, when the host has one. Absent on Docker/CLI — no updates are offered. */
  updates?: UpdateHost;
}

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * The server's own version, used when no host supplies one (Docker/CLI). The Electron host passes
 * app.getVersion() instead, which is the version the installer stamped — the one the changelog and
 * the update feed talk about.
 */
function packageVersion(): string {
  try {
    const pkg = fs.readFileSync(path.resolve(here, "..", "package.json"), "utf8");
    return (JSON.parse(pkg) as { version?: string }).version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

/**
 * Boots the Express app once against the current config + store. When credentials are present
 * the full middleware (YouTube client, poll loop, webhooks, all routes) is wired; otherwise the
 * server comes up in "setup mode" — only the setup + health routes and the static dashboard are
 * served, and every other API call returns 503 SETUP_REQUIRED. `requestRestart` re-boots the
 * server after the setup screen saves credentials.
 */
async function bootOnce(
  config: AppConfig,
  store: JsonStore,
  auth: Auth,
  audit: AuditLog,
  requestRestart: () => void,
  options: StartServerOptions = {},
): Promise<BootHandle> {
  const creds = resolveCredentials(config, store.get().credentials);
  const configured = isConfigured(creds);

  const app = express();
  // Nothing reads the header, and it tells a stranger which framework to look up advisories for.
  app.disable("x-powered-by");
  // Refuses requests that a browser marks as coming from another website. First of all — ahead
  // of the body parser, so a refused request's body is never read, and ahead of the audit trail
  // — see mountCrossSiteGuard.
  mountCrossSiteGuard(app, auth);
  app.use(express.json());
  // Cloudflare (PRD-15) terminates TLS and proxies to this origin, so the client address and
  // scheme arrive in X-Forwarded-*. Trusting them is opt-in (TRUST_PROXY): when nothing is in
  // front, X-Forwarded-For is just a header the caller wrote, and honouring it hands every
  // sign-in attempt a fresh throttle key. Off by default, so only a deployment that really is
  // behind a proxy reads the forwarded address — or the forwarded scheme the Secure flag follows.
  app.set("trust proxy", config.trustProxy);

  // How newly-connected credentials take effect. Default is a full reboot (first-run: there is no
  // credentialed subsystem yet). Once configured, the block below swaps this for a hot rebuild that
  // keeps the HTTP server — and Companion's connection — up (PRD-03 §2.4, "no server restart").
  let applyCredentials: (creds: CredentialsState) => void | Promise<void> = () => requestRestart();

  // The in-app OAuth flow needs a way to open the system browser; only the Electron host provides
  // it. Late-bound `applyCredentials` so the hot-rebuild path (set below) is used once configured.
  const oauth = options.openBrowser
    ? {
        hasBundledClient: Boolean(
          options.bundledClient?.clientId && options.bundledClient?.clientSecret,
        ),
        bundledClientId: options.bundledClient?.clientId,
        run: (override?: { clientId: string; clientSecret: string }) =>
          connectYouTube({
            store,
            override,
            bundledClient: options.bundledClient,
            openBrowser: options.openBrowser!,
            applyCredentials: (c) => applyCredentials(c),
          }),
      }
    : undefined;

  // The hosted connect flow (issue 052). Its precondition is knowing the public origin Google
  // will redirect back to — which is also the honest test for "is this a hosted deployment", so
  // PUBLIC_ORIGIN is what turns it on. Independent of `oauth` above: the Electron host has a
  // browser to drive and does not need this, and a headless host has no browser and cannot use
  // that. `applyCredentials` is the same late-bound reference, so a hosted reconnect rebuilds the
  // YouTube client in-process too (PRD-03 §2.4).
  const hosted = config.publicOrigin
    ? new HostedOAuth({
        store,
        publicOrigin: config.publicOrigin,
        bundledClient: options.bundledClient,
        applyCredentials: (c) => applyCredentials(c),
      })
    : undefined;

  // Refuses state-changing requests that a browser marks as coming from another website. Ahead of
  // the audit trail on purpose — see mountCrossSiteGuard.
  mountCrossSiteGuard(app, auth);

  // Who did what, before anything that could be done (issue 050). Ahead of every route mount,
  // boot routes included: it hooks the response on the way in, so a route mounted first would
  // answer — connect YouTube, sign in, save credentials — without leaving a trace.
  mountAuditTrail(app, { audit, auth });

  // Sign-in, setup, and version/changelog/update state (PRD-09 §B.2) — the routes that must
  // answer in setup mode too, so they cannot live in mountApiRoutes. On a hosted deployment the
  // person who has to finish setup is the person who has to sign in first (issue 043), and the
  // first launch after an update is often the first launch full stop.
  mountBootRoutes(app, {
    auth,
    setup: { store, configured, requestRestart, oauth, hosted },
    appInfo: {
      version: options.appVersion ?? packageVersion(),
      changelog: loadChangelog(options.changelogPath),
      updates: options.updates,
    },
  });

  // Pieces that only exist once we have credentials — captured for graceful shutdown.
  let cache: StateCache | null = null;
  let webhooks: WebhookDispatcher | null = null;
  let wss: { close(): void } | null = null;
  let stopStoreAnnounce: (() => void) | null = null;
  let ctx: AppContext | null = null;

  if (configured) {
    const events = new StateEvents();
    // The store outlives this boot (it is shared across restarts), so the subscription is dropped
    // in close() below: a restarted server must not keep announcing into a dead event bus.
    stopStoreAnnounce = announceStoreWrites(store, events);
    // In-memory activity feed (PRD-06 §3). Producers below push into it; the dashboard reads it
    // via GET /api/dashboard/logs. Not persisted — a restart starts the feed fresh.
    const logger = new Logger();
    const quota = new QuotaTracker(store, config.quotaLimit, events, logger);
    quota.init();
    // A stable proxy handed to every consumer (cache, runner, routes). Rebuilding on reconnect
    // swaps `activeClient` underneath it, so the YouTube client is replaced in-process with no
    // restart and no dangling references (PRD-03 §2.4). Every call site reads `yt.liveBroadcasts`
    // (etc.) fresh, so the swap is picked up on the next call.
    let activeClient = instrumentQuota(createYouTubeClient({ ...config, youtube: creds }), quota);
    const yt = new Proxy({} as youtube_v3.Youtube, {
      get: (_t, prop) => activeClient[prop as keyof youtube_v3.Youtube],
    });
    applyCredentials = (newCreds) => {
      // Through resolveCredentials rather than straight off `newCreds`, because that is where the
      // scrubber is kept current (issue 067). Building the client here directly would leave the
      // scrubber holding the *previous* token after an in-app reconnect — the one case the
      // registration exists for.
      const nextCreds = resolveCredentials(config, newCreds);
      activeClient = instrumentQuota(
        createYouTubeClient({ ...config, youtube: nextCreds }),
        quota,
      );
      // Re-evaluate health immediately so a successful reconnect clears an auth_error banner.
      void cache?.refresh();
    };
    cache = new StateCache(
      yt,
      store,
      {
        refreshIntervalMs: config.refreshIntervalMs,
        healthFailureThreshold: config.healthFailureThreshold,
      },
      events,
      logger,
    );
    const runner = new ActionRunner(yt, store, cache, events, logger);
    // Breaks the runner/cache cycle: the cache spots a new broadcast going live, the runner is
    // what can write to it. See StateCache.replayPendingIfNeeded.
    cache.setReplayHandler((pending, targetId) => runner.replayPending(pending, targetId));
    // Feeds the go-live half of grace mode's exit condition (issue 047). The poll loop already
    // watches broadcasts change state, so the counter costs no extra quota and cannot disagree
    // with what the dashboard shows.
    cache.setGoLiveHandler((broadcastId) => auth.grace.recordGoLive(broadcastId));
    const fills = new FillRequests(events);
    ctx = {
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
      regionCode: config.regionCode,
      publicOrigin: config.publicOrigin,
    };

    webhooks = new WebhookDispatcher(store, cache, runner, quota, events, fills);

    // The whole credentialed route table (health, Companion, dashboard, dual alias) — see app.ts.
    mountApiRoutes(app, ctx);

    cache.start();
    webhooks.start();
    logger.push({
      level: "info",
      category: "system",
      code: null,
      message: "Middleware started — polling YouTube",
    });
  } else {
    // Setup mode: report the pending-setup state on the health probe so Companion (and the
    // dashboard) can tell the difference between "misconfigured" and "not yet set up".
    app.get("/api/feedback/health", (_req, res) => {
      res.json({
        status: "setup_required",
        authenticated: false,
        apiEnabled: false,
        setupRequired: true,
        message: "YouTube credentials not configured — open the app to finish setup.",
      });
    });

    // Every other API call is unavailable until credentials are saved.
    app.use("/api", (_req, res) => {
      res
        .status(503)
        .json({ error: { code: "SETUP_REQUIRED", message: "Finish setup before using the API." } });
    });
  }

  // Operator manual (/guide) and the interactive API console (/docs) — static, offline-safe pages.
  mountDocsRoutes(app, path.resolve(here, "../public"));

  // Serve the built React dashboard, if present.
  mountWebApp(app, path.resolve(here, "../../web/dist"));

  // Last, so it catches what every mount above passes on — see mountErrorHandler.
  mountErrorHandler(app);

  const server = http.createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") {
        reject(
          new Error(
            `port ${config.port} is already in use — set the PORT environment variable to run on a different port`,
          ),
        );
      } else {
        reject(err);
      }
    });
    server.listen(config.port, () => {
      server.removeAllListeners("error");
      const mode = configured ? "ready" : "SETUP REQUIRED";
      console.log(`[server] listening on http://0.0.0.0:${config.port} (${mode})`);
      console.log(`[server] data store: ${config.storePath}`);
      resolve();
    });
  });

  // WebSocket push (Companion prefers WS); SSE and polling remain available. Only meaningful
  // once configured — in setup mode there is no state to push.
  if (ctx) {
    wss = attachStateSocket(server, ctx);
  }

  let closed = false;
  return {
    async close() {
      if (closed) return;
      closed = true;
      stopStoreAnnounce?.();
      cache?.stop();
      webhooks?.stop();
      wss?.close();
      // Drop keep-alive sockets so the port frees immediately for the restart.
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * Starts the middleware server with restart-on-setup support. Returns a handle that shuts the
 * current server down. Used both by the CLI entrypoint and by the Electron main process.
 */
export async function startServer(options: StartServerOptions = {}): Promise<BootHandle> {
  const config = loadConfig();
  const store = new JsonStore(config.storePath);
  await store.init();

  // The identity spine, built once and shared across restarts: a reboot on credential change must
  // not sign everyone out. Seeding is idempotent and a no-op when no admin is configured, which is
  // how the desktop and LAN installs keep behaving exactly as they do today (issue 043).
  const auth = new Auth(store);
  // The cross-site guard compares a browser's Origin with the host it reached this server on. A
  // hosted deployment may be reached under a name the server never sees in `Host` (a proxy that
  // rewrites it), so it is also told its public origin, and reads X-Forwarded-Host on the same
  // terms TRUST_PROXY sets for X-Forwarded-For — from a peer express would trust, and no other.
  // CROSS_SITE_GUARD=off is the operator's way out when the guard refuses the dashboard itself.
  auth.crossSite.configure({
    publicOrigin: config.publicOrigin,
    trustProxy: config.trustProxy,
    disabledByOperator: config.crossSiteGuardOff,
  });
  if (config.crossSiteGuardOff) {
    console.warn(
      "[server] CROSS_SITE_GUARD=off — cross-site protection is disabled. Any web page open in a " +
        "browser that can reach this server can change the stream. Remove it once PUBLIC_ORIGIN " +
        "(or the proxy's Host header) is right.",
    );
  }
  const seeded = await auth.seed(config.admin);
  // Built once and shared across restarts for the same reason as Auth — and a JSONL file beside
  // the store rather than a slice of it: every store write rewrites the whole document, and one
  // audit entry per cue would rewrite store.json all evening (issue 050).
  const audit = new AuditLog(path.join(config.dataDir, "audit.log"));
  if (seeded) console.log(`[server] authentication enabled — admin "${seeded.name}"`);

  let current: BootHandle | null = null;
  let restarting = false;

  const requestRestart = (): void => {
    if (restarting) return;
    restarting = true;
    // Defer so the in-flight setup response can flush before we tear the server down.
    setTimeout(() => {
      void (async () => {
        try {
          await current?.close();
          current = await bootOnce(config, store, auth, audit, requestRestart, options);
          console.log("[server] restarted after credential change");
        } catch (err) {
          console.error("[server] restart failed:", err);
        } finally {
          restarting = false;
        }
      })();
    }, 250);
  };

  current = await bootOnce(config, store, auth, audit, requestRestart, options);

  return {
    async close() {
      await current?.close();
      // The trail records after the response has gone, so an append can still be in flight when
      // the last request finishes. Waiting here is what keeps the final action of a shutdown —
      // often the interesting one — from being the entry nobody wrote (issue 050).
      await audit.settled();
    },
  };
}

// Direct CLI / Docker entrypoint. Electron imports startServer() instead of running this.
const invokedDirectly = process.argv[1] === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  startServer()
    .then((handle) => {
      const shutdown = () => {
        void handle.close().then(() => process.exit(0));
      };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
    })
    .catch((err) => {
      console.error(`[server] fatal: ${err instanceof Error ? err.message : err}`);
      process.exit(1);
    });
}
