import { EventEmitter } from "node:events";
import type { JsonStore } from "../storage/jsonStore.js";

/**
 * A lightweight "state may have changed" signal. Every store write emits one (see
 * {@link announceStoreWrites}); producers emit directly only for state that lives outside the
 * store (busy, the quota bucket, fill requests). Consumers (the WebSocket, SSE clients, the webhook
 * dispatcher) rebuild the full snapshot in memory and dedupe with `changeSignature`, so a spurious
 * tick costs one snapshot build per subscriber and sends nothing.
 */
export class StateEvents extends EventEmitter {
  constructor() {
    super();
    // Many SSE clients plus the webhook dispatcher can subscribe; lift the default cap.
    this.setMaxListeners(100);
  }

  emitChange(): void {
    this.emit("change");
  }

  /** Subscribe; returns an unsubscribe function. */
  onChange(listener: () => void): () => void {
    this.on("change", listener);
    return () => {
      this.off("change", listener);
    };
  }
}

/**
 * Every store write is a possible change to what subscribers see: a preset's slug or title (the
 * button label and images), the pin, settings. Before this, nothing announced those writes, so a
 * slug edit reached Companion only with the next unrelated change or the 25 s heartbeat resend.
 * Consumers dedupe by `changeSignature`, so a write that changes nothing visible costs one
 * snapshot build and sends nothing. Returns an unsubscribe function.
 */
export function announceStoreWrites(store: JsonStore, events: StateEvents): () => void {
  return store.onWrite(() => events.emitChange());
}
