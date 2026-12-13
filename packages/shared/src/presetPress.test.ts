import { describe, expect, it } from "vitest";
import {
  DEFAULT_REUSE_WINDOW_MINUTES,
  REUSE_WINDOW_MAX_MINUTES,
  decidePress,
  describePress,
  reuseWindowMs,
  type PressBroadcast,
  type PressFacts,
} from "./presetPress.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-13T18:00:00.000Z");
const OBS = "key-obs";

/** A broadcast waiting on the OBS key with auto-start on, starting `inMs` from now. */
const waiting = (id: string, inMs: number, over: Partial<PressBroadcast> = {}): PressBroadcast => ({
  id,
  title: id,
  startMs: NOW + inMs,
  createdMs: NOW - DAY,
  key: OBS,
  bound: true,
  autoStart: true,
  ...over,
});

const facts = (over: Partial<PressFacts> = {}): PressFacts => ({
  live: null,
  upcoming: [],
  pinnedId: null,
  defaultKey: OBS,
  reuseWindowMs: 120 * MIN,
  nowMs: NOW,
  ...over,
});

describe("reuseWindowMs", () => {
  it("is the saved minutes, else the default of 120", () => {
    expect(DEFAULT_REUSE_WINDOW_MINUTES).toBe(120);
    expect(reuseWindowMs({ reuseWindowMinutes: 30 })).toBe(30 * MIN);
    expect(reuseWindowMs({ reuseWindowMinutes: 0 })).toBe(0);
    expect(reuseWindowMs({})).toBe(120 * MIN);
    expect(reuseWindowMs(null)).toBe(120 * MIN);
  });

  it("falls back to the default for a value it cannot use", () => {
    expect(reuseWindowMs({ reuseWindowMinutes: -5 })).toBe(120 * MIN);
    expect(reuseWindowMs({ reuseWindowMinutes: REUSE_WINDOW_MAX_MINUTES + 1 })).toBe(120 * MIN);
    expect(reuseWindowMs({ reuseWindowMinutes: 1.5 })).toBe(120 * MIN);
  });
});

describe("decidePress", () => {
  it("creates when the channel has nothing", () => {
    expect(decidePress(facts())).toEqual({ action: "create" });
  });

  it("updates the live broadcast, whatever else waits, and never moves its start", () => {
    const d = decidePress(facts({ live: { id: "live", title: "On air" }, upcoming: [waiting("soon", 10 * MIN)], pinnedId: "soon" }));
    expect(d).toEqual({ action: "update", id: "live", title: "On air", why: "live", moveStart: false });
  });

  it("updates a pinned broadcast that is still upcoming, even one the reuse rules leave alone", () => {
    const friday = waiting("friday", 3 * DAY, { key: "other-key", autoStart: false });
    expect(decidePress(facts({ upcoming: [friday, waiting("soon", 10 * MIN)], pinnedId: "friday" }))).toEqual({
      action: "update",
      id: "friday",
      title: "friday",
      why: "pinned",
      moveStart: false,
    });
  });

  it("ignores a pin whose broadcast is no longer upcoming", () => {
    expect(decidePress(facts({ upcoming: [waiting("soon", 10 * MIN)], pinnedId: "gone" }))).toMatchObject({
      action: "update",
      id: "soon",
      why: "waiting",
    });
    expect(decidePress(facts({ pinnedId: "gone" }))).toEqual({ action: "create" });
  });

  it("updates one waiting within the window", () => {
    expect(decidePress(facts({ upcoming: [waiting("soon", 90 * MIN)] }))).toEqual({
      action: "update",
      id: "soon",
      title: "soon",
      why: "waiting",
      moveStart: false,
    });
  });

  it("leaves alone one further ahead than the window, and creates", () => {
    expect(decidePress(facts({ upcoming: [waiting("friday", 3 * DAY)] }))).toEqual({ action: "create" });
    expect(decidePress(facts({ upcoming: [waiting("later", 121 * MIN)] }))).toEqual({ action: "create" });
    // The edge is inside.
    expect(decidePress(facts({ upcoming: [waiting("edge", 120 * MIN)] }))).toMatchObject({ id: "edge" });
  });

  it("a window of 0 still reuses one already due, never one still to start", () => {
    const f = { reuseWindowMs: 0 };
    expect(decidePress(facts({ ...f, upcoming: [waiting("soon", 1 * MIN)] }))).toEqual({ action: "create" });
    expect(decidePress(facts({ ...f, upcoming: [waiting("due", -1 * MIN)] }))).toMatchObject({ id: "due", moveStart: true });
  });

  it("reuses an overdue one up to 12 hours late, moving its start to now", () => {
    expect(decidePress(facts({ upcoming: [waiting("late", -5 * HOUR)] }))).toEqual({
      action: "update",
      id: "late",
      title: "late",
      why: "waiting",
      moveStart: true,
    });
  });

  it("leaves alone one more than 12 hours overdue", () => {
    expect(decidePress(facts({ upcoming: [waiting("stale", -13 * HOUR)] }))).toEqual({ action: "create" });
  });

  it("leaves alone one on another key, one with auto-start off, an unbound one and an undated one", () => {
    const others = [
      waiting("vertical", 10 * MIN, { key: "key-vertical" }),
      waiting("set-aside", 10 * MIN, { autoStart: false }),
      waiting("stub", 10 * MIN, { key: null, bound: false }),
      waiting("undated", 0, { startMs: Number.NaN }),
    ];
    expect(decidePress(facts({ upcoming: others }))).toEqual({ action: "create" });
  });

  it("reuses nothing when no default key is set", () => {
    expect(decidePress(facts({ defaultKey: null, upcoming: [waiting("soon", 10 * MIN)] }))).toEqual({ action: "create" });
  });

  it("among several that qualify, takes the one that airs first", () => {
    const d = decidePress(facts({ upcoming: [waiting("b", 60 * MIN), waiting("a", 20 * MIN), waiting("friday", 3 * DAY)] }));
    expect(d).toMatchObject({ action: "update", id: "a" });
    // Soonest on the key: a lecture 20 minutes late beats a prayer due in 10.
    const e = decidePress(facts({ upcoming: [waiting("prayer", 10 * MIN), waiting("lecture", -20 * MIN)] }));
    expect(e).toMatchObject({ id: "lecture", moveStart: true });
  });

  it("does not let a broadcast outside the rules decide the ranking", () => {
    // A closer broadcast on another key would win the general target; the press still reuses ours.
    const d = decidePress(facts({ upcoming: [waiting("vertical", 1 * MIN, { key: "key-vertical" }), waiting("ours", 30 * MIN)] }));
    expect(d).toMatchObject({ id: "ours" });
  });
});

describe("describePress", () => {
  const base = { apiEnabled: true, known: true, riding: false, defaultKey: OBS };

  it("says update with the title and id", () => {
    expect(describePress({ ...base, decision: { action: "update", id: "x", title: "Tonight", why: "waiting", moveStart: false } })).toEqual({
      action: "update",
      id: "x",
      title: "Tonight",
      why: "waiting",
      reason: null,
    });
  });

  it("says create", () => {
    expect(describePress({ ...base, decision: { action: "create" } })).toEqual({
      action: "create",
      id: null,
      title: null,
      why: null,
      reason: null,
    });
  });

  it("says none, with a reason, when paused, not known, unable to create, or no key to create with", () => {
    const create = { action: "create" } as const;
    expect(describePress({ ...base, apiEnabled: false, decision: create })).toMatchObject({ action: "none", reason: expect.stringMatching(/paused/i) });
    expect(describePress({ ...base, known: false, decision: create })).toMatchObject({ action: "none", reason: expect.stringMatching(/not known/i) });
    expect(describePress({ ...base, decision: null })).toMatchObject({ action: "none", reason: expect.stringMatching(/not known/i) });
    expect(describePress({ ...base, riding: true, decision: create })).toMatchObject({ action: "none", reason: expect.stringMatching(/create/i) });
    expect(describePress({ ...base, defaultKey: null, decision: create })).toMatchObject({
      action: "none",
      reason: expect.stringMatching(/Settings/),
    });
  });

  it("still says update while riding along: an update creates nothing", () => {
    expect(
      describePress({ ...base, riding: true, decision: { action: "update", id: "x", title: "T", why: "live", moveStart: false } }),
    ).toMatchObject({ action: "update", id: "x" });
  });
});
