// @vitest-environment jsdom
// Ported from the old StatusRail, HealthExplainer, NavBar, SessionNotice, RidingModeNotice and
// AdHocModal tests (spec checklist 11, 12, 36, 41–43, 46, 49, 50, 57, 231, 290, 291, 296): the same
// assertions, against the redesigned Status panel, sidebar, notices and On-air actions.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import { AIR_GLOSSARY, LIVE_ELIGIBILITY_GLOSSARY, TARGET_GLOSSARY, isolate } from "@app/shared";
import { SidebarProvider } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { api } from "../../api.js";
import { fakeDashboard, fakeState, WithDashboard } from "../../app/dashboard-fixture.js";
import { DashboardContext, type Dashboard } from "../../app/dashboard.js";
import { AppSidebar } from "../../app/shell/AppSidebar.js";
import { Announcer } from "../../lib/announcer.js";
import { AdHocDialog, adHocLanding } from "../live/AdHocDialog.js";
import { OnAirActions } from "../live/OnAirActions.js";
import { Notices } from "../notices/Notices.js";
import { StatusPanel } from "./StatusPanel.js";

beforeAll(() => {
  // The sidebar asks whether the screen is narrow; jsdom has no matchMedia.
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const panelState = (over: Record<string, unknown> = {}) =>
  fakeState({
    health: "ok",
    healthMessage: null,
    quota: { date: "2026-12-07", used: 4, limit: 10000, remaining: 9996 },
    lastRefreshedAt: null,
    air: { state: "contested", label: AIR_GLOSSARY.contested.label, meaning: AIR_GLOSSARY.contested.meaning, title: null, leftovers: [] },
    target: { state: "pinned", label: "Pinned", meaning: "Edits go to the broadcast picked here.", title: "Friday khutbah" },
    prepared: { label: "Nothing prepared", meaning: "Nothing is waiting.", remedy: "Prepare one.", title: null, scheduledStartTime: null, watchUrl: null },
    liveEligibility: { mode: "normal" },
    ...over,
  });

/**
 * Text on screen outside the announcer's live regions, which repeat a notice's words for a screen
 * reader a moment later: a plain lookup would find the notice twice once the announcer catches up.
 */
const onScreen = (text: string | RegExp) =>
  screen.queryAllByText(text).filter((el) => !el.closest('[data-testid^="announce-"]'));

function show(ui: React.ReactNode, value: Dashboard) {
  return render(<WithDashboard value={value}>{ui}</WithDashboard>);
}

describe("Status panel (ported from StatusRail and HealthExplainer)", () => {
  it("reads “If OBS starts” in the glossary's words", () => {
    show(<StatusPanel />, fakeDashboard({ state: panelState() }));
    expect(screen.getByText("Two could air")).toBeTruthy();
  });

  // Tester report 4, item 24: with the API paused, Health read "Healthy" and "If OBS starts" read
  // "Not worked out yet", as if the app were still reading YouTube.
  it("says Paused for health and for “If OBS starts” while the YouTube API is paused", () => {
    show(<StatusPanel />, fakeDashboard({ state: panelState({ apiEnabled: false, air: null }) }));
    expect(screen.queryByText("Healthy")).toBeNull();
    expect(screen.queryByText("Not worked out yet.")).toBeNull();
    expect(screen.getAllByText("Paused").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("Not worked out while the YouTube API is paused.")).toBeTruthy();
  });

  // Review of #118, item 4: once the other broadcast is live, "airs first when the encoder starts"
  // describes a moment that has passed.
  it("names the broadcast that airs first, and says on air now once it is live", () => {
    const prepared = (onAir: boolean) => ({
      state: "prepared",
      label: "Prepared and bound",
      meaning: "m",
      remedy: "r",
      keyColor: "Green",
      title: "Prayer",
      scheduledStartTime: null,
      watchUrl: null,
      airsFirst: { id: "lecture", title: "Lecture", onAir },
    });
    show(<StatusPanel />, fakeDashboard({ state: panelState({ prepared: prepared(false) }) }));
    expect(screen.getByText(/Airs first when the encoder starts/).closest("p")!.textContent).toBe("Airs first when the encoder starts: Lecture");
    cleanup();
    show(<StatusPanel />, fakeDashboard({ state: panelState({ prepared: prepared(true) }) }));
    expect(screen.queryByText(/Airs first when/)).toBeNull();
    expect(screen.getByText(/On air now/).closest("p")!.textContent).toBe("On air now: Lecture");
  });

  // Tester report 4, item 2: the go-live latch was invisible, and only an edit of store.json
  // could drop it.
  it("names the title waiting for the next live broadcast, and disarms it on request", async () => {
    const disarm = vi.spyOn(api.latch, "disarm").mockResolvedValue({ disarmed: true });
    const latch = { title: "Tonight's lesson", privacyStatus: "unlisted", targetId: "b1", targetTitle: "Friday khutbah", streamId: "s1", capturedAt: "2026-12-10T10:00:00Z" };
    const streams = [{ id: "s1", title: "Main hall", keyHint: null }];
    show(<StatusPanel />, fakeDashboard({ state: panelState({ armed: true, latch }), streams } as never));
    // The replay lands on a different broadcast going live on the key; the one written to has it.
    // Worded true for a broadcast a press created too (QA of #121, UX 4).
    expect(screen.getByText(/is on/).closest("p")!.textContent).toBe("“Tonight's lesson” (Unlisted) is on “Friday khutbah”.");
    expect(screen.getByText(/If YouTube airs/).closest("p")!.textContent).toBe(
      "If YouTube airs a different broadcast on “Main hall” instead, the app puts this title on that one too.",
    );
    // Review of #118, item 7: asks first, and Keep it changes nothing.
    fireEvent.click(screen.getByRole("button", { name: "Disarm…" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toMatch(/will not be applied when another broadcast goes live/);
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(disarm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Disarm…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Disarm" }));
    await waitFor(() => expect(disarm).toHaveBeenCalledTimes(1));
  });

  // Caveats audit, 2026-12-15: the title moves to the broadcast YouTube airs instead, but public
  // does not. Said where the move is promised, not only in the disclosure.
  it("says public does not move with the title when the waiting change was public", () => {
    const latch = { title: "Tonight's lesson", privacyStatus: null, publicLeft: true, targetId: "b1", targetTitle: "Friday khutbah", streamId: "s1", capturedAt: "2026-12-10T10:00:00Z" };
    const streams = [{ id: "s1", title: "Main hall", keyHint: null }];
    show(<StatusPanel />, fakeDashboard({ state: panelState({ armed: true, latch }), streams } as never));
    expect(screen.getByText(/If YouTube airs/).closest("p")!.textContent).toBe(
      "If YouTube airs a different broadcast on “Main hall” instead, the app puts this title on that one too, but not public: make it public yourself once it is live.",
    );
  });

  it("does not repeat the title when the broadcast it was written to already carries it", () => {
    const latch = { title: "Tonight's lesson", privacyStatus: null, targetId: "b1", targetTitle: "Tonight's lesson", streamId: "s1", capturedAt: "2026-12-10T10:00:00Z" };
    show(<StatusPanel />, fakeDashboard({ state: panelState({ armed: true, latch }) }));
    expect(screen.getByText(/is on/).closest("p")!.textContent).toBe("“Tonight's lesson” is on the broadcast waiting to air.");
  });

  // Review of #118, item 6: with no key known the replay never lands, so promising one is wrong.
  it("says it will not be re-applied when the key it was on is not known", () => {
    const latch = { title: "Tonight's lesson", privacyStatus: null, targetId: "b1", targetTitle: null, streamId: null, capturedAt: "2026-12-10T10:00:00Z" };
    show(<StatusPanel />, fakeDashboard({ state: panelState({ armed: true, latch }) }));
    expect(screen.queryByText(/If YouTube airs/)).toBeNull();
    expect(screen.getByText(/is on/).closest("p")!.textContent).toBe("“Tonight's lesson” is on the broadcast it was written to.");
    expect(screen.getByText(/not on a stream key/).closest("p")!.textContent).toBe(
      "That broadcast is not on a stream key, so no other broadcast gets this title when one goes live.",
    );
  });

  it("shows no waiting line when nothing is armed", () => {
    show(<StatusPanel />, fakeDashboard({ state: panelState({ armed: false, latch: null }) }));
    expect(screen.queryByText(/If YouTube airs/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Disarm" })).toBeNull();
  });

  it("shows the health label and keeps its meaning folded away until asked, wired to what it opens", () => {
    show(<StatusPanel />, fakeDashboard({ state: panelState() }));
    expect(screen.getByText("Healthy")).toBeTruthy();
    const toggle = screen.getByRole("button", { name: /What this means/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const panel = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(panel?.textContent).toBeTruthy();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("offers the firewall steps for offline, Reconnect for an auth error, and nothing otherwise", () => {
    show(<StatusPanel />, fakeDashboard({ state: panelState({ health: "offline" }) }));
    expect(screen.getByRole("link", { name: "See firewall steps" }).getAttribute("href")).toBe("#firewall");
    cleanup();
    show(<StatusPanel />, fakeDashboard({ state: panelState({ health: "auth_error" }) }));
    expect(screen.getByRole("link", { name: "Reconnect YouTube" }).getAttribute("href")).toBe("#reauth");
    cleanup();
    show(<StatusPanel />, fakeDashboard({ state: panelState() }));
    expect(screen.queryByRole("link", { name: /firewall|Reconnect/ })).toBeNull();
  });

  it("shows the server's health message when it sends one", () => {
    show(<StatusPanel />, fakeDashboard({ state: panelState({ health: "degraded", healthMessage: "Quota nearly spent." }) }));
    expect(screen.getByText("Quota nearly spent.")).toBeTruthy();
  });

  it("refreshes on demand, and locks the button while one runs and while the API is paused", () => {
    const d = fakeDashboard({ state: panelState() });
    show(<StatusPanel />, d);
    fireEvent.click(screen.getByRole("button", { name: /Refresh from YouTube/ }));
    expect(d.refreshFromYouTube).toHaveBeenCalledTimes(1);
    cleanup();
    show(<StatusPanel />, fakeDashboard({ state: panelState(), refreshing: true }));
    expect(screen.getByRole("button", { name: /Refreshing…/ }).hasAttribute("disabled")).toBe(true);
    cleanup();
    show(<StatusPanel />, fakeDashboard({ state: panelState(), apiEnabled: false }));
    expect(screen.getByRole("button", { name: /Refresh from YouTube/ }).hasAttribute("disabled")).toBe(true);
  });
});

describe("notices (ported from SessionNotice, RidingModeNotice and the reconnect banner)", () => {
  const expiring = (days: number) =>
    ({
      authenticated: true,
      authRequired: true,
      expiringSoon: true,
      absoluteExpiresAt: new Date(Date.now() + days * 86_400_000 + 3_600_000).toISOString(),
      account: { name: "omar", role: "admin" },
    }) as unknown as Dashboard["session"];

  it("warns how long a session near its cap has left, and says nothing while it is healthy", () => {
    show(<Notices />, fakeDashboard({ state: panelState(), session: expiring(3) }));
    expect(onScreen(/Your sign-in expires in 3 days/)).toHaveLength(1);
    cleanup();
    show(<Notices />, fakeDashboard({ state: panelState() }));
    expect(onScreen(/Your sign-in expires/)).toHaveLength(0);
  });

  it("renews without asking for the password again", async () => {
    const reauth = vi.spyOn(api.auth, "reauth").mockResolvedValue(undefined as never);
    vi.spyOn(api.auth, "me").mockResolvedValue({ authenticated: true, authRequired: true, expiringSoon: false } as never);
    show(<Notices />, fakeDashboard({ state: panelState(), session: expiring(1) }));
    expect(onScreen(/expires tomorrow/)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Stay signed in" }));
    await waitFor(() => expect(onScreen(/expires tomorrow/)).toHaveLength(0));
    expect(reauth).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("keeps the deadline visible when renewal fails, and says why", async () => {
    vi.spyOn(api.auth, "reauth").mockRejectedValue(new Error("The server refused the renewal."));
    show(<Notices />, fakeDashboard({ state: panelState(), session: expiring(0) }));
    fireEvent.click(screen.getByRole("button", { name: "Stay signed in" }));
    await waitFor(() => expect(onScreen("The server refused the renewal.")).toHaveLength(1));
    expect(onScreen(/expires today/)).toHaveLength(1);
  });

  it("says nothing about riding while the app may create broadcasts", () => {
    show(<Notices />, fakeDashboard({ state: panelState() }));
    expect(screen.queryByText(LIVE_ELIGIBILITY_GLOSSARY.riding.label)).toBeNull();
  });

  it("names YouTube as the refuser in the canonical words, with its own words as evidence", () => {
    const state = panelState({
      liveEligibility: { mode: "riding", reason: "liveStreamingNotEnabled", message: "The user is not enabled for live streaming." },
    });
    show(<Notices />, fakeDashboard({ state }));
    expect(screen.getByText(LIVE_ELIGIBILITY_GLOSSARY.riding.label)).toBeTruthy();
    expect(screen.getByText(LIVE_ELIGIBILITY_GLOSSARY.riding.meaning)).toBeTruthy();
    expect(screen.getByText("liveStreamingNotEnabled")).toBeTruthy();
    expect(screen.getByText("The user is not enabled for live streaming.")).toBeTruthy();
    // A status, not an alert: nothing is broken.
    expect(screen.getByText(LIVE_ELIGIBILITY_GLOSSARY.riding.label).closest('[role="alert"]')).toBeNull();
  });

  it("stays quiet about evidence YouTube did not give", () => {
    show(<Notices />, fakeDashboard({ state: panelState({ liveEligibility: { mode: "riding" } }) }));
    expect(screen.getByText(LIVE_ELIGIBILITY_GLOSSARY.riding.label)).toBeTruthy();
    expect(screen.queryByText("What YouTube said")).toBeNull();
  });

  it("shows Connection lost only on an auth error: Reconnect for an admin, who can fix it for a user", () => {
    show(<Notices />, fakeDashboard({ state: panelState({ health: "offline" }) }));
    expect(onScreen(/The sign-in stopped working/)).toHaveLength(0);
    cleanup();
    show(<Notices />, fakeDashboard({ state: panelState({ health: "auth_error" }) }));
    expect(onScreen(/Reconnect to carry on/)).toHaveLength(1);
    cleanup();
    show(<Notices />, fakeDashboard({ state: panelState({ health: "auth_error" }), admin: false }));
    expect(onScreen(/Ask an admin to reconnect/)).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /Reconnect/ })).toBeNull();
  });
});

describe("Ad-hoc update (ported from AdHocModal)", () => {
  const status = (over: Record<string, unknown> = {}) =>
    panelState({ status: { broadcastId: "b1", title: "Friday service", privacyStatus: "unlisted", isLive: false, noTarget: false, ...over } });

  it("names the broadcast by its title, pinned when nothing is on air, and the airing one when live", () => {
    expect(adHocLanding(status())).toBe(`Will update “${isolate("Friday khutbah")}” (pinned)`);
    expect(adHocLanding(status({ isLive: true }))).toBe(`Will update “${isolate("Friday khutbah")}” (the broadcast on air)`);
  });

  it("falls back to the kind of broadcast while it has no title", () => {
    const untitled = panelState({
      status: { broadcastId: "b1", title: null, privacyStatus: "unlisted", isLive: false, noTarget: false },
      target: { state: "guessed", label: "Best guess", meaning: "", title: null },
    });
    expect(adHocLanding(untitled)).toBe(`Will update ${TARGET_GLOSSARY.upcoming.label.toLowerCase()}`);
  });

  it("does not promise an update when the channel has no target at all", () => {
    expect(adHocLanding(status({ noTarget: true }))).toBe(TARGET_GLOSSARY.none.meaning);
    show(<AdHocDialog open onOpenChange={() => {}} />, fakeDashboard({ state: status({ noTarget: true }) }));
    expect(screen.queryByText(/^Will update/)).toBeNull();
  });

  // Tester report 4, item 19: the Title box opened empty, so fixing one word meant retyping it all.
  it("opens with the target's current title in the Title box", () => {
    show(<AdHocDialog open onOpenChange={() => {}} />, fakeDashboard({ state: panelState() }));
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Friday khutbah");
  });

  it("is unavailable while paused and with no target, and says why", () => {
    show(<OnAirActions />, fakeDashboard({ state: status(), apiEnabled: false }));
    const paused = screen.getByRole("button", { name: /Ad-hoc update/ });
    expect(paused.hasAttribute("disabled")).toBe(true);
    expect(document.getElementById(paused.getAttribute("aria-describedby") ?? "")?.textContent).toBe("YouTube API is paused");
    cleanup();
    show(<OnAirActions />, fakeDashboard({ state: status({ noTarget: true }) }));
    const none = screen.getByRole("button", { name: /Ad-hoc update/ });
    expect(none.hasAttribute("disabled")).toBe(true);
    expect(document.getElementById(none.getAttribute("aria-describedby") ?? "")?.textContent).toMatch(/No broadcast\. Prepare one on Schedule, or go live/);
  });
});

describe("the page list (ported from NavBar)", () => {
  function sidebarAt(path: string, value: Dashboard) {
    return render(
      <MemoryRouter initialEntries={[path]}>
        <DashboardContext.Provider value={value}>
          <TooltipProvider>
            <SidebarProvider>
              <AppSidebar />
            </SidebarProvider>
            <Announcer />
          </TooltipProvider>
        </DashboardContext.Provider>
      </MemoryRouter>,
    );
  }
  const current = () => screen.getAllByRole("link").filter((a) => a.getAttribute("aria-current") === "page");

  it("offers every page, and marks the one being shown", () => {
    sidebarAt("/presets", fakeDashboard());
    for (const name of ["Live", "Presets", "Schedule", "Broadcasts", "Activity", "Settings"]) {
      expect(screen.getByRole("link", { name: new RegExp(`^${name}`) })).toBeTruthy();
    }
    expect(current().map((a) => a.textContent)).toEqual([expect.stringMatching(/^Presets/)]);
  });

  it("marks Live only on Live, not on every page under it", () => {
    sidebarAt("/settings", fakeDashboard());
    expect(current().map((a) => a.textContent)).toEqual([expect.stringMatching(/^Settings/)]);
    cleanup();
    sidebarAt("/", fakeDashboard());
    expect(current().map((a) => a.textContent)).toEqual([expect.stringMatching(/^Live/)]);
  });

  it("carries the tally on the Live entry, so going on air is visible from another page", () => {
    sidebarAt("/settings", fakeDashboard({ state: panelState({ status: { isLive: true, title: "On now", privacyStatus: "public" } }) }));
    expect(screen.getByText("LIVE")).toBeTruthy();
    cleanup();
    sidebarAt("/settings", fakeDashboard({ state: panelState() }));
    expect(screen.queryByText("LIVE")).toBeNull();
  });

  it("shows the version as the way back into What's New, and nothing on a host with no version", () => {
    sidebarAt("/", fakeDashboard({ appInfo: { version: "2.1.0", notes: null, update: { status: "idle" } } as unknown as Dashboard["appInfo"] }));
    expect(screen.getByRole("button", { name: /v2\.1\.0\s*— What's new in this version/ })).toBeTruthy();
    cleanup();
    sidebarAt("/", fakeDashboard({ appInfo: null }));
    expect(screen.queryByRole("button", { name: /What's new/ })).toBeNull();
  });

  it("names who is signed in and offers a way out; no account row without accounts", async () => {
    const session = { authenticated: true, authRequired: true, account: { name: "omar", role: "admin" } } as unknown as Dashboard["session"];
    sidebarAt("/", fakeDashboard({ session }));
    const trigger = screen.getByRole("button", { name: /omar/ });
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(await screen.findByRole("menuitem", { name: /Sign out/ })).toBeTruthy();
    cleanup();
    sidebarAt("/", fakeDashboard({ session: { authenticated: false, authRequired: false } as unknown as Dashboard["session"] }));
    expect(screen.queryByRole("button", { name: /omar/ })).toBeNull();
  });
});
