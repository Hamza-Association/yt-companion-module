import type { LogCategory, LogEntry, LogLevel } from "../api.js";
import { clockTime } from "./liveness.js";

/** The Activity filter (spec 4.15): everything, or one category. */
export type LogFilter = "all" | LogCategory;

const CATEGORY_ORDER: LogCategory[] = ["auth", "network", "quota", "action", "system"];

export const CATEGORY_LABEL: Record<LogCategory, string> = {
  auth: "Auth",
  network: "Network",
  quota: "Quota",
  action: "Action",
  system: "System",
};

export const LEVEL_LABEL: Record<LogLevel, string> = { info: "Info", warn: "Warning", error: "Error" };

/**
 * "All", plus only the categories present among the events, in a fixed order. The chosen one stays
 * on offer after its last event rotates out of the buffer, so the choice never vanishes under the
 * operator; it then reads "No events in this category."
 */
export function filterOptions(entries: LogEntry[], chosen: LogFilter): Array<{ value: LogFilter; label: string }> {
  const present = new Set<LogCategory>(entries.map((e) => e.category));
  if (chosen !== "all") present.add(chosen);
  return [
    { value: "all", label: "All" },
    ...CATEGORY_ORDER.filter((c) => present.has(c)).map((c) => ({ value: c, label: CATEGORY_LABEL[c] })),
  ];
}

export function filterEntries(entries: LogEntry[], filter: LogFilter): LogEntry[] {
  return filter === "all" ? entries : entries.filter((e) => e.category === filter);
}

export type FeedState = "first-read" | "failed" | "empty" | "filtered-empty" | "list";

/** The feed's states (spec 4.15). A failed re-read keeps the events already shown. */
export function feedState(s: { read: boolean; error: boolean; entries: LogEntry[]; filter: LogFilter }): FeedState {
  if (s.entries.length === 0) {
    if (s.error) return "failed";
    if (!s.read) return "first-read";
    return "empty";
  }
  return filterEntries(s.entries, s.filter).length === 0 ? "filtered-empty" : "list";
}

export const FEED_TEXT: Record<Exclude<FeedState, "list">, string> = {
  "first-read": "Reading the activity feed…",
  failed: "Couldn’t reach the activity feed. It’ll reappear once the connection is back.",
  empty: "Nothing yet. Auth, network, quota and action events will show up here.",
  "filtered-empty": "No events in this category.",
};

/** Auth and network events add "How to fix", linking to the operator guide. */
export function needsGuide(category: LogCategory): boolean {
  return category === "auth" || category === "network";
}

/** "19:30:05" for today; "Sun 6 Dec, 23:59:00" for an older event. 24-hour, the operator's clock. */
export function eventTime(ts: string, now: number): string {
  const at = new Date(ts);
  if (Number.isNaN(at.getTime())) return ts;
  const today = new Date(now);
  const sameDay =
    at.getFullYear() === today.getFullYear() && at.getMonth() === today.getMonth() && at.getDate() === today.getDate();
  const time = clockTime(at.getTime());
  if (sameDay) return time;
  const day = at.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  return `${day}, ${time}`;
}

/**
 * Decide the next entries state for the activity poll (PRD-11 §2). The activity log is an
 * append-only ring buffer, so two fetches are equal when they are the same length and share the
 * same newest row — a cheap check that avoids deep-comparing up to 200 entries every 4s. When they
 * match, the *current* array reference is returned unchanged, so a functional `setState` bails out
 * of the re-render and the memo recompute that a fresh (but identical) array would otherwise force
 * ~15×/minute on an idle dashboard. A genuinely new entry returns the fetched array.
 */
export function reconcileEntries(current: LogEntry[], fetched: LogEntry[]): LogEntry[] {
  if (current.length !== fetched.length) return fetched;
  if (current.length === 0) return current;
  const a = current[current.length - 1];
  const b = fetched[fetched.length - 1];
  if (
    a.ts === b.ts &&
    a.message === b.message &&
    a.level === b.level &&
    a.category === b.category &&
    a.code === b.code
  ) {
    return current;
  }
  return fetched;
}
