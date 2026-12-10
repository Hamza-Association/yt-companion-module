// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TARGET_CONFLICT_GLOSSARY, type BroadcastListEntry, type BroadcastListing } from "@app/shared";
import { fakeDashboard, fakeState, WithDashboard } from "../../app/dashboard-fixture.js";
import { api } from "../../api.js";
import { resetBroadcasts } from "../../lib/broadcastStore.js";
import { CHANGES_REFUSED_NOTE, CHANGES_REFUSED_REASON, RIDING_CAN_CHANGE, STRAYS_IN_STUDIO } from "../../lib/studioCopy.js";
import { Notices } from "../notices/Notices.js";
import { MadeHere } from "../schedule/MadeHere.js";
import { BroadcastList } from "./BroadcastList.js";

/**
 * Riding mode's Edit and Delete, by YouTube's reason (its live errors page): two reasons refuse
 * update and delete as well as insert, so both are shown off with the reason; livePermissionBlocked
 * refuses insert alone, so both stay.
 */

const entry = (over: Partial<BroadcastListEntry> = {}): BroadcastListEntry => ({
  id: "b1",
  title: "Friday khutbah",
  scheduledStartTime: null,
  privacyStatus: "public",
  lifeCycleStatus: "ready",
  boundStreamId: "s1",
  boundStreamTitle: "Main hall",
  autoStart: true,
  isLive: false,
  willAir: true,
  reason: "On “Main hall”, the encoder's key, with auto-start on. It starts when the encoder does.",
  appCreated: false,
  leftover: true,
  ...over,
});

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
  }) as BroadcastListing;

const riding = (reason: string | null) =>
  fakeDashboard({ state: fakeState({ liveEligibility: { mode: "riding", reason, message: null, checkedAt: null } }) });

/** The texts a control is described by. */
function reasonOf(el: HTMLElement): string {
  return (el.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
}

async function showList(value: ReturnType<typeof fakeDashboard>) {
  vi.spyOn(api.broadcasts, "list").mockResolvedValue(listing([entry()]));
  render(
    <WithDashboard value={value}>
      <BroadcastList />
    </WithDashboard>,
  );
  return screen.findByRole("button", { name: /^Edit:/ });
}

beforeEach(() => resetBroadcasts());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe.each(["insufficientLivePermissions", "liveStreamingNotEnabled", null])("riding for %s", (reason) => {
  it("shows Edit and Delete off, each read with why and where to go instead", async () => {
    const edit = await showList(riding(reason));
    const del = screen.getByRole("button", { name: /^Delete:/ });
    for (const button of [edit, del]) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
      expect(reasonOf(button)).toContain(CHANGES_REFUSED_REASON);
    }
    expect(CHANGES_REFUSED_REASON).toMatch(/in YouTube Studio under Content/);
    expect(screen.getByText(CHANGES_REFUSED_NOTE)).toBeTruthy();
  });

  it("explains a leftover with Studio's Content page, not this app's Delete", async () => {
    await showList(riding(reason));
    fireEvent.click(screen.getByRole("button", { name: /Why\? Friday khutbah/ }));
    const why = screen.getByText(/this app did not make it/);
    expect(why.textContent).toMatch(/make it private or delete it in YouTube Studio under Content/);
    expect(why.textContent).not.toMatch(/Broadcasts page/);
  });
});

describe("riding for livePermissionBlocked", () => {
  it("keeps Edit and Delete, and says only creating is refused", async () => {
    const edit = await showList(riding("livePermissionBlocked"));
    expect((edit as HTMLButtonElement).disabled).toBe(false);
    const del = screen.getByRole("button", { name: /^Delete:/ });
    expect((del as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByText(RIDING_CAN_CHANGE)).toBeTruthy();
    fireEvent.click(del);
    expect(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Keep it" })).toBeTruthy();
  });
});

describe("driving", () => {
  it("locks nothing and shows no riding note", async () => {
    const edit = await showList(fakeDashboard());
    expect((edit as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: /^Delete:/ }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText(CHANGES_REFUSED_NOTE)).toBeNull();
    expect(screen.queryByText(RIDING_CAN_CHANGE)).toBeNull();
  });
});

describe("a target conflict whose remedy is a delete", () => {
  const conflicted = (reason: string | null) =>
    fakeDashboard({
      state: fakeState({
        liveEligibility: { mode: "riding", reason, message: null, checkedAt: null },
        targetConflict: { code: "MULTIPLE_UPCOMING", message: "3 upcoming broadcasts exist.", ids: ["a", "b"] },
      }),
    });
  const onScreen = (text: string) =>
    screen.queryAllByText(text).filter((el) => !el.closest('[data-testid^="announce-"]'));

  it("sends the strays to Studio's Content page while YouTube refuses this app's deletes", () => {
    render(
      <WithDashboard value={conflicted("insufficientLivePermissions")}>
        <Notices />
      </WithDashboard>,
    );
    expect(onScreen(STRAYS_IN_STUDIO)).toHaveLength(1);
    expect(onScreen(TARGET_CONFLICT_GLOSSARY.MULTIPLE_UPCOMING.remedy)).toHaveLength(0);
  });

  it("keeps the glossary's remedy, this app's Delete, when YouTube allows deletes", () => {
    render(
      <WithDashboard value={conflicted("livePermissionBlocked")}>
        <Notices />
      </WithDashboard>,
    );
    expect(onScreen(TARGET_CONFLICT_GLOSSARY.MULTIPLE_UPCOMING.remedy)).toHaveLength(1);
    expect(onScreen(STRAYS_IN_STUDIO)).toHaveLength(0);
  });

  // Tester report 4, item 3: the heading said "Two" whatever the count.
  it("heads the banner with the server's words when it sends them", () => {
    render(
      <WithDashboard
        value={fakeDashboard({
          state: fakeState({
            targetConflict: {
              code: "SHARED_STREAM_KEY",
              heading: "Three broadcasts share your stream key",
              message: "3 upcoming broadcasts share one stream key.",
              ids: ["a", "b", "c"],
            },
          }),
        })}
      >
        <Notices />
      </WithDashboard>,
    );
    expect(onScreen("Three broadcasts share your stream key")).toHaveLength(1);
  });

  // Tester report 4, item 6: with no list read (Presets, Schedule) the banner named bare ids, and a
  // Companion retitle did not reach it.
  it("names its broadcasts from the conflict's titles, the pushed target's title first", () => {
    render(
      <WithDashboard
        value={fakeDashboard({
          state: fakeState({
            status: { broadcastId: "a", title: "Retitled from Companion" },
            targetConflict: {
              code: "SHARED_STREAM_KEY",
              message: "2 upcoming broadcasts share one stream key.",
              ids: ["a", "b"],
              titles: { a: "Old title", b: "Tonight" },
            },
          }),
        })}
      >
        <Notices />
      </WithDashboard>,
    );
    expect(onScreen("Retitled from Companion").length).toBeGreaterThan(0);
    expect(onScreen("Tonight")).toHaveLength(1);
    expect(onScreen("Old title")).toHaveLength(0);
  });
});

describe("Made here's Delete, by YouTube's reason", () => {
  const made = {
    records: [
      {
        id: "yt1",
        title: "خطبة الجمعة",
        privacyStatus: "unlisted",
        scheduledStartTime: new Date(Date.now() + 86_400_000).toISOString(),
        streamId: "stream-main",
        watchUrl: "https://www.youtube.com/watch?v=yt1",
        createdAt: new Date().toISOString(),
        presetId: null,
        airedAt: null,
        retiredAt: null,
        retiredReason: null,
        intendedStreamId: null,
      },
    ],
    error: null,
    reading: false,
    reread: vi.fn().mockResolvedValue(undefined),
  } as never;

  it("is off with the reason while YouTube refuses this channel's deletes", () => {
    render(
      <WithDashboard value={riding("insufficientLivePermissions")}>
        <MadeHere made={made} />
      </WithDashboard>,
    );
    const del = screen.getByRole("button", { name: /Delete/ });
    expect((del as HTMLButtonElement).disabled).toBe(true);
    expect(reasonOf(del)).toContain(CHANGES_REFUSED_REASON);
  });

  it("stays for livePermissionBlocked", () => {
    render(
      <WithDashboard value={riding("livePermissionBlocked")}>
        <MadeHere made={made} />
      </WithDashboard>,
    );
    expect((screen.getByRole("button", { name: /Delete/ }) as HTMLButtonElement).disabled).toBe(false);
  });
});
