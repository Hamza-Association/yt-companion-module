import { describe, expect, it } from "vitest";
import { isolate, type BroadcastListEntry, type BroadcastListing, type TargetPin } from "@app/shared";
import {
  canDelete,
  conflictBroadcasts,
  freshTitles,
  knownTitles,
  liveRowReason,
  privacyChangedMessage,
  onlyKeyNote,
  pausedLines,
  pinClearedLine,
  pinName,
  rowAccessibleName,
  rowMarker,
  verdictTone,
  whenLabel,
  whereActionsLand,
} from "./broadcastList.js";

const ARABIC = "خطبة الجمعة: الصبر عند البلاء";

function entry(over: Partial<BroadcastListEntry> = {}): BroadcastListEntry {
  return {
    id: "b1",
    title: "Friday khutbah",
    scheduledStartTime: null,
    privacyStatus: "unlisted",
    lifeCycleStatus: "ready",
    boundStreamId: "s1",
    boundStreamTitle: "Main hall",
    autoStart: true,
    isLive: false,
    willAir: false,
    reason: "",
    appCreated: true,
    leftover: false,
    ...over,
  };
}

function listing(over: Partial<BroadcastListing> = {}): BroadcastListing {
  return {
    entries: [entry({ willAir: true })],
    verdict: "",
    contested: false,
    encoderStreamId: "s1",
    encoderStreamTitle: "Main hall",
    encoderSource: "setting",
    air: { state: "will-air" } as BroadcastListing["air"],
    quotaUnits: 3,
    readAt: "2026-12-07T10:00:00.000Z",
    ...over,
  };
}

const pin = (id: string, label: string | null = null): TargetPin => ({ id, label, pinnedAt: "2026-12-07T10:00:00Z" });

describe("whenLabel", () => {
  const now = Date.parse("2026-12-07T18:00:00Z");
  it("uses minutes below 90 minutes and hours above", () => {
    expect(whenLabel("2026-12-07T18:20:00Z", now)).toMatch(/^In 20 min · /);
    expect(whenLabel("2026-12-07T19:29:00Z", now)).toMatch(/^In 89 min · /);
    expect(whenLabel("2026-12-07T21:00:00Z", now)).toMatch(/^In 3 h · /);
    expect(whenLabel("2026-12-07T15:00:00Z", now)).toMatch(/^Due 3 h ago · /);
  });
  it("says about now within a minute, and names a missing start", () => {
    expect(whenLabel("2026-12-07T18:00:30Z", now)).toMatch(/^Starts about now · /);
    expect(whenLabel(null, now)).toBe("No start time");
    expect(whenLabel("not a date", now)).toBe("No start time");
  });
});

describe("verdictTone", () => {
  it("is calm only when one broadcast will air on a known key", () => {
    expect(verdictTone(listing())).toBe("will-air");
  });
  it("warns when contested, when the key is unknown or gone, or when nothing will air", () => {
    expect(verdictTone(listing({ contested: true }))).toBe("warning");
    expect(verdictTone(listing({ encoderSource: "unknown" }))).toBe("warning");
    expect(verdictTone(listing({ encoderSource: "dangling" }))).toBe("warning");
    expect(verdictTone(listing({ entries: [entry()] }))).toBe("warning");
  });
  it("is calm while one broadcast is on air, even on an unknown key: what airs is what is airing", () => {
    expect(verdictTone(listing({ encoderSource: "unknown", entries: [entry({ isLive: true })] }))).toBe("will-air");
    expect(verdictTone(listing({ contested: true, entries: [entry({ isLive: true })] }))).toBe("warning");
  });
});

describe("onlyKeyNote", () => {
  it("says the key was inferred, with its name isolated", () => {
    expect(onlyKeyNote(listing({ encoderSource: "only-key", encoderStreamTitle: ARABIC }))).toBe(
      `Using “${isolate(ARABIC)}”, the channel's only stream key.`,
    );
  });
  it("says nothing when the key was chosen in settings", () => {
    expect(onlyKeyNote(listing())).toBeNull();
  });
});

describe("row markers and delete", () => {
  it("marks on air, will air, and competing when two could air", () => {
    expect(rowMarker(entry({ isLive: true }), false)).toBe("On air");
    expect(rowMarker(entry({ willAir: true }), false)).toBe("Will air");
    expect(rowMarker(entry({ willAir: true }), true)).toBe("Competing");
    expect(rowMarker(entry(), false)).toBeNull();
  });
  it("never offers delete on a live or aired broadcast", () => {
    expect(canDelete(entry())).toBe(true);
    expect(canDelete(entry({ isLive: true }))).toBe(false);
    for (const s of ["live", "liveStarting", "testing", "complete"]) {
      expect(canDelete(entry({ lifeCycleStatus: s }))).toBe(false);
    }
  });
  it("gives the radio the row's standing in its name", () => {
    expect(rowAccessibleName(entry({ willAir: true, leftover: true }), false, true)).toBe(
      "Friday khutbah, Target, Will air, Not made here",
    );
  });
});

describe("whereActionsLand", () => {
  it("says the pin is gone when it is no longer on the channel", () => {
    expect(whereActionsLand([entry()], pin("gone", ARABIC))).toBe(
      `You chose “${isolate(ARABIC)}”, which is gone. Edits go to the broadcast the app picks.`,
    );
  });
  it("says edits go to the live broadcast when the pin is not the one on air", () => {
    const entries = [entry({ id: "p", title: "Pinned" }), entry({ id: "l", title: ARABIC, isLive: true })];
    expect(whereActionsLand(entries, pin("p", "Pinned"))).toBe(
      `You chose “${isolate("Pinned")}”, but “${isolate(ARABIC)}” is on air. Edits go to the live broadcast until it ends.`,
    );
  });
  it("says another broadcast is what will air when the pin will not", () => {
    const entries = [entry({ id: "p", title: "Pinned" }), entry({ id: "w", title: "Other", willAir: true })];
    expect(whereActionsLand(entries, pin("p", "Pinned"))).toMatch(/is what will air\. Editing .* won't change what viewers see\.$/);
  });
  it("says only the on-air sentence when nothing disagrees, and nothing when idle", () => {
    expect(whereActionsLand([entry({ isLive: true })], null)).toBe(
      "You are on air. Edits go to the live broadcast until it ends.",
    );
    expect(whereActionsLand([entry({ willAir: true })], null)).toBeNull();
  });
  it("names the pin by id when it has no label", () => {
    expect(whereActionsLand([], pin("abc123"))).toContain(`“${isolate("abc123")}”`);
  });
  // A tester's report: the warning kept the title the broadcast had when it was pinned, after an
  // ad-hoc update had renamed it.
  it("names the pin by the title its row has now, not the label saved when it was pinned", () => {
    const entries = [entry({ id: "p", title: "Renamed since" }), entry({ id: "l", title: ARABIC, isLive: true })];
    expect(whereActionsLand(entries, pin("p", "Pinned"))).toBe(
      `You chose “${isolate("Renamed since")}”, but “${isolate(ARABIC)}” is on air. Edits go to the live broadcast until it ends.`,
    );
  });
});

describe("whereActionsLand with the pushed state", () => {
  it("prefers the title in the pushed state, which is newer than a list read before the rename", () => {
    const entries = [entry({ id: "p", title: "As listed" }), entry({ id: "l", title: ARABIC, isLive: true })];
    expect(whereActionsLand(entries, pin("p", "Pinned"), { id: "p", title: "Pushed" })).toContain(`“${isolate("Pushed")}”, but`);
  });
});

describe("pinName", () => {
  it("prefers the title the app knows now for the pinned broadcast, then the label, then the id", () => {
    expect(pinName(pin("p", "Old label"), { id: "p", title: "New title" })).toBe("New title");
    expect(pinName(pin("p", "Old label"), { id: "other", title: "Someone else" })).toBe("Old label");
    expect(pinName(pin("p", "Old label"), { id: "p", title: null })).toBe("Old label");
    expect(pinName(pin("p"))).toBe("p");
  });
});

describe("privacyChangedMessage", () => {
  it("says the result and the broadcast, with the title isolated", () => {
    expect(privacyChangedMessage({ title: ARABIC, privacyStatus: "unlisted" })).toBe(`Now unlisted: “${isolate(ARABIC)}”`);
    expect(privacyChangedMessage({ title: null, privacyStatus: "private" })).toBe("Now private");
    expect(privacyChangedMessage(null)).toBe("Privacy changed");
  });
});

describe("liveRowReason", () => {
  it("says what airing means for edits, without repeating the verdict", () => {
    const live = entry({ isLive: true, reason: "On air now. Viewers are watching this." });
    expect(liveRowReason(live, 1)).toBe("On air. Edits go to the live broadcast, whatever is chosen.");
  });
  it("keeps the server's warning when more than one is on air", () => {
    const live = entry({ isLive: true, reason: "On air now, and so is another broadcast. Only one is the encoder's." });
    expect(liveRowReason(live, 2)).toBe(
      "On air. Edits go to the live broadcast, whatever is chosen. On air now, and so is another broadcast. Only one is the encoder's.",
    );
  });
});

describe("conflictBroadcasts", () => {
  it("names each broadcast by title when known, and keeps the id", () => {
    expect(conflictBroadcasts(["a", "b"], [{ id: "a", title: ARABIC }])).toEqual([
      { id: "a", title: ARABIC },
      { id: "b", title: null },
    ]);
  });
});

// Tester report 4, item 6: after a Companion update retitled the target, the banner's list and the
// "What will air" rows kept the title the list was read with; on Presets and Schedule the banner,
// with no list read, named bare ids.
describe("fresher titles", () => {
  const state = {
    status: { broadcastId: "a", title: "Retitled" },
    prepared: { id: "p", title: "Prepared show" },
    air: { id: "w", title: "Will air show" },
  };

  it("knows the pushed titles first, then the list's, then the conflict's own", () => {
    const known = knownTitles(state, [{ id: "a", title: "Old" }, { id: "x", title: "Listed" }], { a: "Older", y: "From conflict" });
    expect(conflictBroadcasts(["a", "p", "w", "x", "y", "z"], known)).toEqual([
      { id: "a", title: "Retitled" },
      { id: "p", title: "Prepared show" },
      { id: "w", title: "Will air show" },
      { id: "x", title: "Listed" },
      { id: "y", title: "From conflict" },
      { id: "z", title: null },
    ]);
  });

  // Review of #118: the Made-here record keeps the title it was prepared with and is not synced
  // from YouTube reads, so a Studio rename must win over it.
  it("ranks the prepared record's title below the list, which YouTube re-reads", () => {
    const known = knownTitles(state, [{ id: "p", title: "Renamed in Studio" }]);
    expect(conflictBroadcasts(["p"], known)).toEqual([{ id: "p", title: "Renamed in Studio" }]);
    expect(conflictBroadcasts(["p"], knownTitles(state, []))).toEqual([{ id: "p", title: "Prepared show" }]);
    const rows = [entry({ id: "p", title: "Renamed in Studio" })];
    expect(freshTitles(rows, { prepared: { id: "p", title: "Old record title" } })).toBe(rows);
  });

  it("names the conflict's broadcasts on a page with no list read", () => {
    expect(conflictBroadcasts(["y"], knownTitles(null, [], { y: "From conflict" }))).toEqual([{ id: "y", title: "From conflict" }]);
  });

  it("puts the pushed title on a listed row, and leaves the rest alone", () => {
    const rows = [entry({ id: "a", title: "Old" }), entry({ id: "b", title: "Other" })];
    const fresh = freshTitles(rows, state);
    expect(fresh.map((e) => e.title)).toEqual(["Retitled", "Other"]);
    // Unchanged rows keep their identity, so a memoised row does not redraw.
    expect(fresh[1]).toBe(rows[1]);
    expect(freshTitles(rows, null)).toBe(rows);
  });
});

describe("paused and aftermath lines", () => {
  it("says the list is not being read, and where actions will go", () => {
    expect(pausedLines(null, false)).toEqual([
      "The YouTube API is paused. Turn it on to see which broadcast will air.",
      "Once it's on, edits go to the broadcast the app picks.",
    ]);
    expect(pausedLines(pin("p", ARABIC), true)[1]).toBe(`Once it's on, edits go to “${isolate(ARABIC)}”.`);
    expect(pausedLines(pin("p", "Old label"), true, { id: "p", title: ARABIC })[1]).toBe(
      `Once it's on, edits go to “${isolate(ARABIC)}”.`,
    );
  });
  it("says deleting the target cleared it, never picking another quietly", () => {
    expect(pinClearedLine(ARABIC)).toBe(
      `“${isolate(ARABIC)}” was the target. Edits now go to the broadcast the app picks.`,
    );
  });
});
