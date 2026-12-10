import type { IngestionReadout } from "../api.js";
import { isolate, type SignalKey, type StreamInfo } from "@app/shared";
import { bindingLabel } from "./streamBinding.js";

/** The newer of two readings: a push and an on-demand check can disagree, and the newer wins. */
export function newerOf(a: IngestionReadout | null, b: IngestionReadout | null): IngestionReadout | null {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(b.checkedAt) > Date.parse(a.checkedAt) ? b : a;
}

/** "read just now", "read 3 minutes ago", "read 2 hours ago" (spec 4.8). */
export function readAgo(checkedAt: string, now: number): string {
  const ms = Math.max(0, now - Date.parse(checkedAt));
  const minutes = Math.floor(ms / 60_000);
  if (Number.isNaN(minutes) || minutes < 1) return "read just now";
  if (minutes < 60) return minutes === 1 ? "read 1 minute ago" : `read ${minutes} minutes ago`;
  const hours = Math.floor(minutes / 60);
  return hours === 1 ? "read 1 hour ago" : `read ${hours} hours ago`;
}

/**
 * Spec 4.8, word for word: "Always stated". What the server does (stateCache
 * `ingestionWorthReading`): it reads with each refresh while live, and while a latch is armed only
 * inside the 30-minute fast window (`isFastWindow`).
 */
export const SIGNAL_COST_NOTE =
  "Checking costs 1 quota unit. The app re-reads this on its own about once a minute while a broadcast is live, and for the first 30 minutes while a title is waiting to land; otherwise it spends nothing.";

/**
 * What Check now asks, naming the key it asks about (the server's `signalKey`): the target
 * broadcast's bound key, else the default stream key. It used to say "the default stream key"
 * whatever key the server read.
 */
export function checkHint(key: SignalKey | null | undefined, streams: StreamInfo[]): string {
  if (!key) return "Asks YouTube what it sees on the key OBS pushes to. There is no key to ask about yet: the target broadcast has none, and no default stream key is set in Settings.";
  // Isolated, so an Arabic key name keeps its quotes on its own side of the sentence.
  const name = `“${isolate(bindingLabel(key.streamId, streams))}”`;
  return key.source === "target"
    ? `Asks YouTube what it sees on ${name}, the key the target broadcast is bound to.`
    : `Asks YouTube what it sees on ${name}, the default stream key in Settings.`;
}
