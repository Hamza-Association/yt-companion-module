/**
 * The YouTube side of a preset press (shared/presetPress.ts holds the rule): read the channel's
 * live and upcoming broadcasts once, and from those two lists both the target every other edit
 * uses (`chooseTarget`) and what this press does (`decidePress`).
 */
import type { youtube_v3 } from "googleapis";
import {
  decidePress,
  type PressBroadcast,
  type PressDecision,
  type SharedKeyPolicy,
} from "@app/shared";
import { AppError } from "../core/errors.js";
import { chooseTarget, getBroadcast, isBound, readBroadcasts, type TargetResolution } from "./broadcasts.js";

/**
 * A remembered broadcast a press made, read by id, still counts while it has not aired (third
 * review of #121, item 3): made, ready, or in its preview (`testStarting`, `testing`) it is
 * upcoming; starting to go live (`liveStarting`) or live it is the live one. Only complete, revoked
 * or gone is it forgotten. Otherwise a second press while the first broadcast was starting
 * created another.
 */
const PRE_LIVE_STATES = new Set(["created", "ready", "testStarting", "testing"]);
const GOING_LIVE_STATES = new Set(["liveStarting", "live"]);

/**
 * What a remembered broadcast a press made is, read by id when the status lists lack it: still
 * upcoming, going live, or to be forgotten (complete, revoked, or gone: `null`). The one rule the
 * press (readPress) and the refresh (stateCache.checkRemembered) both read it by, so the readout
 * forgets exactly what the press forgets (fourth review of #121, item 1).
 */
export function rememberedFate(b: youtube_v3.Schema$LiveBroadcast | null): "upcoming" | "live" | "forget" {
  const life = b?.status?.lifeCycleStatus ?? "";
  if (PRE_LIVE_STATES.has(life)) return "upcoming";
  if (GOING_LIVE_STATES.has(life)) return "live";
  return "forget";
}

/** What the rule reads off one broadcast resource. */
export function pressBroadcastOf(b: youtube_v3.Schema$LiveBroadcast): PressBroadcast {
  return {
    id: b.id ?? "",
    title: b.snippet?.title ?? null,
    startMs: Date.parse(b.snippet?.scheduledStartTime ?? ""),
    createdMs: Date.parse(b.snippet?.publishedAt ?? ""),
    key: b.contentDetails?.boundStreamId ?? null,
    bound: isBound(b),
    autoStart: b.contentDetails?.enableAutoStart !== false,
  };
}

export interface PressRead {
  /** The active list, as read. */
  active: youtube_v3.Schema$LiveBroadcast[];
  /** The upcoming list as read, with any remembered creation it lacked; null while live (not read). */
  upcoming: youtube_v3.Schema$LiveBroadcast[] | null;
  /** The target every other edit lands on, from the same lists; null when there is none. */
  target: TargetResolution | null;
  decision: PressDecision;
}

/**
 * Reads the channel and decides one press. Two list calls, as `resolveTarget` makes, plus one read
 * by id for each broadcast a press created that the upcoming list does not show yet (`made`):
 * YouTube's list can lag an insert, and a second press must update the broadcast the first one made,
 * not make another (rule 6).
 */
export async function readPress(
  yt: youtube_v3.Youtube,
  opts: {
    now: number;
    pinnedId: string | null;
    defaultKey: string | null;
    tieWindow: number;
    policy: SharedKeyPolicy;
    reuseWindowMs: number;
    /** The key this press would create on (shared PressFacts.pressKey). */
    pressKey: string | null;
    /** A "Keep the broadcast's key" preset: reuses a broadcast waiting on any key (PressFacts.anyKey). */
    anyKey: boolean;
    /** Broadcasts earlier presses created and the app remembers, newest first, with their keys. */
    made: readonly { id: string; key: string | null }[];
    /**
     * Told about a remembered broadcast a by-id read found aired or gone, so the app stops
     * remembering it: the readout keeps remembered broadcasts by the same memory (stateCache).
     */
    forget?: (id: string) => void;
  },
): Promise<PressRead> {
  const active = (await readBroadcasts(yt, { broadcastStatus: "active" })).items;
  const choose = (upcoming: youtube_v3.Schema$LiveBroadcast[]) => {
    try {
      return chooseTarget(active, upcoming, opts.now, opts.pinnedId, opts.defaultKey, opts.tieWindow, opts.policy);
    } catch (err) {
      if (err instanceof AppError && err.code === "NO_TARGET_FOUND") return null;
      throw err;
    }
  };
  if (active.length > 0) {
    const target = choose([]);
    const live = active.find((b) => b.id === target?.id) ?? active[0];
    return {
      active,
      upcoming: null,
      target,
      decision: decidePress({ ...facts(opts, []), live: { id: live.id!, title: live.snippet?.title ?? null } }),
    };
  }
  const upcoming = [...(await readBroadcasts(yt, { broadcastStatus: "upcoming" })).items];
  for (const { id } of opts.made) {
    if (upcoming.some((b) => b.id === id)) continue;
    let b: youtube_v3.Schema$LiveBroadcast;
    try {
      b = await getBroadcast(yt, id);
    } catch (err) {
      // Gone (deleted in Studio): nothing to update. Any other failure is the press's own.
      if (!(err instanceof AppError && err.code === "NO_TARGET_FOUND")) throw err;
      opts.forget?.(id);
      continue;
    }
    const fate = rememberedFate(b);
    if (fate === "upcoming") upcoming.push(b);
    else if (fate === "live") {
      // Going live before the active list shows it: it is the live one, and the press updates it.
      return {
        active,
        upcoming,
        target: { id, isLive: true, conflict: null, autoStartMint: false },
        decision: decidePress({ ...facts(opts, []), live: { id, title: b.snippet?.title ?? null } }),
      };
    } else opts.forget?.(id);
  }
  const target = choose(upcoming);
  // A press with no key to create with lands on the target (shared presetPress.ts, rule 5).
  const named = target ? { id: target.id, title: upcoming.find((b) => b.id === target.id)?.snippet?.title ?? null } : null;
  return {
    active,
    upcoming,
    target,
    decision: decidePress({ ...facts(opts, upcoming.map(pressBroadcastOf)), target: named }),
  };
}

function facts(
  opts: Parameters<typeof readPress>[1],
  upcoming: PressBroadcast[],
): Parameters<typeof decidePress>[0] {
  return {
    live: null,
    upcoming,
    pinnedId: opts.pinnedId,
    defaultKey: opts.defaultKey,
    pressKey: opts.pressKey,
    anyKey: opts.anyKey,
    made: opts.made,
    reuseWindowMs: opts.reuseWindowMs,
    nowMs: opts.now,
    tieWindow: opts.tieWindow,
    policy: opts.policy,
  };
}
