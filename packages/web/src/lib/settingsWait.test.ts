import { describe, expect, it } from "vitest";
import { RESTART_WAIT_MS, waitForServer } from "./settingsWait.js";

/** A clock that only moves when the code under test sleeps. */
function fakeClock() {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
    },
  };
}

describe("waiting for the app to come back after a restart", () => {
  it("waits fifteen seconds by default", () => {
    expect(RESTART_WAIT_MS).toBe(15_000);
  });

  it("answers with the first reply that shows the change, skipping failures and the old server", async () => {
    const clock = fakeClock();
    const replies: Array<() => Promise<{ configured: boolean }>> = [
      () => Promise.resolve({ configured: true }), // the old server, not yet gone
      () => Promise.reject(new Error("unreachable")), // restarting
      () => Promise.resolve({ configured: false }),
    ];
    let calls = 0;
    const result = await waitForServer(() => replies[calls++](), (s) => !s.configured, clock);
    expect(result).toEqual({ configured: false });
    expect(calls).toBe(3);
  });

  it("gives up with null once the wait is over", async () => {
    const clock = fakeClock();
    let calls = 0;
    const result = await waitForServer(
      () => {
        calls += 1;
        return Promise.reject(new Error("unreachable"));
      },
      () => true,
      clock,
    );
    expect(result).toBeNull();
    expect(clock.now()).toBeGreaterThanOrEqual(RESTART_WAIT_MS);
    expect(calls).toBeGreaterThan(5);
  });

  it("does not ask before the restart has had a moment to begin", async () => {
    const clock = fakeClock();
    let firstAskAt = -1;
    await waitForServer(
      () => {
        if (firstAskAt < 0) firstAskAt = clock.now();
        return Promise.resolve(true);
      },
      () => true,
      clock,
    );
    expect(firstAskAt).toBeGreaterThan(0);
  });
});
