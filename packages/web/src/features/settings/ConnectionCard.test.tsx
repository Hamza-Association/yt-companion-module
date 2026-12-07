// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIVE_ELIGIBILITY_GLOSSARY } from "@app/shared";
import { ConnectionCard, ENV_GUIDANCE } from "./ConnectionCard.js";
import { AtSettings, settingsDashboard, setupStatus, stubSettingsApi } from "./settings-fixture.js";

/**
 * The YouTube connection (spec 4.16.1). Everyone sees it; only an admin may change it, in the way
 * the host supports; disconnecting asks first.
 */

let api: ReturnType<typeof stubSettingsApi>;
beforeEach(() => {
  api = stubSettingsApi();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const show = (kind: "no-accounts" | "admin" | "user" = "admin") =>
  render(
    <AtSettings value={settingsDashboard(kind)}>
      <ConnectionCard />
    </AtSettings>,
  );

describe("what everyone sees", () => {
  it("says connected, how, and what YouTube allows", async () => {
    api.status.mockResolvedValue(setupStatus({ liveEligibility: { mode: "riding", reason: "x", message: null, checkedAt: null } }));
    show("user");
    expect(await screen.findByText("Connected")).toBeTruthy();
    expect(screen.getByText("via Bundled Google client")).toBeTruthy();
    expect(screen.getByText(LIVE_ELIGIBILITY_GLOSSARY.riding.label)).toBeTruthy();
  });

  it("says it is checking before the status arrives", () => {
    api.status.mockReturnValue(new Promise(() => {}));
    show();
    expect(screen.getByText("Checking connection…")).toBeTruthy();
  });

  it("shows a user the connection without a way to change it", async () => {
    show("user");
    expect(await screen.findByText("Only an admin can change the YouTube connection.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /reconnect/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /disconnect/i })).toBeNull();
    expect(screen.queryByText(/use my own google client/i)).toBeNull();
  });
});

describe("an admin on the desktop app", () => {
  it("offers Reconnect and Disconnect when connected, Connect YouTube when not", async () => {
    const { unmount } = show();
    expect(await screen.findByRole("button", { name: "Reconnect" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeTruthy();
    unmount();
    api.status.mockResolvedValue(setupStatus({ configured: false, activeFlow: null }));
    show();
    expect(await screen.findByRole("button", { name: "Connect YouTube" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull();
  });

  it("shows the server's words when the in-app sign-in fails", async () => {
    api.connect.mockRejectedValue(new Error("Google refused the sign-in: access_denied"));
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Reconnect" }));
    expect(await screen.findByText("Google refused the sign-in: access_denied")).toBeTruthy();
  });
});

describe("disconnecting asks first", () => {
  it("asks the exact question with Stay connected focused, and discards nothing until confirmed", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Disconnect this YouTube channel?")).toBeTruthy();
    expect(within(dialog).getByText("The saved sign-in is discarded and the app returns to setup.")).toBeTruthy();
    const stay = within(dialog).getByRole("button", { name: "Stay connected" });
    expect(document.activeElement).toBe(stay);
    fireEvent.click(stay);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(api.disconnect).not.toHaveBeenCalled();
  });

  it("disconnects once confirmed, then waits for the app to come back", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    // The restarting server has not answered yet.
    api.status.mockReturnValue(new Promise(() => {}));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(api.disconnect).toHaveBeenCalledTimes(1));
    // On screen, not the announcer's copy of the same sentence.
    await waitFor(() => expect(screen.getAllByText("Waiting for the app to restart…").filter((el) => !el.closest('[data-testid^="announce-"]'))).toHaveLength(1));
  });
});

describe("a headless host with stored credentials", () => {
  beforeEach(() => {
    api.status.mockResolvedValue(setupStatus({ connectMode: null, activeFlow: "override" }));
  });

  it("offers the paste form, says a stored connection beats the environment, and still offers Disconnect", async () => {
    show();
    expect(await screen.findByLabelText("Refresh token")).toBeTruthy();
    expect(screen.getByText(/wins over YT_CLIENT_ID \/ YT_CLIENT_SECRET \/ YT_REFRESH_TOKEN in the environment/)).toBeTruthy();
    expect(screen.getByText(/Disconnect first if the environment should win\./)).toBeTruthy();
    expect(screen.getByRole("link", { name: /where do i get these/i }).getAttribute("href")).toBe("/guide");
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeTruthy();
    expect((screen.getByLabelText("Client secret") as HTMLInputElement).type).toBe("password");
    expect((screen.getByLabelText("Refresh token") as HTMLInputElement).type).toBe("password");
  });

  it("will not save a partly filled form, and saves all three trimmed", async () => {
    show();
    fireEvent.change(await screen.findByLabelText("Client ID"), { target: { value: "  406591.apps.googleusercontent.com " } });
    const button = screen.getByRole("button", { name: "Replace credentials" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent).toBe("Fill in all three to save.");
    fireEvent.change(screen.getByLabelText("Client secret"), { target: { value: "GOCSPX-secret " } });
    fireEvent.change(screen.getByLabelText("Refresh token"), { target: { value: " 1//new" } });
    fireEvent.click(button);
    await waitFor(() =>
      expect(api.saveCreds).toHaveBeenCalledWith({
        clientId: "406591.apps.googleusercontent.com",
        clientSecret: "GOCSPX-secret",
        refreshToken: "1//new",
      }),
    );
  });
});

describe("credentials set in the environment", () => {
  it("are read-only: guidance, no paste form, no Disconnect", async () => {
    api.status.mockResolvedValue(setupStatus({ connectMode: null, activeFlow: "env" }));
    show();
    expect(await screen.findByText(ENV_GUIDANCE)).toBeTruthy();
    expect(screen.queryByLabelText("Refresh token")).toBeNull();
    expect(screen.queryByRole("button", { name: /disconnect/i })).toBeNull();
  });
});

describe("a hosted install", () => {
  let assign: ReturnType<typeof vi.fn>;
  const real = window.location;
  beforeEach(() => {
    api.status.mockResolvedValue(
      setupStatus({ connectMode: "redirect", activeFlow: "override", redirectUri: "https://live.example.org/api/setup/oauth/callback" }),
    );
    assign = vi.fn();
    Object.defineProperty(window, "location", { configurable: true, value: { ...real, assign } });
  });
  afterEach(() => {
    Object.defineProperty(window, "location", { configurable: true, value: real });
  });

  it("sends the browser to Google on Reconnect", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Reconnect" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://accounts.google.com/o/oauth2/v2/auth?state=abc"));
    expect(api.authorize).toHaveBeenCalledWith(undefined);
  });

  it("shows the public callback as the redirect URI to register on an own client", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: /use my own google client instead/i }));
    expect(await screen.findByText("https://live.example.org/api/setup/oauth/callback")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue to Google" })).toBeTruthy();
  });

  it("keeps a way in when Google will not come back: paste credentials, without visiting Google", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: /Google won’t send me back here — paste credentials instead/ }));
    expect(screen.getByText(/get-refresh-token\.mjs/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Client ID"), { target: { value: "mine.apps" } });
    fireEvent.change(screen.getByLabelText("Client secret"), { target: { value: "GOCSPX-x" } });
    fireEvent.change(screen.getByLabelText("Refresh token"), { target: { value: "1//new" } });
    fireEvent.click(screen.getByRole("button", { name: "Replace credentials" }));
    await waitFor(() => expect(api.saveCreds).toHaveBeenCalledWith({ clientId: "mine.apps", clientSecret: "GOCSPX-x", refreshToken: "1//new" }));
    expect(api.authorize).not.toHaveBeenCalled();
  });
});
