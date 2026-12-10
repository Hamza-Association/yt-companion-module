// @vitest-environment jsdom
// Ported from the old components/BroadcastList.test.tsx (spec checklist 58–68, 72–73, 80–86,
// 92–94, 99–101): the same assertions, against the redesigned What will air, Where edits land and
// Broadcasts cards.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BroadcastListEntry, BroadcastListing } from "@app/shared";
import { fakeDashboard, fakeState, WithDashboard } from "../../app/dashboard-fixture.js";
import type { Dashboard } from "../../app/dashboard.js";
import { api } from "../../api.js";
import { resetBroadcasts } from "../../lib/broadcastStore.js";
import { pinGoneLine, resetPinGone } from "../../lib/pinGone.js";
import { COPIED_MS } from "../../lib/useCopied.js";
import { BroadcastList, TargetList, WhatWillAir } from "./BroadcastList.js";

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }));
vi.mock("sonner", async (importOriginal) => {
  const real = await importOriginal<typeof import("sonner")>();
  return { ...real, toast: Object.assign(vi.fn(), { ...real.toast, error: toastError, success: vi.fn(), dismiss: vi.fn() }) };
});

function entry(over: Partial<BroadcastListEntry>): BroadcastListEntry {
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
    reason: "On “Main hall”, the encoder's key, with auto-start on. It starts when the encoder does.",
    appCreated: true,
    leftover: false,
    ...over,
  };
}

const listing = (entries: BroadcastListEntry[], over: Partial<BroadcastListing> = {}): BroadcastListing =>
  ({
    entries,
    verdict: "“Friday khutbah” will air.",
    contested: false,
    encoderStreamId: "s1",
    encoderStreamTitle: "Main hall",
    encoderSource: "setting",
    air: { state: "will-air" },
    quotaUnits: 3,
    ...over,
  }) as BroadcastListing;

const TWO = [
  entry({ id: "b1", title: "Friday khutbah", willAir: true }),
  entry({ id: "b2", title: "Tafsir night", boundStreamId: null, boundStreamTitle: null, autoStart: false, reason: "No stream key, so no encoder can feed it." }),
];

const list = () => vi.spyOn(api.broadcasts, "list");

function show(ui: React.ReactNode, value: Dashboard = fakeDashboard()) {
  return render(<WithDashboard value={value}>{ui}</WithDashboard>);
}

const skeleton = (c: HTMLElement) => c.querySelector('[data-slot="skeleton"]');

beforeEach(() => {
  resetBroadcasts();
  toastError.mockReset();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetPinGone();
  vi.useRealTimers();
});

describe("the list (ported)", () => {
  it("leads with the verdict, in plain words", async () => {
    list().mockResolvedValue(listing(TWO));
    show(<WhatWillAir />);
    expect(await screen.findByText("“Friday khutbah” will air.")).toBeTruthy();
  });

  it("asks YouTube for nothing while the API is paused, and says so", () => {
    const read = list().mockResolvedValue(listing(TWO));
    show(<WhatWillAir />, fakeDashboard({ apiEnabled: false }));
    expect(read).not.toHaveBeenCalled();
    expect(screen.getByText(/The YouTube API is paused/)).toBeTruthy();
  });

  it("asks for nothing before the state says whether the API is paused", () => {
    const read = list().mockResolvedValue(listing(TWO));
    show(<WhatWillAir />, fakeDashboard({ apiKnown: false }));
    expect(read).not.toHaveBeenCalled();
    expect(screen.getByText("Waiting for the connection…")).toBeTruthy();
  });

  it("stands a placeholder in for the list it has never read, and announces the wait", async () => {
    list().mockReturnValue(new Promise(() => {}));
    const { container } = show(<WhatWillAir />);
    expect(skeleton(container)).toBeTruthy();
    expect(await screen.findByText("Reading the channel…")).toBeTruthy();
  });

  it("keeps the rows it already has when the operator refreshes", async () => {
    const read = list().mockResolvedValueOnce(listing(TWO));
    show(<BroadcastList />);
    await screen.findByRole("radio", { name: /Tafsir night/ });
    read.mockReturnValue(new Promise(() => {}));
    fireEvent.click(screen.getByRole("button", { name: /Refresh list/ }));
    await screen.findByRole("button", { name: /Reading…/ });
    expect(screen.getByRole("radio", { name: /Tafsir night/ })).toBeTruthy();
  });

  it("replaces the placeholder with the failure, and does not bring it back on a later press", async () => {
    const read = list().mockRejectedValueOnce(new Error("The channel could not be read."));
    const { container } = show(<WhatWillAir />);
    expect(await screen.findByText("The channel could not be read.")).toBeTruthy();
    expect(skeleton(container)).toBeNull();
    read.mockReturnValue(new Promise(() => {}));
    fireEvent.click(screen.getByRole("button", { name: /Refresh list/ }));
    await screen.findByRole("button", { name: /Reading…/ });
    expect(skeleton(container)).toBeNull();
  });

  it("reads the channel once per session, shared by Live and Broadcasts, and again only on Refresh", async () => {
    const read = list().mockResolvedValue(listing(TWO));
    const first = show(<WhatWillAir />);
    await screen.findByText("“Friday khutbah” will air.");
    first.unmount();
    show(<BroadcastList />);
    await screen.findByRole("radio", { name: /Tafsir night/ });
    expect(read).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: /Refresh list/ }));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  });

  it("marks exactly the row that will air, and says so in the row itself", async () => {
    list().mockResolvedValue(listing(TWO));
    show(<TargetList />);
    expect(await screen.findByRole("radio", { name: /Friday khutbah.*Will air/ })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Tafsir night" })).toBeTruthy();
    expect(screen.getAllByText("Will air")).toHaveLength(1);
  });

  it("shows the evidence the decision is made from: start, key, auto-start and privacy", async () => {
    list().mockResolvedValue(listing(TWO));
    show(<TargetList />);
    const radio = await screen.findByRole("radio", { name: /Friday khutbah/ });
    const facts = document.getElementById(radio.getAttribute("aria-describedby")!.split(" ")[0])!;
    expect(facts.textContent).toMatch(/Main hall/);
    expect(facts.textContent).toMatch(/Auto-start on/);
    expect(facts.textContent).toMatch(/Unlisted/);
    const other = screen.getByRole("radio", { name: "Tafsir night" });
    expect(document.getElementById(other.getAttribute("aria-describedby")!.split(" ")[0])!.textContent).toMatch(
      /No stream key.*Auto-start off/,
    );
  });
});

describe("where edits land (ported)", () => {
  it("pins the broadcast the operator picks, then shows the choice from the state it reads back", async () => {
    list().mockResolvedValue(listing(TWO));
    const pin = vi.spyOn(api.target, "pin").mockResolvedValue(undefined as never);
    const after = fakeState({ targetPin: { id: "b2", label: "Tafsir night", pinnedAt: "2026-12-07T10:00:00Z" } });
    vi.spyOn(api, "state").mockResolvedValue(after);
    const d = fakeDashboard();
    show(<TargetList />, d);
    fireEvent.click(await screen.findByRole("radio", { name: /Tafsir night/ }));
    await waitFor(() => expect(pin).toHaveBeenCalledWith("b2", "Tafsir night"));
    await waitFor(() => expect(d.applyState).toHaveBeenCalledWith(after));
  });

  it("does not call a pin that was saved a failure when the state read after it fails", async () => {
    list().mockResolvedValue(listing(TWO));
    const pin = vi.spyOn(api.target, "pin").mockResolvedValue(undefined as never);
    const state = vi.spyOn(api, "state").mockRejectedValue(new Error("Could not reach the app."));
    show(<TargetList />, fakeDashboard());
    fireEvent.click(await screen.findByRole("radio", { name: /Tafsir night/ }));
    await waitFor(() => expect(pin).toHaveBeenCalled());
    await waitFor(() => expect(state).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("Could not reach the app.")).toBeNull();
  });

  it("shows which row the pin is on from state, not from its own memory", async () => {
    list().mockResolvedValue(listing(TWO));
    const state = fakeState({ targetPin: { id: "b2", label: "Tafsir night", pinnedAt: "2026-12-07T10:00:00Z" } });
    show(<TargetList />, fakeDashboard({ state }));
    const pinned = await screen.findByRole("radio", { name: /Tafsir night, Target/ });
    expect(pinned.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "Choose automatically" }).getAttribute("aria-checked")).toBe("false");
  });

  it("clears the pin when Choose automatically is picked", async () => {
    list().mockResolvedValue(listing(TWO));
    const pin = vi.spyOn(api.target, "pin").mockResolvedValue(undefined as never);
    vi.spyOn(api, "state").mockResolvedValue(fakeState());
    const state = fakeState({ targetPin: { id: "b2", label: "Tafsir night", pinnedAt: "2026-12-07T10:00:00Z" } });
    show(<TargetList />, fakeDashboard({ state }));
    await screen.findByRole("radio", { name: /Tafsir night/ });
    fireEvent.click(screen.getByRole("radio", { name: "Choose automatically" }));
    await waitFor(() => expect(pin).toHaveBeenCalledWith(null, null));
  });

  it("checks Choose automatically when nothing is pinned", async () => {
    list().mockResolvedValue(listing(TWO));
    show(<TargetList />);
    await screen.findByRole("radio", { name: /Tafsir night/ });
    expect(screen.getByRole("radio", { name: "Choose automatically" }).getAttribute("aria-checked")).toBe("true");
  });

  it("keeps a way back to automatic when the channel lists nothing, or the read fails", async () => {
    list().mockResolvedValueOnce(listing([]));
    show(<TargetList />);
    expect(await screen.findByRole("radio", { name: "Choose automatically" })).toBeTruthy();
    cleanup();
    resetBroadcasts();
    list().mockRejectedValueOnce(new Error("The channel could not be read."));
    show(<TargetList />);
    await waitFor(() => expect(screen.getByRole("radio", { name: "Choose automatically" })).toBeTruthy());
  });

  it("offers no picking at all while the API is paused", () => {
    list().mockResolvedValue(listing(TWO));
    show(<TargetList />, fakeDashboard({ apiEnabled: false }));
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  it("will not let a live broadcast be picked, and gives the reason", async () => {
    list().mockResolvedValue(listing([entry({ id: "live", title: "On now", isLive: true }), ...TWO]));
    show(<TargetList />);
    const live = await screen.findByRole("radio", { name: /On now, On air/ });
    expect(live.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("On air. Edits go to the live broadcast, whatever is chosen.")).toBeTruthy();
  });

  it("keeps the list on screen when the pin write fails, and says why", async () => {
    list().mockResolvedValue(listing(TWO));
    vi.spyOn(api.target, "pin").mockRejectedValue(new Error("The pin could not be saved."));
    show(<TargetList />);
    fireEvent.click(await screen.findByRole("radio", { name: /Tafsir night/ }));
    await waitFor(() =>
      expect(screen.getAllByRole("alert").some((a) => a.textContent === "The pin could not be saved.")).toBe(true),
    );
    expect(screen.getByRole("radio", { name: /Tafsir night/ })).toBeTruthy();
  });
});

describe("managing broadcasts (ported)", () => {
  it("offers no row actions on the Live page's list", async () => {
    list().mockResolvedValue(listing(TWO));
    show(<TargetList />);
    await screen.findByRole("radio", { name: /Tafsir night/ });
    expect(screen.queryByRole("button", { name: /Copy link|Edit|Delete/ })).toBeNull();
  });

  it("names itself for the collection it manages, and leads with the same verdict", async () => {
    list().mockResolvedValue(listing(TWO));
    show(<BroadcastList />);
    expect(screen.getByRole("heading", { name: "Broadcasts" })).toBeTruthy();
    expect(await screen.findByText("“Friday khutbah” will air.")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /Copy link/ })).toHaveLength(2);
  });

  it("copies the watch link of the row it was pressed on, says Copied there only, then hands the button back", async () => {
    list().mockResolvedValue(listing(TWO));
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    show(<BroadcastList />);
    await screen.findByRole("radio", { name: /Tafsir night/ });
    vi.useFakeTimers();
    const [, second] = screen.getAllByRole("button", { name: /Copy link/ });
    await act(async () => {
      fireEvent.click(second);
    });
    expect(writeText).toHaveBeenCalledWith("https://www.youtube.com/watch?v=b2");
    expect(screen.getAllByRole("button", { name: /Copied/ })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /Copy link/ })).toHaveLength(1);
    act(() => vi.advanceTimersByTime(COPIED_MS));
    expect(screen.queryByRole("button", { name: /Copied/ })).toBeNull();
    vi.unstubAllGlobals();
  });

  it("puts the link on screen when the clipboard refuses, rather than claiming it was copied", async () => {
    list().mockResolvedValue(listing(TWO));
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: vi.fn().mockRejectedValue(new Error("denied")) } });
    const exec = document.execCommand;
    document.execCommand = vi.fn(() => false);
    show(<BroadcastList />);
    await screen.findByRole("radio", { name: /Tafsir night/ });
    fireEvent.click(screen.getAllByRole("button", { name: /Copy link/ })[0]);
    expect(await screen.findByText(/copy it by hand/)).toBeTruthy();
    expect(screen.getByText("https://www.youtube.com/watch?v=b1")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Copied/ })).toBeNull();
    document.execCommand = exec;
    vi.unstubAllGlobals();
  });
});

describe("after a delete (ported)", () => {
  const confirmDelete = async (title: string) => {
    const row = (await screen.findByRole("radio", { name: new RegExp(title) })).closest("div.grid") as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: /^Delete$/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete from YouTube" }));
  };

  it("says the target is gone, rather than quietly choosing another, and reads the list again", async () => {
    const read = list().mockResolvedValue(listing(TWO));
    vi.spyOn(api.broadcasts, "remove").mockResolvedValue({ pinCleared: true } as never);
    vi.spyOn(api, "state").mockResolvedValue(fakeState());
    const state = fakeState({ targetPin: { id: "b2", label: "Tafsir night", pinnedAt: "2026-12-07T10:00:00Z" } });
    show(<BroadcastList />, fakeDashboard({ state }));
    await confirmDelete("Tafsir night");
    expect(await screen.findByText(/Tafsir night.*was the target\. Edits now go to the broadcast the app picks/)).toBeTruthy();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  });

  it("does not call a deletion that worked a failure when the state read after it fails", async () => {
    const read = list().mockResolvedValue(listing(TWO));
    vi.spyOn(api.broadcasts, "remove").mockResolvedValue({ pinCleared: true } as never);
    const state = vi.spyOn(api, "state").mockRejectedValue(new Error("Could not reach the app."));
    const pinned = fakeState({ targetPin: { id: "b2", label: "Tafsir night", pinnedAt: "2026-12-07T10:00:00Z" } });
    show(<BroadcastList />, fakeDashboard({ state: pinned }));
    await confirmDelete("Tafsir night");
    expect(await screen.findByText(/Tafsir night.*was the target\. Edits now go to the broadcast the app picks/)).toBeTruthy();
    await waitFor(() => expect(state).toHaveBeenCalled());
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(toastError).not.toHaveBeenCalled();
  });

  // Review of #107: a failed Delete, or one that could not clear the pin, must not leave this tab
  // treating the pinned-deleted notice as already said.
  it.each([
    ["fails", () => vi.spyOn(api.broadcasts, "remove").mockRejectedValue(new Error("YouTube said no"))],
    ["could not clear the pin", () => vi.spyOn(api.broadcasts, "remove").mockResolvedValue({ pinCleared: false } as never)],
  ])("leaves the pinned-deleted notice to say it when the Delete %s", async (_, stub) => {
    list().mockResolvedValue(listing(TWO));
    const remove = stub();
    const state = fakeState({ targetPin: { id: "b2", label: "Tafsir night", pinnedAt: "2026-12-07T10:00:00Z" } });
    show(<BroadcastList />, fakeDashboard({ state }));
    await confirmDelete("Tafsir night");
    await waitFor(() => expect(remove).toHaveBeenCalled());
    await waitFor(() => expect(pinGoneLine({ id: "b2", title: "Tafsir night", at: "2026-12-07T10:01:00Z" }, null)).not.toBeNull());
  });

  // Review of #107: the row whose Delete asked is gone after the re-read, so focus goes to the heading.
  it("puts focus on the Broadcasts heading once the broadcast is deleted", async () => {
    // The re-read lands after the question has closed, as it does over the network.
    list()
      .mockResolvedValueOnce(listing(TWO))
      .mockImplementation(() => new Promise((r) => setTimeout(() => r(listing([TWO[0]])), 100)));
    vi.spyOn(api.broadcasts, "remove").mockResolvedValue({ pinCleared: false } as never);
    show(<BroadcastList />);
    const row = (await screen.findByRole("radio", { name: /Tafsir night/ })).closest("div.grid") as HTMLElement;
    const del = within(row).getByRole("button", { name: /^Delete$/ });
    del.focus();
    fireEvent.click(del);
    fireEvent.click(await screen.findByRole("button", { name: "Delete from YouTube" }));
    await waitFor(() => expect(screen.queryByRole("radio", { name: /Tafsir night/ })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Broadcasts" })));
  });

  it("shows the server's warning when YouTube deleted it but the app's own bookkeeping failed", async () => {
    list().mockResolvedValue(listing(TWO));
    const warning =
      "Deleted “Tafsir night” from YouTube, but the app could not clear what was waiting for it from disk (ENOSPC). Free up disk space before restarting the app.";
    vi.spyOn(api.broadcasts, "remove").mockResolvedValue({ pinCleared: false, warning } as never);
    show(<BroadcastList />);
    await confirmDelete("Tafsir night");
    expect(await screen.findByText(warning)).toBeTruthy();
  });

  it("asks a question that names the broadcast and the link that stops working", async () => {
    list().mockResolvedValue(listing(TWO));
    show(<BroadcastList />);
    const row = (await screen.findByRole("radio", { name: /Tafsir night/ })).closest("div.grid") as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: /^Delete$/ }));
    const question = await screen.findByRole("alertdialog");
    expect(within(question).getByRole("heading").textContent).toMatch(/Delete “.*Tafsir night.*” from YouTube\?/);
    expect(within(question).getByText("https://www.youtube.com/watch?v=b2")).toBeTruthy();
  });

  it("keeps the row and says why when the deletion is refused", async () => {
    list().mockResolvedValue(listing(TWO));
    vi.spyOn(api.broadcasts, "remove").mockRejectedValue(new Error("YouTube refused the deletion."));
    show(<BroadcastList />);
    await confirmDelete("Tafsir night");
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("YouTube refused the deletion.", expect.anything()));
    expect(screen.getByRole("radio", { name: /Tafsir night/ })).toBeTruthy();
  });
});
