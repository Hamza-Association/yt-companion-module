import type { FillRoute } from "./fillRoute.js";

/**
 * The fill page's apply-once guard (spec 6.2). A preset without variables is applied as the page
 * opens, so a reload, or coming back to the tab, would apply it a second time. The guard marks
 * the link in this tab's session storage when it applies, and skips the apply when the same link
 * is reloaded or revisited. Opening the link afresh (the Companion key pressed again, a phone
 * push opening a new tab) is a new fill and applies.
 */

/** The part of `Storage` the guard needs. */
export interface FillOnceStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** How this page load came about: `PerformanceNavigationTiming.type`. */
export type NavigationKind = "navigate" | "reload" | "back_forward" | "prerender";

export function fillOnceKey(route: FillRoute): string {
  return `yt-fill-applied:${route.presetId}:${route.redirect ?? ""}`;
}

/** How this page was reached, read from the Navigation Timing API; "navigate" when unknown. */
export function navigationKind(): NavigationKind {
  try {
    const entry = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    return entry?.type ?? "navigate";
  } catch {
    return "navigate";
  }
}

/** This tab's session storage, or null where touching it throws. */
export function sessionStore(): FillOnceStore | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

/**
 * True when the page should apply now, and marks the link as applied. False when this tab already
 * applied it and the load is a reload or a return through history.
 *
 * Blocked storage applies every time: the operator asked for the fill, and a guard the browser
 * will not let it keep must not be the reason nothing happened.
 */
export function claimFill(key: string, kind: NavigationKind, store: FillOnceStore | null): boolean {
  if (!store) return true;
  try {
    if (kind !== "navigate" && store.getItem(key) !== null) return false;
    store.setItem(key, String(Date.now()));
  } catch {
    // Unguarded, but applied.
  }
  return true;
}

/** Forgets the mark after a failed apply, so a reload tries again. */
export function releaseFill(key: string, store: FillOnceStore | null): void {
  try {
    store?.removeItem(key);
  } catch {
    // Nothing to undo.
  }
}
