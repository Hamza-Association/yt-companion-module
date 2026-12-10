/**
 * Which broadcast is the one going to air: one ordering, shared by the target (pickUpcoming), the
 * prepared readout (summarizePrepared) and the broadcast a prepare-and-go press wakes, so the
 * three never name different broadcasts for the same moment.
 *
 * Time alone gets it wrong both ways. "Earliest start" let a leftover from this afternoon win;
 * "closest to now" let a stub made for 19:50 take the target from the bound 20:00 show, and let a
 * broadcast prepared for six hours ago beat tomorrow's. Readiness alone let a broadcast days away
 * win. So the order is in tiers, each a question an operator would ask:
 *
 * 1. The auto-start mint: YouTube made it for the session starting now. It is the show.
 * 2. Running late: due at most {@link LATE_WINDOW_MS} ago, and bound to a key. Shows start
 *    10-30 minutes late; tonight's show 20 minutes past its slot is still tonight's show. Several
 *    late: the default key first (the key the encoder uses), then the most recently due.
 * 3. Still to start, within {@link AIR_HORIZON_MS}: slot by slot from the soonest start. Inside a
 *    slot ({@link SAME_SLOT_MS} from its soonest start) bound beats a stub, then the default key,
 *    then the exact start. A stub at 19:50 and the bound show at 20:00 are one slot, and the
 *    bound show is the one the encoder reaches.
 * 4. Overdue and not running late: past {@link LATE_WINDOW_MS}, or never bound. Below anything
 *    still to start inside the horizon: a stub three hours overdue is not tonight's show.
 *    Most recently due first.
 * 5. Everything else, soonest start first: days ahead, and undated last.
 * 6. More than {@link STALE_OVERDUE_MS} overdue: a leftover. Only when nothing else is there.
 */

/** How long past its slot a bound broadcast still counts as the show running late. */
export const LATE_WINDOW_MS = 90 * 60 * 1000;

/** How far ahead a start can be and still be tonight's show rather than another one's. */
export const AIR_HORIZON_MS = 24 * 60 * 60 * 1000;

/** Starts this close together are one slot: who is bound decides between them, not the minute. */
export const SAME_SLOT_MS = 15 * 60 * 1000;

/** Past its slot by more than this, a broadcast is a leftover (the sweep's grace, RETIRE_GRACE_MS). */
export const STALE_OVERDUE_MS = 12 * 60 * 60 * 1000;

/** What the ordering reads off a broadcast, whichever list it came from. */
export interface AirCandidate {
  /** Scheduled start in ms; NaN when there is none. */
  startMs: number;
  /** When it was made, in ms; NaN when unknown. Only breaks exact ties: newest wins. */
  createdMs: number;
  /** The stream key it is bound to, or null. */
  key: string | null;
  /** A key is attached (bound, or YouTube reports it ready or testing). */
  bound: boolean;
  /** YouTube minted it for an auto-start session starting now. */
  mint: boolean;
}

const Tier = { Mint: 0, Late: 1, Upcoming: 2, Overdue: 3, Later: 4, Stale: 5 } as const;
type Tier = (typeof Tier)[keyof typeof Tier];

function tierOf(c: AirCandidate, nowMs: number): Tier {
  if (c.mint) return Tier.Mint;
  // No start time sorts with the far-off ones, and last among them on purpose: nothing says when
  // it airs, so it is never the next show while anything dated is.
  if (!Number.isFinite(c.startMs)) return Tier.Later;
  const overdue = nowMs - c.startMs;
  if (overdue > STALE_OVERDUE_MS) return Tier.Stale;
  if (overdue > 0) return c.bound && overdue <= LATE_WINDOW_MS ? Tier.Late : Tier.Overdue;
  return -overdue <= AIR_HORIZON_MS ? Tier.Upcoming : Tier.Later;
}

/**
 * Returns `items` ordered most-likely-to-air first. `view` reads each one; `defaultKey` is the
 * default stream key in Settings (null when none is set: that preference is then skipped).
 */
export function orderForAir<T>(
  items: readonly T[],
  view: (item: T) => AirCandidate,
  nowMs: number,
  defaultKey: string | null = null,
): T[] {
  const rows = items.map((item) => ({ item, c: view(item) }));
  type Row = (typeof rows)[number];
  const onDefault = (r: Row) => (defaultKey !== null && r.c.key === defaultKey ? 1 : 0);
  const bound = (r: Row) => (r.c.bound ? 1 : 0);
  const newest = (a: Row, b: Row) => num(b.c.createdMs) - num(a.c.createdMs);
  const recentFirst = (a: Row, b: Row) => b.c.startMs - a.c.startMs;
  const soonestFirst = (a: Row, b: Row) => latest(a.c.startMs) - latest(b.c.startMs);

  const tiers = new Map<Tier, Row[]>();
  for (const r of rows) {
    const t = tierOf(r.c, nowMs);
    tiers.set(t, [...(tiers.get(t) ?? []), r]);
  }
  const take = (t: Tier) => tiers.get(t) ?? [];

  const mint = take(Tier.Mint).sort(
    (a, b) => newest(a, b) || Math.abs(a.c.startMs - nowMs) - Math.abs(b.c.startMs - nowMs),
  );
  const late = take(Tier.Late).sort((a, b) => onDefault(b) - onDefault(a) || recentFirst(a, b) || newest(a, b));
  const upcoming = bySlot(take(Tier.Upcoming), (a, b) =>
    bound(b) - bound(a) || onDefault(b) - onDefault(a) || soonestFirst(a, b) || newest(a, b),
  );
  const overdue = take(Tier.Overdue).sort((a, b) => recentFirst(a, b) || bound(b) - bound(a) || newest(a, b));
  const later = take(Tier.Later).sort((a, b) => soonestFirst(a, b) || bound(b) - bound(a) || newest(a, b));
  const stale = take(Tier.Stale).sort((a, b) => recentFirst(a, b) || newest(a, b));

  return [...mint, ...late, ...upcoming, ...overdue, ...later, ...stale].map((r) => r.item);
}

/** Slot by slot from the soonest start: each slot is every start within SAME_SLOT_MS of its first. */
function bySlot<R extends { c: AirCandidate }>(rows: R[], within: (a: R, b: R) => number): R[] {
  const left = [...rows].sort((a, b) => a.c.startMs - b.c.startMs);
  const out: R[] = [];
  while (left.length > 0) {
    const end = left[0].c.startMs + SAME_SLOT_MS;
    const slot = left.filter((r) => r.c.startMs <= end);
    out.push(...slot.sort(within));
    left.splice(0, slot.length);
  }
  return out;
}

const num = (ms: number) => (Number.isFinite(ms) ? ms : 0);
const latest = (ms: number) => (Number.isFinite(ms) ? ms : Number.MAX_SAFE_INTEGER);
