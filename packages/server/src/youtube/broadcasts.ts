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
 * An upcoming broadcast whose scheduled start is older than this is a leftover, not the next
 * show. YouTube never garbage-collects an event you created and abandoned, so a channel
 * accumulates them — and a stale one used to win target selection outright, because the old
 * tiebreak was "earliest scheduled start". Twelve hours is deliberately generous: a broadcast
 * YouTube mints for an auto-start encoder session is scheduled at roughly *now*, and a
 * legitimately-scheduled show is in the future, so neither is ever caught by this.
 */
const STALE_UPCOMING_MS = 12 * 60 * 60 * 1000;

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
import {
  DEFAULT_SHARED_KEY_POLICY,
  LEFTOVER_MS,
  DEFAULT_TIE_WINDOW_MS,
  isAutoStartMint as isMintAt,
  isolate,
  orderForAir,
  type SharedKeyPolicy,
} from "@app/shared";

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

/**
 * True when `b` looks like the broadcast YouTube mints as an auto-start session begins. The test
 * itself is shared (airOrder.ts), so the prepared readout calls the same broadcast the mint.
 */
export function isAutoStartMint(
  b: youtube_v3.Schema$LiveBroadcast,
  now: number,
): boolean {
  return isMintAt(
    Date.parse(b.snippet?.scheduledStartTime ?? ""),
    Date.parse(b.snippet?.publishedAt ?? ""),
    now,
  );
}

/**
 * The ids of the broadcasts in `upcoming` that YouTube reports with auto-start off (set aside):
 * what the target was ranked with, kept in the cache (`autoStartOff`) so the Prepared readout and
 * the off-air public-press check rank with the same facts.
 */
export function autoStartOffIn(upcoming: readonly youtube_v3.Schema$LiveBroadcast[]): string[] {
  return upcoming.filter((b) => b.contentDetails?.enableAutoStart === false && b.id).map((b) => b.id!);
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
  /** The default stream key in Settings: between two bound broadcasts about as close, its one airs. */
  defaultKey: string | null = null,
  /** The tie window in Settings, in ms (`tieWindowMs`): how close counts as "about as close". */
  tieWindow: number = DEFAULT_TIE_WINDOW_MS,
  /**
   * The shared-key policy in Settings (`sharedKeyPolicyOf`): under `soonest`, the broadcasts on one
   * key rank by start, as a prepare-and-go press picks among them (goLive.ts).
   */
  policy: SharedKeyPolicy = DEFAULT_SHARED_KEY_POLICY,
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

  // The rule the prepared readout and the prepare-and-go wake use too (airOrder.ts): the mint
  // first, then closeness to now early or late alike, where bound beats a stub (then the default
  // key) among broadcasts within the tie window (Settings) of the closest; unbound stubs more than 90 minutes
  // overdue and undated broadcasts last. Under the shared-key policy `soonest` (Settings), the
  // broadcasts on one key then go in start order, as OBS starting on it airs them. The mint leads because it identifies the broadcast going
  // to air outright; the create-time tiebreak matters because the mint lands moments before going
  // live, so newest is the real one.
  const sorted = orderForAir(
    candidates,
    (b) => ({
      startMs: Date.parse(b.snippet?.scheduledStartTime ?? ""),
      createdMs: Date.parse(b.snippet?.publishedAt ?? ""),
      key: b.contentDetails?.boundStreamId ?? null,
      bound: isBound(b),
      mint: isAutoStartMint(b, now),
      // Set aside (auto-start off), it does not start when OBS does, so it is not the soonest.
      autoStart: b.contentDetails?.enableAutoStart !== false,
    }),
    now,
    defaultKey,
    tieWindow,
    policy,
  );

  const chosen = sorted[0];
  // An auto-start mint is not ambiguity: YouTube created it for the session that is starting, so
  // it *is* the broadcast going to air. Telling the operator to "delete the ones you are not
  // using" seconds before air — when the other id is their own scheduled event — invites them to
  // delete the real show. Same suppression as driftConflict in stateCache.
  const conflict = isAutoStartMint(chosen, now)
    ? null
    : conflictAmong(candidates, chosen, now, policy, defaultKey);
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
  now: number,
  policy: SharedKeyPolicy,
  defaultKey: string | null,
): TargetConflict | null {
  if (candidates.length < 2) return null;

  const boundId = chosen.contentDetails?.boundStreamId;
  if (boundId) {
    const sharing = candidates.filter(
      (b) => b.contentDetails?.boundStreamId === boundId,
    );
    if (sharing.length > 1) {
      // With no default key the app cannot tell, and the one key a channel mostly has is OBS's.
      const encoderKey = defaultKey === null || defaultKey === boundId;
      return {
        code: "SHARED_STREAM_KEY",
        heading: `${countWord(sharing.length)} broadcasts share ${encoderKey ? "your stream key" : "a stream key other than the encoder's"}`,
        message:
          (policy === "soonest" ? sharedKeyWords(sharing, chosen, now, encoderKey) : null) ??
          `${sharing.length} upcoming broadcasts share one stream key. Only one will air, and edits may go to the other. Delete the extra ones.`,
        ids: sharing.map((b) => b.id!).filter(Boolean),
        titles: titlesOf(sharing),
      };
    }
  }

  return {
    code: "MULTIPLE_UPCOMING",
    message: `${candidates.length} upcoming broadcasts. Edits go to “${isolate(chosen.snippet?.title ?? chosen.id)}”, which may not be the one you start. Delete the extra ones.`,
    ids: candidates.map((b) => b.id!).filter(Boolean),
    titles: titlesOf(candidates),
  };
}

/** Each broadcast's title by id, for the banner to name them on a page with no list read. */
function titlesOf(items: youtube_v3.Schema$LiveBroadcast[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const b of items) if (b.id && b.snippet?.title) out[b.id] = b.snippet.title;
  return out;
}

/** "Two", "Three" … up to ten, then the figure: the banner heading reads as a sentence. */
function countWord(n: number): string {
  const words = ["Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
  return n >= 2 && n <= 10 ? words[n - 2] : String(n);
}

/**
 * The shared-key banner under `soonest`, where the app knows which of them airs first: the
 * earliest with auto-start on, not more than LEFTOVER_MS overdue (orderForAir, judgeContest). It
 * names that one and says when it is past its start, since a forgotten TEST at 18:00 beside
 * Tonight at 19:00 is what airs at 18:55. One more than LEFTOVER_MS overdue that still starts on
 * its own stays named after the target moves past it: OBS may still air it. Null when none of
 * them starts with OBS, for the plain words.
 */
function sharedKeyWords(
  sharing: youtube_v3.Schema$LiveBroadcast[],
  chosen: youtube_v3.Schema$LiveBroadcast,
  now: number,
  /** The key is the encoder's (the default key, or none is set): the words may say OBS. */
  encoderKey: boolean,
): string | null {
  const starts = encoderKey ? "when OBS starts" : "when an encoder starts on that key";
  const who = encoderKey ? "OBS" : "an encoder on that key";
  const startOf = (b: youtube_v3.Schema$LiveBroadcast) => Date.parse(b.snippet?.scheduledStartTime ?? "");
  const starting = sharing
    .filter((b) => b.contentDetails?.enableAutoStart !== false && !Number.isNaN(startOf(b)))
    .sort((a, b) => startOf(a) - startOf(b));
  const stale = starting.filter((b) => now - startOf(b) > LEFTOVER_MS);
  const first = starting.find((b) => now - startOf(b) <= LEFTOVER_MS);
  if (!first && stale.length === 0) return null;
  const when = (b: youtube_v3.Schema$LiveBroadcast) => {
    const hhmm = new Date(startOf(b)).toISOString().slice(11, 16);
    const late = Math.floor((now - startOf(b)) / 60_000);
    return late > 0 ? `${hhmm} UTC, ${late} min past its start` : `${hhmm} UTC`;
  };
  const name = (b: youtube_v3.Schema$LiveBroadcast) => `“${isolate(b.snippet?.title ?? b.id)}”`;
  const edits = first === chosen ? "edits go to it" : `edits go to ${name(chosen)}`;
  const parts = [`${sharing.length} upcoming broadcasts share one stream key.`];
  for (const b of stale) {
    parts.push(
      `${name(b)} (${when(b)}) never aired and still starts on its own on this key, so ${who} may still air it${first ? ` before ${name(first)}` : ""}. Delete it or untick its auto-start.`,
    );
  }
  // Set aside: they wait for Go live, so they are not among the ones that start on their own.
  const setAside = sharing.filter((b) => b.contentDetails?.enableAutoStart === false);
  const laterOn = starting.filter((b) => b !== first && !stale.includes(b));
  if (first) {
    // With a stale one still on the key, this is the target but not surely what airs first.
    parts.push(
      stale.length > 0
        ? `${name(first)} (${when(first)}) is next after ${stale.length === 1 ? "it" : "them"}; ${edits}.`
        : `${name(first)} (${when(first)}) airs first ${starts}; ${edits}.`,
    );
  }
  for (const b of setAside) parts.push(`${name(b)} has auto-start off: it does not air ${starts}.`);
  // Companion's target_conflict_message shows this alone, so it always ends on a remedy.
  if (first && stale.length === 0) {
    if (startOf(first) < now) parts.push(`Delete it or untick its auto-start if it is not tonight's.`);
    else if (laterOn.length > 0)
      parts.push(
        encoderKey
          ? `The others start on their own at later OBS starts: delete any you will not use.`
          : `The others start on their own at later starts on that key: delete any you will not use.`,
      );
    else parts.push(`Delete any you will not use.`);
  }
  return parts.join(" ");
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
  /** The default stream key in Settings, for the ranking (see pickUpcoming). */
  defaultKey: string | null = null,
  /** The tie window in Settings, in ms, for the ranking (see pickUpcoming). */
  tieWindow: number = DEFAULT_TIE_WINDOW_MS,
  /** The shared-key policy in Settings, for the ranking (see pickUpcoming). */
  policy: SharedKeyPolicy = DEFAULT_SHARED_KEY_POLICY,
): Promise<TargetResolution> {
  // Note: broadcastStatus and mine are mutually exclusive (API returns 400). Status
  // queries are already scoped to the authenticated channel, so mine is not needed.
  const activeRead = await readBroadcasts(yt, { broadcastStatus: "active" });
  const active = activeRead.items;
  onList?.("active", active, activeRead.complete);
  if (active.length > 0) return chooseTarget(active, [], now, pinnedId, defaultKey, tieWindow, policy);

  // Scheduled but not yet live: the broadcast going to air, in airOrder's order (see pickUpcoming),
  // ignoring leftovers scheduled long in the past.
  const upcomingRead = await readBroadcasts(yt, { broadcastStatus: "upcoming" });
  const upcoming = upcomingRead.items;
  onList?.("upcoming", upcoming, upcomingRead.complete);
  return chooseTarget(active, upcoming, now, pinnedId, defaultKey, tieWindow, policy);
}

/**
 * The choice {@link resolveTarget} makes, from lists already read: the live broadcast, else the
 * pin, else the pick among the upcoming ones. Throws NO_TARGET_FOUND when there is none. Split
 * out so a preset press, which reads the same two lists for its own rule (presetPress.ts), names
 * the target the same way without reading them twice.
 */
export function chooseTarget(
  active: youtube_v3.Schema$LiveBroadcast[],
  upcoming: youtube_v3.Schema$LiveBroadcast[],
  now: number,
  pinnedId: string | null,
  defaultKey: string | null,
  tieWindow: number,
  policy: SharedKeyPolicy,
): TargetResolution {
  if (active.length > 0) {
    if (active.length > 1) {
      // Multiple active broadcasts (missed transition / simulcast). Pick the most
      // recently started and warn (PRD §6).
      active = [...active].sort((a, b) => startTimeMs(b) - startTimeMs(a));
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
      const shared = conflictAmong(upcoming, pinned, now, policy, defaultKey);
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
    const fallback = pickUpcoming(upcoming, now, defaultKey, tieWindow, policy);
    const gone: TargetConflict = {
      code: "PINNED_TARGET_GONE",
      message: fallback
        ? `The broadcast you chose is gone. Edits now go to “${isolate(fallback.chosen.snippet?.title ?? fallback.chosen.id)}”, picked automatically. Choose another on the Broadcasts page if that's wrong.`
        : "The broadcast you chose is gone, and no other broadcast is upcoming.",
      ids: [pinnedId, ...(fallback?.chosen.id ? [fallback.chosen.id] : [])],
      ...(fallback ? { titles: titlesOf([fallback.chosen]) } : {}),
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

  const picked = pickUpcoming(upcoming, now, defaultKey, tieWindow, policy);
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

/** Binds `streamId` to the broadcast, on its own: `liveBroadcasts.bind`, mapped on failure. */
export async function bindStream(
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
/**
 * A key is attached: YouTube names the bound stream, or reports the broadcast ready or testing
 * (which it only does once a stream is bound). A `created` stub has no key the encoder reaches.
 */
export function isBound(b: youtube_v3.Schema$LiveBroadcast): boolean {
  if (b.contentDetails?.boundStreamId) return true;
  const life = b.status?.lifeCycleStatus;
  return life === "ready" || life === "testing";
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
