import { useSyncExternalStore } from "react";
import { messageOf } from "./flash.js";
import { api, type BroadcastListing } from "../api.js";

/**
 * The one broadcast listing for this browser session (spec 4.2, issue 069).
 *
 * Live and Broadcasts read the same copy, so the two can never disagree about which broadcast
 * airs, and moving between them costs no quota. It is read once, then only on "Refresh list";
 * never on a timer. A create, retire or delete elsewhere drops it (`invalidateBroadcasts`) so the
 * next list shown reads the channel again.
 */
export interface BroadcastStoreState {
  listing: BroadcastListing | null;
  /** A read is in flight. With a listing already shown, that listing stays on screen. */
  reading: boolean;
  error: string | null;
  /** True once any read has been attempted this session. */
  attempted: boolean;
  /** When the listing shown was read (ms), so a verdict kept through lost contact can say so. */
  readAt: number | null;
}

const EMPTY: BroadcastStoreState = { listing: null, reading: false, error: null, attempted: false, readAt: null };

let current: BroadcastStoreState = EMPTY;
let inFlight: Promise<void> | null = null;
let generation = 0;
const listeners = new Set<() => void>();

function set(next: Partial<BroadcastStoreState>): void {
  current = { ...current, ...next };
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Reads the channel. A second call while one is in flight joins it rather than spending again. */
export function readBroadcasts(): Promise<void> {
  if (inFlight) return inFlight;
  const mine = ++generation;
  set({ reading: true, attempted: true });
  inFlight = api.broadcasts
    .list()
    .then(
      (listing) => {
        if (mine === generation) set({ listing, error: null, readAt: Date.now() });
      },
      (err: unknown) => {
        if (mine === generation) set({ error: messageOf(err) });
      },
    )
    .finally(() => {
      if (mine === generation) set({ reading: false });
      inFlight = null;
    });
  return inFlight;
}

/** Reads once per session. Call only once the API switch is known to be on. */
export function ensureBroadcasts(): void {
  if (!current.attempted && !inFlight) void readBroadcasts();
}

/** Drops the session copy after a change elsewhere, so the next list shown reads it again. */
export function invalidateBroadcasts(): void {
  generation++;
  inFlight = null;
  // The rows already shown stay until the new read lands, as a refresh keeps them.
  set({ reading: false, error: null, attempted: false });
}

/** Test seam: a cold session. */
export function resetBroadcasts(): void {
  generation++;
  inFlight = null;
  current = EMPTY;
  for (const l of listeners) l();
}

export function useBroadcasts(): BroadcastStoreState {
  return useSyncExternalStore(subscribe, () => current, () => current);
}
