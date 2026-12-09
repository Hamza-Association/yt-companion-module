import type { youtube_v3 } from "googleapis";
import { AppError } from "../core/errors.js";
import { mapYouTubeError } from "./client.js";
import { BROADCAST_PARTS } from "./broadcastWrite.js";
import { writeBroadcastWithCategory, type CategoryWriteHooks } from "./category.js";
import type { BroadcastResource, ResolvedPlan } from "../core/resolve.js";

// Dedupe noisy warnings across the 60s refresh loop — only log when the situation changes.
let lastWarnKey: string | null = null;
function warnOnce(key: string, message: string): void {
  if (key === lastWarnKey) return;
  lastWarnKey = key;
  console.warn(message);
}

export interface TargetInfo {
  id: string;
  isLive: boolean;
}

/**
 * How close to air a freshly-created upcoming broadcast has to be before we read it as one
 * YouTube minted for an auto-start encoder session rather than one a human made in Studio.
 * PRD-12 documents the mint as landing about a minute before air; five minutes covers clock
 * skew and a slow refresh without swallowing a broadcast scheduled for later tonight.
 */
const AUTO_START_MINT_MS = 5 * 60 * 1000;

/**
 * An upcoming broadcast whose scheduled start is older than this is a leftover, not the next
 * show. YouTube never garbage-collects an event you created and abandoned, so a channel
 * accumulates them — and a stale one used to win target selection outright, because the old
 * tiebreak was "earliest scheduled start". Twelve hours is deliberately generous: a broadcast
 * YouTube mints for an auto-start encoder session is scheduled at roughly *now*, and a
 * legitimately-scheduled show is in the future, so neither is ever caught by this.
 */
const STALE_UPCOMING_MS = 12 * 60 * 60 * 1000;

/**
 * How far ahead a broadcast can start and still be in the running for "the one going to air".
 *
 * Without a horizon, nothing in the ranking looked at how far away a start was. A tester made a
 * broadcast three days ahead on another key, and "Choose automatically" moved to it from the show
 * about to air: the show had slipped a few minutes past its slot (the past-due rank) or was still
 * `created` (the readiness rank), and either was enough. A day is the widest gap between "set up
 * this afternoon for tonight" and the show; anything further is another show's. Inside and past
 * the horizon alike, time orders broadcasts first (closeness.ts); readiness says a key is
 * attached, not that this is the next show.
 */
export const TARGET_HORIZON_MS = 24 * 60 * 60 * 1000;

/**
 * Something about the channel's broadcast list means the target we picked may not be the one
 * that actually goes to air. We cannot detect "YouTube Studio is open" — there is no API for
 * it — but these are the states it leaves behind, and each one is a concrete thing the
 * operator can act on.
 *
 * Re-exported from the shared contract rather than declared here: this used to be a local
 * interface listing the codes a second time, so adding one compiled clean on this side while
 * the dashboard had no copy for it.
 */
export type { TargetConflict } from "../storage/schema.js";
import type { TargetConflict } from "../storage/schema.js";
import { closenessStep, isolate } from "@app/shared";

export interface TargetResolution extends TargetInfo {
  /** Non-null when the pick is ambiguous — surfaced to the operator, never thrown. */
  conflict: TargetConflict | null;
  /**
   * The pick is an upcoming broadcast that was created moments ago and is scheduled to start
   * about now — the shape of an auto-start mint. Callers use it to tell "YouTube is about to
   * start the show" apart from "someone is creating broadcasts behind my back".
   */
  autoStartMint: boolean;
}

/** True when `b` looks like the broadcast YouTube mints as an auto-start session begins. */
export function isAutoStartMint(
  b: youtube_v3.Schema$LiveBroadcast,
  now: number,
): boolean {
  const scheduled = Date.parse(b.snippet?.scheduledStartTime ?? "");
  if (Number.isNaN(scheduled) || Math.abs(scheduled - now) > AUTO_START_MINT_MS)
    return false;
  const created = Date.parse(b.snippet?.publishedAt ?? "");
  // No creation time: the "starting about now" half is the signal we have, and it is the half
  // that matters — a leftover from last week never matches it.
  return Number.isNaN(created) || now - created <= AUTO_START_MINT_MS;
}

/**
 * Chooses among upcoming broadcasts and reports why the choice might be wrong.
 *
 * Exported for tests: the ordering rules here are the whole reason a pre-live title used to
 * land on the wrong broadcast, so they are pinned directly rather than through resolveTarget.
 */
export function pickUpcoming(
  upcoming: youtube_v3.Schema$LiveBroadcast[],
  now: number,
): {
  chosen: youtube_v3.Schema$LiveBroadcast;
  conflict: TargetConflict | null;
} | null {
  if (upcoming.length === 0) return null;

  // Drop the leftovers first. If *every* candidate is stale they are all we have, so fall back
  // to the full list rather than reporting no target at all.
  const fresh = upcoming.filter((b) => {
    const scheduled = Date.parse(b.snippet?.scheduledStartTime ?? "");
    return Number.isNaN(scheduled) || scheduled > now - STALE_UPCOMING_MS;
  });
  const candidates = fresh.length > 0 ? fresh : upcoming;

  // Closest to air first: the broadcast YouTube just minted for this session, then anything due
  // within the horizon over anything days away, then the start closest to now in either direction
  // (closeness.ts, in 15-minute steps), then — only between broadcasts about equally close —
  // encoder-bound over a stub and still-to-start over past-due, then the exact distance, then
  // newest.
  //
  // The mint rank leads because it is the one signal that identifies the broadcast going to air
  // outright. Closeness leads the rest because shows often start 10-30 minutes late: tonight's show
  // 20 minutes past its slot is the one about to air, and tomorrow's must not take the target from
  // it, or a Companion press edits tomorrow's broadcast just as tonight's goes live. Readiness and
  // past-due used to rank ahead of time and each let a far broadcast win. The create-time tiebreak
  // matters because the mint lands moments before going live, so when start times tie, newest is
  // the real one.
  const sorted = [...candidates].sort(
    (a, b) =>
      mintRank(b, now) - mintRank(a, now) ||
      horizonRank(a, now) - horizonRank(b, now) ||
      closenessStep(scheduledAt(a), now) - closenessStep(scheduledAt(b), now) ||
      readinessRank(b) - readinessRank(a) ||
      pastDueRank(a, now) - pastDueRank(b, now) ||
      distanceMs(a, now) - distanceMs(b, now) ||
      createTimeMs(b) - createTimeMs(a),
  );

  const chosen = sorted[0];
  // An auto-start mint is not ambiguity: YouTube created it for the session that is starting, so
  // it *is* the broadcast going to air. Telling the operator to "delete the ones you are not
  // using" seconds before air — when the other id is their own scheduled event — invites them to
  // delete the real show. Same suppression as driftConflict in stateCache.
  const conflict = isAutoStartMint(chosen, now)
    ? null
    : conflictAmong(candidates, chosen);
  return { chosen, conflict };
}

/**
 * Two upcoming broadcasts bound to the same stream key is the decisive case: the encoder can
 * only feed one of them, so exactly one goes to air and the other silently keeps whatever we
 * wrote to it. Plain "more than one upcoming" is weaker but still worth saying out loud.
 */
function conflictAmong(
  candidates: youtube_v3.Schema$LiveBroadcast[],
  chosen: youtube_v3.Schema$LiveBroadcast,
): TargetConflict | null {
  if (candidates.length < 2) return null;

  const boundId = chosen.contentDetails?.boundStreamId;
  if (boundId) {
    const sharing = candidates.filter(
      (b) => b.contentDetails?.boundStreamId === boundId,
    );
    if (sharing.length > 1) {
      return {
        code: "SHARED_STREAM_KEY",
        message: `${sharing.length} upcoming broadcasts share one stream key. Only one will air, and edits may go to the other. Delete the extra ones.`,
        ids: sharing.map((b) => b.id!).filter(Boolean),
      };
    }
  }

  return {
    code: "MULTIPLE_UPCOMING",
    message: `${candidates.length} upcoming broadcasts. Edits go to “${isolate(chosen.snippet?.title ?? chosen.id)}”, which may not be the one you start. Delete the extra ones.`,
    ids: candidates.map((b) => b.id!).filter(Boolean),
  };
}

/**
 * Resolves the metadata target (PRD §2, §6):
 *   State B (Live):  the currently active broadcast.
 *   State A (Idle):  a scheduled (upcoming) broadcast.
 * Throws NO_TARGET_FOUND if neither exists.
 *
 * `broadcastStatus: active` covers a broadcast that is currently streaming; a channel that has
 * scheduled a stream but not gone live yet only shows up under `upcoming`.
 *
 * There used to be a third list, `broadcastType: persistent`, for the "Stream now" default
 * broadcast. YouTube stopped creating those on 2020-09-01 and the list "returns empty results
 * because the Stream Now workflow is deprecated" (liveBroadcasts.list docs), so it cost a unit on
 * every refresh that found nothing active or upcoming, and could never match. Removed in PRD-18.
 */
export async function resolveTarget(
  yt: youtube_v3.Youtube,
  now: number = Date.now(),
  pinnedId: string | null = null,
  /**
   * Hears each status list as it is read (PRD-18): `active` always, `upcoming` only when nothing
   * is live. That is how the background refresh computes "will anything air?" from the calls it
   * already makes, without spending another unit on it.
   */
  onList?: (
    status: "active" | "upcoming",
    items: youtube_v3.Schema$LiveBroadcast[],
    /** False when the page walk stopped at MAX_PAGES with more to read: the list is not the channel. */
    complete: boolean,
  ) => void,
): Promise<TargetResolution> {
  // Note: broadcastStatus and mine are mutually exclusive (API returns 400). Status
  // queries are already scoped to the authenticated channel, so mine is not needed.
  const activeRead = await readBroadcasts(yt, { broadcastStatus: "active" });
  const active = activeRead.items;
  onList?.("active", active, activeRead.complete);
  if (active.length > 0) {
    if (active.length > 1) {
      // Multiple active broadcasts (missed transition / simulcast). Pick the most
      // recently started and warn (PRD §6).
      active.sort((a, b) => startTimeMs(b) - startTimeMs(a));
      console.warn(
        `[broadcasts] ${active.length} active broadcasts found; selecting most recent actualStartTime (${active[0].id}).`,
      );
    }
    // Live is unambiguous by comparison — the encoder feeds exactly one broadcast, so there is
    // nothing for the operator to disambiguate even when a stale upcoming still exists.
    return {
      id: active[0].id!,
      isLive: true,
      conflict: null,
      autoStartMint: false,
    };
  }

  // Scheduled but not yet live. Prefer the broadcast closest to going live — anything due within
  // TARGET_HORIZON_MS over anything days away, then one that is "ready"/"testing" (bound to an
  // encoder) over a freshly "created" stub — ignoring leftovers scheduled long in the past.
  const upcomingRead = await readBroadcasts(yt, { broadcastStatus: "upcoming" });
  const upcoming = upcomingRead.items;
  onList?.("upcoming", upcoming, upcomingRead.complete);

  // An explicit pin ends the discussion: the operator looked at the same list and told us which
  // one is theirs. Ranking heuristics only exist because that answer is usually unavailable.
  if (pinnedId) {
    const pinned = upcoming.find((b) => b.id === pinnedId);
    if (pinned) {
      // A pin answers "which of these is mine", so plain MULTIPLE_UPCOMING is noise against a
      // deliberate choice. SHARED_STREAM_KEY is not: it says the encoder can only feed one of
      // the broadcasts sharing that key, and the operator can pin the other one by mistake —
      // every edit then lands on a broadcast that never airs, silently. That is exactly the
      // failure the pin was meant to end, so it still has to be said out loud.
      const shared = conflictAmong(upcoming, pinned);
      return {
        id: pinnedId,
        isLive: false,
        conflict: shared?.code === "SHARED_STREAM_KEY" ? shared : null,
        autoStartMint: isAutoStartMint(pinned, now),
      };
    }
    // The pin names a broadcast that is no longer upcoming — deleted, or already completed. Fall
    // back to the guess so actions still land somewhere sensible, but say so loudly: silently
    // reverting to inference is exactly the invisible failure the pin was added to remove. The
    // pin is left standing on purpose; only the operator clears it, so the banner cannot vanish
    // on the next refresh before they have seen it.
    const fallback = pickUpcoming(upcoming, now);
    const gone: TargetConflict = {
      code: "PINNED_TARGET_GONE",
      message: fallback
        ? `The broadcast you chose is gone. Edits now go to “${isolate(fallback.chosen.snippet?.title ?? fallback.chosen.id)}”, picked automatically. Choose another on the Broadcasts page if that's wrong.`
        : "The broadcast you chose is gone, and no other broadcast is upcoming.",
      ids: [pinnedId, ...(fallback?.chosen.id ? [fallback.chosen.id] : [])],
    };
    if (fallback) {
      warnOnce(
        `PINNED_TARGET_GONE:${pinnedId}`,
        `[broadcasts] ${gone.message} (selected ${fallback.chosen.id})`,
      );
      return {
        id: fallback.chosen.id!,
        isLive: false,
        conflict: gone,
        autoStartMint: isAutoStartMint(fallback.chosen, now),
      };
    }
    // Nothing upcoming at all: there is nothing to edit, pinned or not.
    throw new AppError("NO_TARGET_FOUND");
  }

  const picked = pickUpcoming(upcoming, now);
  if (picked) {
    if (picked.conflict) {
      warnOnce(
        `${picked.conflict.code}:${picked.chosen.id}`,
        `[broadcasts] ${picked.conflict.message} (selected ${picked.chosen.id}, life=${picked.chosen.status?.lifeCycleStatus})`,
      );
    }
    return {
      id: picked.chosen.id!,
      isLive: false,
      conflict: picked.conflict,
      autoStartMint: isAutoStartMint(picked.chosen, now),
    };
  }

  throw new AppError("NO_TARGET_FOUND");
}

/**
 * YouTube's default page size for liveBroadcasts.list is 5, and the list is not ordered with
 * the broadcast we want first. Asking for one page of 5 was the reason a title still landed on
 * the wrong container with Studio open: a channel accumulates upcoming broadcasts quickly, and
 * the one actually going to air routinely sat off page 1 — so every ranking rule in pickUpcoming
 * was choosing among the wrong five. 50 is the API maximum.
 */
const PAGE_SIZE = 50;

/**
 * Ceiling on the page walk. A channel with hundreds of abandoned broadcasts must not spend
 * unbounded quota on every 60s refresh; 200 candidates is far past the point where the operator
 * has a stray problem worth reporting rather than a target we can pick out of the pile.
 */
const MAX_PAGES = 4;

/**
 * Exported so the target picker walks the same pages resolution does. Reading one page there
 * while resolveTarget read four meant the broadcast actually being edited could be missing from
 * the list the operator picks from — on exactly the stray-heavy channel the pin exists for.
 */
export async function listBroadcasts(
  yt: youtube_v3.Youtube,
  params: youtube_v3.Params$Resource$Livebroadcasts$List,
  // Called once per API call. Lets a caller report what one read cost from its own calls rather
  // than from a delta of the process-wide quota counter, which the background poll also moves.
  onPage?: () => void,
): Promise<youtube_v3.Schema$LiveBroadcast[]> {
  return (await readBroadcasts(yt, params, onPage)).items;
}

/**
 * The page walk behind {@link listBroadcasts}, saying whether it read to the end. A walk cut off
 * at MAX_PAGES is a sample of the channel, not the channel: "not in this list" then proves nothing
 * about whether a broadcast still exists.
 */
export async function readBroadcasts(
  yt: youtube_v3.Youtube,
  params: youtube_v3.Params$Resource$Livebroadcasts$List,
  onPage?: () => void,
): Promise<{ items: youtube_v3.Schema$LiveBroadcast[]; complete: boolean }> {
  const items: youtube_v3.Schema$LiveBroadcast[] = [];
  let pageToken: string | undefined;
  try {
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await yt.liveBroadcasts.list({
        part: BROADCAST_PARTS,
        maxResults: PAGE_SIZE,
        ...params,
        ...(pageToken ? { pageToken } : {}),
      });
      onPage?.();
      items.push(...(res.data.items ?? []));
      pageToken = res.data.nextPageToken ?? undefined;
      if (!pageToken) break;
    }
  } catch (err) {
    throw mapYouTubeError(err);
  }
  return { items, complete: !pageToken };
}

/** Raw GET of a single broadcast by id. */
export async function getBroadcast(
  yt: youtube_v3.Youtube,
  id: string,
): Promise<youtube_v3.Schema$LiveBroadcast> {
  try {
    const res = await yt.liveBroadcasts.list({
      part: BROADCAST_PARTS,
      id: [id],
    });
    const item = res.data.items?.[0];
    if (!item)
      throw new AppError("NO_TARGET_FOUND", `Broadcast ${id} not found`);
    return item;
  } catch (err) {
    throw mapYouTubeError(err);
  }
}

/**
 * Applies a resolved plan (PRD §3.3, §6):
 *   1. writeBroadcast — the one guarded liveBroadcasts.update path (issue 056), carrying
 *      snippet.categoryId when a category was resolved (PRD-18); `videos.update` only when
 *      YouTube's answer shows the category did not land on the broadcast.
 *   2. liveBroadcasts.bind — bind the stream, if a streamBoundId was resolved and the broadcast is
 *      not on it already. YouTube refuses a bind by the broadcast's status
 *      (`liveBroadcastBindingNotAllowed`), so re-binding a live one to its own key would fail a
 *      change that had nothing left to do.
 *
 * `hooks` hear each write as it lands (see {@link CategoryWriteHooks}), so a caller keeping an
 * undo point learns what changed even when a later step — the bind — then fails.
 */
export async function applyPlan(
  yt: youtube_v3.Youtube,
  plan: ResolvedPlan,
  hooks: CategoryWriteHooks = {},
): Promise<void> {
  const broadcastId = plan.broadcast.id;
  if (!broadcastId)
    throw new AppError("NO_TARGET_FOUND", "Resolved broadcast has no id");

  await writeBroadcastWithCategory(yt, plan.original, plan.broadcast, plan.categoryId, hooks);

  if (plan.streamBoundId !== null && plan.streamBoundId !== plan.original.contentDetails?.boundStreamId) {
    await bindStream(yt, broadcastId, plan.streamBoundId);
  }
}

async function bindStream(
  yt: youtube_v3.Youtube,
  broadcastId: string,
  streamId: string,
): Promise<void> {
  try {
    await yt.liveBroadcasts.bind({
      id: broadcastId,
      part: BROADCAST_PARTS,
      streamId,
    });
  } catch (err) {
    throw mapYouTubeError(err);
  }
}

function startTimeMs(b: youtube_v3.Schema$LiveBroadcast): number {
  return Date.parse(b.snippet?.actualStartTime ?? "") || 0;
}
function scheduledStartMs(b: youtube_v3.Schema$LiveBroadcast): number {
  return (
    Date.parse(b.snippet?.scheduledStartTime ?? "") || Number.MAX_SAFE_INTEGER
  );
}
/** 1 = the broadcast YouTube minted for the session starting now, 0 = anything else. */
function mintRank(b: youtube_v3.Schema$LiveBroadcast, now: number): number {
  return isAutoStartMint(b, now) ? 1 : 0;
}
/**
 * 0 = due within TARGET_HORIZON_MS (or no scheduled time: how far cannot be told), 1 = further off.
 */
function horizonRank(b: youtube_v3.Schema$LiveBroadcast, now: number): number {
  const scheduled = Date.parse(b.snippet?.scheduledStartTime ?? "");
  return !Number.isNaN(scheduled) && scheduled - now > TARGET_HORIZON_MS ? 1 : 0;
}
/**
 * 0 = still to start (or no scheduled time), 1 = its scheduled start has already passed. The
 * grace window is the auto-start mint window: a broadcast YouTube minted for a session starting
 * "now" drifts a few seconds into the past immediately, and must not be demoted below a stray
 * scheduled for tonight.
 */
function pastDueRank(b: youtube_v3.Schema$LiveBroadcast, now: number): number {
  return scheduledStartMs(b) < now - AUTO_START_MINT_MS ? 1 : 0;
}
/** The scheduled start in ms, or NaN when there is none (closenessStep reads that as furthest). */
function scheduledAt(b: youtube_v3.Schema$LiveBroadcast): number {
  return Date.parse(b.snippet?.scheduledStartTime ?? "");
}
/** How far the scheduled start is from now, either way; no start time sorts last. */
function distanceMs(b: youtube_v3.Schema$LiveBroadcast, now: number): number {
  const at = scheduledAt(b);
  return Number.isNaN(at) ? Number.MAX_SAFE_INTEGER : Math.abs(at - now);
}
/** Higher = closer to going live. Prefers an encoder-bound broadcast over a stub. */
function readinessRank(b: youtube_v3.Schema$LiveBroadcast): number {
  switch (b.status?.lifeCycleStatus) {
    case "testing":
      return 3;
    case "ready":
      return 2;
    case "created":
      return 1;
    default:
      return 0;
  }
}
function createTimeMs(b: youtube_v3.Schema$LiveBroadcast): number {
  return Date.parse(b.snippet?.publishedAt ?? "") || 0;
}

/** Reads the fields the status cache cares about from a broadcast resource. */
export function toStatus(
  b: BroadcastResource | youtube_v3.Schema$LiveBroadcast,
) {
  const lifeCycle = (
    b.status as { lifeCycleStatus?: string } | null | undefined
  )?.lifeCycleStatus;
  return {
    /** What a watch or Studio link is built from (issue 065) — never shown as an id. */
    broadcastId: (b.id as string | undefined) ?? null,
    title: (b.snippet?.title as string | undefined) ?? null,
    privacyStatus: (b.status?.privacyStatus as string | undefined) ?? null,
    isLive: lifeCycle === "live" || lifeCycle === "liveStarting",
  };
}
