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
      stopStoreAnnounce();
      cache.stop();
      webhooks.stop();
    },
  };
}
