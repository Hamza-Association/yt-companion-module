/**
 * A page's code that no longer exists on the server: the app was updated while this tab stayed
 * open, and the old chunk went with the old build. Vite reports it as `vite:preloadError`, and
 * its guide's answer is to reload (vite.dev, "Load Error Handling").
 *
 * One change to that: not twice in quick succession. If the chunk is still missing after a reload,
 * reloading again would loop, so the error is let through to the page's own message and its
 * Reload button (app/RouteError.tsx) instead.
 */

const KEY = "yt-companion:reloaded-for-new-build";
/** Long enough to cover a reload and the failure right after it. */
const AGAIN_AFTER_MS = 30_000;

export function reloadForNewBuild({
  storage,
  now,
  reload,
  preventDefault,
}: {
  storage: Pick<Storage, "getItem" | "setItem">;
  now: number;
  reload: () => void;
  preventDefault: () => void;
}): boolean {
  const last = Number(storage.getItem(KEY));
  if (Number.isFinite(last) && last > 0 && now - last < AGAIN_AFTER_MS) return false;
  storage.setItem(KEY, String(now));
  // Keeps Vite from throwing the import error: the reload replaces the page anyway.
  preventDefault();
  reload();
  return true;
}

/** Wires the rule to the window, once, at start-up. */
export function listenForNewBuild(): void {
  window.addEventListener("vite:preloadError", (event) => {
    reloadForNewBuild({
      storage: sessionStorage,
      now: Date.now(),
      reload: () => window.location.reload(),
      preventDefault: () => event.preventDefault(),
    });
  });
}
