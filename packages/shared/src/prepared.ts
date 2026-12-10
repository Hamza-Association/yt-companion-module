/**
 * "Is tonight's broadcast ready?" — answered from the ownership record alone (PRD-16 §2, issue 063).
 *
 * The list of broadcasts this app created is already persisted (issue 062) and already the only
 * thing that knows which broadcasts are ours. This turns that list into the one sentence a
 * Companion key can show and a dashboard can print: which broadcast is next, and whether the
 * encoder will actually reach it.
 *
 * Free, deliberately. Nothing here asks YouTube anything — it reads the record — so the answer can
 * ride the same state push as everything else and a key can hold it without spending quota to.
 * The trade is that the metadata is a snapshot of what was asked for at insert, never a mirror of
 * the channel; the sweep (issue 064) is what reconciles the record with reality.
 */
import type { PreparedBroadcast } from "./schema.js";
import { isAutoStartMint, orderForAir, type SharedKeyPolicy } from "./airOrder.js";
import { PREPARED_GLOSSARY, type PreparedState, type PreparedTerm } from "./glossary.js";
import type { AirSnapshot } from "./air.js";
import { isolate } from "./bidi.js";

/**
 * How long after its slot an unused broadcast stops being tonight's show and becomes a leftover.
 *
 * The sweep's window (issue 064), and it lives here so the two agree by construction: a readout
 * that still called a broadcast "prepared" after the sweep had decided it was a leftover — or,
 * worse, the other way round — would be a lamp disagreeing with the thing it reports on.
 */
export const RETIRE_GRACE_MS = 12 * 60 * 60 * 1000;

/**
 * The prepared-broadcast answer, with the glossary's words already attached — the same shape the
 * ingestion readout uses, and for the same reason: the Companion module is bundled standalone and
 * cannot import this glossary at runtime, so the copy travels with the state instead of being
 * re-written on the other side.
 */
export interface PreparedReadout extends PreparedTerm {
  state: PreparedState;
  /** The broadcast this is about, or null when nothing is prepared. */
  id: string | null;
  title: string | null;
  /** The public link, ready to read off a key or copy out of the dashboard. */
  watchUrl: string | null;
  scheduledStartTime: string | null;
  /** The ingestion key it is bound to; null is precisely the `unbound` state. */
  streamId: string | null;
  /**
   * The broadcast the air readout says the encoder airs first, when that is not this one
   * (`airsFirst`, `nextAfter`). Null otherwise, and whenever the air readout names none.
   */
  airsFirst: { id: string; title: string | null } | null;
}

/** The part of the air readout this reads: what airs when the encoder starts on its key. */
export type PreparedAirView = Pick<AirSnapshot, "state" | "id" | "title">;

/**
 * Reduces the ownership record to the next broadcast still standing, and says whether it is bound.
 *
 * Standing means: this app made it, it has not been on air, this app has not retired it, and the
 * sweep would not retire it either — both its slot and its own creation have to be past the grace
 * window, and an undated record never ages out at all. Aired records are excluded because
 * the question has moved on — the on-air lamp answers it from then, and a "prepared" key still lit
 * through the service is one more surface showing yesterday's news.
 *
 * "Next" is the broadcast going to air, in the target's own order (airOrder.ts), so the readout and
 * the next Companion press name the same one. Being bound decides only between starts about as close
 * to now (within the tie window in Settings, airOrder's cluster):
 * the unbound broadcast an hour from now is the one that will fail, and reporting the tidy one
 * behind it would hide exactly the fault this readout exists to show.
 */
export function summarizePrepared(
  records: PreparedBroadcast[],
  nowMs: number,
  /**
   * The default stream key in Settings: between two bound shows about as close to now, the one on
   * this key is the one the encoder feeds. Null or absent skips that preference.
   */
  defaultStreamId?: string | null,
  /** The tie window in Settings, in ms (`tieWindowMs`), as the target ranks with it. */
  tieWindow?: number,
  /** The shared-key policy in Settings (`sharedKeyPolicyOf`), as the target ranks with it. */
  policy?: SharedKeyPolicy,
  /**
   * The ids YouTube last reported with auto-start off (the cache's `autoStartOff`), as the target
   * reads them: a set-aside record ranks behind the ones that start with OBS. Absent: none.
   */
  autoStartOff?: Iterable<string> | null,
  /**
   * The air readout (what airs when the encoder starts on the default key). When it names another
   * broadcast, green would say "start the encoder" over a show that is not the one airing.
   * Null or absent (API paused, not read yet): only the keys are checked.
   */
  air?: PreparedAirView | null,
): PreparedReadout {
  const standing = (records ?? []).filter((r) => isStanding(r, nowMs));
  const off = new Set(autoStartOff ?? []);
  const next = orderForAir(
    standing,
    (r) => {
      const startMs = Date.parse(r.scheduledStartTime ?? "");
      const createdMs = Date.parse(r.createdAt);
      // The target's own mint test, from the record's creation time: a broadcast prepared moments
      // before its start is the one YouTube is about to air, here as in pickUpcoming.
      return {
        startMs,
        createdMs,
        key: r.streamId,
        bound: r.streamId !== null,
        mint: isAutoStartMint(startMs, createdMs, nowMs),
        autoStart: off.has(r.id) ? false : undefined,
      };
    },
    nowMs,
    defaultStreamId ?? null,
    tieWindow,
    policy,
  )[0];
  if (!next) return { state: "none", ...PREPARED_GLOSSARY.none, ...empty() };
  // First against the key the press asked for: a bind that landed elsewhere is the press's own
  // fault (a record from before the intended key was kept has nothing to compare with, so its bind
  // is trusted). Then against the encoder: the default key, and what the air readout says airs
  // when the encoder starts on it (tester report 4, item 3). A broadcast made for the Vertical key
  // on purpose is no longer green: green says "start the encoder", and the encoder does not air it.
  const def = defaultStreamId ?? null;
  const other = air && (air.state === "will-air" || air.state === "on-air") && air.id && air.id !== next.id ? air : null;
  const state: PreparedState = !next.streamId
    ? "unbound"
    : next.intendedStreamId && next.streamId !== next.intendedStreamId
      ? "otherKey"
      : def && next.streamId !== def
        ? other
          ? "airsFirst"
          : "notEncoderKey"
        : other
          ? "nextAfter"
          : "prepared";
  const term = PREPARED_GLOSSARY[state];
  const airsFirst = other && (state === "airsFirst" || state === "nextAfter") ? { id: other.id!, title: other.title } : null;
  return {
    state,
    ...term,
    meaning: airsFirst ? airsFirstMeaning(state, airsFirst.title ?? airsFirst.id, other!.state === "on-air") : term.meaning,
    id: next.id,
    title: next.title,
    watchUrl: next.watchUrl,
    scheduledStartTime: next.scheduledStartTime,
    streamId: next.streamId,
    airsFirst,
  };
}

/** The glossary's sentence with the broadcast that airs first named, as a key and a panel show it. */
function airsFirstMeaning(state: PreparedState, title: string, live: boolean): string {
  const lead = live
    ? `“${isolate(title)}” is on air on the encoder's key.`
    : `“${isolate(title)}” airs first when the encoder starts.`;
  return state === "airsFirst"
    ? `${lead} The next broadcast this app prepared is on another key than the encoder's, so the encoder does not reach it.`
    : `${lead} The next broadcast this app prepared is on the same key and airs after it, at a later start.`;
}

function empty(): Omit<PreparedReadout, keyof PreparedTerm | "state"> {
  return { id: null, title: null, watchUrl: null, scheduledStartTime: null, streamId: null, airsFirst: null };
}

function isStanding(record: PreparedBroadcast, nowMs: number): boolean {
  if (record.airedAt !== null || record.retiredAt !== null) return false;
  // The sweep's three tests, in the sweep's order (`planSweep`), because a record this says is
  // gone while the sweep leaves it alive is a key reading "Nothing prepared" over a public link
  // still standing on the channel — and the next press makes a second one.
  const scheduled = Date.parse(record.scheduledStartTime ?? "");
  // A broadcast we cannot date is a broadcast we cannot call a leftover; the sweep never retires
  // one, so neither does this.
  if (Number.isNaN(scheduled)) return true;
  if (nowMs - scheduled < RETIRE_GRACE_MS) return true;
  // The same window measured from when we made it, because the prepare route accepts a start time
  // in the past: a broadcast created a minute ago for a slot that was yesterday is past due the
  // instant it exists, and it is precisely the one the operator just pressed for.
  const created = Date.parse(record.createdAt ?? "");
  return !Number.isNaN(created) && nowMs - created < RETIRE_GRACE_MS;
}
