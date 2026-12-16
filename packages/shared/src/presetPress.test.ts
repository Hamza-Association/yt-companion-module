import { describe, expect, it } from "vitest";
import {
  DEFAULT_REUSE_WINDOW_MINUTES,
  REUSE_WINDOW_MAX_MINUTES,
  decidePress,
  describePress,
  pressSpecOf,
  liveTakesPress,
  pressLeansOnCutList,
  reuseWindowMs,
  createNote,
  undoElsewhereHint,
  PRESS_NO_KEY,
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
    expect(decidePress(facts())).toMatchObject({ action: "create" });
  });

  it("updates the live broadcast, whatever else waits, and never moves its start", () => {
    const d = decidePress(facts({ live: { id: "live", title: "On air" }, upcoming: [waiting("soon", 10 * MIN)], pinnedId: "soon" }));
    expect(d).toEqual({ action: "update", id: "live", title: "On air", why: "live", moveStart: false });
  });

  it("updates a pinned broadcast that is still upcoming, even one the reuse rules leave alone", () => {
    const friday = waiting("friday", 3 * DAY, { autoStart: false });
    expect(decidePress(facts({ upcoming: [friday, waiting("soon", 10 * MIN)], pinnedId: "friday" }))).toEqual({
      action: "update",
      id: "friday",
      title: "friday",
      why: "pinned",
      moveStart: false,
    });
    // On another key it is that key's show (seventh review of #121, item 3): a Keep preset takes it.
    const other = { ...friday, key: "other-key" };
    expect(decidePress(facts({ upcoming: [other, waiting("soon", 10 * MIN)], pinnedId: "friday" }))).toMatchObject({ id: "soon", why: "waiting" });
    expect(decidePress(facts({ upcoming: [other], pinnedId: "friday", anyKey: true }))).toMatchObject({ id: "friday", why: "pinned" });
  });

  it("ignores a pin whose broadcast is no longer upcoming", () => {
    expect(decidePress(facts({ upcoming: [waiting("soon", 10 * MIN)], pinnedId: "gone" }))).toMatchObject({
      action: "update",
      id: "soon",
      why: "waiting",
    });
    expect(decidePress(facts({ pinnedId: "gone" }))).toMatchObject({ action: "create" });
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
    expect(decidePress(facts({ upcoming: [waiting("friday", 3 * DAY)] }))).toMatchObject({ action: "create" });
    expect(decidePress(facts({ upcoming: [waiting("later", 121 * MIN)] }))).toMatchObject({ action: "create" });
    // The edge is inside.
    expect(decidePress(facts({ upcoming: [waiting("edge", 120 * MIN)] }))).toMatchObject({ id: "edge" });
  });

  it("a window of 0 still reuses one already due, never one still to start", () => {
    const f = { reuseWindowMs: 0 };
    expect(decidePress(facts({ ...f, upcoming: [waiting("soon", 1 * MIN)] }))).toMatchObject({ action: "create" });
    expect(decidePress(facts({ ...f, upcoming: [waiting("due", -1 * MIN)] }))).toMatchObject({ id: "due", moveStart: false });
  });

  // Coordinator, after the QA walkthrough of #121: a start only just past is left as it is. It
  // moves to now only when overdue by more than the auto-start mint window (AUTO_START_MINT_MS).
  it("moves the start only when it is more than 5 minutes past, for a waiting one and one a press made", () => {
    expect(decidePress(facts({ upcoming: [waiting("due", -5 * MIN)] }))).toMatchObject({ id: "due", moveStart: false });
    expect(decidePress(facts({ upcoming: [waiting("due", -5 * MIN - 1)] }))).toMatchObject({ id: "due", moveStart: true });
    const made = (ms: number) => facts({ upcoming: [waiting("made", ms)], made: [{ id: "made", key: OBS }] });
    expect(decidePress(made(-30_000))).toMatchObject({ id: "made", moveStart: false });
    expect(decidePress(made(-6 * MIN))).toMatchObject({ id: "made", moveStart: true });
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
    expect(decidePress(facts({ upcoming: [waiting("stale", -13 * HOUR)] }))).toMatchObject({ action: "create" });
  });

  it("leaves alone one on another key, one with auto-start off, an unbound one and an undated one", () => {
    const others = [
      waiting("vertical", 10 * MIN, { key: "key-vertical" }),
      waiting("set-aside", 10 * MIN, { autoStart: false }),
      waiting("stub", 10 * MIN, { key: null, bound: false }),
      waiting("undated", 0, { startMs: Number.NaN }),
    ];
    expect(decidePress(facts({ upcoming: others }))).toMatchObject({ action: "create" });
  });

  it("reuses nothing when no default key is set", () => {
    expect(decidePress(facts({ defaultKey: null, upcoming: [waiting("soon", 10 * MIN)] }))).toMatchObject({ action: "create" });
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
  const base = { apiEnabled: true, known: true, riding: false, createKey: OBS };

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
    expect(describePress({ ...base, createKey: null, decision: create })).toMatchObject({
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

describe("decidePress: the key a press would create on (review of #121, item 1)", () => {
  const VERTICAL = "key-vertical";

  it("reuses one waiting on the preset's own key, the key its create would bind", () => {
    const f = facts({ pressKey: VERTICAL, upcoming: [waiting("a", 5 * MIN, { key: VERTICAL })] });
    expect(decidePress(f)).toMatchObject({ action: "update", id: "a", why: "waiting" });
  });

  it("leaves one on the default key alone when the preset creates on its own key", () => {
    expect(decidePress(facts({ pressKey: VERTICAL, upcoming: [waiting("obs", 5 * MIN)] }))).toMatchObject({ action: "create" });
  });

  it("reads the default key when no preset is named (the readout)", () => {
    expect(decidePress(facts({ upcoming: [waiting("a", 5 * MIN, { key: VERTICAL })] }))).toMatchObject({ action: "create" });
    expect(decidePress(facts({ upcoming: [waiting("obs", 5 * MIN)] }))).toMatchObject({ action: "update", id: "obs" });
  });
});

describe("decidePress: a broadcast a press made wins the next press (review of #121, item 2)", () => {
  it("updates the one a press made even when its bind failed, and binds it again to the key it was made for", () => {
    const made = waiting("made", -2 * MIN, { key: null, bound: false });
    expect(decidePress(facts({ upcoming: [made], made: [{ id: "made", key: OBS }] }))).toEqual({
      action: "update",
      id: "made",
      title: "made",
      why: "waiting",
      moveStart: false,
      rebindTo: OBS,
    });
  });

  it("binds nothing again when it is already on its key", () => {
    const made = waiting("made", -2 * MIN);
    const decision = decidePress(facts({ upcoming: [made], made: [{ id: "made", key: OBS }] }));
    expect(decision).toMatchObject({ action: "update", id: "made" });
    expect(decision).not.toHaveProperty("rebindTo");
  });

  it("prefers it over another one waiting in the window, newest made first", () => {
    const upcoming = [waiting("soon", 1 * MIN), waiting("older", -5 * MIN, { bound: false, key: null }), waiting("newer", -1 * MIN, { bound: false, key: null })];
    const made = [
      { id: "newer", key: OBS },
      { id: "older", key: OBS },
    ];
    expect(decidePress(facts({ upcoming, made }))).toMatchObject({ action: "update", id: "newer" });
  });

  it("is not one made for another key, nor one no longer upcoming", () => {
    const other = waiting("vertical", -1 * MIN, { key: null, bound: false });
    expect(decidePress(facts({ upcoming: [other], made: [{ id: "vertical", key: "key-vertical" }] }))).toMatchObject({ action: "create" });
    expect(decidePress(facts({ upcoming: [], made: [{ id: "gone", key: OBS }] }))).toMatchObject({ action: "create" });
  });

  it("still loses to live and to a pin", () => {
    const made = waiting("made", -1 * MIN, { key: null, bound: false });
    const pinned = waiting("friday", 3 * DAY);
    expect(decidePress(facts({ live: { id: "live", title: "L" }, upcoming: [made], made: [{ id: "made", key: OBS }] }))).toMatchObject({ id: "live" });
    expect(decidePress(facts({ pinnedId: "friday", upcoming: [made, pinned], made: [{ id: "made", key: OBS }] }))).toMatchObject({ id: "friday" });
  });
});

describe("pressSpecOf: the keys one preset's press reads with (second review of #121)", () => {
  it("is the preset's own key, else the default key; a Keep preset reuses on any key and creates on the default", () => {
    expect(pressSpecOf({ keepStream: false, streamBoundId: "key-vertical" }, OBS)).toEqual({ pressKey: "key-vertical", anyKey: false });
    expect(pressSpecOf({ keepStream: false, streamBoundId: null }, OBS)).toEqual({ pressKey: OBS, anyKey: false });
    expect(pressSpecOf({ keepStream: true, streamBoundId: null }, OBS)).toEqual({ pressKey: OBS, anyKey: true });
    expect(pressSpecOf(null, OBS)).toEqual({ pressKey: OBS, anyKey: false });
    expect(pressSpecOf({ keepStream: false, streamBoundId: null }, null)).toEqual({ pressKey: null, anyKey: false });
  });
});

describe("decidePress: a Keep preset (second review of #121, item C)", () => {
  it("reuses one waiting on another key, as it did before presses created", () => {
    const vertical = waiting("bc-v", 10 * MIN, { key: "key-vertical" });
    expect(decidePress(facts({ anyKey: true, upcoming: [vertical] }))).toMatchObject({ action: "update", id: "bc-v" });
  });

  it("still keeps to auto-start, the window and the 12 hours, and ranks the default key first in a tie", () => {
    const upcoming = [
      waiting("off", 5 * MIN, { key: "key-vertical", autoStart: false }),
      waiting("far", 3 * DAY, { key: "key-vertical" }),
      waiting("old", -13 * HOUR, { key: "key-vertical" }),
    ];
    expect(decidePress(facts({ anyKey: true, upcoming }))).toMatchObject({ action: "create" });
    const tie = [waiting("vertical", 10 * MIN, { key: "key-vertical" }), waiting("obs", 10 * MIN)];
    expect(decidePress(facts({ anyKey: true, upcoming: tie }))).toMatchObject({ id: "obs" });
  });
});

describe("decidePress: no key to create with (second review of #121, item B)", () => {
  it("lands on the target, as presses did before they created", () => {
    const other = waiting("t", 3 * DAY, { key: "key-vertical" });
    expect(decidePress(facts({ defaultKey: null, upcoming: [other], target: { id: "t", title: "T" } }))).toEqual({
      action: "update",
      id: "t",
      title: "T",
      why: "target",
      moveStart: false,
    });
  });

  it("decides create (which the server refuses for want of a key) only when there is no target either", () => {
    expect(decidePress(facts({ defaultKey: null, target: null }))).toMatchObject({ action: "create" });
  });

  it("does not use the target while there is a key to create with", () => {
    const friday = waiting("friday", 3 * DAY);
    expect(decidePress(facts({ upcoming: [friday], target: { id: "friday", title: "F" } }))).toMatchObject({ action: "create" });
  });

  it("is said as a refusal only when the press would create with no key", () => {
    const base = { apiEnabled: true, known: true, riding: false };
    expect(describePress({ ...base, decision: { action: "create" }, createKey: null })).toMatchObject({ action: "none", reason: PRESS_NO_KEY });
    expect(
      describePress({ ...base, decision: { action: "update", id: "t", title: "T", why: "target", moveStart: false }, createKey: null }),
    ).toMatchObject({ action: "update", id: "t", why: "target" });
  });
});

describe("decidePress: a live show on another key (sixth review of #121, item 3)", () => {
  const live = { id: "main", title: "Main hall", key: OBS };
  it("leaves another key's live show alone and goes on for its own key", () => {
    expect(decidePress(facts({ live, pressKey: "key-vertical" }))).toMatchObject({ action: "create" });
    const y = waiting("y", 20 * MIN, { key: "key-vertical" });
    expect(decidePress(facts({ live, pressKey: "key-vertical", upcoming: [y] }))).toMatchObject({ action: "update", id: "y" });
  });
  it("takes the press on its key, for a Keep preset, with no key, or when its key is not known", () => {
    expect(decidePress(facts({ live }))).toMatchObject({ id: "main", why: "live" });
    expect(decidePress(facts({ live, anyKey: true, pressKey: OBS }))).toMatchObject({ id: "main" });
    expect(decidePress(facts({ live: { ...live, key: "key-vertical" }, defaultKey: null }))).toMatchObject({ id: "main" });
    expect(decidePress(facts({ live: { id: "main", title: null }, pressKey: "key-vertical" }))).toMatchObject({ id: "main" });
    expect(liveTakesPress(null, { defaultKey: OBS })).toBe(false);
  });
});

describe("decidePress: a pin on another key (seventh review of #121, item 3)", () => {
  const p = (key: string | null) => waiting("p", 3 * 24 * 60 * MIN, { key, bound: key !== null });
  it("leaves a pin on another key alone and goes on for its own key", () => {
    expect(decidePress(facts({ upcoming: [p(OBS)], pinnedId: "p", pressKey: "key-vertical" }))).toMatchObject({ action: "create" });
  });
  it("takes the press on its key, for a Keep preset, with no key, or when the pin has none", () => {
    expect(decidePress(facts({ upcoming: [p(OBS)], pinnedId: "p" }))).toMatchObject({ id: "p", why: "pinned" });
    expect(decidePress(facts({ upcoming: [p("key-vertical")], pinnedId: "p", anyKey: true, pressKey: OBS }))).toMatchObject({ id: "p" });
    expect(decidePress(facts({ upcoming: [p("key-vertical")], pinnedId: "p", defaultKey: null }))).toMatchObject({ id: "p" });
    expect(decidePress(facts({ upcoming: [p(null)], pinnedId: "p", pressKey: "key-vertical" }))).toMatchObject({ id: "p", why: "pinned" });
  });
});

describe("decidePress: a press-made broadcast moved to another key (ninth review of #121, item 2)", () => {
  it("is left on the key it was moved to: the press goes on, and binds nothing back", () => {
    const moved = waiting("made", 5 * MIN, { key: "key-vertical" });
    expect(decidePress(facts({ upcoming: [moved], made: [{ id: "made", key: OBS }] }))).toMatchObject({ action: "create" });
    const other = waiting("x", 10 * MIN);
    expect(decidePress(facts({ upcoming: [moved, other], made: [{ id: "made", key: OBS }] }))).toMatchObject({ id: "x" });
  });
});

describe("pressLeansOnCutList: a list cut short by paging (twelfth review of #121, item 1)", () => {
  const update = (why: "live" | "pinned" | "waiting" | "target", id = "x") =>
    ({ action: "update", id, title: id, why, moveStart: false }) as const;
  const whole = { active: true, upcoming: true };
  const cut = { active: true, upcoming: false };
  it("trusts every decision on lists read whole", () => {
    expect(pressLeansOnCutList({ action: "create" }, whole, [])).toBe(false);
    expect(pressLeansOnCutList(update("waiting"), whole, [])).toBe(false);
  });
  it("does not trust a create, a waiting one or the target on a list cut short", () => {
    expect(pressLeansOnCutList({ action: "create" }, cut, [])).toBe(true);
    expect(pressLeansOnCutList(update("waiting"), cut, [])).toBe(true);
    expect(pressLeansOnCutList(update("target"), cut, [])).toBe(true);
  });
  it("trusts a found pin, one a press made, and the live show on a whole active list", () => {
    expect(pressLeansOnCutList(update("pinned"), cut, [])).toBe(false);
    expect(pressLeansOnCutList(update("waiting", "m"), cut, ["m"])).toBe(false);
    expect(pressLeansOnCutList(update("live"), cut, [])).toBe(false);
    expect(pressLeansOnCutList(update("live"), { active: false, upcoming: true }, [])).toBe(true);
  });
});

describe("decidePress: two shows live on two keys (thirteenth review of #121)", () => {
  const main = { id: "main", title: "Main", key: OBS };
  const women = { id: "women", title: "Women", key: "key-women" };
  const both = { live: women, lives: [main, women] };
  it("updates the live show on the press's own key, whichever is the target", () => {
    expect(decidePress(facts(both))).toMatchObject({ action: "update", id: "main", why: "live" });
    expect(decidePress(facts({ ...both, pressKey: "key-women" }))).toMatchObject({ action: "update", id: "women", why: "live" });
  });
  it("a Keep press takes the target's live show, as before", () => {
    expect(decidePress(facts({ ...both, anyKey: true }))).toMatchObject({ action: "update", id: "women", why: "live" });
  });
  it("a press for a key with no show on air goes on to its own key", () => {
    expect(decidePress(facts({ ...both, pressKey: "key-backup" }))).toMatchObject({ action: "create" });
  });
  // Fifteenth review, item 3: a live show whose key is not known may be on this press's key. It
  // takes the press (liveTakesPress) before the target's pick on another key, never a create beside it.
  it("takes a live show whose key is not known before the target's pick on another key", () => {
    const unknown = { id: "unknown", title: "Unknown key", key: null };
    expect(decidePress(facts({ live: women, lives: [women, unknown] }))).toMatchObject({ action: "update", id: "unknown", why: "live" });
    // A show on the press's own key still wins over it.
    expect(decidePress(facts({ live: women, lives: [unknown, main, women] }))).toMatchObject({ id: "main" });
  });
});

describe("createNote: why a press creates although one waits on its key (QA of #121, UX 1)", () => {
  const create = (over: Partial<PressFacts>) => {
    const d = decidePress(facts(over));
    expect(d.action).toBe("create");
    return createNote(d);
  };
  it("names one outside the reuse window", () => {
    expect(create({ upcoming: [waiting("Friday khutbah", 3 * DAY)] })).toEqual({
      note: "\u201c\u2068Friday khutbah\u2069\u201d starts in 3 days, outside the 2 h reuse window (Settings)",
      short: "next in 3d",
    });
  });
  it("names one more than 12 hours late, and one with auto-start off", () => {
    expect(create({ upcoming: [waiting("Old", -13 * HOUR)] })?.short).toBe("next 12h+ late");
    expect(create({ upcoming: [waiting("Manual", 30 * MIN, { autoStart: false })] })?.note).toMatch(/auto-start off/);
  });
  it("says nothing when nothing waits on the key", () => {
    expect(create({ upcoming: [waiting("Elsewhere", 30 * MIN, { key: "key-other" })] })).toBeNull();
    expect(create({})).toBeNull();
  });
  it("reaches the readout", () => {
    const decision = decidePress(facts({ upcoming: [waiting("Friday khutbah", 3 * DAY)] }));
    const r = describePress({ decision, apiEnabled: true, known: true, riding: false, createKey: OBS });
    expect(r).toMatchObject({ action: "create", short: "next in 3d" });
    expect(r.note).toMatch(/outside the 2 h reuse window/);
  });
});

// Caveat rules, 2026-12-15: after a press off the target, Undo still reverts the target's earlier
// change. Said, naming both, rather than left for the operator to find out.
describe("undoElsewhereHint", () => {
  it("names the target's change Undo reverts, and the press it cannot undo", () => {
    expect(undoElsewhereHint({ targetTitle: "Main hall", label: "Friday", elsewhere: "Women" })).toBe(
      "Reverts the earlier change on \u201c\u2068Main hall\u2069\u201d, back to \u201c\u2068Friday\u2069\u201d. The last press, on \u201c\u2068Women\u2069\u201d, can\u2019t be undone here.",
    );
  });

  it("leaves out the title it goes back to when the earlier change kept the title (a privacy press)", () => {
    expect(undoElsewhereHint({ targetTitle: "Main hall", label: "Main hall", elsewhere: "Women" })).toBe(
      "Reverts the earlier change on \u201c\u2068Main hall\u2069\u201d. The last press, on \u201c\u2068Women\u2069\u201d, can\u2019t be undone here.",
    );
  });

  it("still reads when titles are not known", () => {
    const text = undoElsewhereHint({ targetTitle: null, label: null, elsewhere: null });
    expect(text).toMatch(/^Reverts the earlier change on the target/);
    expect(text).toMatch(/another broadcast/);
  });
});
