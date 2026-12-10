import type { youtube_v3 } from "googleapis";
import type { JsonStore } from "../storage/jsonStore.js";
import type { ActionRunner } from "../core/actionRunner.js";
import type { StateCache } from "../core/stateCache.js";
import type { QuotaTracker } from "../core/quota.js";
import type { StateEvents } from "../core/events.js";
import type { Logger } from "../core/logger.js";
import type { FillRequests } from "../core/fillRequests.js";
import type { Auth } from "../auth/actor.js";
import type { AuditLog } from "../audit/log.js";

/** Shared dependencies handed to route factories. */
export interface AppContext {
  store: JsonStore;
  runner: ActionRunner;
  cache: StateCache;
  yt: youtube_v3.Youtube;
  quota: QuotaTracker;
  events: StateEvents;
  logger: Logger;
  fills: FillRequests;
  /** "Who is asking?" — the identity seam (issue 043); dormant when nothing is seeded. */
  auth: Auth;
  /** What a person did, on disk, kept for months (issue 050). Not the activity feed — see logger. */
  audit: AuditLog;
  regionCode: string;
  /**
   * The poll loop's environment values, for the read-only list in Settings → Advanced. Optional so
   * a test context built before it needs none; the route then says what it does not know.
   */
  refresh?: { refreshIntervalMs: number; healthFailureThreshold: number };
  /** `PUBLIC_ORIGIN` on a hosted install; absent on desktop and LAN installs (spec 7.1). */
  publicOrigin?: string;
}
