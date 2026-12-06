/**
 * Is the state on screen live? (Spec 2.3, [REDESIGN].)
 *
 * The dashboard used to keep showing the last state it received when the server stopped
 * answering, as if it were current. During a show that is the worst kind of wrong: "On air" and
 * "If OBS starts" read as facts while they describe a minute nobody is living in any more. So
 * every pushed readout asks this first, and says so when the answer is not "live".
 *
 * Two faults, told apart because they mean different things to an operator:
 * - `lost`: the last attempt to reach the app failed (the socket and the event stream are both
 *   down, a fallback read failed, or a request failed at the network layer).
 * - `stale`: the transport looks open, but no state has arrived for longer than
 *   {@link STALE_AFTER_MS}. The server re-sends the full state every 25 s even when nothing
 *   changed, so silence past two heartbeats plus margin means the picture may be old.
 */

/** Two 25-second heartbeats, plus margin. */
export const STALE_AFTER_MS = 60_000;

export type Liveness =
  /** No state has arrived yet. Not a fault: the first frame is on its way. */
  | { kind: "waiting" }
  | { kind: "live"; receivedAt: number }
  | { kind: "stale"; receivedAt: number }
  | { kind: "lost"; receivedAt: number | null };

export interface LivenessInput {
  /** When the last state frame arrived (ms), or null before the first. */
  lastStateAt: number | null;
  /** True after a transport or request failure, until the next fresh state clears it. */
  transportFailed: boolean;
  now: number;
}

export function livenessOf({ lastStateAt, transportFailed, now }: LivenessInput): Liveness {
  if (transportFailed) return { kind: "lost", receivedAt: lastStateAt };
  if (lastStateAt === null) return { kind: "waiting" };
  if (now - lastStateAt > STALE_AFTER_MS) return { kind: "stale", receivedAt: lastStateAt };
  return { kind: "live", receivedAt: lastStateAt };
}

/** Whether a readout built from pushed state may be out of date right now. */
export function isOutOfDate(liveness: Liveness): boolean {
  return liveness.kind === "lost" || liveness.kind === "stale";
}

/** "22:41:05", in the operator's own clock. */
export function clockTime(ms: number): string {
  return new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date(ms));
}

/** "just now", "40 seconds ago", "3 minutes ago", "2 hours ago". */
export function ageLabel(ms: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - ms) / 1000));
  if (seconds < 10) return "just now";
  if (seconds < 60) return `${seconds} seconds ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes === 1 ? "1 minute ago" : `${minutes} minutes ago`;
  const hours = Math.floor(minutes / 60);
  return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
}

/**
 * The sentence the "lost contact" notice leads with. It names the app, never YouTube: losing
 * YouTube is health "Offline", a different fault with a different fix.
 */
export function livenessHeadline(liveness: Liveness): string | null {
  if (liveness.kind === "lost") return "Lost contact with the app";
  if (liveness.kind === "stale") return "No word from the app for over a minute";
  return null;
}

/** When the state on screen was last received, as a time and an age. */
export function lastReceivedLine(liveness: Liveness, now: number): string {
  const at = liveness.kind === "waiting" ? null : liveness.receivedAt;
  if (at === null) return "Nothing has been received from the app since this page opened.";
  return `What is shown was last received at ${clockTime(at)} (${ageLabel(at, now)}).`;
}
