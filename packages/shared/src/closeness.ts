/**
 * "Which broadcast is the show?" by time, said once for every place that asks it: the target
 * (`pickUpcoming` on the server) and the prepared readout (`summarizePrepared`).
 *
 * Closest to now wins, in either direction. Shows often start 10-30 minutes late, so tonight's
 * show 20 minutes past its slot is closer than tomorrow's due in ten hours, and stays the one a
 * Companion press edits; a stub three hours overdue is further than the show due in an hour, and
 * loses to it. How late a broadcast may run and still count at all is the retire grace
 * (`RETIRE_GRACE_MS`, 12 h), applied by each caller before this.
 *
 * Measured in 15-minute steps, so broadcasts about equally close (the same slot, or a few minutes
 * apart) tie, and the caller's own tiebreaks decide between them: readiness for the target.
 */
export const CLOSENESS_STEP_MS = 15 * 60 * 1000;

/** How far `startMs` is from `nowMs`, in whole 15-minute steps. No start time: infinitely far. */
export function closenessStep(startMs: number, nowMs: number): number {
  if (!Number.isFinite(startMs)) return Number.POSITIVE_INFINITY;
  return Math.floor(Math.abs(startMs - nowMs) / CLOSENESS_STEP_MS);
}
