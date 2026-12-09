/**
 * Waiting out a server restart (spec 4.16.1). Disconnecting YouTube and saving credentials both
 * restart the app; the page asks again until the answer shows the change, for up to 15 seconds,
 * and then says so rather than spinning for ever.
 */

export const RESTART_WAIT_MS = 15_000;

const sleepFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Asks `probe` until `ready` accepts an answer, and resolves to that answer — or to null once
 * `timeoutMs` has passed. Failures in between are the restart itself, so they are not errors.
 * The first question waits a moment, because the old server answers until it has gone.
 */
export async function waitForServer<T>(
  probe: () => Promise<T>,
  ready: (answer: T) => boolean,
  {
    timeoutMs = RESTART_WAIT_MS,
    intervalMs = 1_000,
    now = Date.now,
    sleep = sleepFor,
  }: { timeoutMs?: number; intervalMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T | null> {
  const start = now();
  await sleep(intervalMs);
  while (now() - start < timeoutMs) {
    try {
      const answer = await probe();
      if (ready(answer)) return answer;
    } catch {
      // Still restarting.
    }
    await sleep(intervalMs);
  }
  return null;
}
