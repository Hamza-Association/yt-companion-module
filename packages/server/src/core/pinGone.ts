import type { PinGoneReadout } from "@app/shared";
import type { JsonStore } from "../storage/jsonStore.js";

/** How long the notice stands: long enough to be seen by a tab glanced at later, not all evening. */
export const PIN_GONE_TTL_MS = 10 * 60_000;

/**
 * "The pinned broadcast was deleted" for every tab, not only the one that pressed Delete
 * (LIV-10, QA 2026-12-10). The delete clears the pin, so `PINNED_TARGET_GONE` — raised only while
 * a pin is standing — never fires, and a tab that did not press Delete saw its pin turn into a
 * best guess without a word.
 *
 * Kept in memory: it is about the last few minutes, and a restart that forgets it costs nothing.
 * It clears itself once a broadcast is pinned again or automatic is chosen (PUT /target), after
 * `PIN_GONE_TTL_MS`, or when the target moves on its own after the delete, since "edits now go to
 * the broadcast the app picks" would then describe a pick that has since changed.
 */
export class PinGone {
  private gone: { id: string; title: string; at: number; landedOn: string | null | undefined } | null = null;

  note(id: string, title: string, now = Date.now()): void {
    this.gone = { id, title, at: now, landedOn: undefined };
  }

  clear(): void {
    this.gone = null;
  }

  /**
   * The notice, given where edits go now and what is pinned; null once it no longer holds.
   *
   * Only a pin on a *different* broadcast ends it. A read can still see the deleted broadcast's own
   * pin — a snapshot built before the delete's write has cleared it — and that is not an answer
   * from the operator.
   */
  read(target: { targetId: string | null; pinnedId: string | null }, now = Date.now()): PinGoneReadout | null {
    const g = this.gone;
    if (!g) return null;
    if ((target.pinnedId !== null && target.pinnedId !== g.id) || now - g.at > PIN_GONE_TTL_MS) {
      this.gone = null;
      return null;
    }
    // Until the refresh after the delete lands, the deleted broadcast is still the one on record.
    if (target.targetId !== g.id) {
      if (g.landedOn === undefined) g.landedOn = target.targetId;
      else if (g.landedOn !== target.targetId) {
        this.gone = null;
        return null;
      }
    }
    return { id: g.id, title: g.title, at: new Date(g.at).toISOString() };
  }
}

// One per store, which is one per running app. Held here rather than on the app context so the
// delete route, PUT /target and the snapshot can reach it without another constructor argument.
const byStore = new WeakMap<JsonStore, PinGone>();

export function pinGoneFor(store: JsonStore): PinGone {
  let gone = byStore.get(store);
  if (!gone) {
    gone = new PinGone();
    byStore.set(store, gone);
  }
  return gone;
}
