import { describe, expect, it } from "vitest";
import { PinGone, PIN_GONE_TTL_MS } from "./pinGone.js";

// LIV-10 (QA 2026-12-10): deleting the pinned broadcast told only the tab that pressed Delete.
const T0 = Date.parse("2026-12-10T18:00:00.000Z");

describe("the pinned-broadcast-deleted notice", () => {
  it("is said once the pinned broadcast is deleted, with its title and when", () => {
    const gone = new PinGone();
    expect(gone.read({ targetId: "b1", pinnedId: "b1" }, T0)).toBeNull();
    gone.note("b1", "Tafsir", T0);
    expect(gone.read({ targetId: "b1", pinnedId: null }, T0)).toEqual({
      id: "b1",
      title: "Tafsir",
      at: "2026-12-10T18:00:00.000Z",
    });
  });

  it("stays while edits go to the broadcast picked in its place", () => {
    const gone = new PinGone();
    gone.note("b1", "Tafsir", T0);
    // Before the refresh lands the old id is still on record; after it, the one picked instead.
    expect(gone.read({ targetId: "b1", pinnedId: null }, T0 + 10)).not.toBeNull();
    expect(gone.read({ targetId: "b2", pinnedId: null }, T0 + 2_000)).not.toBeNull();
    expect(gone.read({ targetId: "b2", pinnedId: null }, T0 + 60_000)).not.toBeNull();
  });

  it("goes once the target moves on its own: the notice would name the wrong outcome", () => {
    const gone = new PinGone();
    gone.note("b1", "Tafsir", T0);
    gone.read({ targetId: "b2", pinnedId: null }, T0 + 2_000);
    expect(gone.read({ targetId: "b3", pinnedId: null }, T0 + 60_000)).toBeNull();
    expect(gone.read({ targetId: "b2", pinnedId: null }, T0 + 61_000)).toBeNull();
  });

  it("goes after about ten minutes, so it does not hang around all evening", () => {
    const gone = new PinGone();
    gone.note("b1", "Tafsir", T0);
    expect(gone.read({ targetId: "b2", pinnedId: null }, T0 + PIN_GONE_TTL_MS)).not.toBeNull();
    expect(gone.read({ targetId: "b2", pinnedId: null }, T0 + PIN_GONE_TTL_MS + 1)).toBeNull();
  });

  // Review of #107: a snapshot built while the pin-clearing write is still persisting sees the old
  // pin. That pin names the deleted broadcast itself, so it must not wipe the notice.
  it("survives a read made while the deleted broadcast's own pin is still on record", () => {
    const gone = new PinGone();
    gone.note("b1", "Tafsir", T0);
    expect(gone.read({ targetId: "b1", pinnedId: "b1" }, T0 + 1)).not.toBeNull();
    expect(gone.read({ targetId: "b1", pinnedId: null }, T0 + 2)).toMatchObject({ id: "b1" });
  });

  it("goes once a different broadcast is pinned, or on clear()", () => {
    const pinnedAgain = new PinGone();
    pinnedAgain.note("b1", "Tafsir", T0);
    expect(pinnedAgain.read({ targetId: "b2", pinnedId: "b2" }, T0 + 1)).toBeNull();
    expect(pinnedAgain.read({ targetId: "b2", pinnedId: null }, T0 + 2)).toBeNull();

    const cleared = new PinGone();
    cleared.note("b1", "Tafsir", T0);
    cleared.clear();
    expect(cleared.read({ targetId: "b2", pinnedId: null }, T0 + 1)).toBeNull();
  });
});
