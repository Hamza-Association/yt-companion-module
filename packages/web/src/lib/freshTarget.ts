import type { DashboardState } from "../api.js";
import { decidedTarget, type DecidedTarget } from "./decidedTarget.js";

/** The target as a state names it: no id and no title when there is no broadcast. */
export function targetOf(state: DashboardState): DecidedTarget {
  return state.status.noTarget ? { id: null, title: null } : decidedTarget(state);
}

/**
 * The target after the server refused a write with TARGET_CHANGED. `/state` answers from the
 * server's cache, which is the stale picture that got the write refused, until the refresh the
 * refusal itself started lands a moment later. So this reads the state (which costs no YouTube
 * quota) until it is newer than `before`, rather than asking for a second refresh.
 *
 * A newer state that still names the refused broadcast comes from a refresh that was already
 * running, so it keeps reading. At the time limit it gives the last broadcast it read, or null when
 * it read none: the caller keeps the broadcast it had, and the server still checks the next press.
 */
export async function freshTarget({
  refused,
  before,
  read,
  alive = () => true,
  timeoutMs,
  everyMs = 500,
}: {
  /** The broadcast the refused write named. */
  refused: string | null;
  /** The state as it was when the write was sent; null when it could not be read. */
  before: Promise<DashboardState | null>;
  read: () => Promise<DashboardState>;
  /** False once the page has gone: it stops reading. */
  alive?: () => boolean;
  timeoutMs: number;
  everyMs?: number;
}): Promise<DecidedTarget | null> {
  let latest: DecidedTarget | null = null;
  let over = false;
  let limit: ReturnType<typeof setTimeout> | undefined;
  const timeUp = new Promise<null>((resolve) => {
    limit = setTimeout(() => {
      over = true;
      resolve(null);
    }, timeoutMs);
  });

  const poll = async (): Promise<DecidedTarget | null> => {
    const old = await before;
    while (!over && alive()) {
      const state = await read().catch(() => null);
      if (over) break;
      if (state) {
        latest = targetOf(state);
        if (state.lastRefreshedAt !== old?.lastRefreshedAt && latest.id !== refused) return latest;
      }
      await new Promise((resolve) => setTimeout(resolve, everyMs));
    }
    return null;
  };

  const found = await Promise.race([poll(), timeUp]);
  clearTimeout(limit);
  if (found) return found;
  const last = latest as DecidedTarget | null;
  return last?.id ? last : null;
}
