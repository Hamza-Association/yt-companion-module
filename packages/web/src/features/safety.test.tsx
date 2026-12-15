// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BroadcastListEntry } from "@app/shared";
import { fakeDashboard, fakeState, WithDashboard } from "../app/dashboard-fixture.js";
import type { Dashboard } from "../app/dashboard.js";
import { api } from "../api.js";
import { RowActions } from "./broadcasts/RowActions.js";
import { OnAirActions } from "./live/OnAirActions.js";
import { Notices } from "./notices/Notices.js";
import { StatusPanel } from "./status/StatusPanel.js";

/**
 * The dashboard's safety rules, at the surface an operator presses: nothing goes public, and
 * nothing is deleted, without a question whose safe answer has the focus; switches say what they
 * do; old state is never passed off as current.
 */

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const show = (ui: React.ReactNode, value: Dashboard) => render(<WithDashboard value={value}>{ui}</WithDashboard>);

describe("making a broadcast public asks first", () => {
  it("asks before Toggle privacy makes a non-public broadcast public, with Keep it as it is focused", async () => {
    const d = fakeDashboard({ state: fakeState({ status: { privacyStatus: "unlisted", title: "Jumuah" } }) });
    show(<OnAirActions />, d);
    fireEvent.click(screen.getByRole("button", { name: "Toggle privacy" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/Make .*public\?/)).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Keep it as it is" }));
    expect(d.setPrivacy).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Make public" }));
    await waitFor(() => expect(d.setPrivacy).toHaveBeenCalledWith("public", "b1"));
  });

  it("changes nothing when the operator keeps it as it is", async () => {
    const d = fakeDashboard({ state: fakeState({ status: { privacyStatus: "private" } }) });
    show(<OnAirActions />, d);
    fireEvent.click(screen.getByRole("button", { name: "Toggle privacy" }));
    fireEvent.click(await screen.findByRole("button", { name: "Keep it as it is" }));
    expect(d.setPrivacy).not.toHaveBeenCalled();
  });

  it("makes a public broadcast private in one press: that direction is the safe one", () => {
    const d = fakeDashboard({ state: fakeState({ status: { privacyStatus: "public" } }) });
    show(<OnAirActions />, d);
    fireEvent.click(screen.getByRole("button", { name: "Toggle privacy" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(d.setPrivacy).toHaveBeenCalledWith("private", "b1");
  });

  it("says why an action cannot be pressed, as the button's description", () => {
    const d = fakeDashboard({ apiEnabled: false });
    show(<OnAirActions />, d);
    const undo = screen.getByRole("button", { name: "Undo last change" });
    expect((undo as HTMLButtonElement).disabled).toBe(true);
    expect(document.getElementById(undo.getAttribute("aria-describedby")!)?.textContent).toBe("YouTube API is paused");
  });
});

function entry(over: Partial<BroadcastListEntry> = {}): BroadcastListEntry {
  return {
    id: "b1",
    title: "درس الفقه: أحكام الصيام",
    scheduledStartTime: null,
    privacyStatus: "private",
    lifeCycleStatus: "ready",
    boundStreamId: null,
    boundStreamTitle: null,
    autoStart: false,
    isLive: false,
    willAir: false,
    reason: "",
    appCreated: true,
    leftover: false,
    ...over,
  };
}

// Tester report 4, item 23: every row's Edit, Delete and Copy link had the same name, so a screen
// reader's button list read "Edit, Edit, Edit". Named per broadcast, as Presets names its rows.
describe("a broadcast row's buttons", () => {
  it("name the broadcast they act on", () => {
    show(<RowActions entry={entry({ title: "Friday khutbah" })} locked={false} onDeleted={vi.fn()} />, fakeDashboard());
    expect(screen.getByRole("button", { name: "Edit: Friday khutbah" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete: Friday khutbah" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy link: Friday khutbah" })).toBeTruthy();
  });

  it("keep the broadcast in the name of a locked button too", () => {
    show(<RowActions entry={entry({ title: "Friday khutbah" })} locked onDeleted={vi.fn()} />, fakeDashboard());
    expect(screen.getByRole("button", { name: "Edit: Friday khutbah" })).toBeTruthy();
  });
});

describe("deleting a broadcast asks first", () => {
  it("deletes nothing until confirmed, and Keep it has the focus", async () => {
    const remove = vi.spyOn(api.broadcasts, "remove").mockResolvedValue({ pinCleared: false } as never);
    show(<RowActions entry={entry()} locked={false} onDeleted={vi.fn()} />, fakeDashboard());
    fireEvent.click(screen.getByRole("button", { name: /^Delete:/ }));
    const dialog = await screen.findByRole("alertdialog");
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Keep it" }));
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep it" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(remove).not.toHaveBeenCalled();
  });

  it("never offers Delete on a broadcast that is on air or has aired", () => {
    const { unmount } = show(<RowActions entry={entry({ isLive: true })} locked={false} onDeleted={vi.fn()} />, fakeDashboard());
    expect(screen.queryByRole("button", { name: /^Delete:/ })).toBeNull();
    unmount();
    show(<RowActions entry={entry({ lifeCycleStatus: "complete" })} locked={false} onDeleted={vi.fn()} />, fakeDashboard());
    expect(screen.queryByRole("button", { name: /^Delete:/ })).toBeNull();
  });
});

describe("the YouTube API switch", () => {
  it("is named for what pressing it does", () => {
    show(<StatusPanel />, fakeDashboard({ state: null, apiEnabled: true }));
    expect(screen.getByRole("switch", { name: "Pause YouTube API" })).toBeTruthy();
    cleanup();
    show(<StatusPanel />, fakeDashboard({ state: null, apiEnabled: false }));
    expect(screen.getByRole("switch", { name: "Enable YouTube API" })).toBeTruthy();
  });

  it("is locked, and shown on, until the first state arrives", () => {
    const d = fakeDashboard({ state: null, apiKnown: false, apiEnabled: true });
    show(<StatusPanel />, d);
    const sw = screen.getByRole("switch", { name: "Pause YouTube API" }) as HTMLButtonElement;
    expect(sw.disabled).toBe(true);
    expect(sw.getAttribute("aria-checked")).toBe("true");
  });
});

describe("notices", () => {
  it("says contact with the app is lost, as an alert, and never as current state", async () => {
    show(<Notices />, fakeDashboard({ liveness: { kind: "lost", receivedAt: Date.now() - 90_000 } }));
    await waitFor(() => expect(screen.getByTestId("announce-assertive").textContent).toMatch(/out of date/));
  });

  it("announces a target conflict politely, as a status, not an alert", async () => {
    const state = fakeState({
      targetConflict: { code: "MULTIPLE_UPCOMING", message: "3 upcoming broadcasts exist.", ids: ["a", "b"] },
    });
    show(<Notices />, fakeDashboard({ state }));
    await waitFor(() => expect(screen.getByTestId("announce-polite").textContent).toMatch(/3 upcoming broadcasts exist/));
    expect(screen.getByTestId("announce-assertive").textContent).not.toMatch(/upcoming/);
    expect(screen.queryAllByRole("alert").filter((n) => n.getAttribute("data-testid") !== "announce-assertive")).toEqual([]);
  });
});

// Caveat rules, 2026-12-15: after a press off the target, Undo says it reverts the target's earlier
// change, naming it, and that the last press cannot be undone here.
describe("Undo after a press on another broadcast", () => {
  it("names the target's change it reverts, and the press it cannot undo", () => {
    const undo = { label: "Friday", capturedAt: "2026-12-15T10:00:00Z", privacy: null, targetTitle: "Main hall", elsewhere: { id: "y", title: "Women" } };
    const d = fakeDashboard({ state: fakeState({ status: { privacyStatus: "private", title: "Main hall" }, undo } as never) });
    show(<OnAirActions />, d);
    expect(screen.getByText(/Reverts the earlier change on/).textContent).toBe(
      "Reverts the earlier change on \u201c\u2068Main hall\u2069\u201d, back to \u201c\u2068Friday\u2069\u201d. The last press, on \u201c\u2068Women\u2069\u201d, can\u2019t be undone here.",
    );
  });
});
