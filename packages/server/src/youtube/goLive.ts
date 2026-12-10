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
 *   Under the default the target ranks them the same way (`orderForAir`), so both name one.
 * - **A public broadcast another preset prepared is not this press's**: reusing it for a press
 *   that names a different preset and did not ask for public would air that press's show publicly
 *   under the other's link (`publicNotForThisPress`), so it refuses.
 * - **A parked broadcast is woken near its start**: ours, on the key, auto-start off (how the
 *   contested refusal tells the operator to keep the other one's link). A press within
 *   `WAKE_WINDOW_MS` of its start turns auto-start back on and uses it, rather than make a new
 *   one and leave its link dead. A press that names one wakes only that one: named by its start,
 *   to the minute, whatever its distance from it.
 * - **A press that names one of ours never goes ahead on another**: by its start (to the minute,
 *   among all of ours on the key) or else its preset (among those near their start only: a far-off
 *   one is never what this press airs). When the one it names is set aside, or a fresh record the
 *   list lags on, and others of ours on the key have auto-start on, going ahead would air one of
 *   those, so it refuses, naming them all with their starts (`named-set-aside`). With nothing else
 *   of ours on, the named one is woken as above. Under either policy and in riding mode too.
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
  LEFTOVER_MS,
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
  /** The press's preset, if it named one: which parked broadcast to wake, which of a contest it names, and whether a public one was prepared for another preset. */
  presetId?: string | null;
  /**
   * The privacy the press itself sent (Companion's Privacy), not its preset's: null or absent when
   * left blank. One that is not public never reuses or wakes a public broadcast, whatever the
   * preset (`publicNotForThisPress`).
   */
  requestedPrivacy?: string | null;
  /** The presets in Settings, to name them in a refusal. Absent: named by id. */
  presets?: ReadonlyArray<{ id: string; title: string }>;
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
   * The setting "Two or more prepared broadcasts on one key" (`judgeContest`), read with
   * `sharedKeyPolicyOf`, as the target reads it. Absent: its default, `soonest`.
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
  | {
      kind: "refuse";
      reason:
        | "public-leftover"
        | "public-unasked"
        | "public-other-preset"
        | "public-asked-otherwise"
        | "not-ours-first"
        | "contested"
        | "named-set-aside"
        | "unbound-recent";
      message: string;
    };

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

  // Under `soonest`, a broadcast this app did not make that starts on the key before the one this
  // press would air is what OBS starting airs first (judgeContest), and the target ranks it first
  // too (orderForAir). Going ahead would put this show's press on one broadcast and the air on
  // another, so it refuses and names it. Not one more than LEFTOVER_MS overdue: the target has
  // dropped that one, and it stays a leftover the ready answer names, as before the setting.
  // Under `refuse` the leftovers are only named, as before.
  const notOursFirst = (ourStart: number): Extract<GoDecision, { kind: "refuse" }> | null => {
    if ((input.sharedKeyPolicy ?? "soonest") !== "soonest" || Number.isNaN(ourStart)) return null;
    const first = input.upcoming
      .filter((b) => onKey(b) && autoStart(b) && !standing.has(b.id ?? "") && !justRetired.has(b.id ?? ""))
      .filter((b) => {
        const at = Date.parse(b.snippet?.scheduledStartTime ?? "");
        return at < ourStart && input.nowMs - at <= LEFTOVER_MS;
      })
      .sort((a, b) => startKey(a).localeCompare(startKey(b)))[0];
    if (!first) return null;
    return {
      kind: "refuse",
      reason: "not-ours-first",
      message: `Not going live: “${isolate(first.snippet?.title ?? first.id)}” (${startsAt(first)}), not made by this app, starts first on this key and would air when OBS starts. ${input.riding ? "Delete it in YouTube Studio under Content (Live tab), or untick its auto-start there" : "Delete it on the Broadcasts page, or edit it there and untick Start when the encoder starts"}, then press again.`,
    };
  };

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
  // The list may not show a broadcast made seconds ago, or may show it before it shows the bind.
  // Its record, written the moment the insert returned and again once the bind landed, says it
  // exists and is on the key. Listed on a *different* key is not lag: it was moved, and will not
  // air from this one. Newest first.
  const listedById = new Map([...input.active, ...input.upcoming].map((b) => [b.id, b]));
  const freshRecords = [...standing.values()]
    .filter((r) => {
      if (r.streamId !== input.streamId || input.nowMs - Date.parse(r.createdAt) >= FRESH_RECORD_MS) return false;
      const shown = listedById.get(r.id);
      return !shown || !shown.contentDetails?.boundStreamId;
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  // Ours, on the key, with auto-start off: parked, the way the contested refusal tells the
  // operator to park the other one so its link survives. As it is, it airs nothing. Near its start
  // (WAKE_WINDOW_MS), in the target's own order (airOrder.ts), so the broadcast woken for a press
  // that names none is the one Companion's next press edits, and a show running late beats a later
  // one. Every one is on this key, so the default-key preference has nothing to decide.
  const setAside = input.upcoming
    .filter((b) => onKey(b) && !autoStart(b) && standing.has(b.id ?? ""))
    .sort((a, b) => startKey(a).localeCompare(startKey(b)));
  const parked = orderForAir(
    setAside.filter((b) => nearStart(b, input.nowMs)),
    (b) => ({
      startMs: Date.parse(b.snippet?.scheduledStartTime ?? ""),
      createdMs: Date.parse(standing.get(b.id!)!.createdAt),
      key: input.streamId,
      bound: true,
      mint: false,
      // Set aside, every one of them: as the target reads it (pickUpcoming).
      autoStart: false,
    }),
    input.nowMs,
    null,
    input.tieWindow,
    input.sharedKeyPolicy,
  );

  // The one broadcast of ours on the key this press names, resolved once, for the contest, the
  // reuse, a fresh record and the wake alike:
  // - by its start, to the minute (as the set-aside matches it), among all of ours on the key that
  //   could air or be woken: auto-start on, set aside, or a fresh record;
  // - else by its preset, among those near their start only. One far off can never be what this
  //   press airs: next Friday's, made early from the same weekly preset, is not this Friday's, and
  //   last week's never-aired one is not either. Auto-start on first, soonest first; then set
  //   aside, in the order a wake takes them; then fresh records.
  // A start that matches none of them names nothing, so a press with "+45m" or "now" falls back to
  // its preset, or, with none, to the target's pick, as before. Null: the press names nothing.
  const fromPreset = (id: string) => input.presetId != null && standing.get(id)?.presetId === input.presetId;
  const listedNamed = (b: youtube_v3.Schema$LiveBroadcast): Named => ({
    id: b.id!,
    title: b.snippet?.title ?? b.id!,
    start: b.snippet?.scheduledStartTime ?? null,
    broadcast: b,
    fresh: null,
  });
  const freshNamed = (r: PreparedBroadcast): Named => ({ id: r.id, title: r.title, start: r.scheduledStartTime, broadcast: null, fresh: r });
  const named: Named | null =
    (asked === null
      ? undefined
      : [...listed.map(listedNamed), ...setAside.map(listedNamed), ...freshRecords.map(freshNamed)].find(
          (n) => minuteOf(n.start) === asked,
        )) ??
    (input.presetId == null
      ? undefined
      : [...listed.map(listedNamed), ...parked.map(listedNamed), ...freshRecords.map(freshNamed)].find(
          (n) => isNear(n.start, input.nowMs) && fromPreset(n.id),
        )) ??
    null;

  let warning: string | null = null;
  if (listed.length > 1) {
    const verdict = judgeContest(listed, input.nowMs, input.sharedKeyPolicy ?? "soonest", {
      askedPublic: input.askedPublic,
      // Only one of them: one set aside, or a fresh record, is `pressedForOther`'s below.
      named: listed.find((b) => b.id === named?.id) ?? null,
    });
    if (verdict.kind === "refuse") return { kind: "refuse", reason: "contested", message: verdict.message };
    warning = verdict.warning;
  }

  // The press names one of ours that is not among `onNow`, the ones that start on their own when
  // OBS does (`goingWith` first, the one it would go ahead on): going ahead would air one of those,
  // so it refuses, naming them. Its advice has to hold on the next press, so first come the
  // refusals the named one itself would meet once the others are unticked (public, not ours first),
  // and the named one is then woken (or, a fresh record, reused) whatever its distance from its
  // start: named by preset it is near, and named by its start it is this show's (as one with
  // auto-start on is never set aside, above).
  const pressedForOther = (onNow: Named[]): Extract<GoDecision, { kind: "refuse" }> | null => {
    if (!named || onNow.some((n) => n.id === named.id)) return null;
    const record = standing.get(named.id)!;
    const first =
      (named.broadcast
        ? (publicUnasked(named.broadcast, record, input.askedPublic) ??
          publicNotForThisPress(named.broadcast.status?.privacyStatus ?? null, named.title, record, input, "wake"))
        : publicNotForThisPress(record.privacyStatus, named.title, record, input, "reuse")) ??
      notOursFirst(Date.parse(named.start ?? ""));
    if (first) return first;
    const one = onNow.length === 1;
    const them = andList(onNow.map(labelOf));
    const where = named.fresh
      ? "which this app made moments ago and YouTube's list does not show yet"
      : "which is set aside on this key with its auto-start off";
    const hours = WAKE_WINDOW_MS / 3_600_000;
    const untick = input.riding
      ? `in YouTube Studio under Content (Live tab), untick auto-start on ${them}, then press again`
      : `on the Broadcasts page, edit ${one ? them : `each of ${them}`} and untick Start when the encoder starts (${one ? "its link stays" : "their links stay"} the same, and a press within ${hours} hours of ${one ? "its" : "each one's"} start turns it back on), then press again`;
    return {
      kind: "refuse",
      reason: "named-set-aside",
      message: `Not going live: this press is for ${labelOf(named)}, ${where}, but ${them} ${one ? "is" : "are"} attached to the same key with ${one ? "its" : "their"} auto-start on, so starting OBS ${named.fresh ? "could" : "would"} air ${one ? "it" : "one of them"} instead. If this press is for ${labelOf(named)}: ${untick}. If ${labelOf(onNow[0])} is what should air, press for it instead: its start time or its preset.`,
    };
  };

  const candidate = listed[0];
  if (candidate) {
    const record = standing.get(candidate.id!)!;
    const other =
      publicNotForThisPress(candidate.status?.privacyStatus ?? null, candidate.snippet?.title ?? candidate.id!, record, input, "reuse") ??
      notOursFirst(Date.parse(candidate.snippet?.scheduledStartTime ?? "")) ??
      pressedForOther(listed.map(listedNamed));
    if (other) return other;
    return { kind: "reuse", broadcast: { ...fromResource(candidate), watchUrl: record.watchUrl }, leftovers, park, warning };
  }

  const fresh = freshRecords[0];
  if (fresh) {
    const other =
      publicNotForThisPress(fresh.privacyStatus, fresh.title, fresh, input, "reuse") ??
      notOursFirst(Date.parse(fresh.scheduledStartTime ?? "")) ??
      pressedForOther([freshNamed(fresh)]);
    if (other) return other;
    return {
      kind: "reuse",
      broadcast: { id: fresh.id, title: fresh.title, privacyStatus: fresh.privacyStatus, watchUrl: fresh.watchUrl },
      leftovers,
      park,
    };
  }

  // Only reached when nothing of ours with auto-start on is near its start (that one is reused, or
  // contested, above). One an earlier press set aside is woken here by its own press, the same
  // way: the wake only asks that auto-start be off, not who turned it off. Woken, it keeps its
  // link; making a new one instead would leave that link dead.
  // - A press that names one (`named`, set aside here) wakes that one: by its preset it is near;
  //   by its start, to the minute, whatever its distance, as one with auto-start on named by its
  //   start is never set aside (above). It never wakes another: that would air this show on a
  //   broadcast it did not name.
  // - A press that names a preset none of them near their start was made from wakes none: another
  //   preset's (or one made without a preset) is another show's, so it makes its own, as before.
  // - A press that names nothing takes the target's pick (`parked`, near ones only).
  // Waking it makes it air, so it passes the same public check as the rest.
  const toWake = named ? (named.broadcast ?? undefined) : input.presetId != null ? undefined : parked[0];
  if (toWake) {
    const record = standing.get(toWake.id!)!;
    const unasked =
      publicUnasked(toWake, record, input.askedPublic) ??
      publicNotForThisPress(toWake.status?.privacyStatus ?? null, toWake.snippet?.title ?? toWake.id!, record, input, "wake") ??
      notOursFirst(Date.parse(toWake.snippet?.scheduledStartTime ?? ""));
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

  // The new one starts at the press's start, else now.
  const first = notOursFirst(Date.parse(input.requestedStart ?? "") || input.nowMs);
  if (first) return first;
  return { kind: "insert", leftovers, park };
}

export type ContestVerdict = { kind: "refuse"; message: string } | { kind: "go"; warning: string | null };

/**
 * What a press does when more than one broadcast this app made is on the key with auto-start on
 * (far off ones are set aside before this, outside riding mode): the one place that policy lives.
 * `listed` is soonest first (by scheduled start); going ahead reuses `listed[0]`. Every check that
 * refuses something public on its own (a public leftover, `publicUnasked`) has already run, and
 * set-aside has been decided, so neither policy can loosen them.
 *
 * Each of them starts when OBS does. Which one YouTube airs is YouTube's choice, and it documents
 * none. The owner's observation (December 2026, their own channel): with two or three broadcasts on
 * one key, YouTube Studio shows a "shares the same stream key" warning on all of them except the one
 * that actually goes live next, and that one is the next in time; they routinely prepare a lecture
 * at 9:00 and a prayer at 10:00 on one key, and OBS starting airs the 9:00 one. That is an
 * observation, not documented YouTube behaviour, so the policy is a setting:
 *
 * - `soonest` (the default): go ahead with the one that starts first, and warn, naming the others
 *   with their starts, since each of them starts on its own at a later OBS start. It refuses
 *   instead, naming them, when going ahead could air the wrong broadcast or a public one nobody
 *   asked for:
 *   - the first by start is more than {@link LEFTOVER_MS} past it without having aired (a 7:00 that
 *     never went live, beside the 10:00 prayer): it is not today's show, yet it may still be the
 *     one YouTube airs, so it has to be deleted or have its auto-start turned off first;
 *   - any of them is public and the press did not ask for public: the soonest would air publicly,
 *     or, if YouTube does not go by the start, a later public one would;
 *   - the press names another of them (by its start or its preset): going ahead airs the soonest,
 *     not the one it was for;
 *   - one of them is further than `WAKE_WINDOW_MS` from its start (riding mode keeps far off ones
 *     in play, and one 3 to 12 hours overdue is still listed): the soonest may be another day's
 *     show, so it refuses as under `refuse`.
 * - `refuse`: refuse, naming each with its start, because going ahead would be a guess about which
 *   title airs. Neither is called the wrong one: either may already have its link out.
 *
 * Under `soonest` the target ranks the broadcasts on one key the same way (`orderForAir`): earliest
 * start first, leaving out one more than {@link LEFTOVER_MS} overdue. So the broadcast this goes
 * ahead with is the target, the Prepared readout's and the one a Companion edit lands on; and where
 * the target is a broadcast after a stale one, this refuses. Under `refuse` the target keeps plain
 * closeness, and this never goes ahead.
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
  const label = (b: youtube_v3.Schema$LiveBroadcast) => `“${isolate(b.snippet?.title ?? b.id)}” (${startsAt(b)})`;
  const all = `${listed.length} broadcasts this app prepared are attached to the same key, and each starts on its own when OBS does: ${listed.map(label).join(", ")}`;
  if (policy === "soonest") {
    // Sorted by start, so the ones that long overdue come first.
    const stale = listed.filter((b) => nowMs - Date.parse(b.snippet?.scheduledStartTime ?? "") > LEFTOVER_MS);
    if (stale.length > 0) {
      const one = stale.length === 1;
      return {
        kind: "refuse",
        message: `Not going live: ${stale.map(label).join(", ")} ${one ? "is" : "are"} more than ${LEFTOVER_MS / 60_000} minutes past ${one ? "its" : "their"} start and never went live, but ${one ? "it is" : "they are"} still attached to the same key and start${one ? "s" : ""} on ${one ? "its" : "their"} own when OBS does. ${one ? "It starts" : "They start"} sooner than the rest, so starting OBS could air ${one ? "it" : "them"} instead. On the Broadcasts page, delete ${one ? "it" : "them"}, or edit ${one ? "it" : "each"} and untick Start when the encoder starts. Then press again.`,
      };
    }
  }
  if (policy === "soonest" && listed.every((b) => nearStart(b, nowMs))) {
    const [soonest, ...rest] = listed;
    const untick = (n: number) =>
      `On the Broadcasts page, edit ${n === 1 ? "it" : "each"} and untick Start when the encoder starts. ${n === 1 ? "Its link stays" : "Their links stay"} the same, and a press within ${WAKE_WINDOW_MS / 3_600_000} hours of ${n === 1 ? "its" : "each one's"} start turns it back on. Then press again.`;
    // Going ahead airs the soonest, whichever show the press was for, and each of the others starts
    // on its own at a later OBS start. So it refuses where that could air a broadcast publicly that
    // nobody asked to (a public 10:00 prayer beside an unlisted 9:00 lecture: if YouTube does not go
    // by the start, the prayer airs now), and where the press names another of them.
    const publics = listed.filter((b) => b.status?.privacyStatus === "public");
    if (publics.length > 0 && !press.askedPublic) {
      const one = publics.length === 1;
      return {
        kind: "refuse",
        message: `Not going live: ${all}. ${publics.map(label).join(", ")} ${one ? "is" : "are"} public, and this press did not ask for public, so starting OBS could put ${one ? "it" : "one"} on air publicly. Choose public on the button if that is what should air. If not: ${untick(publics.length)}`,
      };
    }
    if (press.named && press.named !== soonest) {
      return {
        kind: "refuse",
        message: `Not going live: this press is for ${label(press.named)}, but ${label(soonest)} is attached to the same key, starts on its own when OBS does, and starts sooner, so starting OBS would air it instead. ${untick(1)}`,
      };
    }
    const others = rest.map((b) => `“${isolate(b.snippet?.title ?? b.id)}” (${shortStart(b.snippet?.scheduledStartTime ?? null)})`);
    const late = minutesPast(soonest, nowMs);
    const head = `It is the soonest of ${listed.length} broadcasts this app prepared on this key${soonest.snippet?.scheduledStartTime ? ` (${shortStart(soonest.snippet.scheduledStartTime)}${late > 0 ? `, ${late} min past its start` : ""})` : ""}.`;
    return {
      kind: "go",
      warning:
        rest.length === 1
          ? `${head} ${others[0]} also waits on this key and will start on its own when OBS starts after this one ends.`
          : `${head} Also waiting on this key, in order: ${others.join(", ")}. Each will start on its own at a later OBS start, after the one before it ends.`,
    };
  }
  const named = listed.map(label).join(", ");
  const two = listed.length === 2;
  return {
    kind: "refuse",
    message: `Not going live: ${listed.length} broadcasts this app prepared are attached to the same key, and each starts on its own when OBS does: ${named}. YouTube may air ${two ? "either" : "any of them"}, so this press will not guess. Choose the one to air now. On the Broadcasts page, edit ${two ? "the other and untick Start when the encoder starts. Its link stays the same, and a press within" : "the others and untick Start when the encoder starts. Their links stay the same, and a press within"} ${WAKE_WINDOW_MS / 3_600_000} hours of ${two ? "its" : "each one's"} start turns it back on. Then press again.`,
  };
}

/**
 * A public broadcast this press did not ask for, though it was prepared public:
 *
 * - The press sent a privacy of its own that is not public (Companion's Privacy: private or
 *   unlisted), whatever its preset: a test button set to private, finding only tonight's public
 *   show on the key, would put the test on air publicly under the show's link. Reuse, a fresh
 *   record and a wake alike.
 * - The press names a preset other than the one it was prepared from (the #110 review's P6), and
 *   did not ask for public: the same, by the button's preset. A press that names no preset is not a
 *   different show, and one that asked for public chose public itself.
 *
 * Refused, naming the broadcast and what the press asked for.
 */
function publicNotForThisPress(
  privacyStatus: string | null,
  title: string,
  record: Pick<PreparedBroadcast, "presetId">,
  input: Pick<GoInput, "askedPublic" | "presetId" | "presets" | "requestedPrivacy">,
  how: "reuse" | "wake",
): Extract<GoDecision, { kind: "refuse" }> | null {
  if (privacyStatus !== "public") return null;
  const asked = input.requestedPrivacy;
  const preset = (id: string) => `the preset “${isolate(input.presets?.find((p) => p.id === id)?.title ?? id)}”`;
  if (asked != null && asked !== "public") {
    return {
      kind: "refuse",
      reason: "public-asked-otherwise",
      message:
        how === "wake"
          ? `Not going live: “${isolate(title)}” is public and set aside on this key, and this press would turn its auto-start back on, but the press asked for ${asked}. Choose public on the button if it is what should air. If this press is for another show, choose that show's preset on the button: a press for another preset leaves it set aside. Then press again.`
          : `Not going live: “${isolate(title)}” is public and starts on its own when OBS starts on this key, but this press asked for ${asked}. Starting OBS would air it publicly. Choose public on the button if it is what should air. If this press is for another show, choose that show's preset on the button, and on the Broadcasts page edit “${isolate(title)}” and untick Start when the encoder starts (its link stays the same). Then press again.`,
    };
  }
  if (input.askedPublic || input.presetId == null || record.presetId === input.presetId) return null;
  return {
    kind: "refuse",
    reason: "public-other-preset",
    message: `Not going live: “${isolate(title)}” is public and is the broadcast on this key, but it was prepared ${record.presetId ? `from ${preset(record.presetId)}` : "without a preset"}, and this press is for ${preset(input.presetId)}, which did not ask for public. Starting OBS would air it publicly. Choose public on the button if that is what should air. If not, on the Broadcasts page edit it and untick Start when the encoder starts (its link stays the same), then press again.`,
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
  return isNear(b.snippet?.scheduledStartTime ?? null, nowMs);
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

/** Whole minutes a broadcast is past its scheduled start: 0 when not yet, or with no start. */
export function minutesPast(b: youtube_v3.Schema$LiveBroadcast, nowMs: number): number {
  const at = Date.parse(b.snippet?.scheduledStartTime ?? "");
  return Number.isNaN(at) || nowMs <= at ? 0 : Math.floor((nowMs - at) / 60_000);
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

/** One of ours on the key a press can name: listed (`broadcast`), or a fresh record the list lags on. */
interface Named {
  id: string;
  title: string;
  start: string | null;
  broadcast: youtube_v3.Schema$LiveBroadcast | null;
  fresh: PreparedBroadcast | null;
}

/** A broadcast as a refusal names it, title and start, since a weekly show's titles are often the same. */
function labelOf(n: { title: string; start: string | null }): string {
  return `“${isolate(n.title)}” (${startsAt({ snippet: { scheduledStartTime: n.start } })})`;
}

/** “A”, “A and B”, “A, B and C”. */
function andList(items: string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** Whether a start is within WAKE_WINDOW_MS of now, either way (`nearStart`, for a start alone). */
function isNear(start: string | null, nowMs: number): boolean {
  const at = Date.parse(start ?? "");
  return !Number.isNaN(at) && Math.abs(at - nowMs) <= WAKE_WINDOW_MS;
}
