import express, { type Express } from "express";
import type { youtube_v3 } from "googleapis";
import type { JsonStore } from "./storage/jsonStore.js";
import { StateCache } from "./core/stateCache.js";
import { ActionRunner } from "./core/actionRunner.js";
import { QuotaTracker } from "./core/quota.js";
import { StateEvents, announceStoreWrites } from "./core/events.js";
import { Logger } from "./core/logger.js";
import { WebhookDispatcher } from "./core/webhook.js";
import { FillRequests } from "./core/fillRequests.js";
import type { AppContext } from "./routes/context.js";
import { mountAuditTrail, mountCrossSiteGuard } from "./app.js";
import type { Auth } from "./auth/actor.js";
import type { AuditLog } from "./audit/log.js";
import type { CrossSiteReport } from "./auth/crossSite.js";

/**
 * The wiring server.ts and the dev fake (`scripts/dev-fake-youtube.mjs`) share, so the fake cannot
 * drift from the real server again. QA 2026-12-10 found the fake's own copy had left out the
 * store-write announcements and the webhook dispatcher (a store-only change reached sockets only
 * on the heartbeat, and webhooks never fired), and both copies mounted the cross-site guard twice,
 * so one request counted twice.
 */

/**
 * The front of every request, in its load-bearing order: the cross-site guard first (ahead of the
 * body parser, so a refused request's body is never read, and ahead of the audit trail), then the
 * body parser, then the audit trail ahead of every route. Mounted once.
 */
export function mountRequestGuards(app: Express, deps: { auth: Auth; audit: AuditLog }): void {
  mountCrossSiteGuard(app, deps.auth);
  app.use(express.json());
  mountAuditTrail(app, { audit: deps.audit, auth: deps.auth });
}

export interface ServiceOptions {
  store: JsonStore;
  auth: Auth;
  audit: AuditLog;
  quotaLimit: number;
  refresh: { refreshIntervalMs: number; healthFailureThreshold: number };
  regionCode: string;
  publicOrigin?: string;
  /**
   * The YouTube client, given the quota tracker to meter it with. Called once. The real server
   * hands back a proxy it can swap underneath on reconnect; the fake hands back its in-memory one.
   */
  youtube: (quota: QuotaTracker) => youtube_v3.Youtube;
}

export interface Services {
  ctx: AppContext;
  events: StateEvents;
  logger: Logger;
  quota: QuotaTracker;
  cache: StateCache;
  runner: ActionRunner;
  webhooks: WebhookDispatcher;
  /** Starts the poll loop and the webhook dispatcher. */
  start(): void;
  /** Stops them, and the store-write announcements (the store outlives a restart). */
  stop(): void;
}

/** The credentialed subsystem: everything server.ts's configured branch builds before its routes. */
export function startServices(opts: ServiceOptions): Services {
  const { store, auth, audit } = opts;
  const events = new StateEvents();
  // The store outlives a restart, so the subscription is dropped in stop(): a restarted server must
  // not keep announcing into a dead event bus.
  const stopStoreAnnounce = announceStoreWrites(store, events);
  // In-memory activity feed (PRD-06 §3). Not persisted — a restart starts the feed fresh.
  const logger = new Logger();
  const quota = new QuotaTracker(store, opts.quotaLimit, events, logger);
  quota.init();
  const yt = opts.youtube(quota);
  const cache = new StateCache(yt, store, opts.refresh, events, logger);
  const runner = new ActionRunner(yt, store, cache, events, logger);
  // Breaks the runner/cache cycle: the cache spots a new broadcast going live, the runner is
  // what can write to it. See StateCache.replayPendingIfNeeded.
  cache.setReplayHandler((pending, targetId) => runner.replayPending(pending, targetId));
  // Feeds the go-live half of grace mode's exit condition (issue 047). The poll loop already
  // watches broadcasts change state, so the counter costs no extra quota.
  cache.setGoLiveHandler((broadcastId) => auth.grace.recordGoLive(broadcastId));
  const fills = new FillRequests(events);
  // Refused cross-site requests reach /activity and the audit log, at most one line a minute
  // (tester report 4, item 5). Dropped in stop(): auth outlives a restart, the feed does not.
  auth.crossSite.setReporter((r) => reportCrossSite(r, logger, audit));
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
    regionCode: opts.regionCode,
    refresh: opts.refresh,
    publicOrigin: opts.publicOrigin,
  };
  const webhooks = new WebhookDispatcher(store, cache, runner, quota, events, fills);
  return {
    ctx,
    events,
    logger,
    quota,
    cache,
    runner,
    webhooks,
    start() {
      cache.start();
      webhooks.start();
    },
    stop() {
      auth.crossSite.setReporter(null);
      stopStoreAnnounce();
      cache.stop();
      webhooks.stop();
    },
  };
}

/**
 * A cross-site report in words, on the activity feed and (when refused) in the audit log. The
 * audit trail never sees these requests: the guard answers them before it, so a hostile page
 * cannot fill `audit.log` a line per request. This is the one line a minute that it may.
 */
export function reportCrossSite(r: CrossSiteReport, logger: Logger, audit: AuditLog): void {
  const from = r.origin ? ` (from ${r.origin})` : "";
  const more = r.heldBack > 0 ? ` ${r.heldBack} more since the last report.` : "";
  const why = r.reason === "content-type" ? " Its body was not sent as JSON." : "";
  logger.push({
    level: "warn",
    category: "system",
    code: "CROSS_SITE",
    message: r.enforced
      ? `Refused a request from another website${from} to ${r.method} ${r.route}.${why}${more}`
      : `Let through a request from another website${from} to ${r.method} ${r.route}: cross-site protection is off.${why} Others are counted in Settings, not reported here, until it is on again.`,
  });
  if (!r.enforced || r.status === null) return;
  audit.record({
    actor: { kind: "anonymous", id: null, name: "another website" },
    method: r.method,
    path: r.route,
    status: r.status,
    action: "blocked a cross-site request",
    notable: true,
    target: null,
    // The audit entry's code, read off the reply as for any route (audit/log.ts errorCodeOf).
    reply: { error: { code: "CROSS_SITE" } },
    body: { origin: r.origin, reason: r.reason, heldBack: r.heldBack },
  });
}
