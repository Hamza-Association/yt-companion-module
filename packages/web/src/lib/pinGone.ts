import type { PinGoneReadout } from "@app/shared";
import { pinClearedLine } from "./broadcastList.js";

/**
 * The pinned broadcast deleted from any tab, said in every tab (LIV-10). The server carries it as
 * `pinGone` and drops it on its own (a new pin, about ten minutes, or the target moving on).
 *
 * The tab that pressed Delete already says it beside the list, from the delete's own reply, which
 * it keeps even when the push after it never arrives. That tab notes the broadcast here before it
 * asks, so the notice above the page does not say it a second time.
 */
const saidHere = new Set<string>();

export function deletingPinnedHere(id: string): void {
  saidHere.add(id);
}

/** The Delete failed, or could not clear the pin: nothing was said here, so the notice may say it. */
export function forgetDeletingHere(id: string): void {
  saidHere.delete(id);
}

/** Test seam. */
export function resetPinGone(): void {
  saidHere.clear();
}

/** Identifies one deletion, so a dismissed notice stays dismissed and a new one still shows. */
export function pinGoneKey(gone: PinGoneReadout): string {
  return `${gone.id}@${gone.at}`;
}

/** The sentence to show, or null when there is none or this tab already said it. */
export function pinGoneLine(gone: PinGoneReadout | null | undefined, dismissed: string | null): string | null {
  if (!gone || saidHere.has(gone.id) || dismissed === pinGoneKey(gone)) return null;
  return pinClearedLine(gone.title);
}
