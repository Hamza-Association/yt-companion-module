import { useCallback, useEffect, useRef, useState } from "react";
import { api, onNetworkFailure, type DashboardState } from "../api.js";
import { livenessOf, type Liveness } from "../lib/liveness.js";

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
 * failed transport or request means contact is lost. Recovery is the first fresh state; nothing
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
      api.state().then((s) => !disposed && apply(s), lose);
    };
    const startPolling = () => {
      if (poll === null) poll = setInterval(read, POLL_MS);
    };
    const stopPolling = () => {
      if (poll !== null) clearInterval(poll);
      poll = null;
    };

    read();
    const unsubscribe = api.streamState(
      (s) => {
        if (disposed) return;
        stopPolling();
        apply(s);
      },
      () => {
        lose();
        startPolling();
      },
    );
    const stopNetwork = onNetworkFailure(lose);
    const tick = setInterval(recompute, STALE_CHECK_MS);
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
