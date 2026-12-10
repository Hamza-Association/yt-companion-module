import {
  AIRED_LIFECYCLE_STATES,
  isolate,
  type BroadcastListEntry,
  type BroadcastListing,
  type TargetPin,
} from "@app/shared";

/**
 * The words the broadcast list is made of (spec 4.2), kept apart from the markup so they are tested
 * on their own and stay identical on Live and Broadcasts.
 *
 * Every title or key name a sentence here quotes is wrapped in Unicode isolates (spec 1.2, 12.1
 * item 15). An Arabic title inside an English sentence otherwise drags the quote marks and the
 * words after it into right-to-left order.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** "Sat 7 Dec, 19:30": a day and a 24-hour time, the shape a mosque timetable uses. */
export function stamp(iso: string): string {
  const d = new Date(iso);
  const day = d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return `${day}, ${time}`;
}

function span(ms: number): string {
  if (ms < 90 * MINUTE) return `${Math.max(1, Math.round(ms / MINUTE))} min`;
  return `${Math.round(ms / HOUR)} h`;
}

/**
 * When a broadcast is due, relative first: "In 20 min · Sat 7 Dec, 19:30". Minutes below
 * 90 minutes, hours above. A start within a minute either way is "about now".
 */
export function whenLabel(iso: string | null, now: number): string {
  if (!iso) return "No start time";
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "No start time";
  const diff = at - now;
  if (Math.abs(diff) < MINUTE) return `Starts about now · ${stamp(iso)}`;
  if (diff > 0) return `In ${span(diff)} · ${stamp(iso)}`;
  return `Due ${span(-diff)} ago · ${stamp(iso)}`;
}

export function privacyWord(privacy: string | null): string {
  switch (privacy) {
    case "public":
      return "Public";
    case "unlisted":
      return "Unlisted";
    case "private":
      return "Private";
    default:
      return "Privacy unknown";
  }
}

/** After a privacy change: the result and the broadcast — "Now unlisted: “…”". */
export function privacyChangedMessage(status: { title: string | null; privacyStatus: string | null } | null): string {
  const p = status?.privacyStatus;
  if (p !== "public" && p !== "unlisted" && p !== "private") return "Privacy changed";
  const now = `Now ${p}`;
  return status?.title ? `${now}: ${quote(status.title)}` : now;
}

/**
 * The reason shown on a live row. One broadcast on air: what that means for edits, and nothing
 * the verdict already said. Several at once: the server's warning is the point, so it stays.
 */
export function liveRowReason(entry: BroadcastListEntry, liveCount: number): string {
  const lead = "On air. Edits go to the live broadcast, whatever is chosen.";
  return liveCount > 1 ? `${lead} ${entry.reason}` : lead;
}

/** The parts of the pushed state that carry a broadcast's title, refreshed after every write. */
export interface PushedTitles {
  status?: { broadcastId: string | null; title: string | null } | null;
  prepared?: { id: string | null; title: string | null } | null;
  air?: { id: string | null; title: string | null } | null;
}

type Titled = { id: string; title: string };

function titled(id: string | null | undefined, title: string | null | undefined): Titled[] {
  return id && title?.trim() ? [{ id, title }] : [];
}

/**
 * The pushed titles fresher than any list: the target's (re-read after every write) and the air
 * readout's (read from YouTube with every refresh). Not the prepared one: the Made-here record
 * keeps the title it was prepared with and no YouTube read updates it, so a Studio rename would
 * lose to it (review of #118).
 */
function pushedTitles(state: PushedTitles | null | undefined): Titled[] {
  return [...titled(state?.status?.broadcastId, state?.status?.title), ...titled(state?.air?.id, state?.air?.title)];
}

/**
 * Every title the dashboard knows for a broadcast id, freshest first (tester report 4, item 6):
 * the target's and the air readout's (re-read with each write and refresh, so a Companion retitle
 * shows at once), then the list as last read, then the prepared record's (as prepared, never
 * re-read), then the titles the conflict itself carries, which is what names its broadcasts on a
 * page where the list has not been read (Presets, Schedule).
 */
export function knownTitles(
  state: PushedTitles | null | undefined,
  listed: readonly { id: string; title: string }[],
  conflictTitles?: Record<string, string> | null,
): { id: string; title: string }[] {
  return [
    ...pushedTitles(state),
    ...listed,
    ...titled(state?.prepared?.id, state?.prepared?.title),
    ...Object.entries(conflictTitles ?? {}).map(([id, title]) => ({ id, title })),
  ];
}

/**
 * The list's rows with the pushed state's newer titles on them: the list is read on demand, the
 * state after every write. Rows it does not change are returned as they were.
 */
export function freshTitles<T extends { id: string; title: string }>(rows: T[], state: PushedTitles | null | undefined): T[] {
  const pushed = pushedTitles(state);
  if (pushed.length === 0) return rows;
  let changed = false;
  const out = rows.map((row) => {
    const title = pushed.find((p) => p.id === row.id)?.title;
    if (!title || title === row.title) return row;
    changed = true;
    return { ...row, title };
  });
  return changed ? out : rows;
}

/** The titles a conflict names, quoted and isolated, with the id when the title is not known. */
export function conflictBroadcasts(
  ids: string[],
  known: { id: string; title: string }[],
): { id: string; title: string | null }[] {
  return ids.map((id) => ({ id, title: known.find((k) => k.id === id)?.title ?? null }));
}

export type VerdictTone = "will-air" | "warning";

/**
 * Warning when the app cannot name one broadcast that airs: contested, key unknown, or none. A
 * broadcast on air settles it whatever the key setting says: what airs is what is airing.
 */
export function verdictTone(listing: BroadcastListing): VerdictTone {
  if (listing.contested) return "warning";
  if (listing.entries.some((e) => e.isLive)) return "will-air";
  if (listing.encoderSource === "unknown" || listing.encoderSource === "dangling") return "warning";
  if (!listing.entries.some((e) => e.willAir)) return "warning";
  return "will-air";
}

/** The note that the key was inferred, not chosen: the channel has only the one. */
export function onlyKeyNote(listing: BroadcastListing): string | null {
  if (listing.encoderSource !== "only-key" || !listing.encoderStreamTitle) return null;
  return `Using ${quote(listing.encoderStreamTitle)}, the channel's only stream key.`;
}

export type RowMarker = "On air" | "Will air" | "Competing";

/** The one marker that says how this row relates to what airs, or null for a row that waits. */
export function rowMarker(entry: BroadcastListEntry, contested: boolean): RowMarker | null {
  if (entry.isLive) return "On air";
  if (!entry.willAir) return null;
  return contested ? "Competing" : "Will air";
}

/** Delete is never offered once a broadcast is on air or has aired: that is a recording. */
export function canDelete(entry: BroadcastListEntry): boolean {
  if (entry.isLive) return false;
  return !AIRED_LIFECYCLE_STATES.has(entry.lifeCycleStatus ?? "");
}

function quote(text: string): string {
  return `“${isolate(text)}”`;
}

function list(titles: string[]): string {
  return titles.map(quote).join(", ");
}

/** A broadcast the app has a current title for: a list row, or the target in the state push. */
export interface KnownTitle {
  id: string | null;
  title: string | null;
}

/**
 * The pinned broadcast's name. The label is the title as it read when it was pinned, and goes stale
 * the moment the broadcast is renamed (an ad-hoc update, a preset, an edit). So the title the app
 * holds now for that broadcast comes first; the label, then the id, only when it holds none.
 */
export function pinName(pin: TargetPin, ...known: Array<KnownTitle | null | undefined>): string {
  for (const k of known) if (k && k.id === pin.id && k.title?.trim()) return k.title;
  return pin.label?.trim() ? pin.label : pin.id;
}

/**
 * Where a press will land, in exactly one sentence or none (spec 4.2). The disagreement warning
 * is the more specific of the two, so it wins over the plain on-air sentence.
 */
export function whereActionsLand(
  entries: BroadcastListEntry[],
  pin: TargetPin | null,
  current?: KnownTitle | null,
): string | null {
  const live = entries.filter((e) => e.isLive);
  if (pin) {
    const pinned = entries.find((e) => e.id === pin.id);
    // The pushed state is refreshed on a timer and after every write; the list only when read.
    const name = pinName(pin, current, pinned);
    if (!pinned) {
      return `You chose ${quote(name)}, which is gone. Edits go to the broadcast the app picks.`;
    }
    if (live.length > 0 && !pinned.isLive) {
      const verb = live.length === 1 ? "is" : "are";
      return `You chose ${quote(name)}, but ${list(live.map((e) => e.title))} ${verb} on air. Edits go to the live broadcast until it ends.`;
    }
    const airing = entries.filter((e) => e.willAir && !e.isLive);
    if (live.length === 0 && airing.length > 0 && !pinned.willAir) {
      return `You chose ${quote(name)}, but ${list(airing.map((e) => e.title))} ${airing.length === 1 ? "is" : "are"} what will air. Editing ${quote(name)} won't change what viewers see.`;
    }
  }
  if (live.length > 0) {
    return "You are on air. Edits go to the live broadcast until it ends.";
  }
  return null;
}

/** What the list says while the API switch is off — and where actions will go once it is on. */
export function pausedLines(pin: TargetPin | null, manage: boolean, known?: KnownTitle | null): [string, string] {
  const what = manage ? "the channel's broadcasts" : "which broadcast will air";
  return [
    `The YouTube API is paused. Turn it on to see ${what}.`,
    pin
      ? `Once it's on, edits go to ${quote(pinName(pin, known))}.`
      : "Once it's on, edits go to the broadcast the app picks.",
  ];
}

/** After deleting the pinned broadcast: say so, never quietly pick a different one. */
export function pinClearedLine(title: string): string {
  return `${quote(title)} was the target. Edits now go to the broadcast the app picks.`;
}

/**
 * What the page says once a delete has landed. `line` is the cleared pin; `warning` is the
 * server's own sentence when YouTube deleted the broadcast but the app's bookkeeping after it
 * failed (a full disk): "Made here" may still list it, or a waiting title was not cleared. The
 * delete worked, so it is not reported as a failure, but it is never dropped either.
 */
export interface DeleteAftermath {
  line: string | null;
  warning: string | null;
}

export function deleteAftermath(title: string, res: { pinCleared: boolean; warning?: string }): DeleteAftermath | null {
  const line = res.pinCleared ? pinClearedLine(title) : null;
  const warning = res.warning?.trim() || null;
  return line || warning ? { line, warning } : null;
}

/** The aftermath as one sentence, for a screen reader announcement. */
export function aftermathText(aftermath: DeleteAftermath | null): string | null {
  if (!aftermath) return null;
  return [aftermath.line, aftermath.warning].filter(Boolean).join(" ") || null;
}

/** The radio label: title plus the markers, so a screen reader hears the row's standing. */
export function rowAccessibleName(entry: BroadcastListEntry, contested: boolean, pinned: boolean): string {
  const parts = [entry.title];
  const marker = rowMarker(entry, contested);
  if (pinned) parts.push("Target");
  if (marker) parts.push(marker);
  if (entry.leftover) parts.push("Not made here");
  return parts.join(", ");
}
