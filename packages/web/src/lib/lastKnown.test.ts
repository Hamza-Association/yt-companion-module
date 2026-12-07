import { describe, expect, it } from "vitest";
import type { DashboardState } from "../api.js";
import { airAsOf, asOfLabel, stateAsOf, verdictAsOf } from "./lastKnown.js";
import type { Liveness } from "./liveness.js";

const T = Date.parse("2026-12-07T03:34:47Z");
const live: Liveness = { kind: "live", receivedAt: T + 60_000 };
const lost: Liveness = { kind: "lost", receivedAt: T };
const stale: Liveness = { kind: "stale", receivedAt: T };

const state = (health: string, refreshedAt: string | null = null) =>
  ({ health, air: { state: "will-air", label: "Will air", refreshedAt } }) as unknown as DashboardState;
/** A state from before PR #80: no `air.refreshedAt` at all, only the state's own last refresh. */
const before80 = (health: string, lastRefreshedAt: string | null) =>
  ({ health, lastRefreshedAt, air: { state: "will-air", label: "Will air" } }) as unknown as DashboardState;

describe("airAsOf before PR #80", () => {
  it("falls back to the state's last refresh when air carries no refreshedAt", () => {
    const live: Liveness = { kind: "live", receivedAt: T };
    expect(airAsOf(before80("offline", "2026-12-07T02:30:00Z"), live)).toBe(Date.parse("2026-12-07T02:30:00Z"));
    expect(airAsOf(before80("offline", null), live)).toBeNull();
    expect(airAsOf(before80("ok", "2026-12-07T02:30:00Z"), live)).toBeNull();
  });
});

describe("stateAsOf", () => {
  it("gives the last frame's time only while the dashboard cannot vouch for the state", () => {
    expect(stateAsOf(live)).toBeNull();
    expect(stateAsOf(lost)).toBe(T);
    expect(stateAsOf(stale)).toBe(T);
    expect(stateAsOf({ kind: "waiting" })).toBeNull();
  });
});

describe("airAsOf", () => {
  it("is current while contact holds and health is ok", () => {
    expect(airAsOf(state("ok", "2026-12-07T03:00:00Z"), live)).toBeNull();
  });

  it("is as of the last frame when contact is lost", () => {
    expect(airAsOf(state("ok"), lost)).toBe(T);
  });

  it("is as of the channel's last read while health is not ok (PR #80's refreshedAt)", () => {
    expect(airAsOf(state("offline", "2026-12-07T03:00:00Z"), live)).toBe(Date.parse("2026-12-07T03:00:00Z"));
    expect(airAsOf(state("offline"), live)).toBeNull();
  });

  it("takes the older of the two when both apply", () => {
    expect(airAsOf(state("auth_error", "2026-12-07T03:00:00Z"), lost)).toBe(Date.parse("2026-12-07T03:00:00Z"));
    expect(airAsOf(state("auth_error", "2026-12-07T04:00:00Z"), lost)).toBe(T);
  });

  it("ignores a refreshedAt it cannot read", () => {
    expect(airAsOf(state("offline", "not a time"), live)).toBeNull();
  });
});

describe("verdictAsOf", () => {
  it("is as of the list read while contact is lost, or the last frame if the read time is unknown", () => {
    expect(verdictAsOf(T - 5_000, live)).toBeNull();
    expect(verdictAsOf(T - 5_000, lost)).toBe(T - 5_000);
    expect(verdictAsOf(null, lost)).toBe(T);
  });
});

describe("asOfLabel", () => {
  it("says the clock time, to the second", () => {
    expect(asOfLabel(T)).toMatch(/^as of \d{2}:\d{2}:\d{2}$/);
  });
});
