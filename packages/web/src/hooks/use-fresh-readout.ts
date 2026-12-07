import { useCallback, useEffect, useRef, useState } from "react";

export interface FreshReadout<T> {
  /** The last answer. Kept through a failed re-read, so the evidence does not vanish. */
  data: T | null;
  /** Why the last read failed, or null after a good one. */
  error: unknown;
  /**
   * When the request behind the last good answer was sent (ms since the epoch): the answer is the
   * server's state as of then at the latest. Not when it arrived, so a write answered while the
   * read was on its way counts as newer than the read (see `newerReading`).
   */
  readAt: number | null;
  /** True while a read is in flight. */
  reading: boolean;
  /** Read again now (after a change, or on failure). Joins a read already in flight. */
  reread: () => Promise<void>;
}

/**
 * A readout an operator decides on, kept current while it is in front of them.
 *
 * Read on mount, then again every `intervalMs` while the page is visible, and at once when the
 * window regains focus or the tab is shown again. Nothing is read while the page is hidden. Made
 * for evidence such as "what cross-site protection refused": a count read once at page load goes
 * stale while the operator weighs whether to turn the protection back on.
 */
export function useFreshReadout<T>(
  read: () => Promise<T>,
  { intervalMs = 15_000, enabled = true }: { intervalMs?: number; enabled?: boolean } = {},
): FreshReadout<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [readAt, setReadAt] = useState<number | null>(null);
  const [reading, setReading] = useState(false);
  const readRef = useRef(read);
  readRef.current = read;
  const inFlight = useRef<Promise<void> | null>(null);
  const mounted = useRef(true);

  const reread = useCallback((): Promise<void> => {
    if (inFlight.current) return inFlight.current;
    setReading(true);
    const run = (async () => {
      const sentAt = Date.now();
      try {
        const value = await readRef.current();
        if (!mounted.current) return;
        setData(value);
        setError(null);
        setReadAt(sentAt);
      } catch (err) {
        if (mounted.current) setError(err);
      } finally {
        inFlight.current = null;
        if (mounted.current) setReading(false);
      }
    })();
    inFlight.current = run;
    return run;
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const visible = () => document.visibilityState === "visible";
    void reread();
    const timer = setInterval(() => {
      if (visible()) void reread();
    }, intervalMs);
    const onShown = () => {
      if (visible()) void reread();
    };
    window.addEventListener("focus", onShown);
    document.addEventListener("visibilitychange", onShown);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onShown);
      document.removeEventListener("visibilitychange", onShown);
    };
  }, [enabled, intervalMs, reread]);

  return { data, error, readAt, reading, reread };
}
