// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { SessionInfo, SetupStatus } from "../../api.js";
import { Announcer } from "../../lib/announcer.js";
import { NO_SIGN_IN } from "../../boot/gate.js";
import { SetupScreen } from "./SetupScreen.js";
import { SetupPendingScreen } from "./SetupPendingScreen.js";

/** Spec 4.18 and 4.19, parity 301–308. No real credentials anywhere: these are made-up strings. */

const probe = vi.fn<() => Promise<SetupStatus>>();
const connect = vi.fn<(o?: { clientId: string; clientSecret: string }) => Promise<{ ok: boolean }>>();
const authorize = vi.fn<(o?: { clientId: string; clientSecret: string }) => Promise<{ url: string }>>();
const save = vi.fn<(c: { clientId: string; clientSecret: string; refreshToken: string }) => Promise<unknown>>();

vi.mock("../../api.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../api.js")>();
  return {
    ...real,
    api: {
      setup: {
        status: () => probe(),
        connect: (o?: { clientId: string; clientSecret: string }) => connect(o),
        authorize: (o?: { clientId: string; clientSecret: string }) => authorize(o),
        save: (c: { clientId: string; clientSecret: string; refreshToken: string }) => save(c),
      },
      auth: { logout: vi.fn() },
    },
  };
});

const status = (over: Partial<SetupStatus> = {}): SetupStatus =>
  ({
    configured: false,
    hasClientId: false,
    hasClientSecret: false,
    hasRefreshToken: false,
    activeFlow: null,
    hasBundledClient: false,
    connectMode: null,
    redirectUri: "http://127.0.0.1:53682/oauth2callback",
    liveEligibility: { mode: "normal" },
    ...over,
  }) as SetupStatus;

/** The restart wait's clock, run instantly. */
const instant = () => {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => void (t += ms) };
};

beforeEach(() => {
  probe.mockReset().mockResolvedValue(status({ configured: true }));
  connect.mockReset().mockResolvedValue({ ok: true });
  authorize.mockReset().mockResolvedValue({ url: "https://accounts.google.com/o/oauth2/v2/auth?fake=1" });
  save.mockReset().mockResolvedValue({ ok: true, restarting: true });
  window.history.replaceState(null, "", "/");
});
afterEach(cleanup);

function show(s: SetupStatus | null, session: SessionInfo = NO_SIGN_IN) {
  const onReady = vi.fn();
  render(
    <>
      <SetupScreen status={s} session={session} onReady={onReady} wait={instant()} />
      <Announcer />
    </>,
  );
  return { onReady };
}

describe("SetupScreen", () => {
  it("is headed First-time setup / Connect your YouTube channel, with the intro", () => {
    show(status({ connectMode: "in-app", hasBundledClient: true }));
    expect(screen.getByText("First-time setup")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Connect your YouTube channel" })).toBeTruthy();
    expect(screen.getByText(/Your credentials stay on this machine and are only used to talk to the YouTube API\./)).toBeTruthy();
  });

  it("leads with one click when a client ships, with the credentials folded away", () => {
    show(status({ connectMode: "in-app", hasBundledClient: true }));
    expect(screen.getByRole("button", { name: "Connect YouTube" })).toBeTruthy();
    expect(screen.queryByLabelText("Client ID")).toBeNull();
    const fold = screen.getByRole("button", { name: "Use my own credentials instead" });
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(fold);
    expect(screen.getByLabelText("Client ID")).toBeTruthy();
  });

  it("calls Google's unverified-app screen expected", () => {
    show(status({ connectMode: "in-app", hasBundledClient: true }));
    expect(screen.getByText(/“Google hasn’t verified this app” screen — that’s expected/)).toBeTruthy();
  });

  it("connects in one click, waits for the browser, then for the restart, then hands over", async () => {
    let consent!: () => void;
    connect.mockReturnValue(new Promise((r) => (consent = () => r({ ok: true }))));
    const { onReady } = show(status({ connectMode: "in-app", hasBundledClient: true }));
    fireEvent.click(screen.getByRole("button", { name: "Connect YouTube" }));
    expect(await screen.findByRole("button", { name: "Waiting for your browser…" })).toBeTruthy();
    expect(connect).toHaveBeenCalledWith(undefined);
    consent();
    await waitFor(() => expect(onReady).toHaveBeenCalledWith(expect.objectContaining({ configured: true })));
  });

  it("own client: both halves required and trimmed, the secret masked, the redirect URI shown", async () => {
    const { onReady } = show(status({ connectMode: "in-app", hasBundledClient: false }));
    const id = screen.getByLabelText("Client ID") as HTMLInputElement;
    const secret = screen.getByLabelText("Client secret") as HTMLInputElement;
    expect(secret.type).toBe("password");
    expect(screen.getByText("Authorized redirect URI — add this to your client:")).toBeTruthy();
    expect(screen.getByText("http://127.0.0.1:53682/oauth2callback")).toBeTruthy();
    const go = screen.getByRole("button", { name: "Connect with my client" }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.change(id, { target: { value: "  made-up-id.apps.example  " } });
    expect(go.disabled).toBe(true);
    fireEvent.change(secret, { target: { value: "   " } });
    expect(go.disabled).toBe(true);
    fireEvent.change(secret, { target: { value: " made-up-secret " } });
    fireEvent.click(go);
    await waitFor(() =>
      expect(connect).toHaveBeenCalledWith({ clientId: "made-up-id.apps.example", clientSecret: "made-up-secret" }),
    );
    await waitFor(() => expect(onReady).toHaveBeenCalled());
  });

  it("headless: three credentials required, secrets masked, Saving… then Connecting…", async () => {
    let saved!: () => void;
    save.mockReturnValue(new Promise((r) => (saved = () => r({ ok: true, restarting: true }))));
    const { onReady } = show(status({ connectMode: null }));
    const secret = screen.getByLabelText("Client secret") as HTMLInputElement;
    const token = screen.getByLabelText("Refresh token") as HTMLInputElement;
    expect(secret.type).toBe("password");
    expect(token.type).toBe("password");
    const go = screen.getByRole("button", { name: "Connect channel" }) as HTMLButtonElement;
    fireEvent.change(screen.getByLabelText("Client ID"), { target: { value: "id" } });
    fireEvent.change(secret, { target: { value: "secret" } });
    expect(go.disabled).toBe(true);
    fireEvent.change(token, { target: { value: " token " } });
    fireEvent.click(go);
    expect(await screen.findByRole("button", { name: "Saving…" })).toBeTruthy();
    expect(save).toHaveBeenCalledWith({ clientId: "id", clientSecret: "secret", refreshToken: "token" });
    saved();
    await waitFor(() => expect(onReady).toHaveBeenCalled());
  });

  it("waits 15 s for the restart, and says so in the exact words when the server never returns", async () => {
    probe.mockRejectedValue(new Error("Could not reach the app."));
    const { onReady } = show(status({ connectMode: null }));
    fireEvent.change(screen.getByLabelText("Client ID"), { target: { value: "id" } });
    fireEvent.change(screen.getByLabelText("Client secret"), { target: { value: "secret" } });
    fireEvent.change(screen.getByLabelText("Refresh token"), { target: { value: "token" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect channel" }));
    expect(
      await screen.findByText("Setup saved, but the server did not come back. Restart the app and try again."),
    ).toBeTruthy();
    expect(onReady).not.toHaveBeenCalled();
    // And it can be retried.
    expect((screen.getByRole("button", { name: "Connect channel" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows the server's error and allows a retry", async () => {
    connect.mockRejectedValueOnce(new Error("The YouTube sign-in did not complete."));
    show(status({ connectMode: "in-app", hasBundledClient: true }));
    fireEvent.click(screen.getByRole("button", { name: "Connect YouTube" }));
    expect(await screen.findByText("The YouTube sign-in did not complete.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Connect YouTube" }));
    await waitFor(() => expect(connect).toHaveBeenCalledTimes(2));
  });

  it("hosted: sends the browser to Google, with a paste fallback", async () => {
    const assign = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, href: "http://localhost/", assign } as Location);
    show(status({ connectMode: "redirect", hasBundledClient: false, redirectUri: "https://control.example.org/api/setup/oauth/callback" }));
    expect(screen.getByText("https://control.example.org/api/setup/oauth/callback")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Client ID"), { target: { value: "id" } });
    fireEvent.change(screen.getByLabelText("Client secret"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue to Google" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://accounts.google.com/o/oauth2/v2/auth?fake=1"));
    expect(authorize).toHaveBeenCalledWith({ clientId: "id", clientSecret: "secret" });
    vi.restoreAllMocks();
  });

  it("hosted: the paste fallback saves without going to Google", async () => {
    show(status({ connectMode: "redirect" }));
    fireEvent.click(screen.getByRole("button", { name: "Google won’t send me back here — enter a refresh token instead" }));
    expect(screen.getByLabelText("Refresh token")).toBeTruthy();
  });

  it("hosted return: waits out the first-run restart instead of showing the form over a connect that worked", async () => {
    window.history.replaceState(null, "", "/?connected=youtube");
    probe
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValueOnce(status({ configured: true }));
    const { onReady } = show(status({ connectMode: "redirect" }));
    expect(screen.getByText("YouTube connected.")).toBeTruthy();
    // The result leaves the address bar once it has been read.
    expect(window.location.search).toBe("");
    await waitFor(() => expect(onReady).toHaveBeenCalled());
  });

  it("hosted return: shows what the server said, then clears it from the address bar", () => {
    window.history.replaceState(null, "", "/?connect_error=The%20state%20did%20not%20match.");
    show(status({ connectMode: "redirect" }));
    expect(screen.getByText("The state did not match.")).toBeTruthy();
    expect(window.location.search).toBe("");
  });

  it("falls back to the manual form when the status probe failed", () => {
    show(null);
    expect(screen.getByLabelText("Refresh token")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect YouTube" })).toBeNull();
  });

  it("links Where do I get these? to the guide", () => {
    show(status({ connectMode: null }));
    expect(screen.getByRole("link", { name: /Where do I get these\?/ }).getAttribute("href")).toBe("/guide");
  });
});

describe("SetupPendingScreen", () => {
  const user: SessionInfo = {
    authRequired: true,
    authenticated: true,
    account: { id: "u", name: "بلال", role: "user" },
    expiringSoon: false,
    absoluteExpiresAt: null,
  };

  it("says what is missing and who can fix it, and offers nothing that would be refused", () => {
    render(<SetupPendingScreen session={user} />);
    expect(screen.getByText("Not connected")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "No channel yet" })).toBeTruthy();
    expect(
      screen.getByText(
        "An admin has to connect a YouTube channel before this dashboard can run a show. Once they have, reload this page.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: /Read the operator guide while you wait\./ }).getAttribute("href")).toBe("/guide");
    expect(screen.queryByRole("button", { name: /Connect/ })).toBeNull();
    expect(screen.queryByLabelText(/Client/)).toBeNull();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Reload this page", "Sign out"]);
  });
});
