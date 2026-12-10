/**
 * Prepare-and-go's decision (PRD-18): given what is on the channel, what one press should do.
 *
 * Only a broadcast bound to the key OBS pushes to, with auto-start on, airs when OBS starts (Test
 * 4, 2026-12-06). So a press makes sure exactly that holds, and nothing else:
 *
 * - **On air already**: nothing to prepare.
 * - **Reuse before create**: a broadcast this app made, still standing, bound to the key with
 *   auto-start on, and not far off (below), is used as it is, when it is the only one of ours
 *   there. That includes one up to `RETIRE_GRACE_MS` past its start: a late show is tonight's.
 * - **Far off is another show's, and is set aside (parked)**: ours, on the key, auto-start on, but
 *   starting more than `WAKE_WINDOW_MS` ahead (Sunday's, made days early so its link could be
 *   shared), or more than `RETIRE_GRACE_MS` past its start (last Sunday's, never aired). Reusing
 *   it would air tonight's show on that show's link, under its title. The press turns its
 *   auto-start off (the route does that; this only lists them in `park`) and goes on as if it
 *   were not there. Its own press, within `WAKE_WINDOW_MS` of its start, wakes it with its link.
 *   A press earlier than that makes a new one, and that link goes dead: the cost the owner
 *   accepted with option (a) in #80. Never the one scheduled for the start the press itself
 *   names (to the minute): that is this show's, made by an earlier press of the same key. Not in riding mode, where this app's edits may be refused:
 *   there the press behaves as it did before parking.
 * - **Two of ours near their start on the key are a contest**: both start when OBS does, and
 *   YouTube picks which. What a press does then is `judgeContest`'s call, by the setting
 *   `sharedKeyPolicy`: go ahead with the soonest and warn (the default), or refuse, naming each.
 * - **A parked broadcast is woken near its start**: ours, on the key, auto-start off (how the
 *   contested refusal tells the operator to keep the other one's link). A press within
 *   `WAKE_WINDOW_MS` of its start turns auto-start back on and uses it, rather than make a new
 *   one and leave its link dead.
 * - **Otherwise insert** one from the preset (the route does that; this only says so).
 * - **Never public by accident.** If what could air is public and nothing asked for public, the
 *   answer is a refusal, and OBS is not started. Test 4's round 2 is the case: opening Studio
 *   made a public, auto-start broadcast on the key, and YouTube rather than this app picks which
 *   of two such broadcasts airs.
 *
 * Pure on purpose, like `listWhatWillAir`: the whole decision is pinned against recorded shapes,
 * with no client and no clock but the one passed in.
 */
import type { youtube_v3 } from "googleapis";
import {
  isolate,
  orderForAir,
  RETIRE_GRACE_MS,
  type AirLeftover,
  type PreparedBroadcast,
  type SharedKeyPolicy,
} from "@app/shared";
import { watchUrlFor } from "./prepare.js";

/**
 * How long a just-written ownership record is trusted when YouTube's list does not show its
 * broadcast yet. The list can lag an insert by seconds. Without this, a second press right after
 * the first finished would see "nothing of ours on the key" and make another broadcast. Past it,
 * a record the list does not show is gone, not lagging.
 */
export const FRESH_RECORD_MS = 10 * 60 * 1000;

/**
 * How close to its scheduled start a parked broadcast of ours (on the key, auto-start off) has to
 * be for a press to wake it. Close, it is the broadcast for this show, parked so its link
 * survived a contest, and making a new one instead would leave that link dead. Further off, it is
 * another show's, parked for a reason: waking it would air this show on that show's link.
 */
export const WAKE_WINDOW_MS = 3 * 60 * 60 * 1000;

export interface GoInput {
  active: youtube_v3.Schema$LiveBroadcast[];
  upcoming: youtube_v3.Schema$LiveBroadcast[];
  /** The key OBS pushes to: the press's, else its preset's, else the app default. */
  streamId: string;
  /** Every broadcast this app ever made: the only record of which ones are ours. */
  records: PreparedBroadcast[];
  /** Whether this press, or its preset, chose public. The app-wide default does not count. */
  askedPublic: boolean;
  nowMs: number;
  /**
   * Riding mode: YouTube refuses this channel's broadcast creation, and may refuse its edits and
   * deletes too, so the dashboard's Edit is off. A refusal's remedy then names Studio's Content page.
   */
  riding?: boolean;
  /** The press's preset, if it named one: preferred when choosing which parked broadcast to wake. */
  presetId?: string | null;
  /**
   * The start the press asked for, when it named one (Companion's Start time: 19:30, +45m, a
   * date), as the route received it. Null or absent for a press for "now".
   */
  requestedStart?: string | null;
  /**
   * The tie window in Settings, in ms (`tieWindowMs`), for choosing which parked broadcast to wake
   * in the target's own order. Absent: the default window.
   */
  tieWindow?: number;
  /**
   * The setting "Two or more prepared broadcasts on one key" (`judgeContest`). Absent: its default,
   * `soonest`.
   */
  sharedKeyPolicy?: SharedKeyPolicy;
}

export interface GoBroadcast {
  id: string;
  title: string;
  privacyStatus: string | null;
  watchUrl: string;
}

/** A broadcast of ours a press sets aside: auto-start off, everything else as it is. */
export interface GoParked {
  id: string;
  title: string;
  scheduledStartTime: string | null;
}

/**
 * `park`, on every decision that goes ahead: ours on the key with auto-start on whose start is far
 * off, to have auto-start turned off before the press does anything else. Empty in riding mode.
 */
export type GoDecision =
  | { kind: "on-air"; broadcast: GoBroadcast }
  /** `warning`: something the operator should hear while going ahead (`judgeContest`), or null. */
  | { kind: "reuse"; broadcast: GoBroadcast; leftovers: AirLeftover[]; park: GoParked[]; warning?: string | null }
  /** Ours, on the key, parked with auto-start off: reuse it, turning auto-start back on first. */
  | { kind: "wake"; broadcast: GoBroadcast; leftovers: AirLeftover[]; park: GoParked[] }
  | { kind: "insert"; leftovers: AirLeftover[]; park: GoParked[] }
  | { kind: "refuse"; reason: "public-leftover" | "public-unasked" | "contested" | "unbound-recent"; message: string };

export function decideGo(input: GoInput): GoDecision {
  const onKey = (b: youtube_v3.Schema$LiveBroadcast) => b.contentDetails?.boundStreamId === input.streamId;
  const autoStart = (b: youtube_v3.Schema$LiveBroadcast) => b.contentDetails?.enableAutoStart === true;

  const live = input.active.find(onKey);
  if (live) return { kind: "on-air", broadcast: fromResource(live) };

  // Only standing records count as ours. A record this app retired, or one that aired, whose
  // broadcast is still on the key is not one it will reuse, so it has to be checked like any other
  // broadcast competing for the key, or a public one would slip past both checks below.
  const standing = new Map(
    input.records.filter((r) => r.airedAt === null && r.retiredAt === null).map((r) => [r.id, r]),
  );
  // Retiring stamps a record only once YouTube confirmed the delete, or found it already gone
  // (`retire.ts`). One the list still shows a minute later is the list lagging, the mirror of a new
  // broadcast it does not show yet (FRESH_RECORD_MS). Past that window, still listed means still
  // there, and it is checked like any other.
  const justRetired = new Set(
    input.records
      .filter((r) => r.retiredAt !== null && input.nowMs - Date.parse(r.retiredAt) < FRESH_RECORD_MS)
      .map((r) => r.id),
  );

  // Not standing ours, on the key, and starting on its own when OBS does: these compete with ours.
  const leftovers: AirLeftover[] = input.upcoming
    .filter((b) => onKey(b) && autoStart(b) && !standing.has(b.id ?? "") && !justRetired.has(b.id ?? ""))
    .map((b) => ({
      id: b.id ?? "",
      title: b.snippet?.title ?? b.id ?? "",
      privacyStatus: b.status?.privacyStatus ?? null,
      autoStart: true,
    }));
  const publicLeftover = leftovers.find((l) => l.privacyStatus === "public");
  if (publicLeftover && !input.askedPublic) {
    return {
      kind: "refuse",
      reason: "public-leftover",
      message: `Not going live: “${isolate(publicLeftover.title)}” is public, starts on its own, and is attached to the same key, and it is not a broadcast this app is using. YouTube decides which broadcast on a key airs, so starting OBS could put it on air publicly. ${input.riding ? "Make it private in YouTube Studio under Content (Live tab, Visibility), or delete it there" : "Delete it on the Broadcasts page, or make it private there with Edit"}, then press again.`,
    };
  }

  const ours = input.upcoming
    .filter((b) => onKey(b) && autoStart(b) && standing.has(b.id ?? ""))
    .sort((a, b) => startKey(a).localeCompare(startKey(b)));
  // Every one of ours on the key can air, not only the soonest, so every one is checked, the far
  // off ones too: they are only set aside once the press goes ahead, and a refusal writes nothing.
  for (const b of ours) {
    const unasked = publicUnasked(b, standing.get(b.id!)!, input.askedPublic);
    if (unasked) return unasked;
  }
  // Far off is another show's (`farOff`), whatever preset made it. Except the one scheduled for
  // the very start this press asks for, to the minute: that is this show's, made by an earlier
  // press of the same key (set to 19:30 and pressed at 13:00, then again at 13:05). Setting it
  // aside would make another on every press and leave the first one's link dead. Next week's at
  // the same clock time has a different date, so it is still another show's. A press for "now"
  // names no start and matches nothing.
  // Riding mode keeps every one of them in play, as before parking existed: this app's edits may
  // be refused there, so a press that depended on one would fail where it used to go ahead.
  const asked = minuteOf(input.requestedStart ?? null);
  const thisShow = (b: youtube_v3.Schema$LiveBroadcast) =>
    asked !== null && minuteOf(b.snippet?.scheduledStartTime ?? null) === asked;
  const park: GoParked[] = input.riding
    ? []
    : ours
        .filter((b) => farOff(b, input.nowMs) && !thisShow(b))
        .map((b) => ({ id: b.id!, title: b.snippet?.title ?? b.id!, scheduledStartTime: b.snippet?.scheduledStartTime ?? null }));
  const parking = new Set(park.map((p) => p.id));
  const listed = ours.filter((b) => !parking.has(b.id!));
  let warning: string | null = null;
  if (listed.length > 1) {
    const verdict = judgeContest(listed, input.nowMs, input.sharedKeyPolicy ?? "soonest", {
      askedPublic: input.askedPublic,
      // Which of them this press names, if any: the one for its own start (to the minute, as the
      // set-aside matches it), else one made from its preset.
      named:
        listed.find(thisShow) ??
        (input.presetId != null ? listed.find((b) => standing.get(b.id!)!.presetId === input.presetId) : undefined) ??
        null,
    });
    if (verdict.kind === "refuse") return { kind: "refuse", reason: "contested", message: verdict.message };
    warning = verdict.warning;
  }
  const candidate = listed[0];
  if (candidate) {
    const record = standing.get(candidate.id!)!;
    return { kind: "reuse", broadcast: { ...fromResource(candidate), watchUrl: record.watchUrl }, leftovers, park, warning };
  }

  // The list may not show a broadcast made seconds ago, or may show it before it shows the bind.
  // Its record, written the moment the insert returned and again once the bind landed, says it
  // exists and is on the key. Listed on a *different* key is not lag: it was moved, and will not
  // air from this one.
  const listedById = new Map([...input.active, ...input.upcoming].map((b) => [b.id, b]));
  const fresh = [...standing.values()]
    .filter((r) => {
      if (r.streamId !== input.streamId || input.nowMs - Date.parse(r.createdAt) >= FRESH_RECORD_MS) return false;
      const shown = listedById.get(r.id);
      return !shown || !shown.contentDetails?.boundStreamId;
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (fresh) {
    return {
      kind: "reuse",
      broadcast: { id: fresh.id, title: fresh.title, privacyStatus: fresh.privacyStatus, watchUrl: fresh.watchUrl },
      leftovers,
      park,
    };
  }

  // Ours, on the key, with auto-start off: parked, the way the contested refusal tells the
  // operator to park the other one so its link survives. As it is, it airs nothing. Only reached
  // when nothing of ours with auto-start on is near its start (that one is reused, or contested,
  // above). One an earlier press set aside is woken here by its own press, the same way: the wake
  // only asks that auto-start be off, not who turned it off.
  // Near its start (WAKE_WINDOW_MS) it is this show's broadcast: the press wakes it rather than
  // make a new one, which would leave its shared link dead. A press that names a preset wakes only
  // one made from that preset: another preset's (or one made without a preset) is another show's,
  // and waking it would air this show on that link, so the press makes its own as before. Only a
  // press that names no preset takes the one going to air in the target's own order (airOrder.ts),
  // so the broadcast woken is the one Companion's next press edits, and a show running late beats
  // a later one. Every candidate is on this key, so the default-key preference has nothing to
  // decide. Waking it makes it air, so it passes the same public check as the rest.
  const parked = orderForAir(
    input.upcoming.filter(
      (b) => onKey(b) && !autoStart(b) && standing.has(b.id ?? "") && nearStart(b, input.nowMs),
    ),
    (b) => ({
      startMs: Date.parse(b.snippet?.scheduledStartTime ?? ""),
      createdMs: Date.parse(standing.get(b.id!)!.createdAt),
      key: input.streamId,
      bound: true,
      mint: false,
    }),
    input.nowMs,
    null,
    input.tieWindow,
  );
  const toWake =
    input.presetId != null
      ? parked.find((b) => standing.get(b.id!)!.presetId === input.presetId)
      : parked[0];
  if (toWake) {
    const record = standing.get(toWake.id!)!;
    const unasked = publicUnasked(toWake, record, input.askedPublic);
    if (unasked) return unasked;
    return { kind: "wake", broadcast: { ...fromResource(toWake), watchUrl: record.watchUrl }, leftovers, park };
  }

  // A press whose bind failed left a broadcast on the channel with a link and no key. Inserting
  // again would put a second link out there, which is the duplicate the prepare warning tells the
  // operator not to make. It needs binding or deleting first.
  const unbound = [...standing.values()].find(
    (r) => r.streamId === null && input.nowMs - Date.parse(r.createdAt) < FRESH_RECORD_MS,
  );
  if (unbound) {
    return {
      kind: "refuse",
      reason: "unbound-recent",
      message: `Not going live: “${isolate(unbound.title)}”, made a few minutes ago, is not attached to the key. Pressing again would make a second one. Delete it on the Broadcasts page, or attach its key there, then press again.`,
    };
  }

  return { kind: "insert", leftovers, park };
}

export type ContestVerdict = { kind: "refuse"; message: string } | { kind: "go"; warning: string | null };

/**
 * What a press does when more than one broadcast this app made is on the key with auto-start on
 * and near its start (far off ones are set aside before this, outside riding mode): the one place
 * that policy lives. `listed` is soonest first (by scheduled start); going ahead reuses `listed[0]`.
 * Every check that refuses something public (a public leftover, `publicUnasked`) has already run,
 * and set-aside has been decided, so neither policy can loosen them.
 *
 * Each of them starts when OBS does. Which one YouTube airs is YouTube's choice, and it documents
 * none. The owner's observation (December 2026, his own channel): with two or three broadcasts on
 * one key, YouTube Studio shows a "shares the same stream key" warning on all of them except the one
 * that actually goes live next, and that one is the next in time; he routinely prepares a lecture
 * at 9:00 and a prayer at 10:00 on one key, and OBS starting airs the 9:00 one. That is an
 * observation, not documented YouTube behaviour, so the policy is a setting:
 *
 * - `soonest` (the default): go ahead with the one that starts first, and warn, naming the others
 *   with their starts, since each of them starts on its own at a later OBS start. Not when the
 *   soonest is public and the press did not ask for public, nor when the press names another of
 *   them (by its start or its preset): going ahead would air the wrong broadcast, so it refuses,
 *   naming them. Only while every
 *   one of them is within `WAKE_WINDOW_MS` of its start: today's line-up. One further off (riding
 *   mode keeps far-off ones in play, and one 3 to 12 hours overdue is still listed) means the
 *   soonest may be another day's show, so the press refuses as under `refuse`.
 * - `refuse`: refuse, naming each with its start, because going ahead would be a guess about which
 *   title airs. Neither is called the wrong one: either may already have its link out.
 *
 * "Soonest" is the earliest scheduled start, which is what the owner sees YouTube air. It is not
 * always the target's order (`orderForAir`): among broadcasts on one key that ranks by closeness to
 * now, early or late alike, so with one 20 minutes overdue and one 10 minutes ahead the target is
 * the one ahead while this goes with the overdue one. The two agree whenever none of them is past
 * its start. This answers "which one will YouTube air when OBS starts", so it follows the start;
 * once OBS starts, the target is the broadcast on air and the two agree again.
 */
export function judgeContest(
  listed: youtube_v3.Schema$LiveBroadcast[],
  nowMs: number,
  policy: SharedKeyPolicy = "soonest",
  press: {
    /** The button or its preset chose public. */
    askedPublic: boolean;
    /** The one of `listed` this press names (by its start, else its preset), or null for none. */
    named: youtube_v3.Schema$LiveBroadcast | null;
  } = { askedPublic: false, named: null },
): ContestVerdict {
  if (policy === "soonest" && listed.every((b) => nearStart(b, nowMs))) {
    const [soonest, ...rest] = listed;
    const label = (b: youtube_v3.Schema$LiveBroadcast) => `“${isolate(b.snippet?.title ?? b.id)}” (${startsAt(b)})`;
    const untick = `On the Broadcasts page, edit it and untick Start when the encoder starts. Its link stays the same, and a press within ${WAKE_WINDOW_MS / 3_600_000} hours of its start turns it back on. Then press again.`;
    // Going ahead airs the soonest, whichever show the press was for. Two cases would put the wrong
    // broadcast on air, so they refuse as the contest always did: the soonest is public and this
    // press did not ask for public (a public 9:00 show and an unlisted 9:30 test: the test's press
    // would air the show's public broadcast), and the press names another of them.
    if (soonest.status?.privacyStatus === "public" && !press.askedPublic) {
      return {
        kind: "refuse",
        message: `Not going live: ${listed.length} broadcasts this app prepared are attached to the same key, and each starts on its own when OBS does: ${listed.map(label).join(", ")}. The soonest, ${label(soonest)}, is public, and this press did not ask for public, so starting OBS would put it on air publicly. Choose public on the button if that is the one to air. If not: ${untick}`,
      };
    }
    if (press.named && press.named !== soonest) {
      return {
        kind: "refuse",
        message: `Not going live: this press is for ${label(press.named)}, but ${label(soonest)} is attached to the same key, starts on its own when OBS does, and starts sooner, so starting OBS would air it instead. ${untick}`,
      };
    }
    const others = rest.map((b) => `“${isolate(b.snippet?.title ?? b.id)}” (${shortStart(b.snippet?.scheduledStartTime ?? null)})`);
    const head = `It is the soonest of ${listed.length} broadcasts this app prepared on this key${soonest.snippet?.scheduledStartTime ? ` (${shortStart(soonest.snippet.scheduledStartTime)})` : ""}.`;
    return {
      kind: "go",
      warning:
        rest.length === 1
          ? `${head} ${others[0]} also waits on this key and will start on its own when OBS starts after this one ends.`
          : `${head} Also waiting on this key, in order: ${others.join(", ")}. Each will start on its own at a later OBS start, after the one before it ends.`,
    };
  }
  const named = listed.map((b) => `“${isolate(b.snippet?.title ?? b.id)}” (${startsAt(b)})`).join(", ");
  const two = listed.length === 2;
  return {
    kind: "refuse",
    message: `Not going live: ${listed.length} broadcasts this app prepared are attached to the same key, and each starts on its own when OBS does: ${named}. YouTube may air ${two ? "either" : "any of them"}, so this press will not guess. Choose the one to air now. On the Broadcasts page, edit ${two ? "the other and untick Start when the encoder starts. Its link stays the same, and a press within" : "the others and untick Start when the encoder starts. Their links stay the same, and a press within"} ${WAKE_WINDOW_MS / 3_600_000} hours of ${two ? "its" : "each one's"} start turns it back on. Then press again.`,
  };
}

/**
 * Public is fine when public is what it was prepared as, or what this press asked for. It is not
 * fine when it turned public somewhere else after the app made it. Exported so a wake can ask it
 * again of its fresh read, just before turning auto-start on.
 */
export function publicUnasked(
  b: youtube_v3.Schema$LiveBroadcast,
  record: Pick<PreparedBroadcast, "privacyStatus">,
  askedPublic: boolean,
): Extract<GoDecision, { kind: "refuse" }> | null {
  if (b.status?.privacyStatus !== "public" || askedPublic || record.privacyStatus === "public") return null;
  return {
    kind: "refuse",
    reason: "public-unasked",
    message: `Not going live: “${isolate(b.snippet?.title ?? b.id)}” is public on YouTube, but it was prepared as ${record.privacyStatus ?? "not public"} and this press did not ask for public. Change it back on the Broadcasts page, or choose public on the button, then press again.`,
  };
}

/** Whether a broadcast is scheduled to start within WAKE_WINDOW_MS of now, either way. */
function nearStart(b: youtube_v3.Schema$LiveBroadcast, nowMs: number): boolean {
  const at = Date.parse(b.snippet?.scheduledStartTime ?? "");
  return !Number.isNaN(at) && Math.abs(at - nowMs) <= WAKE_WINDOW_MS;
}

/**
 * Whether a broadcast is another show's by its start: more than WAKE_WINDOW_MS ahead, or more than
 * RETIRE_GRACE_MS past (the window after which an unused broadcast stops being that day's show,
 * the sweep's). Overdue by less is a late show, or one prepared for "now" hours ago: tonight's,
 * and reused as before. One with no start time is not far off: how far cannot be told.
 */
function farOff(b: youtube_v3.Schema$LiveBroadcast, nowMs: number): boolean {
  const at = Date.parse(b.snippet?.scheduledStartTime ?? "");
  if (Number.isNaN(at)) return false;
  return at - nowMs > WAKE_WINDOW_MS || nowMs - at > RETIRE_GRACE_MS;
}

/** A time to the minute (minutes since the epoch), or null when there is none to read. */
function minuteOf(iso: string | null): number | null {
  const at = Date.parse(iso ?? "");
  return Number.isNaN(at) ? null : Math.floor(at / 60_000);
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * A start short enough for a Companion button's message, in UTC like the contest's wording, so it
 * reads the same on every machine: `Sun 13 Dec 17:00 UTC`. The weekday is what tells Sunday's
 * from tonight's at a glance; the date tells this Sunday from next.
 */
export function shortStart(iso: string | null): string {
  const at = Date.parse(iso ?? "");
  if (Number.isNaN(at)) return "no start time";
  const d = new Date(at);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${hh}:${mm} UTC`;
}

/** When a broadcast is scheduled to start, in UTC, which reads the same on every machine. */
function startsAt(b: youtube_v3.Schema$LiveBroadcast): string {
  const at = Date.parse(b.snippet?.scheduledStartTime ?? "");
  if (Number.isNaN(at)) return "no start time set";
  return `starts ${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function fromResource(b: youtube_v3.Schema$LiveBroadcast): GoBroadcast {
  return {
    id: b.id!,
    title: b.snippet?.title ?? b.id!,
    privacyStatus: b.status?.privacyStatus ?? null,
    watchUrl: watchUrlFor(b.id!),
  };
}

/** Soonest first; a broadcast with no scheduled start sorts last. */
function startKey(b: youtube_v3.Schema$LiveBroadcast): string {
  return b.snippet?.scheduledStartTime ?? "￿";
}
