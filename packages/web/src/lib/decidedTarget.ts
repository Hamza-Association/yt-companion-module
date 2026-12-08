import type { DashboardState } from "../api.js";

/**
 * The broadcast an operator decided on: captured when they press, or when a question about it
 * opens, never re-read when the answer is sent. The target can move in between (an auto-start
 * broadcast is minted, a stray appears); the question keeps naming this one, and the write carries
 * its id as `expectTargetId`, so the server refuses it rather than writing to the new target.
 *
 * An id of null means no broadcast was decided on, and nothing is written: sending no id would
 * let the server pick whatever resolves by then (recheck of #85, item 2).
 */
export interface DecidedTarget {
  id: string | null;
  title: string | null;
}

export function decidedTarget(state: DashboardState | null): DecidedTarget {
  return { id: state?.status.broadcastId ?? null, title: state?.target.title ?? state?.status.title ?? null };
}

/**
 * What an Undo was decided on: the broadcast, and the undo point the operator was shown (its
 * `capturedAt`). Undo writes whatever point exists when its turn comes; a press queued behind
 * another change would otherwise undo that change instead, unasked (recheck of #85, item 1).
 */
export interface DecidedUndo {
  targetId: string | null;
  undoAt: string | null;
}

export function decidedUndo(state: DashboardState | null): DecidedUndo {
  return { targetId: state?.status.broadcastId ?? null, undoAt: state?.undo?.capturedAt ?? null };
}

/**
 * Beside a control that is off because there is no broadcast. The mode is not known here, so it
 * names both ways out: Schedule refuses to prepare while riding along, and going live still works.
 */
export const NO_BROADCAST_HINT = "No broadcast. Prepare one on Schedule, or go live.";

/** Said, with nothing sent, when a write has no broadcast to go to. */
export const NO_BROADCAST = "There is no broadcast to change — prepare one on Schedule, or go live. Nothing was sent.";

/** Said, with nothing sent, when an Undo has no undo point to name. */
export const NO_UNDO_POINT = "There is nothing to undo on this broadcast. Nothing was sent.";
