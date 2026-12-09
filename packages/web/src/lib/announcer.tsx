import { useEffect, useId, useSyncExternalStore } from "react";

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
/** A region is cleared, then set this much later, so the same sentence twice is read twice. */
const SET_AFTER_MS = 60;
/**
 * The least time between two sentences. Setting a region again sooner replaces what a screen
 * reader may not have started reading, so the first sentence is lost (review of #85, item 12).
 */
const GAP_MS = 1_500;

// One queue per region, served by one pump: urgent (assertive) sentences go first, and nothing is
// set sooner than GAP_MS after the last.
/** A sentence waiting; `key` marks a status that replaces its own earlier, unread wording. */
interface Waiting {
  message: string;
  key?: string;
}
const queues: Record<Politeness, Waiting[]> = { polite: [], assertive: [] };
let pumping: ReturnType<typeof setTimeout> | null = null;
const holds: Record<Politeness, ReturnType<typeof setTimeout> | null> = { polite: null, assertive: null };

function show(politeness: Politeness, message: string) {
  text[politeness] = message;
  emit();
}

function pump() {
  const politeness: Politeness | null = queues.assertive.length > 0 ? "assertive" : queues.polite.length > 0 ? "polite" : null;
  if (politeness === null) {
    pumping = null;
    return;
  }
  const { message } = queues[politeness].shift()!;
  show(politeness, "");
  pumping = setTimeout(() => {
    show(politeness, message);
    if (holds[politeness]) clearTimeout(holds[politeness]);
    holds[politeness] = setTimeout(() => {
      if (text[politeness] === message) show(politeness, "");
    }, HOLD_MS);
    pumping = setTimeout(pump, GAP_MS);
  }, SET_AFTER_MS);
}

export function announce(message: string, politeness: Politeness = "polite", key?: string): void {
  if (!message) return;
  const queue = queues[politeness];
  // A status that moved to the other region (a step that became a refusal) leaves nothing unread
  // behind there: its old wording is stale, and would be read after the new one.
  if (key !== undefined) {
    const other = politeness === "polite" ? "assertive" : "polite";
    queues[other] = queues[other].filter((w) => w.key !== key);
  }
  // A status that changed again before it was read is read as it now stands, in its place.
  const own = key === undefined ? undefined : queue.find((w) => w.key === key);
  if (own) own.message = message;
  // A sentence already waiting is read once; one already read is read again.
  else if (!queue.some((w) => w.message === message)) queue.push({ message, key });
  if (pumping === null) pump();
}

/** Drops everything waiting and clears both regions: when the last Announcer goes (tests, unmount). */
function reset() {
  queues.polite = [];
  queues.assertive = [];
  if (pumping) clearTimeout(pumping);
  pumping = null;
  for (const politeness of ["polite", "assertive"] as const) {
    if (holds[politeness]) clearTimeout(holds[politeness]);
    holds[politeness] = null;
    text[politeness] = "";
  }
  emit();
}

let mounted = 0;

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/**
 * Announces `message` whenever it changes to a new non-empty value. It is one status, so wording
 * it replaces before the first was read is dropped rather than read late.
 */
export function useAnnouncement(message: string | null | undefined, politeness: Politeness = "polite"): void {
  const key = useId();
  useEffect(() => {
    if (message) announce(message, politeness, key);
  }, [message, politeness, key]);
}

export function Announcer() {
  useEffect(() => {
    mounted += 1;
    return () => {
      mounted -= 1;
      if (mounted === 0) reset();
    };
  }, []);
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
