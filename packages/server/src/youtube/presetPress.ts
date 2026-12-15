/**
 * The YouTube side of a preset press (shared/presetPress.ts holds the rule): read the channel's
 * live and upcoming broadcasts once, and from those two lists both the target every other edit
 * uses (`chooseTarget`) and what this press does (`decidePress`).
 */
import type { youtube_v3 } from "googleapis";
import {
  decidePress,
  liveTakesPress,
  pressKeyOf,
  pressLeansOnCutList,
  liveForPress,
  type PressBroadcast,
  type PressLive,
  type PressDecision,
  type SharedKeyPolicy,
} from "@app/shared";
import { AppError } from "../core/errors.js";
import { chooseTarget, isBound, readBroadcasts, type TargetResolution } from "./broadcasts.js";
import { mapYouTubeError } from "./client.js";
import { MISSING_GRACE_MS } from "./retire.js";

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
 * How long after its insert a broadcast a press made may be missing even from a read by id and
 * still count as "not readable yet": YouTube can answer a read just after an insert without it,
 * and taking that as "deleted" made the next press create a second one (fifth review of #121).
 */
export const MADE_GRACE_MS = 2 * 60 * 1000;

/**
 * What became of a broadcast a press made, read by id (see {@link rememberedFate}):
 * - `upcoming` / `live`: still there, before or going on air;
 * - `unseen`: missing within {@link MADE_GRACE_MS} of its insert, or the read failed: a press for
 *   its key sends nothing and says to press again, rather than make a second one;
 * - `missing`: missing after that, but not yet for the sweep's {@link MISSING_GRACE_MS}: not
 *   reused, and nothing recorded;
 * - `ended`: complete or revoked, or missing past that: no press reuses it again, and nothing reads
 *   it by id again (`pressEndedAt`). Retiring it stays the sweep's call, so this needs no proof
 *   that the read answered (a reconnect to another channel answers nothing): the mark only ends
 *   press reuse, and it is cleared when the broadcast shows on a list again (seventh review of
 *   #121, item 5). Kept as `missing` instead, it was read by id on every refresh for 12 hours.
 */
export type MadeFate = "upcoming" | "live" | "unseen" | "missing" | "ended";

/**
 * What a broadcast a press made is, read by id when the status lists lack it. The one rule the
 * press (readPress) and the refresh (stateCache.checkMade) both read by, so the readout forgets
 * exactly what the press forgets.
 */
export function rememberedFate(b: youtube_v3.Schema$LiveBroadcast | null, ageMs: number): MadeFate {
  if (b) {
    const life = b.status?.lifeCycleStatus ?? "";
    if (PRE_LIVE_STATES.has(life)) return "upcoming";
    if (GOING_LIVE_STATES.has(life)) return "live";
    return "ended";
  }
  if (ageMs < MADE_GRACE_MS) return "unseen";
  if (ageMs < MISSING_GRACE_MS) return "missing";
  return "ended";
}

/** Reads by id the broadcasts a press made that the lists lack, in one call. Null when it failed. */
export async function readMade(
  yt: youtube_v3.Youtube,
  ids: readonly string[],
): Promise<{ found: youtube_v3.Schema$LiveBroadcast[] } | null> {
  try {
    const { items } = await readBroadcasts(yt, { id: [...ids] });
    return { found: items.filter((b) => ids.includes(b.id ?? "")) };
  } catch (err) {
    console.warn("[presetPress] could not read the broadcasts presses made:", mapYouTubeError(err).message);
    return null;
  }
}

/** Said when the broadcast the last press made cannot be read yet: nothing is sent, nothing made. */
/** A press refused because a list it needed was cut short by paging (shared `pressLeansOnCutList`). */
export const LISTS_CUT_SHORT =
  "YouTube lists more broadcasts than this app reads in one go, so it cannot tell what this press would land on. Nothing was sent. Pin the broadcast to update, or delete old broadcasts under Content in YouTube Studio.";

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
    /** Told about one a read by id found ended, so the app records it and no press reuses it. */
    forget?: (id: string) => Promise<void>;
  },
): Promise<PressRead> {
  const activeRead = await readBroadcasts(yt, { broadcastStatus: "active" });
  const active = [...activeRead.items];
  // A list cut short by paging: a decision that leans on its unread part is refused, by the rule
  // the readout says not known by (twelfth review of #121, item 1).
  const madeIds = opts.made.map((m) => m.id);
  const trusted = (decision: PressDecision, complete: { active: boolean; upcoming: boolean }) => {
    if (pressLeansOnCutList(decision, complete, madeIds)) throw new AppError("BUSY_TRY_AGAIN", LISTS_CUT_SHORT);
    return decision;
  };
  const choose = (upcoming: youtube_v3.Schema$LiveBroadcast[]) => {
    try {
      return chooseTarget(active, upcoming, opts.now, opts.pinnedId, opts.defaultKey, opts.tieWindow, opts.policy);
    } catch (err) {
      if (err instanceof AppError && err.code === "NO_TARGET_FOUND") return null;
      throw err;
    }
  };
  const liveOf = (b: youtube_v3.Schema$LiveBroadcast): PressLive => ({
    id: b.id!,
    title: b.snippet?.title ?? null,
    key: b.contentDetails?.boundStreamId ?? null,
  });
  let live: PressLive | null = null;
  // Every show on air: with two live on two keys, the press takes the one on its own key, not only
  // the target's pick (thirteenth review of #121).
  const lives: PressLive[] = active.map(liveOf);
  if (active.length > 0) {
    const target = choose([]);
    live = liveOf(active.find((b) => b.id === target?.id) ?? active[0]);
    // On this press's key (or the press has none of its own): it updates the show. Else it goes on
    // for its own key and leaves the show alone (sixth review of #121, item 3).
    if (liveTakesPress(liveForPress({ ...opts, live, lives }), opts)) {
      const decision = trusted(decidePress({ ...facts(opts, []), live, lives }), { active: activeRead.complete, upcoming: true });
      return { active, upcoming: null, target, decision };
    }
  }
  const upcomingRead = await readBroadcasts(yt, { broadcastStatus: "upcoming" });
  const upcoming = [...upcomingRead.items];
  // Only what was made for this press's key (any key for a Keep preset): a broadcast it would never
  // touch must not cost it a read, nor fail it (sixth review of #121, item 2).
  const listed = new Set([...active, ...upcoming].map((b) => b.id));
  const mine = opts.made.filter((m) => !listed.has(m.id) && (opts.anyKey || (m.key !== null && m.key === opts.pressKey)));
  // Made for the key this press would create on and not readable yet: a create now would make a
  // second one. One for another key (read for a Keep press) never holds a press back: it could
  // not be this press's answer by rule 3, and rule 4 reuses only what it can see (ninth review of
  // #121, item 1).
  let unseen = false;
  const createKey = pressKeyOf(opts);
  const read = mine.length > 0 ? await readMade(yt, mine.map((m) => m.id)) : null;
  for (const { id, key, createdMs } of mine) {
    const b = read?.found.find((f) => f.id === id) ?? null;
    // A failed read is not the press's failure: the broadcast is just not readable yet.
    const fate = read ? rememberedFate(b, opts.now - createdMs) : "unseen";
    if (fate === "ended") await opts.forget?.(id);
    else if (fate === "unseen") unseen ||= key !== null && key === createKey;
    else if (fate === "upcoming") upcoming.push(b!);
    else if (fate === "live") {
      // Going live before the active list shows it: it is the live one. On this press's key (or
      // the press has none of its own) the press updates it. On another key (moved there in
      // Studio) it is that key's show: the press goes on to its own key's pin and waiting
      // broadcasts, as for a live show the active list shows (eleventh review of #121, item 1).
      const going = { id, title: b!.snippet?.title ?? null, key: b!.contentDetails?.boundStreamId ?? null };
      if (liveTakesPress(going, opts)) {
        return {
          active,
          upcoming,
          target: { id, isLive: true, conflict: null, autoStartMint: false },
          decision: decidePress({ ...facts(opts, []), live: going }),
        };
      }
      live ??= going;
      lives.push(going);
      active.push(b!);
    }
  }
  const target = choose(upcoming);
  // A press with no key to create with lands on the target (shared presetPress.ts, rule 5).
  const named = target ? { id: target.id, title: upcoming.find((b) => b.id === target.id)?.snippet?.title ?? null } : null;
  const decision = decidePress({ ...facts(opts, upcoming.map(pressBroadcastOf)), live, lives, target: named });
  // Only a pin wins over the broadcast the last press made: anything else would land beside it.
  if (unseen && !(decision.action === "update" && decision.why === "pinned")) {
    throw new AppError("BUSY_TRY_AGAIN", MADE_NOT_READABLE);
  }
  trusted(decision, { active: activeRead.complete, upcoming: upcomingRead.complete });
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
