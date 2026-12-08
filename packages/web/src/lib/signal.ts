import type { IngestionReadout } from "../api.js";

/** The newer of two readings: a push and an on-demand check can disagree, and the newer wins. */
export function newerOf(a: IngestionReadout | null, b: IngestionReadout | null): IngestionReadout | null {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(b.checkedAt) > Date.parse(a.checkedAt) ? b : a;
}

/** "read just now", "read 3 minutes ago", "read 2 hours ago" (spec 4.8). */
export function readAgo(checkedAt: string, now: number): string {
  const ms = Math.max(0, now - Date.parse(checkedAt));
  const minutes = Math.floor(ms / 60_000);
  if (Number.isNaN(minutes) || minutes < 1) return "read just now";
  if (minutes < 60) return minutes === 1 ? "read 1 minute ago" : `read ${minutes} minutes ago`;
  const hours = Math.floor(minutes / 60);
  return hours === 1 ? "read 1 hour ago" : `read ${hours} hours ago`;
}

export const SIGNAL_COST_NOTE =
  "Updates by itself every minute during a show.";

export const CHECK_HINT = "Asks YouTube what it sees on the default stream key.";
