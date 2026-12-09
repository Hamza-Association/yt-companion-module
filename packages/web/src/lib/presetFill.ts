import { useSyncExternalStore } from "react";
import type { FillRequest, Preset } from "../api.js";

/**
 * The one fill step the dashboard shows at a time (spec 4.12), and the rules for the ones Companion
 * asks for. A press on a "Request fill" key reaches every open dashboard on the state push; each
 * opens the step once per request, and closes it again when the request expires or is replaced —
 * but only if nobody has typed in it. A step the operator opened is never closed for them.
 */

export type FillOrigin = { kind: "operator" } | { kind: "request"; requestId: string };

export interface FillSession {
  preset: Preset;
  origin: FillOrigin;
  /** Someone has typed in it: from then on nothing closes it but the operator. */
  dirty: boolean;
  /** New on every opening, so the form inside starts afresh. */
  key: number;
}

let session: FillSession | null = null;
let counter = 0;
const listeners = new Set<() => void>();

function set(next: FillSession | null): void {
  session = next;
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Opens the fill step for a preset. The Presets page opens it as the operator; Companion by request. */
export function openFill(preset: Preset, origin: FillOrigin = { kind: "operator" }): void {
  set({ preset, origin, dirty: false, key: ++counter });
}

export function closeFill(): void {
  if (session) set(null);
}

export function markFillDirty(dirty: boolean): void {
  if (session && session.dirty !== dirty) set({ ...session, dirty });
}

export function getFillSession(): FillSession | null {
  return session;
}

export function useFillSession(): FillSession | null {
  return useSyncExternalStore(subscribe, () => session, () => session);
}

/** Test seam. */
export function resetFill(): void {
  set(null);
}

/**
 * A step that must not be taken away: the operator opened it, or someone is typing in it. A new
 * Companion request waits for it to close instead of replacing it.
 */
export function isBusyFill(s: FillSession | null): boolean {
  return s !== null && (s.origin.kind === "operator" || s.dirty);
}

/** An untouched step Companion opened, whose request has since expired or been replaced. */
export function shouldAutoClose(s: FillSession | null, pending: FillRequest | null): boolean {
  if (!s || s.origin.kind !== "request" || s.dirty) return false;
  return pending === null || pending.id !== s.origin.requestId;
}

/** The server still holds this very request: not expired, not replaced by a newer press. */
export function stillPending(request: FillRequest, pending: FillRequest | null): boolean {
  return pending !== null && pending.id === request.id;
}

/** Hands each pushed request over once: the same pending request rides every state push until it ends. */
export class FillRequestTracker {
  private readonly seen = new Set<string>();

  claim(pending: FillRequest | null): FillRequest | null {
    if (!pending || this.seen.has(pending.id)) return null;
    this.seen.add(pending.id);
    return pending;
  }
}
