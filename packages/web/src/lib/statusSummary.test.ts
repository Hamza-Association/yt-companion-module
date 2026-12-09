import { describe, expect, it } from "vitest";
import type { DashboardState } from "../api.js";
import { airSuffix, goLiveTriggers, nothingWillAirUrgent, quotaReadout } from "./statusSummary.js";

const NOW = Date.parse("2026-12-07T18:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const ahead = (ms: number) => new Date(NOW + ms).toISOString();

/** Only the fields the summary reads; the rest of the state does not matter here. */
function state(over: Record<string, unknown> = {}): DashboardState {
  return { air: { state: "nothing", leftovers: [] }, ingestion: null, prepared: null, armed: false, ...over } as unknown as DashboardState;
}

describe("quotaReadout", () => {
  it("warns from 75 % and is critical from 90 %, before the 403 rather than after", () => {
    expect(quotaReadout(7_400, 10_000).level).toBe("normal");
    expect(quotaReadout(7_500, 10_000).level).toBe("warning");
    expect(quotaReadout(9_000, 10_000).level).toBe("critical");
  });
  it("never divides by a zero limit or reads above 100 %", () => {
    expect(quotaReadout(5, 0).pct).toBe(0);
    expect(quotaReadout(12_000, 10_000).pct).toBe(100);
    expect(quotaReadout(90, 10_000).text).toBe("90 / 10,000");
  });
});

describe("goLiveTriggers", () => {
  it("counts video arriving only while the reading is under 2 minutes old", () => {
    const fresh = state({ ingestion: { state: "receiving", checkedAt: ago(60_000) } });
    const old = state({ ingestion: { state: "receiving", checkedAt: ago(3 * 60_000) } });
    const problems = state({ ingestion: { state: "problems", checkedAt: ago(10_000) } });
    const idle = state({ ingestion: { state: "no-signal", checkedAt: ago(10_000) } });
    expect(goLiveTriggers(fresh, NOW)).toEqual(["video-arriving"]);
    expect(goLiveTriggers(old, NOW)).toEqual([]);
    expect(goLiveTriggers(problems, NOW)).toEqual(["video-arriving"]);
    expect(goLiveTriggers(idle, NOW)).toEqual([]);
  });
  it("counts a prepared start within 30 minutes or already passed", () => {
    expect(goLiveTriggers(state({ prepared: { scheduledStartTime: ahead(29 * 60_000) } }), NOW)).toEqual(["prepared-soon"]);
    expect(goLiveTriggers(state({ prepared: { scheduledStartTime: ago(60 * 60_000) } }), NOW)).toEqual(["prepared-soon"]);
    expect(goLiveTriggers(state({ prepared: { scheduledStartTime: ahead(31 * 60_000) } }), NOW)).toEqual([]);
  });
  it("counts a title waiting to land", () => {
    expect(goLiveTriggers(state({ armed: true }), NOW)).toEqual(["title-waiting"]);
  });
});

describe("nothingWillAirUrgent", () => {
  it("escalates only when nothing will air and the operator looks about to go live", () => {
    expect(nothingWillAirUrgent(state({ armed: true }), NOW)).toEqual(["title-waiting"]);
    expect(nothingWillAirUrgent(state(), NOW)).toBeNull();
    expect(nothingWillAirUrgent(state({ armed: true, air: { state: "will-air" } }), NOW)).toBeNull();
    expect(nothingWillAirUrgent(null, NOW)).toBeNull();
  });
});

describe("airSuffix", () => {
  it("counts the broadcasts on the key that this app did not make", () => {
    expect(airSuffix(state({ air: { state: "will-air", leftovers: [{}, {}] } }))).toBe("2 not made here");
    expect(airSuffix(state())).toBeNull();
  });
});
