// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BroadcastListEntry, BroadcastListing } from "@app/shared";
import { fakeDashboard, fakeState, WithDashboard } from "../../app/dashboard-fixture.js";
import { api } from "../../api.js";
import { resetBroadcasts } from "../../lib/broadcastStore.js";
import { Notices } from "../notices/Notices.js";
import { TargetList, WhatWillAir } from "./BroadcastList.js";

const TITLE = "درس الفقه: أحكام الصيام";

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
    reason: "",
    appCreated: true,
    leftover: false,
    ...over,
  };
}

/** When the server read the channel for the listing; the state's refresh is compared with it. */
const LISTED_AT = "2026-12-07T10:00:00.000Z";

const listing = (entries: BroadcastListEntry[]): BroadcastListing =>
  ({
    entries,
    verdict: "“Friday khutbah” will air.",
    contested: false,
    encoderStreamId: "s1",
    encoderStreamTitle: "Main hall",
    encoderSource: "setting",
    air: { state: "will-air" },
    quotaUnits: 3,
    readAt: LISTED_AT,
  }) as BroadcastListing;

beforeEach(() => resetBroadcasts());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("compact rows", () => {
  const rows = [
    entry({ id: "pinned", title: "Pinned one", reason: "On “Main hall”, the encoder's key, with auto-start on. It starts when the encoder does." }),
    entry({ id: "other", title: TITLE, reason: "No stream key, so no encoder can feed it.", leftover: true }),
  ];

  it("shows the reason on the target row only, and still gives every radio its reason", async () => {
    vi.spyOn(api.broadcasts, "list").mockResolvedValue(listing(rows));
    const state = fakeState({ targetPin: { id: "pinned", label: "Pinned one", pinnedAt: "2026-12-07T10:00:00Z" } });
    render(
      <WithDashboard value={fakeDashboard({ state })}>
        <TargetList />
      </WithDashboard>,
    );
    const other = await screen.findByRole("radio", { name: new RegExp(TITLE) });
    const reasonOf = (radio: HTMLElement) => document.getElementById(radio.getAttribute("aria-describedby")!.split(" ")[1])!;
    expect(reasonOf(other).className).toContain("sr-only");
    expect(reasonOf(other).textContent).toBe("No stream key, so no encoder can feed it.");
    const pinned = screen.getByRole("radio", { name: /Pinned one/ });
    expect(reasonOf(pinned).className).not.toContain("sr-only");
  });

  it("keeps the id and the leftover explanation under Why?", async () => {
    vi.spyOn(api.broadcasts, "list").mockResolvedValue(listing(rows));
    render(
      <WithDashboard value={fakeDashboard()}>
        <TargetList />
      </WithDashboard>,
    );
    const why = await screen.findByRole("button", { name: `Why? ${TITLE}` });
    expect(screen.queryByText("other")).toBeNull();
    expect(why.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(why);
    expect(why.getAttribute("aria-expanded")).toBe("true");
    const more = document.getElementById(why.getAttribute("aria-controls")!)!;
    expect(within(more).getByText("other")).toBeTruthy();
    expect(more.textContent).toMatch(/this app did not make it/);
  });

  it("says nothing about the list's rows while the API is paused, and reads nothing", () => {
    const list = vi.spyOn(api.broadcasts, "list");
    render(
      <WithDashboard value={fakeDashboard({ apiEnabled: false })}>
        <WhatWillAir />
        <TargetList />
      </WithDashboard>,
    );
    expect(screen.getByText(/The YouTube API is paused/)).toBeTruthy();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(list).not.toHaveBeenCalled();
  });
});

describe("the conflict notice", () => {
  it("names the broadcasts by title, keeps the id quiet, and points at Broadcasts first", async () => {
    vi.spyOn(api.broadcasts, "list").mockResolvedValue(listing([entry({ id: "a", title: TITLE })]));
    const state = fakeState({
      targetConflict: { code: "MULTIPLE_UPCOMING", message: "2 upcoming broadcasts. Edits go to “A”, which may not be the one you start. Delete the extra ones.", ids: ["a", "b"] },
    });
    render(
      <WithDashboard value={fakeDashboard({ state })}>
        <Notices />
        <TargetList />
      </WithDashboard>,
    );
    await screen.findByRole("radio", { name: new RegExp(TITLE) });
    const item = screen.getByText("a").closest("li")!;
    expect(item.textContent).toContain(TITLE);
    expect(screen.getByRole("link", { name: "Open Broadcasts" }).getAttribute("href")).toBe("/broadcasts");
    // #83's shared remedy: this app's Broadcasts page, and Studio only by its Content page.
    const text = document.body.textContent ?? "";
    expect(text).toContain("on the Broadcasts page");
    expect(text).not.toMatch(/in YouTube Studio(?! under Content)/);
  });
});

describe("the verdict's age", () => {
  const showVerdict = (state = fakeState()) => {
    vi.spyOn(api.broadcasts, "list").mockResolvedValue(listing([entry({ willAir: true })]));
    render(
      <WithDashboard value={fakeDashboard({ state })}>
        <WhatWillAir />
      </WithDashboard>,
    );
  };

  it("always says when the channel was read, even while contact holds", async () => {
    showVerdict();
    expect(await screen.findByText("“Friday khutbah” will air.")).toBeTruthy();
    expect(screen.getByText(/^Read at \d{2}:\d{2}:\d{2}\.$/)).toBeTruthy();
    expect(screen.queryByText(/out of date/i)).toBeNull();
  });

  const onAir = { state: "on-air", label: "On air", title: "Friday khutbah", leftovers: null };

  it("is marked out of date when the app's live readout has moved on, and points to Refresh list", async () => {
    // Refreshed after the list was read, by the server's clock, and it says something else airs.
    showVerdict(fakeState({ air: onAir, lastRefreshedAt: "2026-12-07T10:00:05.000Z" }));
    expect(await screen.findByText("“Friday khutbah” will air.")).toBeTruthy();
    const note = screen.getByText(/out of date/i);
    expect(note.textContent).toMatch(/Refresh list/);
    expect(note.textContent).toMatch(/Read at \d{2}:\d{2}:\d{2}/);
  });

  it("is not marked out of date when the list was read after the live readout last refreshed", async () => {
    // The list is the newer answer: the readout's different air is the older one, not the list.
    showVerdict(fakeState({ air: onAir, lastRefreshedAt: "2026-12-07T09:59:55.000Z" }));
    expect(await screen.findByText("“Friday khutbah” will air.")).toBeTruthy();
    expect(screen.queryByText(/out of date/i)).toBeNull();
  });

  it("is not marked out of date when the readout's refresh time is not known", async () => {
    showVerdict(fakeState({ air: onAir, lastRefreshedAt: null }));
    expect(await screen.findByText("“Friday khutbah” will air.")).toBeTruthy();
    expect(screen.queryByText(/out of date/i)).toBeNull();
  });
});
