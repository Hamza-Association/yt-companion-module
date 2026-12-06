import { useEffect, useSyncExternalStore } from "react";

/**
 * Screen-reader announcements from two regions that are present from the first render (spec 8).
 * A live region inserted together with its text is often not read at all, so notices do not carry
 * their own: they call `announce`, and these regions speak.
 *
 * - polite (status): conflicts, riding, update, session, the fill preview…
 * - assertive (alert): connection lost, can't reach YouTube, losing the app, the urgent
 *   "Nothing will air", refusals.
 */
export type Politeness = "polite" | "assertive";

const text: Record<Politeness, string> = { polite: "", assertive: "" };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** How long a sentence stays in its region after it is read, so old news is not found there later. */
const HOLD_MS = 10_000;

export function announce(message: string, politeness: Politeness = "polite"): void {
  // Cleared first, then set on the next tick, so the same sentence twice is read twice.
  text[politeness] = "";
  emit();
  setTimeout(() => {
    text[politeness] = message;
    emit();
    setTimeout(() => {
      if (text[politeness] !== message) return;
      text[politeness] = "";
      emit();
    }, HOLD_MS);
  }, 60);
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Announces `message` whenever it changes to a new non-empty value. */
export function useAnnouncement(message: string | null | undefined, politeness: Politeness = "polite"): void {
  useEffect(() => {
    if (message) announce(message, politeness);
  }, [message, politeness]);
}

export function Announcer() {
  const polite = useSyncExternalStore(subscribe, () => text.polite);
  const assertive = useSyncExternalStore(subscribe, () => text.assertive);
  return (
    <div className="sr-only">
      <div role="status" aria-live="polite" aria-atomic="true" data-testid="announce-polite">
        {polite}
      </div>
      <div role="alert" aria-live="assertive" aria-atomic="true" data-testid="announce-assertive">
        {assertive}
      </div>
    </div>
  );
}
