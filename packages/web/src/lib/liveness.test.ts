import { describe, expect, it } from "vitest";
import {
  STALE_AFTER_MS,
  ageLabel,
  isOutOfDate,
  lastReceivedLine,
  livenessHeadline,
  livenessOf,
} from "./liveness.js";

const now = Date.parse("2026-12-07T22:58:00Z");

describe("livenessOf (spec 2.3)", () => {
  it("is waiting, not faulty, before the first state", () => {
    expect(livenessOf({ lastStateAt: null, transportFailed: false, now })).toEqual({
      kind: "waiting",
    });
  });

  it("is live while state keeps arriving", () => {
    const at = now - 20_000;
    expect(livenessOf({ lastStateAt: at, transportFailed: false, now })).toEqual({
      kind: "live",
      receivedAt: at,
    });
  });

  it("goes stale after two heartbeats plus margin of silence", () => {
    expect(STALE_AFTER_MS).toBe(60_000);
    const justInside = livenessOf({ lastStateAt: now - 60_000, transportFailed: false, now });
    expect(justInside.kind).toBe("live");
    const past = livenessOf({ lastStateAt: now - 60_001, transportFailed: false, now });
    expect(past.kind).toBe("stale");
  });

  it("calls a failed transport lost, whatever the age of the last state", () => {
    const fresh = livenessOf({ lastStateAt: now - 1_000, transportFailed: true, now });
    expect(fresh).toEqual({ kind: "lost", receivedAt: now - 1_000 });
    expect(livenessOf({ lastStateAt: null, transportFailed: true, now })).toEqual({
      kind: "lost",
      receivedAt: null,
    });
  });

  it("marks only lost and stale as out of date", () => {
    expect(isOutOfDate({ kind: "waiting" })).toBe(false);
    expect(isOutOfDate({ kind: "live", receivedAt: now })).toBe(false);
    expect(isOutOfDate({ kind: "stale", receivedAt: now })).toBe(true);
    expect(isOutOfDate({ kind: "lost", receivedAt: null })).toBe(true);
  });
});

describe("what the operator is told", () => {
  it("names the app, never YouTube, as what was lost", () => {
    const lost = livenessHeadline({ kind: "lost", receivedAt: now });
    expect(lost).toMatch(/app/);
    expect(lost).not.toMatch(/YouTube/);
    expect(livenessHeadline({ kind: "live", receivedAt: now })).toBeNull();
  });

  it("states when the state was last received, as a time and an age", () => {
    const line = lastReceivedLine({ kind: "stale", receivedAt: now - 3 * 60_000 }, now);
    expect(line).toMatch(/last received at \d{2}:\d{2}:\d{2}/);
    expect(line).toMatch(/3 minutes ago/);
  });

  it("says plainly when nothing has ever been received", () => {
    expect(lastReceivedLine({ kind: "lost", receivedAt: null }, now)).toMatch(/Nothing has been received/);
  });

  it("words ages the way people say them", () => {
    expect(ageLabel(now - 2_000, now)).toBe("just now");
    expect(ageLabel(now - 45_000, now)).toBe("45 seconds ago");
    expect(ageLabel(now - 60_000, now)).toBe("1 minute ago");
    expect(ageLabel(now - 2 * 3_600_000, now)).toBe("2 hours ago");
  });
});
