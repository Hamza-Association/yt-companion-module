/**
 * Which broadcast is the one going to air: one rule, shared by the target (pickUpcoming), the
 * prepared readout (summarizePrepared), the off-air public-press check (namedBy) and the broadcast
 * a prepare-and-go press wakes, so they never name different broadcasts for the same moment.
 *
 * The rule, in order:
 *
 * 1. The auto-start mint ({@link isAutoStartMint}) first: YouTube made it for the session starting
 *    now. One helper decides it for every caller, or the target and the readout disagree for the
 *    five minutes after a last-minute prepare.
 * 2. Closeness to now, early and late counted the same. Shows start 10-30 minutes late, so a show
 *    20 minutes past its slot is as close as one 20 minutes ahead. The closest distance d* opens a
 *    cluster: everything within d* + the tie window (a setting, `tieWindowMinutes`: 15, 30, 45 or
 *    60 minutes, {@link DEFAULT_TIE_WINDOW_MINUTES} by default). Inside it, bound beats unbound (a stub
 *    made for 19:50 does not take the target from the bound 20:00 show), then the default stream
 *    key, then the smaller distance, then the newest. Nothing outside the cluster beats a member;
 *    the rest is ordered the same way, cluster by cluster.
 *    Under the shared-key policy `soonest` (a setting, `sharedKeyPolicy`, the default), the bound
 *    broadcasts on one key with auto-start on then take that key's places in start order, since
 *    OBS starting on the key airs the earliest ({@link soonestOnEachKey}); one more than
 *    {@link LEFTOVER_MS} overdue keeps its own place. That is the press's rule too (`judgeContest`),
 *    so a press and the target name the same broadcast. Under `refuse` closeness alone decides.
 *    Under either policy, a key's broadcasts with auto-start off (set aside) then go behind its
 *    ones with auto-start on ({@link setAsideLastOnEachKey}): OBS starting never airs them.
 * 3. Leftovers last: unbound and more than {@link LEFTOVER_MS} overdue (a stub nobody used), and
 *    anything with no start time, since nothing says when it airs. Closest first among them, the
 *    undated last (bound first between two undated ones).
 * 4. More than {@link STALE_OVERDUE_MS} overdue: after everything, there only when nothing else is.
 *
 * The earlier tiered order put every bound show running late above everything still to start, so
 * a forgotten bound TEST due 18:00 held the target from Tonight due 19:00 until 19:00, and an
 * unbound show a minute late lost to tomorrow's bound one. Plain closeness with a cluster has
 * neither fault, and still keeps a late show over tomorrow's.
 */

/** How close to air a freshly created broadcast must be to read as YouTube's auto-start mint. */
export const AUTO_START_MINT_MS = 5 * 60 * 1000;

/**
 * The tie windows Settings offers, in minutes: starts this much further from now than the closest
 * still count as "about as close" (the same slot). Every caller of {@link orderForAir} passes the
 * one saved in Settings ({@link tieWindowMs}), as it passes the default key, so the target, the
 * prepared readout, the public-press check and the prepare-and-go wake never rank differently.
 */
export const TIE_WINDOW_MINUTES = [15, 30, 45, 60] as const;
export type TieWindowMinutes = (typeof TIE_WINDOW_MINUTES)[number];

/** The tie window when Settings has none saved (a store from before the setting). */
export const DEFAULT_TIE_WINDOW_MINUTES: TieWindowMinutes = 30;

/** {@link DEFAULT_TIE_WINDOW_MINUTES} in ms: what orderForAir uses when a caller passes none. */
export const DEFAULT_TIE_WINDOW_MS = DEFAULT_TIE_WINDOW_MINUTES * 60 * 1000;

/**
 * The tie window saved in Settings, in ms, read the one way every caller reads it. Absent (no
 * settings, or a record from before the setting), it is the default.
 */
export function tieWindowMs(defaults: { tieWindowMinutes?: number | null } | null | undefined): number {
  const minutes = defaults?.tieWindowMinutes;
  return (TIE_WINDOW_MINUTES as readonly number[]).includes(minutes ?? NaN)
    ? (minutes as number) * 60 * 1000
    : DEFAULT_TIE_WINDOW_MS;
}

/**
 * The setting "Two or more prepared broadcasts on one key", as {@link orderForAir} reads it:
 * `soonest` (the default) ranks the broadcasts on one key by their start, since the earliest is the
 * one YouTube airs when OBS starts (the owner's observation, see `judgeContest` in goLive.ts);
 * `refuse` leaves them in plain closeness order, since a press then refuses to guess.
 */
export const SHARED_KEY_POLICIES = ["soonest", "refuse"] as const;
export type SharedKeyPolicy = (typeof SHARED_KEY_POLICIES)[number];

/** The shared-key policy when Settings has none saved. */
export const DEFAULT_SHARED_KEY_POLICY: SharedKeyPolicy = "soonest";

/**
 * The shared-key policy saved in Settings, read the one way every caller of {@link orderForAir}
 * reads it, as {@link tieWindowMs} reads the window. Absent or unknown, it is the default.
 */
export function sharedKeyPolicyOf(defaults: { sharedKeyPolicy?: string | null } | null | undefined): SharedKeyPolicy {
  return defaults?.sharedKeyPolicy === "refuse" ? "refuse" : DEFAULT_SHARED_KEY_POLICY;
}

/**
 * Unbound and overdue by more than this, a broadcast is a leftover: a stub nobody used. Bound and
 * overdue by more than this, it no longer counts as the soonest on its key ({@link orderForAir}).
 */
export const LEFTOVER_MS = 90 * 60 * 1000;

/** Overdue by this much or more, a broadcast is stale (the sweep's grace, RETIRE_GRACE_MS). */
export const STALE_OVERDUE_MS = 12 * 60 * 60 * 1000;

/**
 * True for the broadcast YouTube mints as an auto-start session begins: it starts within
 * {@link AUTO_START_MINT_MS} of now and was made within the same window. PRD-12 documents the mint
 * landing about a minute before air; five minutes covers clock skew and a slow refresh. With no
 * creation time, the start alone decides: a leftover from last week never starts about now.
 */
export function isAutoStartMint(startMs: number, createdMs: number, nowMs: number): boolean {
  if (!Number.isFinite(startMs) || Math.abs(startMs - nowMs) > AUTO_START_MINT_MS) return false;
  return !Number.isFinite(createdMs) || nowMs - createdMs <= AUTO_START_MINT_MS;
}

/** What the ordering reads off a broadcast, whichever list it came from. */
export interface AirCandidate {
  /** Scheduled start in ms; NaN when there is none. */
  startMs: number;
  /** When it was made, in ms; NaN when unknown. Breaks exact ties: newest wins. */
  createdMs: number;
  /** The stream key it is bound to, or null. */
  key: string | null;
  /** A key is attached (bound, or YouTube reports it ready or testing). */
  bound: boolean;
  /** YouTube minted it for an auto-start session starting now ({@link isAutoStartMint}). */
  mint: boolean;
  /**
   * Whether it starts on its own when OBS starts on its key. False only when known to be off (a
   * broadcast set aside): absent, as for a record of the app's, it counts as on.
   */
  autoStart?: boolean;
}

/**
 * Returns `items` ordered most-likely-to-air first. `view` reads each one; `defaultKey` is the
 * default stream key in Settings (null when none is set: that preference is then skipped);
 * `tieWindow` is the tie window in Settings, in ms ({@link tieWindowMs}); `policy` is the setting
 * "Two or more prepared broadcasts on one key" ({@link SharedKeyPolicy}).
 */
export function orderForAir<T>(
  items: readonly T[],
  view: (item: T) => AirCandidate,
  nowMs: number,
  defaultKey: string | null = null,
  tieWindow: number = DEFAULT_TIE_WINDOW_MS,
  policy: SharedKeyPolicy = DEFAULT_SHARED_KEY_POLICY,
): T[] {
  type Row = { item: T; c: AirCandidate; d: number };
  const rows: Row[] = items.map((item) => {
    const c = view(item);
    return { item, c, d: Number.isFinite(c.startMs) ? Math.abs(c.startMs - nowMs) : Number.POSITIVE_INFINITY };
  });
  const newest = (a: Row, b: Row) => num(b.c.createdMs) - num(a.c.createdMs);
  const closest = (a: Row, b: Row) => compare(a.d, b.d) || newest(a, b);

  const mint: Row[] = [];
  const contenders: Row[] = [];
  const leftovers: Row[] = [];
  const stale: Row[] = [];
  for (const r of rows) {
    const overdue = nowMs - r.c.startMs;
    if (r.c.mint) mint.push(r);
    else if (!Number.isFinite(r.c.startMs)) leftovers.push(r);
    else if (overdue >= STALE_OVERDUE_MS) stale.push(r);
    else if (!r.c.bound && overdue > LEFTOVER_MS) leftovers.push(r);
    else contenders.push(r);
  }

  const onDefault = (r: Row) => (defaultKey !== null && r.c.key === defaultKey ? 1 : 0);
  const bound = (r: Row) => (r.c.bound ? 1 : 0);
  const ordered: Row[] = [];
  const left = [...contenders].sort(closest);
  while (left.length > 0) {
    const reach = left[0].d + tieWindow;
    const cluster = left.filter((r) => r.d <= reach);
    ordered.push(...cluster.sort((a, b) => bound(b) - bound(a) || onDefault(b) - onDefault(a) || closest(a, b)));
    // `left` is sorted by distance, so the cluster is its first `cluster.length` rows.
    left.splice(0, cluster.length);
  }
  if (policy === "soonest") soonestOnEachKey(ordered, nowMs, newest);
  setAsideLastOnEachKey(ordered);

  return [
    ...mint.sort((a, b) => newest(a, b) || closest(a, b)),
    ...ordered,
    // Bound only breaks a tie here (two undated broadcasts): a leftover is never preferred for it.
    ...leftovers.sort((a, b) => compare(a.d, b.d) || bound(b) - bound(a) || newest(a, b)),
    ...stale.sort(closest),
  ].map((r) => r.item);
}

/**
 * Under the `soonest` policy, the broadcasts on one key go to air in start order: OBS starting on
 * the key airs the earliest (the owner's observation, `judgeContest`), so that one is the target,
 * whichever is closer to now. Each key keeps the places closeness gave its broadcasts, and only
 * who sits in them changes, earliest start first: between keys, closeness and the tie window
 * decide as before. A lecture 20 minutes late and a prayer due in 10 on one key: the lecture.
 *
 * Only bound broadcasts with auto-start on take part (one set aside does not start with OBS), and
 * not one more than {@link LEFTOVER_MS} overdue: a broadcast that never aired that long after its
 * start is not tonight's show, so it keeps its place by closeness and a press refuses while it is
 * still on the key (`judgeContest`).
 */
function soonestOnEachKey<R extends { c: AirCandidate }>(
  ordered: R[],
  nowMs: number,
  newest: (a: R, b: R) => number,
): void {
  const slots = new Map<string, number[]>();
  ordered.forEach((r, i) => {
    const { key, bound, autoStart, startMs } = r.c;
    if (key === null || !bound || autoStart === false || nowMs - startMs > LEFTOVER_MS) return;
    slots.set(key, [...(slots.get(key) ?? []), i]);
  });
  for (const at of slots.values()) {
    const byStart = at.map((i) => ordered[i]).sort((a, b) => a.c.startMs - b.c.startMs || newest(a, b));
    at.forEach((slot, j) => {
      ordered[slot] = byStart[j];
    });
  }
}

/**
 * On every key, under either policy, a broadcast set aside (auto-start off) goes behind the ones
 * with auto-start on, whatever its start: OBS starting on the key airs one of those, never it. So
 * once the operator unticks a 9:00 lecture's auto-start, as a refusal told them to, the target, the
 * readout and the press all move to the 9:30 prayer, and an off-air public press can no longer
 * reach the lecture as "prepared". As in {@link soonestOnEachKey}, the key keeps its places and
 * only who sits in them changes; a key whose broadcasts are all set aside is left as it is.
 */
function setAsideLastOnEachKey<R extends { c: AirCandidate }>(ordered: R[]): void {
  const slots = new Map<string, number[]>();
  ordered.forEach((r, i) => {
    if (r.c.key === null || !r.c.bound) return;
    slots.set(r.c.key, [...(slots.get(r.c.key) ?? []), i]);
  });
  for (const at of slots.values()) {
    const members = at.map((i) => ordered[i]);
    const on = members.filter((r) => r.c.autoStart !== false);
    if (on.length === 0 || on.length === members.length) continue;
    const reordered = [...on, ...members.filter((r) => r.c.autoStart === false)];
    at.forEach((slot, j) => {
      ordered[slot] = reordered[j];
    });
  }
}

/** Ascending, with Infinity (no start) last and two Infinities equal. */
function compare(a: number, b: number): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

const num = (ms: number) => (Number.isFinite(ms) ? ms : 0);
