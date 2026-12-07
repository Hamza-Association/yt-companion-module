import type { SetupStatus } from "../api.js";

/**
 * First-time setup (spec 4.18), the parts that are decisions rather than markup: which ways in the
 * screen offers on this host, and the wait for the server to come back after saving.
 */

export interface SetupPlan {
  /**
   * How consent runs here: the desktop opens the system browser and the request waits (`in-app`);
   * a hosted install sends this browser to Google and back (`redirect`); a headless host, or a
   * status we could not read, takes all three credentials by hand (`paste`).
   */
  mode: "in-app" | "redirect" | "paste";
  /** A client ships with this build: lead with "Connect YouTube". */
  oneClick: boolean;
  /** The operator's own client ID and secret: behind a disclosure, shown outright, or not offered. */
  ownClient: "folded" | "shown" | "none";
  /** Hosted only: "Google won’t send me back here — enter a refresh token instead". */
  pasteFallback: boolean;
  /** What the one-click button does, and that Google's unverified-app screen is expected. */
  hint: string | null;
  /** The own-client form's button. */
  ownClientAction: "Connect with my client" | "Continue to Google";
}

const UNVERIFIED =
  "You may see a “Google hasn’t verified this app” screen — that’s expected; choose your channel and continue.";

export const DESKTOP_HINT = `Opens Google in your browser. ${UNVERIFIED}`;
export const HOSTED_HINT = `Takes you to Google to choose your channel, then brings you back here. ${UNVERIFIED}`;

export function setupPlan(status: SetupStatus | null): SetupPlan {
  const mode = status?.connectMode ?? null;
  if (!status || mode === null) {
    return { mode: "paste", oneClick: false, ownClient: "none", pasteFallback: false, hint: null, ownClientAction: "Connect with my client" };
  }
  const oneClick = status.hasBundledClient;
  return {
    mode,
    oneClick,
    ownClient: oneClick ? "folded" : "shown",
    pasteFallback: mode === "redirect",
    hint: mode === "redirect" ? HOSTED_HINT : DESKTOP_HINT,
    ownClientAction: mode === "redirect" ? "Continue to Google" : "Connect with my client",
  };
}

/** How long the screen waits for the server to come back after saving (spec 4.18). */
export const RESTART_WAIT_MS = 15_000;

/** Exact (spec 4.18). */
export const RESTART_TIMEOUT_MESSAGE = "Setup saved, but the server did not come back. Restart the app and try again.";

export interface WaitOptions {
  timeoutMs?: number;
  intervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Polls the setup status until the restarted server reports the channel connected, and returns
 * that status, or null when 15 s pass without it. A failed probe (the server is down mid-restart)
 * and an old answer (the server has not restarted yet) both mean "keep waiting".
 */
export async function waitForReady(
  probe: () => Promise<SetupStatus>,
  {
    timeoutMs = RESTART_WAIT_MS,
    intervalMs = 1000,
    now = () => Date.now(),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }: WaitOptions = {},
): Promise<SetupStatus | null> {
  const deadline = now() + timeoutMs;
  for (;;) {
    try {
      const status = await probe();
      if (status.configured) return status;
    } catch {
      // Down while it restarts.
    }
    if (now() + intervalMs > deadline) return null;
    await sleep(intervalMs);
  }
}
