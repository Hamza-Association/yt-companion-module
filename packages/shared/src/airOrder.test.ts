import { describe, expect, it } from "vitest";
import { orderForAir, type AirCandidate } from "./airOrder.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
/** Tonight, 20:00. Every scenario is told against this clock. */
const AT = (hh: number, mm = 0) => Date.parse("2026-12-10T00:00:00.000Z") + hh * HOUR + mm * MIN;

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
const show = (id: string, startMs: number, key = "main", over: Partial<AirCandidate> = {}): B => ({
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
const first = (items: B[], nowMs: number, defaultKey: string | null = "main") =>
  orderForAir(items, view, nowMs, defaultKey)[0]?.id;

describe("orderForAir", () => {
  it("puts the auto-start mint first, whatever else is due", () => {
    const late = show("late", AT(19, 50));
    const mint = stub("mint", AT(20, 1), { mint: true });
    expect(first([late, mint], AT(20))).toBe("mint");
  });

  // A stub made for 19:50 and the real show at 20:00, bound. Across the whole three hours before,
  // the bound show is the one going to air: within one slot (15 minutes) of the soonest start,
  // bound beats the exact start, and once the stub is past its slot it is an unbound leftover.
  it("keeps the bound 20:00 show over a 19:50 stub across the three hours before", () => {
    const items = [stub("stub", AT(19, 50)), show("show", AT(20))];
    for (let now = AT(17); now <= AT(20); now += 5 * MIN) {
      expect(first(items, now), new Date(now).toISOString()).toBe("show");
    }
  });

  it("keeps the bound 20:01 show over a 19:59 stub before, at and after 19:59", () => {
    const items = [stub("stub", AT(19, 59)), show("show", AT(20, 1))];
    for (const now of [AT(19), AT(19, 58), AT(19, 59), AT(20), AT(20, 2), AT(20, 30)]) {
      expect(first(items, now), new Date(now).toISOString()).toBe("show");
    }
  });

  it("ranks a stub three hours overdue below a bound show due in 4 h and in 20 h", () => {
    const overdue = stub("overdue", AT(17));
    expect(first([overdue, show("soon", AT(24))], AT(20))).toBe("soon");
    expect(first([overdue, show("tomorrow", AT(40))], AT(20))).toBe("tomorrow");
  });

  // Main 20:00 and Vertical 21:00, both bound. At 20:30 the main show is running late and the
  // vertical has not started: late and bound wins. At 21:05 both are late: the default key wins,
  // over the more recently due vertical.
  it("keeps main 20:00 over vertical 21:00 at 20:30 and at 21:05", () => {
    const items = [show("main", AT(20), "main"), show("vertical", AT(21), "vertical")];
    expect(first(items, AT(20, 30))).toBe("main");
    expect(first(items, AT(21, 5))).toBe("main");
  });

  it("takes the most recently due among late bound shows on the same key", () => {
    const items = [show("earlier", AT(19), "main"), show("later", AT(19, 45), "main")];
    expect(first(items, AT(20))).toBe("later");
  });

  it("takes the most recently due when no default key is set", () => {
    const items = [show("main", AT(20), "main"), show("vertical", AT(21), "vertical")];
    expect(first(items, AT(21, 5), null)).toBe("vertical");
  });

  it("ranks a bound broadcast six hours overdue below tomorrow's show", () => {
    const stale = show("prepared-for-now", AT(14));
    expect(first([stale, show("tomorrow", AT(20 + 18))], AT(20))).toBe("tomorrow");
  });

  it("ranks a show late by more than 90 minutes below a bound one still to start", () => {
    expect(first([show("late", AT(18, 29)), show("next", AT(23))], AT(20))).toBe("next");
    // Within the 90 minutes it is still the show running late.
    expect(first([show("late", AT(18, 31)), show("next", AT(23))], AT(20))).toBe("late");
  });

  // The tester's case: tonight's show and a broadcast three days ahead on another key, ready.
  it("never moves to a broadcast days away from tonight's show, late or not, bound or not", () => {
    const far = show("far", AT(20 + 72), "vertical");
    for (const tonight of [show("tonight", AT(19, 40)), stub("tonight", AT(19, 40)), stub("tonight", AT(21))]) {
      expect(first([far, tonight], AT(20))).toBe("tonight");
    }
  });

  it("within one slot prefers bound, then the default key, then the exact start", () => {
    const unboundFirst = stub("stub", AT(21));
    const otherKey = show("vertical", AT(21, 5), "vertical");
    const mainKey = show("main", AT(21, 10), "main");
    expect(orderForAir([unboundFirst, otherKey, mainKey], view, AT(20), "main").map((b) => b.id)).toEqual([
      "main",
      "vertical",
      "stub",
    ]);
  });

  it("orders slot by slot: a show 20 minutes after the soonest is the next slot", () => {
    const items = [show("later", AT(21, 20)), stub("soonest", AT(21))];
    expect(first(items, AT(20))).toBe("soonest");
  });

  it("drops anything more than 12 hours overdue below everything else", () => {
    const leftover = show("leftover", AT(7));
    expect(first([leftover, stub("far", AT(20 + 72))], AT(20))).toBe("far");
    // Alone, it is still all there is.
    expect(first([leftover], AT(20))).toBe("leftover");
  });

  it("sorts a broadcast with no start time last, on purpose: nothing says when it airs", () => {
    expect(first([stub("undated", Number.NaN), stub("far", AT(20 + 72))], AT(20))).toBe("far");
  });

  it("breaks an exact tie with the newest", () => {
    const old = show("old", AT(21), "main", { createdMs: AT(10) });
    const fresh = show("fresh", AT(21), "main", { createdMs: AT(19) });
    expect(first([old, fresh], AT(20))).toBe("fresh");
  });

  it("does not reorder the caller's array", () => {
    const items = [stub("a", AT(23)), show("b", AT(21))];
    orderForAir(items, view, AT(20), "main");
    expect(items.map((b) => b.id)).toEqual(["a", "b"]);
  });
});
