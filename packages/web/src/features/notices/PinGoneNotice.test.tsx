// @vitest-environment jsdom
// LIV-10 (QA 2026-12-10): deleting the pinned broadcast was said only in the tab that pressed
// Delete. Every other open tab silently went back to the app's best guess.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { isolate } from "@app/shared";
import { fakeDashboard, fakeState, WithDashboard } from "../../app/dashboard-fixture.js";
import { deletingPinnedHere, resetPinGone } from "../../lib/pinGone.js";
import { Notices } from "./Notices.js";

afterEach(() => {
  cleanup();
  resetPinGone();
});

const gone = { id: "b2", title: "Tafsir night", at: "2026-12-10T18:00:00.000Z" };
const LINE = `“${isolate("Tafsir night")}” was the target. Edits now go to the broadcast the app picks.`;

function show(pinGone: typeof gone | null) {
  return render(
    <WithDashboard value={fakeDashboard({ state: fakeState({ pinGone, targetPin: null }) })}>
      <Notices />
    </WithDashboard>,
  );
}

describe("the pinned broadcast was deleted elsewhere", () => {
  it("says so in this tab too, in the words the deleting tab uses", () => {
    show(gone);
    expect(screen.getByText(LINE)).toBeTruthy();
  });

  it("can be dismissed in this tab", () => {
    show(gone);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(LINE)).toBeNull();
  });

  it("is not said twice in the tab whose Delete already said it beside the list", () => {
    deletingPinnedHere("b2");
    show(gone);
    expect(screen.queryByText(LINE)).toBeNull();
  });

  it("says nothing once the server stops carrying it", () => {
    show(null);
    expect(screen.queryByText(/was the target/)).toBeNull();
  });
});
