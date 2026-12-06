// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api.js";
import { CROSS_SITE_OVERRIDDEN } from "../../lib/settings.js";
import { SettingsPage } from "../../pages/SettingsPage.js";
import { AtSettings, crossSite, settingsDashboard, stubSettingsApi } from "./settings-fixture.js";

/**
 * Cross-site protection (spec 4.16.4, PR #71). Ported from the behaviour assertions of #71's test
 * of the old panel: the switch is offered to an admin even with no accounts (that is the install
 * the guard exists for), turning it off asks first, turning it on is one press, and the server's
 * own CROSS_SITE_GUARD=off is shown as an override rather than a switch that changes nothing.
 */

const { flashed } = vi.hoisted(() => ({ flashed: [] as Array<[string, string | undefined]> }));
vi.mock("../../lib/flash.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/flash.js")>()),
  flash: (message: string, kind?: string) => flashed.push([message, kind]),
}));

let api: ReturnType<typeof stubSettingsApi>;
beforeEach(() => {
  flashed.length = 0;
  api = stubSettingsApi();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const page = (kind: "no-accounts" | "admin" | "user" = "no-accounts") =>
  render(
    <AtSettings value={settingsDashboard(kind)}>
      <SettingsPage />
    </AtSettings>,
  );

const card = () => screen.getByRole("region", { name: "Cross-site protection" });

describe("who sees cross-site protection", () => {
  it("shows the switch to an admin even with no accounts, and not to a user", async () => {
    const admin = page("no-accounts");
    expect(await screen.findByRole("button", { name: /turn protection off/i })).toBeTruthy();
    expect(screen.getByText(/nothing refused since the app started/i)).toBeTruthy();
    admin.unmount();

    api.crossSite.mockClear();
    page("user");
    await screen.findByText(/only an admin can change/i);
    expect(screen.queryByText(/cross-site protection/i)).toBeNull();
    expect(api.crossSite).not.toHaveBeenCalled();
  });

  it("shows no section when the server has no such route", async () => {
    api.crossSite.mockRejectedValue(new ApiError("Request failed (404)", null));
    page();
    await screen.findByText("Connected");
    await waitFor(() => expect(api.crossSite).toHaveBeenCalled());
    expect(screen.queryByText(/cross-site protection/i)).toBeNull();
    expect(screen.queryByRole("link", { name: "Cross-site" })).toBeNull();
  });
});

describe("turning it off asks first", () => {
  it("asks the exact question, with Keep it on focused, and does nothing when the operator backs out", async () => {
    page();
    fireEvent.click(await screen.findByRole("button", { name: /turn protection off/i }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Turn off cross-site protection?")).toBeTruthy();
    expect(
      within(dialog).getByText(
        "Any web page open in a browser on this network can then change the stream. Only do this if it refused something that should have worked.",
      ),
    ).toBeTruthy();
    const keep = within(dialog).getByRole("button", { name: "Keep it on" });
    expect(document.activeElement).toBe(keep);
    fireEvent.click(keep);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(api.setCrossSite).not.toHaveBeenCalled();
  });

  it("turns it off once confirmed, and says so", async () => {
    api.setCrossSite.mockResolvedValue(crossSite({ enforcing: false }));
    page();
    fireEvent.click(await screen.findByRole("button", { name: /turn protection off/i }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Turn it off" }));
    await waitFor(() => expect(api.setCrossSite).toHaveBeenCalledWith(false));
    expect(await screen.findByRole("button", { name: /turn protection on/i })).toBeTruthy();
    expect(flashed).toContainEqual(["Cross-site protection is off — other websites are no longer refused", undefined]);
  });
});

describe("turning it on is one press", () => {
  it("turns it back on without a question, and labels each count for what it is", async () => {
    api.crossSite.mockResolvedValue(
      crossSite({
        enforcing: false,
        refusedCount: 1,
        letThroughCount: 3,
        lastRefused: {
          at: "2026-12-06T20:00:00.000Z",
          origin: "https://evil.example",
          route: "/api/action/privacy",
          reason: "cross-site",
          enforced: false,
        },
      }),
    );
    api.setCrossSite.mockResolvedValue(crossSite({ enforcing: true, refusedCount: 1, letThroughCount: 3 }));
    page();
    expect(await screen.findByText(/1 refused and 3 let through while off/i)).toBeTruthy();
    expect(screen.getByText(/Last let through: https:\/\/evil\.example → \/api\/action\/privacy/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /turn protection on/i }));
    await waitFor(() => expect(api.setCrossSite).toHaveBeenCalledWith(true));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    // From the answer, not a re-read.
    expect(await screen.findByRole("button", { name: /turn protection off/i })).toBeTruthy();
    expect(flashed).toContainEqual(["Cross-site protection is on", undefined]);
  });
});

describe("CROSS_SITE_GUARD=off on the server", () => {
  beforeEach(() => {
    api.crossSite.mockResolvedValue(crossSite({ enforcing: false, disabledByOperator: true, letThroughCount: 2 }));
  });

  it("says the server's own setting turned it off, and offers no switch that cannot work", async () => {
    page();
    expect(await screen.findByText("Turned off on the server (CROSS_SITE_GUARD=off)")).toBeTruthy();
    expect(screen.getByText(/started with CROSS_SITE_GUARD=off/)).toBeTruthy();
    expect(screen.getByText(/no effect until that setting is removed from the server and the app is restarted/)).toBeTruthy();
    const button = screen.getByRole("button", { name: /turn protection on/i }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent).toMatch(/set on the server, not here/i);
    expect(within(card()).queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("button", { name: /turn protection off/i })).toBeNull();
  });

  it("still counts and shows what it let through", async () => {
    page();
    expect(await screen.findByText("2 let through while off since the app started.")).toBeTruthy();
  });
});

describe("a refused flip", () => {
  it("shows the override in words, never “Request failed (409)”, and reads the evidence again", async () => {
    // The page read the switch before the server was restarted with CROSS_SITE_GUARD=off.
    api.crossSite.mockResolvedValue(crossSite({ enforcing: false }));
    api.setCrossSite.mockRejectedValue(new ApiError("Request failed (409)", null));
    page();
    fireEvent.click(await screen.findByRole("button", { name: /turn protection on/i }));
    await waitFor(() => expect(flashed).toContainEqual([CROSS_SITE_OVERRIDDEN, "err"]));
    expect(flashed.some(([m]) => /Request failed/.test(m))).toBe(false);
    expect(api.crossSite.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});

describe("the evidence stays current while the page is open", () => {
  it("is read again when the window regains focus, and says when it was last read", async () => {
    const first = new Date(2026, 11, 7, 21, 0, 5).getTime();
    const later = new Date(2026, 11, 7, 21, 4, 30).getTime();
    const now = vi.spyOn(Date, "now").mockReturnValue(first);
    page();
    expect(await screen.findByText(/Read at 21:00:05/)).toBeTruthy();

    api.crossSite.mockResolvedValue(crossSite({ refusedCount: 4 }));
    now.mockReturnValue(later);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(await screen.findByText("4 refused since the app started.")).toBeTruthy();
    expect(screen.getByText(/Read at 21:04:30/)).toBeTruthy();
  });
});
