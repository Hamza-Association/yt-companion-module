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
 * How long after its insert a broadcast a press made may be missing even from a read by id before
 * it counts as gone. YouTube can answer a read just after an insert without it; taking that as
 * "deleted" made the next press create a second one (fifth review of #121, item 1).
 */
export const MADE_GRACE_MS = 2 * 60 * 1000;

/** What became of a broadcast a press made, read by id (see {@link rememberedFate}). */
export type MadeFate = "upcoming" | "live" | "unseen" | "aired" | "gone";

/**
 * What a broadcast a press made is, read by id when the status lists lack it: still upcoming
 * (made, ready, in its preview), going live, not readable yet (missing, but made less than
 * {@link MADE_GRACE_MS} ago), aired (complete), or gone (revoked, or missing past the grace). Only
 * the last two are forgotten. The one rule the press (readPress) and the refresh
 * (stateCache.checkMade) both read it by, so the readout forgets exactly what the press forgets.
 */
export function rememberedFate(b: youtube_v3.Schema$LiveBroadcast | null, ageMs: number): MadeFate {
  if (!b) return ageMs > MADE_GRACE_MS ? "gone" : "unseen";
  const life = b.status?.lifeCycleStatus ?? "";
  if (PRE_LIVE_STATES.has(life)) return "upcoming";
  if (GOING_LIVE_STATES.has(life)) return "live";
  return life === "complete" ? "aired" : "gone";
}

/** Said when the broadcast the last press made cannot be read yet: nothing is sent, nothing made. */
export const MADE_NOT_READABLE =
  "The broadcast the last preset press created is not showing on YouTube yet. Press again in a moment. Nothing was sent.";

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
    /**
     * Broadcasts earlier presses created that have not aired or gone (the persisted records),
     * newest first, with the key each was made for and when.
     */
    made: readonly { id: string; key: string | null; createdMs: number }[];
    /** Told about one a by-id read found aired or gone, so the app records it and stops reusing it. */
    forget?: (id: string, fate: "aired" | "gone") => Promise<void>;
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
  // Made for this press's key and not readable yet: a create now would make a second one.
  let unseen = false;
  for (const { id, key, createdMs } of opts.made) {
    if (upcoming.some((b) => b.id === id)) continue;
    let b: youtube_v3.Schema$LiveBroadcast | null;
    try {
      b = await getBroadcast(yt, id);
    } catch (err) {
      // Missing: gone, or not readable yet (rememberedFate). Any other failure is the press's own.
      if (!(err instanceof AppError && err.code === "NO_TARGET_FOUND")) throw err;
      b = null;
    }
    const fate = rememberedFate(b, opts.now - createdMs);
    if (fate === "aired" || fate === "gone") await opts.forget?.(id, fate);
    else if (fate === "unseen") unseen ||= key !== null && key === opts.pressKey;
    else if (fate === "upcoming") upcoming.push(b!);
    else {
      // Going live before the active list shows it: it is the live one, and the press updates it.
      return {
        active,
        upcoming,
        target: { id, isLive: true, conflict: null, autoStartMint: false },
        decision: decidePress({ ...facts(opts, []), live: { id, title: b!.snippet?.title ?? null } }),
      };
    }
  }
  const target = choose(upcoming);
  // A press with no key to create with lands on the target (shared presetPress.ts, rule 5).
  const named = target ? { id: target.id, title: upcoming.find((b) => b.id === target.id)?.snippet?.title ?? null } : null;
  const decision = decidePress({ ...facts(opts, upcoming.map(pressBroadcastOf)), target: named });
  // Only a pin wins over the broadcast the last press made: anything else would land beside it.
  if (unseen && !(decision.action === "update" && decision.why === "pinned")) {
    throw new AppError("BUSY_TRY_AGAIN", MADE_NOT_READABLE);
  }
  return {
    active,
    upcoming,
    target,
    decision,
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
    made: opts.made.map(({ id, key }) => ({ id, key })),
    reuseWindowMs: opts.reuseWindowMs,
    nowMs: opts.now,
    tieWindow: opts.tieWindow,
    policy: opts.policy,
  };
}
