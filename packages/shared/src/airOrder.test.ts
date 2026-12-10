import { describe, expect, it } from "vitest";
import {
  DEFAULT_TIE_WINDOW_MINUTES,
  DEFAULT_TIE_WINDOW_MS,
  TIE_WINDOW_MINUTES,
  isAutoStartMint,
  orderForAir,
  tieWindowMs,
  type AirCandidate,
} from "./airOrder.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
/** Clock times on one evening, in ms. `AT(20)` is 20:00, `AT(20 + 23)` is 19:00 tomorrow. */
const AT = (hh: number, mm = 0) => Date.parse("2026-12-10T00:00:00.000Z") + hh * HOUR + mm * MIN;
const iso = (ms: number) => new Date(ms).toISOString().slice(11, 16);

interface B extends Partial<AirCandidate> {
  id: string;
}
const stub = (id: string, startMs: number, over: Partial<AirCandidate> = {}): B => ({
  id,
  startMs,
  key: null,
  bound: false,
  ...over,
});
const show = (id: string, startMs: number, key = "s1", over: Partial<AirCandidate> = {}): B => ({
  id,
  startMs,
  key,
  bound: true,
  ...over,
});
const view = (b: B): AirCandidate => ({
  startMs: b.startMs ?? Number.NaN,
  createdMs: b.createdMs ?? Number.NaN,
  key: b.key ?? null,
  bound: b.bound ?? false,
  mint: b.mint ?? false,
});
/**
 * The first pick, with s1 the default stream key and the default tie window (30 minutes) unless
 * said otherwise.
 */
const first = (items: B[], nowMs: number, defaultKey: string | null = "s1", windowMs = DEFAULT_TIE_WINDOW_MS) =>
  orderForAir(items, view, nowMs, defaultKey, windowMs)[0]?.id;
/** Every minute from `from` to `to`, inclusive. */
const minutes = (from: number, to: number) => {
  const out: number[] = [];
  for (let t = from; t <= to; t += MIN) out.push(t);
  return out;
};

describe("isAutoStartMint", () => {
  it("is a broadcast starting within five minutes of now, made within the last five", () => {
    expect(isAutoStartMint(AT(20), AT(19, 58), AT(19, 58))).toBe(true);
    expect(isAutoStartMint(AT(20), AT(19, 58), AT(20, 3))).toBe(true);
    expect(isAutoStartMint(AT(20), AT(19, 58), AT(20, 4))).toBe(false);
    expect(isAutoStartMint(AT(20, 6), AT(19, 58), AT(20))).toBe(false);
  });

  it("goes by the start alone when the creation time is unknown", () => {
    expect(isAutoStartMint(AT(20), Number.NaN, AT(20, 5))).toBe(true);
    expect(isAutoStartMint(Number.NaN, AT(20), AT(20))).toBe(false);
  });
});

describe("orderForAir", () => {
  it("puts the auto-start mint first, whatever else is closer", () => {
    expect(first([show("late", AT(20)), stub("mint", AT(20, 4), { mint: true })], AT(20))).toBe("mint");
  });

  // A forgotten bound TEST due 18:00 against Tonight due 19:00: closeness decides, early or late
  // alike, so TEST holds the target only while it is the closer of the two.
  it("TEST 18:00 vs Tonight 19:00: Tonight at 18:50, TEST at 18:20, Tonight on another key at 19:20", () => {
    const items = [show("test", AT(18)), show("tonight", AT(19))];
    expect(first(items, AT(18, 50))).toBe("tonight");
    expect(first(items, AT(18, 20))).toBe("test");
    expect(first([show("test", AT(18), "s1"), show("tonight", AT(19), "s2")], AT(19, 20))).toBe("tonight");
  });

  // An unbound show running late is still tonight's show, and the readout must say it is unbound
  // rather than go green on tomorrow's. Past 90 minutes and unbound it is a leftover.
  it("unbound tonight 20:00 vs bound tomorrow 19:00: tonight until 21:29, tomorrow from 21:31", () => {
    const items = [stub("tonight", AT(20)), show("tomorrow", AT(20 + 23))];
    for (const now of [AT(20, 1), AT(20, 30), AT(21, 29)]) expect(first(items, now), iso(now)).toBe("tonight");
    expect(first(items, AT(21, 31))).toBe("tomorrow");
  });

  it("stub 19:50 vs bound show 20:00: the show at every minute from 17:00 to 20:00", () => {
    const items = [stub("stub", AT(19, 50)), show("show", AT(20))];
    for (const now of minutes(AT(17), AT(20))) expect(first(items, now), iso(now)).toBe("show");
  });

  // Sixteen minutes apart is inside the default 30-minute window, so the bound show holds the
  // target from 17:00, when the stub is 16 minutes closer.
  it("stub 19:44 vs show 20:00: the show at every minute from 17:00 to 20:00 (30-minute window)", () => {
    const items = [stub("stub", AT(19, 44)), show("show", AT(20))];
    for (const now of minutes(AT(17), AT(20))) expect(first(items, now), iso(now)).toBe("show");
  });

  // At 15 minutes, sixteen apart is one minute wider than the window: at 17:00 the show is outside
  // the stub's cluster and the stub wins. From 19:45 the show is within 15 minutes of the stub's
  // distance, joins the cluster, and bound wins.
  it("stub 19:44 vs show 20:00 at 15 minutes: the stub at 17:00 and 19:44, the show from 19:45", () => {
    const items = [stub("stub", AT(19, 44)), show("show", AT(20))];
    const at15 = (now: number) => first(items, now, "s1", 15 * MIN);
    expect(at15(AT(17))).toBe("stub");
    expect(at15(AT(19, 44))).toBe("stub");
    expect(at15(AT(19, 45))).toBe("show");
    expect(at15(AT(19, 46))).toBe("show");
  });

  it("stub unbound 3 h overdue vs bound show at +4 h: the show (the stub is a leftover)", () => {
    expect(first([stub("stub", AT(17)), show("show", AT(24))], AT(20))).toBe("show");
  });

  // Main is d = now - 20:00 away, vertical 21:00 - now. Main, on the default key, wins while it is
  // within the window of vertical's distance: until 20:30 + window/2. At 30 minutes that is 20:45.
  it("main 20:00 on the default key vs vertical 21:00 on s2: main to 20:45, vertical from 20:46 (30 min)", () => {
    const items = [show("main", AT(20), "s1"), show("vertical", AT(21), "s2")];
    for (const now of minutes(AT(20), AT(20, 45))) expect(first(items, now), iso(now)).toBe("main");
    for (const now of minutes(AT(20, 46), AT(21))) expect(first(items, now), iso(now)).toBe("vertical");
  });

  // The same pair at 20:50 under each window: main is 50 minutes away, vertical 10. Only a window of
  // 40 minutes or more holds them in one slot, where the default key wins.
  it.each([
    [15, "vertical"],
    [30, "vertical"],
    [45, "main"],
    [60, "main"],
  ] as const)("main 20:00 vs vertical 21:00 at 20:50 with a %i-minute window: %s", (minutesWide, winner) => {
    const items = [show("main", AT(20), "s1"), show("vertical", AT(21), "s2")];
    expect(first(items, AT(20, 50), "s1", minutesWide * MIN)).toBe(winner);
  });

  it("a last-minute prepare is the mint for five minutes, then the default key", () => {
    const main = show("main", AT(20), "s1", { createdMs: AT(15) });
    const vertical = show("vertical", AT(20), "s2", { createdMs: AT(19, 58) });
    const withMint = (now: number) =>
      [main, vertical].map((b) => ({ ...b, mint: isAutoStartMint(b.startMs!, b.createdMs!, now) }));
    for (const now of minutes(AT(19, 58), AT(20, 3))) expect(first(withMint(now), now), iso(now)).toBe("vertical");
    expect(first(withMint(AT(20, 4)), AT(20, 4))).toBe("main");
  });

  it("keeps tonight's show, late, created or ahead, over a ready broadcast three days out", () => {
    const far = show("far", AT(20 + 72), "s2");
    for (const tonight of [show("tonight", AT(19, 40)), stub("tonight", AT(19, 40)), stub("tonight", AT(21))]) {
      expect(first([far, tonight], AT(20))).toBe("tonight");
    }
  });

  it("keeps tonight's show 20 minutes late over tomorrow's", () => {
    expect(first([show("late", AT(19, 40)), show("tomorrow", AT(20 + 10))], AT(20))).toBe("late");
  });

  it("a bound prepare-for-now from 6 h ago vs tomorrow's: the closer wins", () => {
    expect(first([show("six-ago", AT(14)), show("tomorrow", AT(20 + 18))], AT(20))).toBe("six-ago");
    expect(first([show("six-ago", AT(14)), show("tomorrow", AT(20 + 4))], AT(20))).toBe("tomorrow");
  });

  it("calls an unbound broadcast a leftover after 90 minutes, not at 90", () => {
    const far = show("far", AT(20 + 20));
    expect(first([stub("stub", AT(20) - 90 * MIN), far], AT(20))).toBe("stub");
    expect(first([stub("stub", AT(20) - 90 * MIN - 1), far], AT(20))).toBe("far");
    // Bound, it is never a leftover: only closeness counts.
    expect(first([show("late", AT(17)), show("far", AT(20 + 20))], AT(20))).toBe("late");
  });

  it("has no cliff at 24 hours: a stub at +23:59 and a bound show at +24:01 are one cluster", () => {
    expect(first([stub("stub", AT(20 + 24) - MIN), show("show", AT(20 + 24) + MIN)], AT(20))).toBe("show");
  });

  it("drops a broadcast 12 hours overdue below everything, and keeps one a moment short of it", () => {
    const far = stub("far", AT(20 + 72));
    expect(first([show("old", AT(8)), far], AT(20))).toBe("far");
    expect(first([show("old", AT(8) + 1), far], AT(20))).toBe("old");
    // Alone, it is still all there is.
    expect(first([show("old", AT(8))], AT(20))).toBe("old");
  });

  it("sorts a broadcast with no start time with the leftovers, last", () => {
    expect(first([stub("undated", Number.NaN), stub("far", AT(20 + 72))], AT(20))).toBe("far");
    expect(first([show("undated", Number.NaN), stub("leftover", AT(17))], AT(20))).toBe("leftover");
  });

  it("inside a cluster prefers bound, then the default key, then the smaller distance", () => {
    const items = [stub("stub", AT(21)), show("other-key", AT(21, 5), "s2"), show("default-key", AT(21, 10), "s1")];
    expect(orderForAir(items, view, AT(20), "s1").map((b) => b.id)).toEqual(["default-key", "other-key", "stub"]);
    expect(orderForAir(items, view, AT(20), null).map((b) => b.id)).toEqual(["other-key", "default-key", "stub"]);
  });

  it("breaks an exact tie with the newest", () => {
    const old = show("old", AT(21), "s1", { createdMs: AT(10) });
    const fresh = show("fresh", AT(21), "s1", { createdMs: AT(19) });
    expect(first([old, fresh], AT(20))).toBe("fresh");
  });

  // One test per window Settings offers: two bound shows on different keys, the one on the default
  // key further from now than the other by exactly the window (one slot: the default key wins), then
  // by a minute more (two slots: the closer wins).
  it.each(TIE_WINDOW_MINUTES.map((m) => [m]))("honours a %i-minute tie window", (minutesWide) => {
    const w = minutesWide * MIN;
    const other = show("other-key", AT(21), "s2");
    const inside = show("default-key", AT(21) + w, "s1");
    const outside = show("default-key", AT(21) + w + MIN, "s1");
    expect(first([other, inside], AT(20), "s1", w)).toBe("default-key");
    expect(first([other, outside], AT(20), "s1", w)).toBe("other-key");
    // And a stub as close as the window allows loses to a bound show, a minute more and it wins.
    expect(first([stub("stub", AT(21)), show("show", AT(21) + w)], AT(20), "s1", w)).toBe("show");
    expect(first([stub("stub", AT(21)), show("show", AT(21) + w + MIN)], AT(20), "s1", w)).toBe("stub");
  });

  it("uses the default window when the caller passes none", () => {
    const items = [stub("stub", AT(21)), show("show", AT(21, 30))];
    expect(orderForAir(items, view, AT(20), "s1")[0]?.id).toBe("show");
    expect(orderForAir([stub("stub", AT(21)), show("show", AT(21, 31))], view, AT(20), "s1")[0]?.id).toBe("stub");
  });

  it("does not reorder the caller's array", () => {
    const items = [stub("a", AT(23)), show("b", AT(21))];
    orderForAir(items, view, AT(20), "s1");
    expect(items.map((b) => b.id)).toEqual(["a", "b"]);
  });
});

describe("tieWindowMs", () => {
  it("reads the window saved in Settings, in ms", () => {
    for (const m of TIE_WINDOW_MINUTES) expect(tieWindowMs({ tieWindowMinutes: m })).toBe(m * MIN);
  });

  it("is 30 minutes when nothing is saved: no settings, a record from before the setting, or a value it does not offer", () => {
    expect(DEFAULT_TIE_WINDOW_MINUTES).toBe(30);
    expect(tieWindowMs(null)).toBe(30 * MIN);
    expect(tieWindowMs(undefined)).toBe(30 * MIN);
    expect(tieWindowMs({})).toBe(30 * MIN);
    expect(tieWindowMs({ tieWindowMinutes: 20 })).toBe(30 * MIN);
  });
});
