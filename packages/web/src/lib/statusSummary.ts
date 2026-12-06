import type { DashboardState } from "../api.js";

/**
 * The status summary's derived readouts (spec 3.2, 5.6), apart from the markup.
 */

export type QuotaLevel = "normal" | "warning" | "critical";

/**
 * Quota used, as a share and a level: warning from 75 %, critical from 90 % — "before the 403
 * rather than after it". Never divides by a zero limit and never reads above 100 %.
 */
export function quotaReadout(used: number, limit: number): { pct: number; level: QuotaLevel; text: string } {
  const pct = limit > 0 ? Math.min(100, Math.max(0, (used / limit) * 100)) : 0;
  const level: QuotaLevel = pct >= 90 ? "critical" : pct >= 75 ? "warning" : "normal";
  return { pct, level, text: `${used.toLocaleString()} / ${limit.toLocaleString()}` };
}

export const QUOTA_LEVEL_WORD: Record<QuotaLevel, string> = {
  normal: "Normal",
  warning: "Running low",
  critical: "Nearly used up",
};

/** How long a pushed signal reading counts as current for the urgent warning (spec 5.6). */
export const RECENT_INGESTION_MS = 2 * 60_000;
/** A prepared start this close, or already passed, means the show is about to begin. */
export const PREPARED_SOON_MS = 30 * 60_000;

export type GoLiveTrigger = "video-arriving" | "prepared-soon" | "title-waiting";

/**
 * Why the operator looks about to go live, if they do (spec 5.6). Any one of: video arriving on
 * the key (read under 2 minutes ago), a prepared broadcast due within 30 minutes or overdue, or a
 * title waiting to land (the armed latch). Most urgent first.
 */
export function goLiveTriggers(state: DashboardState, now: number): GoLiveTrigger[] {
  const out: GoLiveTrigger[] = [];
  const ing = state.ingestion;
  if (ing && (ing.state === "receiving" || ing.state === "problems")) {
    const at = Date.parse(ing.checkedAt);
    if (!Number.isNaN(at) && now - at < RECENT_INGESTION_MS) out.push("video-arriving");
  }
  const start = state.prepared?.scheduledStartTime;
  if (start) {
    const at = Date.parse(start);
    if (!Number.isNaN(at) && at - now <= PREPARED_SOON_MS) out.push("prepared-soon");
  }
  if (state.armed) out.push("title-waiting");
  return out;
}

/** "Nothing will air" while the operator is about to go live: the one warning that escalates. */
export function nothingWillAirUrgent(state: DashboardState | null, now: number): GoLiveTrigger[] | null {
  if (!state || state.air?.state !== "nothing") return null;
  const triggers = goLiveTriggers(state, now);
  return triggers.length > 0 ? triggers : null;
}

export const TRIGGER_SENTENCE: Record<GoLiveTrigger, string> = {
  "video-arriving":
    "OBS is already streaming: YouTube is receiving video on the key, with no broadcast to put it on.",
  "prepared-soon": "The broadcast you prepared is due within 30 minutes, or its start has passed.",
  "title-waiting": "A title is waiting to land on the broadcast that goes live.",
};

/** "Will air · 2 not made here": the air label, plus the count of Studio leftovers on the key. */
export function airSuffix(state: DashboardState): string | null {
  const n = state.air?.leftovers?.length ?? 0;
  return n > 0 ? `${n} not made here` : null;
}
