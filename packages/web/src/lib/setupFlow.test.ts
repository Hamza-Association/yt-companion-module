import { describe, expect, it, vi } from "vitest";
import type { SetupStatus } from "../api.js";
import { RESTART_TIMEOUT_MESSAGE, setupPlan, waitForReady } from "./setupFlow.js";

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

// Spec 4.18: which ways in the setup screen offers, from what the host can do.
describe("setupPlan", () => {
  it("leads with one click on the desktop when a client ships, own credentials folded away", () => {
    const plan = setupPlan(status({ connectMode: "in-app", hasBundledClient: true }));
    expect(plan).toMatchObject({ mode: "in-app", oneClick: true, ownClient: "folded", pasteFallback: false });
    expect(plan.hint).toMatch(/^Opens Google in your browser\./);
    expect(plan.hint).toMatch(/“Google hasn’t verified this app” screen — that’s expected/);
    expect(plan.ownClientAction).toBe("Connect with my client");
  });

  it("shows the own-client form directly on the desktop when no client ships", () => {
    const plan = setupPlan(status({ connectMode: "in-app", hasBundledClient: false }));
    expect(plan).toMatchObject({ mode: "in-app", oneClick: false, ownClient: "shown" });
  });

  it("goes to Google and back on a hosted install, with the paste fallback", () => {
    const plan = setupPlan(status({ connectMode: "redirect", hasBundledClient: true }));
    expect(plan).toMatchObject({ mode: "redirect", oneClick: true, ownClient: "folded", pasteFallback: true });
    expect(plan.hint).toMatch(/^Takes you to Google to choose your channel, then brings you back here\./);
    expect(plan.hint).toMatch(/that’s expected/);
    expect(plan.ownClientAction).toBe("Continue to Google");
  });

  it("shows the own-client form directly on a hosted install without a client, still with the fallback", () => {
    const plan = setupPlan(status({ connectMode: "redirect", hasBundledClient: false }));
    expect(plan).toMatchObject({ mode: "redirect", oneClick: false, ownClient: "shown", pasteFallback: true });
  });

  it("asks for all three credentials on a headless host", () => {
    const plan = setupPlan(status({ connectMode: null }));
    expect(plan).toMatchObject({ mode: "paste", oneClick: false, ownClient: "none", pasteFallback: false, hint: null });
  });

  it("falls back to the manual form when the status probe failed", () => {
    expect(setupPlan(null)).toMatchObject({ mode: "paste", oneClick: false, ownClient: "none" });
  });
});

// Spec 4.18 "Afterwards": the server restarts, and the screen waits up to 15 s for it.
describe("waitForReady", () => {
  const clock = () => {
    let t = 0;
    return { now: () => t, sleep: async (ms: number) => void (t += ms) };
  };

  it("answers once the server reports the channel connected", async () => {
    const probe = vi
      .fn<() => Promise<SetupStatus>>()
      .mockRejectedValueOnce(new Error("Could not reach the app."))
      .mockResolvedValueOnce(status({ configured: false }))
      .mockResolvedValueOnce(status({ configured: true }));
    const c = clock();
    const ready = await waitForReady(probe, { ...c, intervalMs: 1000 });
    expect(ready?.configured).toBe(true);
    expect(probe).toHaveBeenCalledTimes(3);
  });

  it("gives up after 15 s", async () => {
    const probe = vi.fn<() => Promise<SetupStatus>>().mockRejectedValue(new Error("down"));
    const c = clock();
    expect(await waitForReady(probe, { ...c, intervalMs: 1000 })).toBeNull();
    expect(c.now()).toBeGreaterThanOrEqual(15_000);
    expect(c.now()).toBeLessThan(17_000);
  });

  it("says so in the exact words when the server never comes back", () => {
    expect(RESTART_TIMEOUT_MESSAGE).toBe("Setup saved, but the server did not come back. Restart the app and try again.");
  });
});
