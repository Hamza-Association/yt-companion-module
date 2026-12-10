import { describe, expect, it } from "vitest";
import { PinGone, PIN_GONE_TTL_MS } from "./pinGone.js";

// LIV-10 (QA 2026-12-10): deleting the pinned broadcast told only the tab that pressed Delete.
const T0 = Date.parse("2026-12-10T18:00:00.000Z");

describe("the pinned-broadcast-deleted notice", () => {
  it("is said once the pinned broadcast is deleted, with its title and when", () => {
    const gone = new PinGone();
    expect(gone.read({ targetId: "b1", pinned: true }, T0)).toBeNull();
    gone.note("b1", "Tafsir", T0);
    expect(gone.read({ targetId: "b1", pinned: false }, T0)).toEqual({
      id: "b1",
      title: "Tafsir",
      at: "2026-12-10T18:00:00.000Z",
    });
  });

  it("stays while edits go to the broadcast picked in its place", () => {
    const gone = new PinGone();
    gone.note("b1", "Tafsir", T0);
    // Before the refresh lands the old id is still on record; after it, the one picked instead.
    expect(gone.read({ targetId: "b1", pinned: false }, T0 + 10)).not.toBeNull();
    expect(gone.read({ targetId: "b2", pinned: false }, T0 + 2_000)).not.toBeNull();
    expect(gone.read({ targetId: "b2", pinned: false }, T0 + 60_000)).not.toBeNull();
  });

  it("goes once the target moves on its own: the notice would name the wrong outcome", () => {
    const gone = new PinGone();
    gone.note("b1", "Tafsir", T0);
    gone.read({ targetId: "b2", pinned: false }, T0 + 2_000);
    expect(gone.read({ targetId: "b3", pinned: false }, T0 + 60_000)).toBeNull();
    expect(gone.read({ targetId: "b2", pinned: false }, T0 + 61_000)).toBeNull();
  });

  it("goes after about ten minutes, so it does not hang around all evening", () => {
    const gone = new PinGone();
    gone.note("b1", "Tafsir", T0);
    expect(gone.read({ targetId: "b2", pinned: false }, T0 + PIN_GONE_TTL_MS)).not.toBeNull();
    expect(gone.read({ targetId: "b2", pinned: false }, T0 + PIN_GONE_TTL_MS + 1)).toBeNull();
  });

  it("goes once a broadcast is pinned again, or on clear()", () => {
    const pinnedAgain = new PinGone();
    pinnedAgain.note("b1", "Tafsir", T0);
    expect(pinnedAgain.read({ targetId: "b2", pinned: true }, T0 + 1)).toBeNull();
    expect(pinnedAgain.read({ targetId: "b2", pinned: false }, T0 + 2)).toBeNull();

    const cleared = new PinGone();
    cleared.note("b1", "Tafsir", T0);
    cleared.clear();
    expect(cleared.read({ targetId: "b2", pinned: false }, T0 + 1)).toBeNull();
  });
});
