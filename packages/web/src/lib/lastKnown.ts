import type { DashboardState } from "../api.js";
import { clockTime, type Liveness } from "./liveness.js";

/**
 * When a readout stops being current, and as of when it was true (spec 2.3, 5.1). A readout the
 * dashboard cannot vouch for keeps its words but loses its colour, and says its time: a green
 * "On air" from a minute ago reads as now otherwise.
 */

/** The last state frame's time, while the dashboard cannot vouch for the state; else null. */
export function stateAsOf(liveness: Liveness): number | null {
  if (liveness.kind !== "lost" && liveness.kind !== "stale") return null;
  return liveness.receivedAt;
}

/**
 * "If OBS starts": out of date with the state, and also while health is not ok, when it is as of
 * the channel's last read (`air.refreshedAt`, PR #80; before #80, the state's `lastRefreshedAt`,
 * the last time the cache read YouTube). With both, the older time is the true one.
 */
export function airAsOf(state: DashboardState, liveness: Liveness): number | null {
  const times: number[] = [];
  const contact = stateAsOf(liveness);
  if (contact != null) times.push(contact);
  // `air.refreshedAt` is optional until PR #80 lands in the shared contract.
  const air = state.air as { refreshedAt?: string | null } | null;
  const refreshedAt = air && "refreshedAt" in air ? air.refreshedAt : state.lastRefreshedAt;
  if (state.health !== "ok" && refreshedAt) {
    const at = Date.parse(refreshedAt);
    if (!Number.isNaN(at)) times.push(at);
  }
  return times.length > 0 ? Math.min(...times) : null;
}

/** The broadcast list's verdict: as of its read while contact is lost, else current. */
export function verdictAsOf(readAt: number | null, liveness: Liveness): number | null {
  const contact = stateAsOf(liveness);
  return contact == null ? null : (readAt ?? contact);
}

export function asOfLabel(ms: number): string {
  return `as of ${clockTime(ms)}`;
}
