import type { DashboardState } from "../api.js";

/**
 * The broadcast an operator decided on: captured when they press, or when a question about it
 * opens, never re-read when the answer is sent. The target can move in between (an auto-start
 * broadcast is minted, a stray appears); the question keeps naming this one, and the write carries
 * its id as `expectTargetId`, so the server refuses it rather than writing to the new target.
 */
export interface DecidedTarget {
  id: string | null;
  title: string | null;
}

export function decidedTarget(state: DashboardState | null): DecidedTarget {
  return { id: state?.status.broadcastId ?? null, title: state?.target.title ?? state?.status.title ?? null };
}
