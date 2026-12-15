import type { youtube_v3 } from "googleapis";

// The list shapes are part of the shared API contract (the dashboard's broadcast list).
export type { BroadcastListEntry, BroadcastListing } from "@app/shared";
import { isolate, STREAM_TAB_WARNING, type AirLeftover, type AirSnapshot, type BroadcastListEntry, type BroadcastListing, type StreamInfo } from "@app/shared";

/**
 * The listing minus what only the caller can know: the quota it cost and when its reads came
 * back. Keeping those out of the pure function is what lets the whole ranking be tested without a
 * clock or an API client.
 */
export type WillAirResult = Omit<BroadcastListing, "quotaUnits" | "readAt">;

export interface WillAirInput {
  /** Broadcasts YouTube reports as `active` — already on air. */
  active: youtube_v3.Schema$LiveBroadcast[];
  /**
   * Broadcasts YouTube reports as `upcoming`. Null means the list was not read: the background
   * refresh stops at the live broadcast. Leftovers are then unknown rather than "none".
   */
  upcoming: youtube_v3.Schema$LiveBroadcast[] | null;
  /**
   * The channel's ingestion keys, used to name the bound stream rather than print an id. Null
   * means the keys were not read: the background refresh does not spend a unit on them. The
   * default setting is then trusted as stated, because there is nothing to check it against.
   */
  streams: StreamInfo[] | null;
  /** The key this app binds to by default — the operator's statement of what OBS pushes to. */
  defaultStreamBoundId: string | null;
  /**
   * The ids this app has an ownership record for (issue 071). Absent means none, which is what a
   * caller that does not care should pass: `appCreated` is a fact about this install's store, not
   * about the ranking, and no row's verdict turns on it.
   */
  appCreatedIds?: ReadonlySet<string>;
}

/** Shared empty set, so the common "no ownership records" case allocates nothing per read. */
const EMPTY_IDS: ReadonlySet<string> = new Set<string>();

/**
 * Answers "which of these will actually air?" over an already-fetched broadcast list.
 *
 * Pure on purpose: the ranking is the whole feature, and the only honest way to pin it is
 * against the recorded shapes from real go-lives rather than against a live channel.
 */
export function listWhatWillAir(raw: WillAirInput): WillAirResult {
  const upcomingRead = raw.upcoming !== null;
  const streamsRead = raw.streams !== null;
  const input = { ...raw, upcoming: raw.upcoming ?? [], streams: raw.streams ?? [] };
  // Which key the encoder pushes to is the pivot of the whole answer, and the app is only ever
  // *told* it by the operator's default binding. A channel with exactly one ingestion key needs
  // no telling — there is nothing else OBS could be pointed at — but two keys and no setting is
  // a genuine unknown, and guessing there would put a confident marker on a coin flip.
  //
  // A default naming a key the channel no longer has is its own case: the setting reads as an
  // answer while pointing at nothing, so it is reported as broken rather than quietly obeyed
  // (a broadcast can never be "attached to" a deleted key, so every row would read as out).
  // With the keys unread there is nothing to check the setting against, so it is taken as given.
  const dangling =
    streamsRead &&
    input.defaultStreamBoundId !== null &&
    !input.streams.some((s) => s.id === input.defaultStreamBoundId);
  const encoderSource: WillAirResult["encoderSource"] = dangling
    ? "dangling"
    : input.defaultStreamBoundId
      ? "setting"
      : streamsRead && input.streams.length === 1
        ? "only-key"
        : "unknown";
  const encoderStreamId =
    encoderSource === "setting"
      ? input.defaultStreamBoundId
      : encoderSource === "only-key"
        ? input.streams[0].id
        : null;

  const contenders = encoderStreamId
    ? input.upcoming.filter(
        (b) =>
          b.contentDetails?.boundStreamId === encoderStreamId &&
          b.contentDetails?.enableAutoStart === true,
      )
    : [];
  // A live broadcast only settles the question when the encoder is feeding *it* — that is, when
  // it is bound to the encoder's key. A channel streaming from a second encoder on another key
  // has a broadcast on air and an upcoming one that still airs the moment OBS starts, and
  // treating every live broadcast as a blocker used to suppress exactly that row.
  const blocking = encoderStreamId
    ? input.active.filter(
        (b) => b.contentDetails?.boundStreamId === encoderStreamId,
      )
    : [];
  const onAir = blocking.length > 0;
  const appCreatedIds = input.appCreatedIds ?? EMPTY_IDS;
  // The soonest airs first (Omar's channel, 2026-12-10). When the soonest is one this app made and
  // it starts strictly before the others (a preset press's broadcast beside a later one), that is
  // said as information, not as "two could air" (QA of #121, UX 2). A tie, or a soonest this app
  // did not make, stays contested.
  const firstAirs = !onAir && contenders.length > 1 ? airsFirst(contenders, appCreatedIds) : null;
  // Two things can be genuinely undecidable: several upcoming broadcasts on the encoder's key,
  // and several broadcasts already live at once (a missed transition, or a simulcast). Both
  // leave more than one row marked, and the marker means nothing unless the panel says why.
  const contested = (!onAir && contenders.length > 1 && firstAirs === null) || input.active.length > 1;
  const entries: BroadcastListEntry[] = [
    ...input.active.map(
      (b): BroadcastListEntry => ({
        ...base(b, input.streams, appCreatedIds),
        isLive: true,
        willAir: true,
        // On air is the answer, not a leftover, whoever made it.
        leftover: false,
        reason:
          input.active.length > 1
            ? "On air now, and so is another broadcast. Only one is the encoder's."
            : "On air now. Viewers are watching this.",
      }),
    ),
    ...input.upcoming.map((b): BroadcastListEntry => {
      const row = base(b, input.streams, appCreatedIds);
      const qualifies =
        !onAir &&
        encoderStreamId !== null &&
        row.boundStreamId === encoderStreamId &&
        row.autoStart &&
        (firstAirs === null || row.id === firstAirs.first.id);
      const later = contenders.length - 1;
      return {
        ...row,
        isLive: false,
        willAir: qualifies,
        leftover: isLeftover(row, encoderStreamId),
        reason: firstAirs && row.id !== firstAirs.first.id && row.boundStreamId === encoderStreamId && row.autoStart
          ? `On “${isolate(row.boundStreamTitle)}”, the encoder's key, with auto-start on, but “${isolate(firstAirs.first.snippet?.title ?? firstAirs.first.id)}” starts sooner and airs first. This one stays for later.`
          : !qualifies
          ? whyNot(row, encoderStreamId, onAir)
          : firstAirs
            ? `On “${isolate(row.boundStreamTitle)}”, the encoder's key, with auto-start on. It starts first when the encoder does; ${later === 1 ? "the later broadcast" : `${later} later broadcasts`} on this key stay${later === 1 ? "s" : ""} for later.`
          : contenders.length > 1
            ? `Competing for “${isolate(row.boundStreamTitle)}” with ${contenders.length - 1} other auto-start broadcast${contenders.length === 2 ? "" : "s"}. Only one airs.`
            : `On “${isolate(row.boundStreamTitle)}”, the encoder's key, with auto-start on. It starts when the encoder does.`,
      };
    }),
  ];

  // Live first, then the one that will air, then soonest — the order the operator's eye should
  // travel. A row with no scheduled start sorts last: it is the least identifiable, not the most
  // imminent.
  entries.sort(
    (a, b) =>
      Number(b.isLive) - Number(a.isLive) ||
      Number(b.willAir) - Number(a.willAir) ||
      startKey(a).localeCompare(startKey(b)),
  );

  const winners = entries.filter((e) => e.willAir);
  return {
    entries,
    encoderStreamId,
    encoderStreamTitle: encoderStreamId
      ? encoderName(input.streams, encoderStreamId)
      : null,
    encoderSource,
    contested,
    air: airOf({ entries, blocking, contenders, encoderStreamId, upcomingRead, firstAirs }),
    verdict: firstAirs
      ? `“${isolate(firstAirs.first.snippet?.title ?? firstAirs.first.id)}” airs first when the encoder starts; ${firstAirs.later
          .map((b) => `“${isolate(b.snippet?.title ?? b.id)}”`)
          .join(", ")} ${firstAirs.later.length === 1 ? "stays" : "stay"} for later.`
      : verdictFor({
      live: winners.filter((w) => w.isLive),
      upcoming: winners.filter((w) => !w.isLive),
      encoderLabel: encoderName(input.streams, encoderStreamId),
      encoderSource,
      streamCount: streamsRead ? input.streams.length : null,
      danglingId: dangling ? input.defaultStreamBoundId : null,
    }),
  };
}

/**
 * Upcoming, on the encoder's key, and not ours (PRD-18). With the key unknown nothing is "on the
 * key", so nothing is a leftover. Calling every foreign broadcast one would be a guess.
 */
function isLeftover(
  row: Omit<BroadcastListEntry, "isLive" | "willAir" | "reason" | "leftover">,
  encoderStreamId: string | null,
): boolean {
  return encoderStreamId !== null && row.boundStreamId === encoderStreamId && !row.appCreated;
}

/**
 * The compact answer a Companion key holds: what airs if OBS starts now. The same facts the rows
 * and the verdict are built from, reduced to one state.
 */
function airOf(v: {
  entries: BroadcastListEntry[];
  blocking: youtube_v3.Schema$LiveBroadcast[];
  contenders: youtube_v3.Schema$LiveBroadcast[];
  encoderStreamId: string | null;
  upcomingRead: boolean;
  firstAirs: FirstAirs | null;
}): AirSnapshot {
  const named = (b: youtube_v3.Schema$LiveBroadcast) => ({ id: b.id ?? null, title: b.snippet?.title ?? b.id ?? null });
  const leftovers: AirLeftover[] | null = v.upcomingRead
    ? v.entries
        .filter((e) => e.leftover)
        .sort((a, b) => Number(b.autoStart) - Number(a.autoStart))
        .map((e) => ({
          id: e.id,
          title: e.title,
          privacyStatus: e.privacyStatus,
          autoStart: e.autoStart,
          scheduledStartTime: e.scheduledStartTime ?? null,
        }))
    : null;
  if (v.blocking.length > 0) return { state: "on-air", ...named(v.blocking[0]), leftovers };
  // With the encoder's key unknown, a live broadcast elsewhere proves nothing about what OBS
  // would air; with the upcoming list unread, neither does its absence.
  if (v.encoderStreamId === null || !v.upcomingRead) {
    return { state: "unknown", id: null, title: null, leftovers };
  }
  if (v.firstAirs) {
    return { state: "will-air", ...named(v.firstAirs.first), leftovers, later: v.firstAirs.later.map(named) };
  }
  if (v.contenders.length > 1) return { state: "contested", id: null, title: null, leftovers };
  if (v.contenders.length === 1) return { state: "will-air", ...named(v.contenders[0]), leftovers };
  return { state: "nothing", id: null, title: null, leftovers };
}

interface FirstAirs {
  first: youtube_v3.Schema$LiveBroadcast;
  later: youtube_v3.Schema$LiveBroadcast[];
}

/**
 * The one of several auto-start broadcasts on the encoder's key that airs first, when it is one
 * this app made and starts strictly before every other; null otherwise (see listWhatWillAir).
 */
function airsFirst(contenders: youtube_v3.Schema$LiveBroadcast[], appCreatedIds: ReadonlySet<string>): FirstAirs | null {
  const at = (b: youtube_v3.Schema$LiveBroadcast) => Date.parse(b.snippet?.scheduledStartTime ?? "");
  if (contenders.some((b) => !Number.isFinite(at(b)))) return null;
  const sorted = [...contenders].sort((a, b) => at(a) - at(b));
  const [first, next] = sorted;
  if (!appCreatedIds.has(first.id ?? "") || !(at(first) < at(next))) return null;
  return { first, later: sorted.slice(1) };
}

/** The name to call the encoder's key by in copy, falling back to its raw id. */
function encoderName(streams: StreamInfo[], id: string | null): string {
  if (!id) return "the encoder's key";
  return streams.find((s) => s.id === id)?.title ?? id;
}

/** The disqualifying fact, most decisive first — an operator fixes one thing at a time. */
function whyNot(
  row: Omit<BroadcastListEntry, "isLive" | "willAir" | "reason" | "leftover">,
  encoderStreamId: string | null,
  onAir: boolean,
): string {
  // A broadcast already on air is the answer; a waiting one cannot take the encoder from it.
  if (onAir) return "Waiting. The encoder is feeding the broadcast on air.";
  if (!row.boundStreamId)
    return "No stream key, so no encoder can feed it.";
  // With no encoder key known, "not the right key" would be an accusation the app cannot
  // support. Say what is actually true — it is attached to *a* key, and nobody said which one
  // matters — so the operator fixes the setting rather than the broadcast.
  if (encoderStreamId === null)
    return `On “${isolate(row.boundStreamTitle)}”${row.autoStart ? ", auto-start on" : ", auto-start off"}. The app doesn't know if that is the encoder's key.`;
  if (row.boundStreamId !== encoderStreamId)
    return `On “${isolate(row.boundStreamTitle)}”, not the encoder's key.`;
  return "On the encoder's key, but auto-start is off. It waits for someone to press Go live.";
}

/** The list's headline answer, stated rather than left to be inferred from a highlight. */
function verdictFor(v: {
  live: BroadcastListEntry[];
  upcoming: BroadcastListEntry[];
  encoderLabel: string;
  encoderSource: WillAirResult["encoderSource"];
  /** Null when the keys were not read. */
  streamCount: number | null;
  danglingId: string | null;
}): string {
  // Already airing settles it, whatever the app does or does not know about ingestion keys.
  if (v.live.length > 1)
    // Never "stop the encoder": the app cannot tell which encoder feeds which broadcast, and
    // stopping the operator's own OBS ends the real show (auto-stop is on for everything this app
    // prepares). Only End stream on a broadcast named by title and id is safe advice.
    return `${v.live.length} broadcasts are on air at once: ${v.live.map((w) => `“${isolate(w.title)}” (${w.id})`).join(", ")}. Only one is your show, and the app can't tell which. This app can't end them: in YouTube Studio's Live Control Room, find each one that isn't your show by title and id, and press End stream. Don't stop your encoder: with auto-stop on, that ends your show too. Go live opens Live Control Room on its Stream tab. ${STREAM_TAB_WARNING}`;
  if (v.live.length === 1) {
    const live = v.live[0];
    // A live broadcast and an upcoming one both marked means they sit on different ingestion
    // keys — the upcoming one is not waiting on the live one, and saying only "X is on air"
    // would hide the broadcast that starts the moment the operator opens OBS.
    // Present tense: it is airing, not about to. The row's own reason says what that means for
    // edits, so the verdict does not repeat it.
    if (v.upcoming.length === 0) return `On air now: “${isolate(live.title)}”.`;
    if (v.upcoming.length === 1)
      return `“${isolate(live.title)}” is on air on another stream key. Starting the encoder also airs “${isolate(v.upcoming[0].title)}”, which is on “${isolate(v.encoderLabel)}” with auto-start on.`;
    return `“${isolate(live.title)}” is on air on another stream key, and ${v.upcoming.length} upcoming broadcasts are on “${isolate(v.encoderLabel)}” with auto-start on. The encoder can feed only one, and YouTube picks which.`;
  }
  // No ingestion key at all is a different problem from not knowing which key is the encoder's,
  // and the remedy for the latter — "set the default in Settings" — is impossible here.
  if (v.streamCount === 0)
    return `This channel has no stream keys, so an encoder has nowhere to stream. This app can't create one: in YouTube Studio, Create, then Go live, opens Live Control Room, and keys are made in its Stream tab. ${STREAM_TAB_WARNING} Then set the key as the default in Settings.`;
  if (v.encoderSource === "dangling")
    return `The default stream key in Settings (“${isolate(v.danglingId)}”) is not one of this channel's ${v.streamCount} keys, so the app can't say what will air. In Settings, pick the key OBS uses.`;
  if (v.encoderSource === "unknown")
    return v.streamCount === null
      ? "No default stream key is set, so the app can't say what will air. In Settings, set the key OBS uses."
      : `This channel has ${v.streamCount} stream keys and no default, so the app can't say what will air. In Settings, set the key OBS uses.`;
  if (v.upcoming.length > 1)
    return `${v.upcoming.length} broadcasts are on “${isolate(v.encoderLabel)}” with auto-start on. The encoder can feed only one, and YouTube picks which. Delete the ones you are not using.`;
  // Test 4 round 0 (2026-12-06) measured this: three minutes of OBS on a key with nothing bound,
  // the key went active, nothing aired, and YouTube created no broadcast. The old wording said it
  // would create one, which told the operator to expect a show that never came.
  if (v.upcoming.length === 0)
    return `Nothing will air. No upcoming broadcast is on “${isolate(v.encoderLabel)}” with auto-start on, so starting the encoder airs nothing. Prepare one first.`;
  return airing(v.upcoming[0]);
}

function airing(winner: BroadcastListEntry): string {
  return `“${isolate(winner.title)}” will air. ${winner.reason}`;
}

/** Sort key for "closest to air": no scheduled start sorts after every real timestamp. */
function startKey(e: BroadcastListEntry): string {
  return e.scheduledStartTime ?? "\uffff";
}

/** The fields every row carries, read straight off the broadcast resource. */
function base(
  b: youtube_v3.Schema$LiveBroadcast,
  streams: StreamInfo[],
  appCreatedIds: ReadonlySet<string>,
): Omit<BroadcastListEntry, "isLive" | "willAir" | "reason" | "leftover"> {
  const boundStreamId = b.contentDetails?.boundStreamId ?? null;
  return {
    id: b.id!,
    title: b.snippet?.title ?? b.id!,
    scheduledStartTime: b.snippet?.scheduledStartTime ?? null,
    privacyStatus: b.status?.privacyStatus ?? null,
    lifeCycleStatus: b.status?.lifeCycleStatus ?? null,
    boundStreamId,
    boundStreamTitle:
      streams.find((s) => s.id === boundStreamId)?.title ?? boundStreamId,
    autoStart: b.contentDetails?.enableAutoStart === true,
    appCreated: appCreatedIds.has(b.id!),
  };
}
