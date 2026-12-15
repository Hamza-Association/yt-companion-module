import type { DashboardState } from "../api.js";
import { decidedPress, decidedTarget, type DecidedPress, type DecidedTarget } from "./decidedTarget.js";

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
export async function freshTarget(opts: FreshOptions & { refused: string | null }): Promise<DecidedTarget | null> {
  return freshPick({ ...opts, pick: targetOf, key: (t) => t.id, usable: (t) => t.id !== null });
}

/**
 * What a preset press would do after the server refused one with TARGET_CHANGED: the same wait as
 * {@link freshTarget}, for the decision (shared/presetPress.ts) rather than the target. `refused` is
 * what the refused press expected, as {@link pressKey} says it.
 */
export async function freshPress(
  opts: FreshOptions & { refused: string; /** The preset pressed: its own readout is read. */ presetId?: string },
): Promise<DecidedPress | null> {
  const { presetId, ...rest } = opts;
  return freshPick({ ...rest, pick: (s) => decidedPress(s, presetId), key: pressKey, usable: (p) => p.action !== "none" });
}

/** A decision as one comparable string: the broadcast an update names, else the action. */
export function pressKey(press: DecidedPress): string {
  return press.action === "update" ? `update:${press.id}` : press.action;
}

interface FreshOptions {
  /** The state as it was when the write was sent; null when it could not be read. */
  before: Promise<DashboardState | null>;
  read: () => Promise<DashboardState>;
  /** False once the page has gone: it stops reading. */
  alive?: () => boolean;
  timeoutMs: number;
  everyMs?: number;
}

async function freshPick<T>({
  refused,
  before,
  read,
  pick,
  key,
  usable,
  alive = () => true,
  timeoutMs,
  everyMs = 500,
}: FreshOptions & {
  /** What the refused write expected, as `key` says it. */
  refused: string | null;
  pick: (state: DashboardState) => T;
  key: (picked: T) => string | null;
  /** Whether a pick read before the time limit is still worth giving back at it. */
  usable: (picked: T) => boolean;
}): Promise<T | null> {
  let latest: T | null = null;
  let over = false;
  let limit: ReturnType<typeof setTimeout> | undefined;
  const timeUp = new Promise<null>((resolve) => {
    limit = setTimeout(() => {
      over = true;
      resolve(null);
    }, timeoutMs);
  });

  const poll = async (): Promise<T | null> => {
    const old = await before;
    while (!over && alive()) {
      const state = await read().catch(() => null);
      if (over) break;
      if (state) {
        const picked = pick(state);
        latest = picked;
        if (state.lastRefreshedAt !== old?.lastRefreshedAt && key(picked) !== refused) return picked;
      }
      await new Promise((resolve) => setTimeout(resolve, everyMs));
    }
    return null;
  };

  const found = await Promise.race([poll(), timeUp]);
  clearTimeout(limit);
  if (found) return found;
  const last = latest as T | null;
  return last !== null && usable(last) ? last : null;
}
