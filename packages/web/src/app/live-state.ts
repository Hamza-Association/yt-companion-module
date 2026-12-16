import { useCallback, useEffect, useRef, useState } from "react";
import { api, onNetworkFailure, pageVisible, type DashboardState } from "../api.js";
import { livenessOf, STALE_AFTER_MS, type Liveness } from "../lib/liveness.js";

/** Fallback 2: a plain read this often once the event stream has failed (spec 2.3). */
export const POLL_MS = 5000;
/** How often the dashboard re-checks whether what it shows has gone stale. */
const STALE_CHECK_MS = 5000;

export interface LiveState {
  state: DashboardState | null;
  liveness: Liveness;
  /** Apply a state an action answered with (refresh returns one), as if it had been pushed. */
  apply: (next: DashboardState) => void;
}

/**
 * Live state, and an honest account of how current it is (spec 2.3).
 *
 * Seed with one read, then the push channel (WebSocket, falling back to the event stream inside
 * `api.streamState`), then a 5 s read once the stream errors. The server re-sends the full state
 * every 25 s on either push transport, so silence past 60 s means the picture may be old, and a
 * failed transport or request means contact is lost. A stream silent that long is also suspect
 * (a proxy holding frames, a socket that never errored): the 5 s read starts and the stream is
 * opened again, and its first frame stops the reads. Recovery is the first fresh state; nothing
 * the operator presses is needed.
 */
export function useLiveState(enabled = true): LiveState {
  const [state, setState] = useState<DashboardState | null>(null);
  const lastAt = useRef<number | null>(null);
  const failed = useRef(false);
  const [liveness, setLiveness] = useState<Liveness>({ kind: "waiting" });

  const recompute = useCallback(() => {
    const next = livenessOf({ lastStateAt: lastAt.current, transportFailed: failed.current, now: Date.now() });
    // Re-render only on a change of kind or of the receipt time it reports.
    setLiveness((prev) =>
      prev.kind === next.kind && ("receivedAt" in prev ? prev.receivedAt : null) === ("receivedAt" in next ? next.receivedAt : null)
        ? prev
        : next,
    );
  }, []);

  const apply = useCallback(
    (next: DashboardState) => {
      lastAt.current = Date.now();
      failed.current = false;
      setState(next);
      recompute();
    },
    [recompute],
  );

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let poll: ReturnType<typeof setInterval> | null = null;

    const lose = () => {
      if (disposed) return;
      failed.current = true;
      recompute();
    };
    const read = () => {
      // Watching only while someone can see the page: the server's 15 s grace for a poll is for a
      // visible one (third review of #124, item 3).
      api.state({ watching: pageVisible() }).then((s) => !disposed && apply(s), lose);
    };
    const startPolling = () => {
      if (poll === null) poll = setInterval(read, POLL_MS);
    };
    const stopPolling = () => {
      if (poll !== null) clearInterval(poll);
      poll = null;
    };

    // When the push stream last brought a frame (or was opened): polled reads do not count, as
    // they say nothing about whether the stream works.
    let lastPushAt = Date.now();
    let unsubscribe = () => {};
    const openStream = () => {
      unsubscribe();
      lastPushAt = Date.now();
      unsubscribe = api.streamState(
        (s) => {
          if (disposed) return;
          lastPushAt = Date.now();
          stopPolling();
          apply(s);
        },
        () => {
          lose();
          startPolling();
        },
      );
    };

    read();
    openStream();
    const stopNetwork = onNetworkFailure(lose);
    const tick = setInterval(() => {
      recompute();
      // Quiet past the stale mark: read meanwhile, and try a new stream (again each time it passes).
      if (Date.now() - lastPushAt > STALE_AFTER_MS) {
        startPolling();
        openStream();
      }
    }, STALE_CHECK_MS);
    return () => {
      disposed = true;
      unsubscribe();
      stopNetwork();
      stopPolling();
      clearInterval(tick);
    };
  }, [enabled, apply, recompute]);

  return { state, liveness, apply };
}
