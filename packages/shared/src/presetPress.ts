/**
 * What one preset press does (owner's decision, 2026-12-13): it updates the broadcast that will
 * air, or creates one when none will. One rule, shared by the server's press (ActionRunner
 * runPreset) and the "next press" readout on every push (DashboardState.nextPress), so the deck and
 * the dashboard say exactly what the next press will do.
 *
 * In order:
 *
 * 1. **Live:** the broadcast on air, when it is on this press's key, or the press has no key of its
 *    own to keep to (a Keep preset, or no key at all): never create beside it then. A press for
 *    another key leaves that show alone and goes on with rules 2+ for its own key, so the women's
 *    preset prepares the women's broadcast while the main hall is live ({@link liveTakesPress}).
 * 2. **Pinned:** the broadcast pinned on the Broadcasts page, while it is still upcoming, whenever
 *    it is scheduled, by the same key rule as rule 1: on this press's key, or the press has no key
 *    of its own, or the pin has no key. A press for another key leaves the pin alone and goes on
 *    for its own key, so the Women preset never retitles and rebinds the main hall's pinned show
 *    (seventh review of #121, item 3).
 * 3. **Made by a press:** a broadcast an earlier press created (its persisted record says so),
 *    still upcoming, made for the key this press would create on, auto-start on and within the
 *    window and 12 h of rule 4. Unbound (its bind failed), it still wins: the update binds it again
 *    (`rebindTo`), so a failed bind never makes a press create a second one, before or after a
 *    restart. Bound to another key, it was moved there on purpose (Update metadata, Studio): it is
 *    left there, and this rule skips it (ninth review of #121, item 2).
 * 4. **Waiting:** an upcoming broadcast that airs when OBS starts: bound to the key this press
 *    would create on (the preset's own key, else the default key in Settings, the key OBS uses;
 *    any key for a "Keep the broadcast's key" preset), auto-start on, scheduled no later than now +
 *    the reuse window (Settings) and no earlier than {@link STALE_OVERDUE_MS} ago. Among several,
 *    the one that airs first by {@link orderForAir}. One overdue by more than
 *    {@link AUTO_START_MINT_MS} has its start moved to now by the same update ({@link startIsOverdue}).
 * 5. **No key to create with** (no default key, and the preset has none): the target every other
 *    edit lands on, as presses did before they created; with none, `create`, which the server
 *    refuses for want of a key.
 * 6. **Otherwise create** a new broadcast, starting now, the way prepare does.
 *
 * Each preset reads with its own keys ({@link pressSpecOf}): the server for the press, and the
 * state push for each preset (`presetPress`), so the dashboard expects what the server decides.
 * `nextPress` reads as a preset on the default key would (Companion's readout).
 *
 * So a press never touches Friday's broadcast whose link is already shared, a broadcast on another
 * key, one set aside (auto-start off) or an old leftover: the one it creates is sooner, so it airs
 * first, and the later one stays as it was.
 *
 * Only preset presses follow this. Every other edit (Update metadata, the privacy keys, Undo) still
 * lands on the target (`resolveTarget`) and never creates.
 */
import {
  AUTO_START_MINT_MS,
  DEFAULT_SHARED_KEY_POLICY,
  DEFAULT_TIE_WINDOW_MS,
  STALE_OVERDUE_MS,
  isAutoStartMint,
  orderForAir,
  type SharedKeyPolicy,
} from "./airOrder.js";
import { isolate } from "./bidi.js";

/** The reuse window when Settings has none saved: two hours. */
export const DEFAULT_REUSE_WINDOW_MINUTES = 120;
/** The window's range in Settings, in whole minutes: none, up to a day. */
export const REUSE_WINDOW_MIN_MINUTES = 0;
export const REUSE_WINDOW_MAX_MINUTES = 1440;

/** Whether `minutes` is a reuse window Settings can hold: whole minutes, 0 to 1440. */
export function isReuseWindowMinutes(minutes: unknown): minutes is number {
  return (
    typeof minutes === "number" &&
    Number.isInteger(minutes) &&
    minutes >= REUSE_WINDOW_MIN_MINUTES &&
    minutes <= REUSE_WINDOW_MAX_MINUTES
  );
}

/**
 * The reuse window saved in Settings, in ms, read the one way the press and the readout read it.
 * Absent or unusable, it is the default.
 */
export function reuseWindowMs(defaults: { reuseWindowMinutes?: number | null } | null | undefined): number {
  const minutes = defaults?.reuseWindowMinutes;
  return (isReuseWindowMinutes(minutes) ? minutes : DEFAULT_REUSE_WINDOW_MINUTES) * 60_000;
}

/** What the rule reads off an upcoming broadcast, whichever list it came from. */
export interface PressBroadcast {
  id: string;
  title: string | null;
  /** Scheduled start in ms; NaN when there is none. */
  startMs: number;
  /** When it was made, in ms; NaN when unknown. */
  createdMs: number;
  /** The stream key it is bound to, or null. */
  key: string | null;
  /** A key is attached (bound, or YouTube reports it ready or testing). */
  bound: boolean;
  /** Starts on its own when OBS starts on its key. False only when known to be off. */
  autoStart: boolean;
}

/** A broadcast on air, as the press rule reads it. */
export interface PressLive {
  id: string;
  title: string | null;
  /** The key it is on; unknown counts as this press's. */
  key?: string | null;
}

export interface PressFacts {
  /** The broadcast on air (the target's pick, when several are), or null when nothing is. */
  live: PressLive | null;
  /**
   * Every broadcast on air, when known. With shows live on two keys at once, the press takes the
   * one on its own key, not only the target's pick (thirteenth review of #121); see
   * {@link liveForPress}. Left out: `live` alone.
   */
  lives?: readonly PressLive[];
  /** The channel's upcoming broadcasts. */
  upcoming: readonly PressBroadcast[];
  /** The broadcast pinned on the Broadcasts page, or null. */
  pinnedId: string | null;
  /** The default stream key in Settings (the key OBS uses), or null when none is set. */
  defaultKey: string | null;
  /**
   * The key this press would create on: the preset's own (`presetKeyForNew`), else the default
   * key. Left out (the readout, which names no preset), it is the default key.
   */
  pressKey?: string | null;
  /**
   * A "Keep the broadcast's key" preset: a broadcast waiting on any key may be reused (rule 4),
   * ranked with the default key first in a tie. It still creates on `pressKey` (the default key).
   */
  anyKey?: boolean;
  /**
   * The target every other edit lands on (`resolveTarget`'s pick from the same lists), or null.
   * Only a press with no key to create with lands there (rule 5).
   */
  target?: { id: string; title: string | null } | null;
  /**
   * Broadcasts earlier presses created that have not aired or gone (the app's persisted records),
   * newest first, each with the key its create meant to bind. Rule 3: the one made for this
   * press's key wins, bound or not, while within reach (auto-start, the window, 12 h).
   */
  made?: readonly { id: string; key: string | null }[];
  /** The reuse window in Settings, in ms ({@link reuseWindowMs}). */
  reuseWindowMs: number;
  nowMs: number;
  /** The tie window and shared-key policy in Settings, as the target ranks with them. */
  tieWindow?: number;
  policy?: SharedKeyPolicy;
}

/** Why a press updates the broadcast it does. */
export type PressWhy = "live" | "pinned" | "waiting" | "target";

/** The keys one preset's press reads with (see {@link PressFacts}). */
export interface PressSpec {
  /** The key it would create on, and reuses on: its own, else the default key. */
  pressKey: string | null;
  /** "Keep the broadcast's key": it reuses a broadcast waiting on any key. */
  anyKey: boolean;
}

/**
 * The keys a preset's press reads with: its own stream key, else the default key; a Keep preset
 * reuses on any key and creates on the default key (a new broadcast has no key to keep). Null
 * (no preset named) reads as a preset on the default key. The server's press and the state push
 * both read through this, so they always decide with the same key.
 */
export function pressSpecOf(
  preset: { keepStream?: boolean; streamBoundId?: string | null } | null | undefined,
  defaultKey: string | null,
): PressSpec {
  if (preset?.keepStream) return { pressKey: defaultKey, anyKey: true };
  return { pressKey: preset?.streamBoundId ?? defaultKey, anyKey: false };
}

export type PressDecision =
  | {
      action: "update";
      id: string;
      title: string | null;
      why: PressWhy;
      /** Its start is overdue ({@link startIsOverdue}): the update moves it to now (rules 3 and 4). */
      moveStart: boolean;
      /** A broadcast a press made that is not on its key (its bind failed): bind it to this. */
      rebindTo?: string;
    }
  | {
      action: "create";
      /**
       * The broadcast waiting on this press's key that it passed over, and why, when there is one:
       * the operator is told why the press creates beside it (QA of #121, UX 1). See {@link createNote}.
       */
      passedOver?: PassedOver;
    };

/** A broadcast on the press's key that the press did not reuse, and why (see {@link createNote}). */
export interface PassedOver {
  title: string | null;
  /** Starts after the reuse window; more than 12 hours past its start; auto-start off. */
  reason: "later" | "overdue" | "autoStartOff";
  startMs: number;
  reuseWindowMs: number;
  nowMs: number;
}

/**
 * Whether `decision` leans on a list YouTube cut short by paging (more broadcasts than one read
 * pages through), so the part not read could change it: then the press refuses and the readout says
 * not known, both by this rule (twelfth review of #121, item 1). A pinned broadcast that was found,
 * or one a press made (read by id when no list shows it), stands whatever the rest holds; the live
 * show stands when the active list was read whole. Anything else (one waiting, the target, a
 * create) could be wrong: a sooner one, or the one to reuse, may be on the part not read.
 */
export function pressLeansOnCutList(
  decision: PressDecision,
  complete: { active: boolean; upcoming: boolean },
  madeIds: readonly string[],
): boolean {
  if (complete.active && complete.upcoming) return false;
  if (decision.action === "update") {
    if (decision.why === "pinned" || madeIds.includes(decision.id)) return false;
    if (decision.why === "live") return !complete.active;
  }
  return true;
}

/**
 * The broadcast on air a press reads (rule 1): with shows live on several keys, the one on the key
 * this press creates on, else one whose key is not known; else, and for a Keep press or one with
 * no key, the target's pick (`live`),
 * as before (thirteenth review of #121). A press for a key with no show on air reads the target's
 * pick, which then leaves it alone ({@link liveTakesPress}).
 */
export function liveForPress(f: Pick<PressFacts, "live" | "lives" | "defaultKey" | "pressKey" | "anyKey">): PressLive | null {
  const key = pressKeyOf(f);
  if (f.lives && f.anyKey !== true && key !== null) {
    const mine = f.lives.find((l) => l.key === key);
    if (mine) return mine;
    // One whose key is not known may be on this key: it takes the press (liveTakesPress), so it
    // comes before the target's pick on another key, which would leave the press to create beside
    // it (fifteenth review of #121, item 3).
    const unknown = f.lives.find((l) => l.key == null);
    if (unknown) return unknown;
  }
  return f.live ?? f.lives?.[0] ?? null;
}

/**
 * Whether a broadcast the press would otherwise have to take (the live one, rule 1; the pinned one,
 * rule 2) takes it: it is on the press's key, or the press has none of its own to keep to (a Keep
 * preset, or no key at all), or the broadcast's key is not known. A press for another key never
 * writes over another key's show (sixth review of #121, item 3; seventh, item 3).
 */
export function liveTakesPress(
  b: { key?: string | null } | null | undefined,
  f: Pick<PressFacts, "defaultKey" | "pressKey" | "anyKey">,
): boolean {
  if (!b) return false;
  const key = pressKeyOf(f);
  return f.anyKey === true || key === null || b.key == null || b.key === key;
}

/** The key a press would create on, and the one rule 4 reuses on (see {@link PressFacts.pressKey}). */
export function pressKeyOf(f: Pick<PressFacts, "defaultKey" | "pressKey">): string | null {
  return f.pressKey !== undefined ? f.pressKey : f.defaultKey;
}

/**
 * Whether `b` starts when OBS does and in time for a press to reuse it: auto-start on, scheduled no
 * later than now + the reuse window and no earlier than {@link STALE_OVERDUE_MS} ago. Rules 3 and 4.
 */
/**
 * Whether a press moves this start to now: only when it is overdue by more than the auto-start
 * mint window ({@link AUTO_START_MINT_MS}, 5 minutes), the window airOrder already treats as "now"
 * for a broadcast just made. A start only just past (a press seconds or minutes after a create)
 * is left as it is, and nothing says it moved (coordinator, after the QA walkthrough of #121).
 */
export function startIsOverdue(startMs: number, nowMs: number): boolean {
  return Number.isFinite(startMs) && nowMs - startMs > AUTO_START_MINT_MS;
}

function inReach(b: PressBroadcast, f: Pick<PressFacts, "reuseWindowMs" | "nowMs">): boolean {
  if (b.autoStart === false) return false;
  if (!Number.isFinite(b.startMs)) return false;
  return b.startMs <= f.nowMs + f.reuseWindowMs && b.startMs >= f.nowMs - STALE_OVERDUE_MS;
}

/** Whether `b` is a broadcast a press may reuse under rule 4 (see the module note). */
export function reusable(
  b: PressBroadcast,
  f: Pick<PressFacts, "defaultKey" | "pressKey" | "anyKey" | "reuseWindowMs" | "nowMs">,
): boolean {
  if (!b.bound) return false;
  if (!f.anyKey) {
    const key = pressKeyOf(f);
    if (key === null || b.key !== key) return false;
  }
  return inReach(b, f);
}

/** The one decision: update the live, the pinned or the waiting broadcast, else create. */
export function decidePress(f: PressFacts): PressDecision {
  const live = liveForPress(f);
  if (live && liveTakesPress(live, f)) {
    return { action: "update", id: live.id, title: live.title, why: "live", moveStart: false };
  }
  const pinned = f.pinnedId ? f.upcoming.find((b) => b.id === f.pinnedId) : undefined;
  if (pinned && liveTakesPress(pinned, f)) return { action: "update", id: pinned.id, title: pinned.title, why: "pinned", moveStart: false };
  const key = pressKeyOf(f);
  for (const m of f.made ?? []) {
    if (key === null || m.key !== key) continue;
    const mine = f.upcoming.find((b) => b.id === m.id);
    // Unbound (its bind may have failed): the update binds it. On another key: moved there on
    // purpose, so not this key's any more. Still within reach, as rule 4.
    if (!mine || !inReach(mine, f) || (mine.key !== null && mine.key !== key)) continue;
    return {
      action: "update",
      id: mine.id,
      title: mine.title,
      why: "waiting",
      moveStart: startIsOverdue(mine.startMs, f.nowMs),
      ...(mine.bound && mine.key === key ? {} : { rebindTo: key }),
    };
  }
  const candidates = f.upcoming.filter((b) => reusable(b, f));
  const [first] = orderForAir(
    candidates,
    (b) => ({
      startMs: b.startMs,
      createdMs: b.createdMs,
      key: b.key,
      bound: b.bound,
      mint: isAutoStartMint(b.startMs, b.createdMs, f.nowMs),
      autoStart: b.autoStart,
    }),
    f.nowMs,
    f.anyKey ? f.defaultKey : key,
    f.tieWindow ?? DEFAULT_TIE_WINDOW_MS,
    f.policy ?? DEFAULT_SHARED_KEY_POLICY,
  );
  if (!first) {
    if (key === null && f.target) {
      return { action: "update", id: f.target.id, title: f.target.title, why: "target", moveStart: false };
    }
    const passedOver = passedOverIn(f, key);
    return passedOver ? { action: "create", passedOver } : { action: "create" };
  }
  return { action: "update", id: first.id, title: first.title, why: "waiting", moveStart: startIsOverdue(first.startMs, f.nowMs) };
}

/**
 * The soonest broadcast on the key this press creates on (any key for a Keep press) that it did not
 * reuse, and why: out of reach (the reuse window, 12 hours late) or auto-start off. Null when none.
 */
function passedOverIn(f: PressFacts, key: string | null): PassedOver | null {
  const onKey = f.upcoming
    .filter((b) => b.bound && (f.anyKey === true || (key !== null && b.key === key)) && Number.isFinite(b.startMs))
    .sort((a, b) => a.startMs - b.startMs);
  for (const b of onKey) {
    const reason: PassedOver["reason"] | null =
      b.autoStart === false
        ? "autoStartOff"
        : b.startMs > f.nowMs + f.reuseWindowMs
          ? "later"
          : b.startMs < f.nowMs - STALE_OVERDUE_MS
            ? "overdue"
            : null;
    if (reason) return { title: b.title, reason, startMs: b.startMs, reuseWindowMs: f.reuseWindowMs, nowMs: f.nowMs };
  }
  return null;
}

/** "45 min", "5 h", "3 days": how far off a start is, said roughly. */
function roughly(ms: number): { long: string; short: string } {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 120) return { long: `${min} min`, short: `${min}m` };
  const h = Math.round(min / 60);
  if (h < 48) return { long: `${h} h`, short: `${h}h` };
  const d = Math.round(h / 24);
  return { long: `${d} days`, short: `${d}d` };
}

/** The reuse window as Settings states it, in words: "2 h", "90 min". */
function windowWords(ms: number): string {
  const min = Math.round(ms / 60_000);
  return min % 60 === 0 && min > 0 ? `${min / 60} h` : `${min} min`;
}

/**
 * Why a press creates although a broadcast waits on its key, in two lengths: `note` for the
 * dashboard ("“Friday khutbah” starts in 3 days, outside the 2 h reuse window (Settings)") and
 * `short` for a Companion key ("“Friday khutbah” in 3d"). Null for any other decision.
 */
export function createNote(decision: PressDecision | null): { note: string; short: string } | null {
  if (decision?.action !== "create" || !decision.passedOver) return null;
  const p = decision.passedOver;
  const title = p.title ?? "A broadcast";
  const named = `\u201c${isolate(title)}\u201d`;
  // `short` carries no title: it goes on a Companion key as plain text, where an Arabic title
  // comes out unshaped and a long one overflows (fifteenth review of #121, item 4).
  if (p.reason === "autoStartOff") {
    return { note: `${named} has auto-start off, so it would not start when OBS does`, short: "next no auto-start" };
  }
  if (p.reason === "overdue") {
    return { note: `${named} is more than 12 hours past its start`, short: "next 12h+ late" };
  }
  const off = roughly(p.startMs - p.nowMs);
  return {
    note: `${named} starts in ${off.long}, outside the ${windowWords(p.reuseWindowMs)} reuse window (Settings)`,
    short: `next in ${off.short}`,
  };
}

/**
 * What the next preset press will do, as every surface shows it (DashboardState.nextPress).
 * `none` is a press that would be refused or is not known: `reason` says why, in one sentence.
 */
export interface PressReadout {
  action: "update" | "create" | "none";
  /** The broadcast an update lands on; null otherwise. */
  id: string | null;
  /** Its title, when known; null otherwise. */
  title: string | null;
  /** Why an update lands there; null otherwise. */
  why: PressWhy | null;
  /** Why the press would do nothing, for `none`; null otherwise. */
  reason: string | null;
  /**
   * For a create beside a broadcast waiting on its key: why it is not reused, for the dashboard
   * (`note`) and a Companion key (`short`). Absent or null otherwise (see {@link createNote}).
   */
  note?: string | null;
  short?: string | null;
}

/**
 * What Undo says when there is nothing to undo but a preset press created a broadcast: a create is
 * not undone, the broadcast is deleted (QA of #121, UX 7).
 */
export function pressCreatedUndoHint(title: string | null): string {
  return `Nothing to undo. A preset press created \u201c${isolate(title ?? "a broadcast")}\u201d: to undo that, delete it on the Broadcasts page.`;
}

/**
 * What Undo says after a preset press landed off the target (another key's show, or one created
 * beside it): it reverts the target's earlier change, not that press, which cannot be undone here
 * (caveat rules, 2026-12-15).
 */
export function undoElsewhereHint(input: { targetTitle: string | null; label: string | null; elsewhere: string | null }): string {
  const on = input.targetTitle ? `\u201c${isolate(input.targetTitle)}\u201d` : "the target";
  // A privacy press kept the title, so "back to" the same title says nothing.
  const back = input.label && input.label !== input.targetTitle ? `, back to \u201c${isolate(input.label)}\u201d` : "";
  const press = input.elsewhere ? `on \u201c${isolate(input.elsewhere)}\u201d` : "on another broadcast";
  return `Reverts the earlier change on ${on}${back}. The last press, ${press}, can\u2019t be undone here.`;
}

export const PRESS_PAUSED = "The YouTube API is paused, so a preset press sends nothing.";
export const PRESS_NOT_KNOWN = "Not known: the channel has not been read yet, or YouTube is not answering.";
export const PRESS_CANNOT_CREATE =
  "Nothing to update, and YouTube will not let this channel create broadcasts from here, so a press is refused.";
export const PRESS_NO_KEY =
  "Nothing to update, and no default stream key to create a broadcast with: set the key OBS uses in Settings (a preset with its own key still creates).";

export function describePress(input: {
  /** The decision from the facts last read, or null when the channel has not been read. */
  decision: PressDecision | null;
  apiEnabled: boolean;
  /** The channel was read recently enough to answer (no persisting failure). */
  known: boolean;
  /** Riding mode: YouTube refuses this channel's inserts. */
  riding: boolean;
  /** The key a create would use (PressSpec.pressKey), or null when there is none. */
  createKey: string | null;
}): PressReadout {
  const none = (reason: string): PressReadout => ({ action: "none", id: null, title: null, why: null, reason });
  if (!input.apiEnabled) return none(PRESS_PAUSED);
  const d = input.decision;
  if (!input.known || !d) return none(PRESS_NOT_KNOWN);
  if (d.action === "update") return { action: "update", id: d.id, title: d.title, why: d.why, reason: null };
  if (input.riding) return none(PRESS_CANNOT_CREATE);
  if (input.createKey === null) return none(PRESS_NO_KEY);
  const why = createNote(d);
  return { action: "create", id: null, title: null, why: null, reason: null, ...(why ? { note: why.note, short: why.short } : {}) };
}
