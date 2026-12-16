import { randomUUID } from "node:crypto";
import { FILL_REQUEST_TTL_MS, type FillRequest } from "@app/shared";
import type { StateEvents } from "./events.js";

/** Unclaimed requests older than this never pop — a key pressed with no dashboard open must not
 *  surprise the operator an hour later. Dashboards also close a still-open popup at expiry, so
 *  the window has to be short enough that a stale request never outlives its moment. */
const TTL_MS = FILL_REQUEST_TTL_MS;

/** A dashboard polling for state reads every 5 s; one not heard from in this long is gone. */
const POLL_FRESH_MS = 15_000;

/** One open dashboard push: whether anyone can see the page, and how to let go of it. */
export interface FillWatcher {
  /** The page says it was shown or hidden (`document.visibilityState`). */
  setVisible(visible: boolean): void;
  /** The push closed. Once; a second call does nothing. */
  release(): void;
}

/**
 * Whether a dashboard connect says its page is visible: `visible=0` is hidden, anything else (an
 * older page says nothing) visible, as every dashboard counted before (third review of #124).
 */
export function visibleFromQuery(value: unknown): boolean {
  return value !== "0";
}

/** A page's `{ "visible": bool }` frame on its socket, or null for any other frame. */
export function visibilityFrame(data: unknown): boolean | null {
  try {
    const frame = JSON.parse(String(data)) as { visible?: unknown } | null;
    return typeof frame?.visible === "boolean" ? frame.visible : null;
  } catch {
    return null;
  }
}

/**
 * The single pending "fill this preset" slot behind POST /api/dashboard/fill-request (the
 * Companion key press). One slot, not a queue: a second key press replaces the first — the
 * operator's latest intent wins. In-memory only; a restart drops at most one 30s-old request.
 *
 * The request is *broadcast*, not claimed: every open dashboard sees it on the state push and pops
 * its own fill popup. There is deliberately no exclusive claim — the operator may be watching any
 * one of several open surfaces (the desktop window on the stream PC plus a phone over Tailscale),
 * and an exclusive claim would land the popup on whichever surface was fastest, not the one they're
 * looking at. Expiry is signalled, not just lazy: dashboards need the state push at TTL to close a
 * popup nobody answered.
 */
export class FillRequests {
  private slot: FillRequest | null = null;
  private expiresAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Dashboard push connections open now (socket or SSE), and whether each page is visible. Only a
   * visible one would show the fill popup to anyone: the desktop window closed to the tray, or a
   * phone tab in the background, keeps its push open with nobody looking (third review of #124).
   */
  private readonly watchers = new Set<{ visible: boolean; until: number }>();
  /** When a dashboard last polled for state (its fallback when the push is down). */
  private lastPoll = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly events: StateEvents,
    private readonly now: () => number = Date.now,
  ) {}

  /** Raises a new request (replacing any pending one) and signals state subscribers. */
  request(presetId: string): FillRequest {
    this.slot = {
      id: randomUUID(),
      presetId,
      requestedAt: new Date(this.now()).toISOString(),
    };
    this.expiresAt = this.now() + TTL_MS;
    // Signal expiry when it happens — a popup already on screen closes on this push, which the
    // lazy read-side check alone can never trigger. unref: an idle timer must not hold the
    // process open through shutdown.
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.expire(), TTL_MS);
    this.timer.unref?.();
    this.events.emitChange();
    return this.slot;
  }

  /** The live pending request, if any. Expiry is also checked on read so a stale slot never leaks
   *  to a dashboard even if the timer hasn't fired (fake clocks, clock jumps). A read never
   *  consumes the request: every dashboard reads the same pending slot and pops the popup. */
  pending(): FillRequest | null {
    if (this.slot && this.now() >= this.expiresAt) this.slot = null;
    return this.slot;
  }

  /**
   * Withdraws the request `id` if it is still the pending one (a fill nothing will show, review of
   * #124), and signals subscribers. A newer request is left alone.
   */
  cancel(id: string): void {
    if (this.slot?.id !== id) return;
    this.slot = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.events.emitChange();
  }

  /**
   * A dashboard opened its state push, visible or not (an older page that does not say counts as
   * visible). Companion's own socket is not a dashboard and is not counted.
   *
   * `leaseMs`: count it for this long at most. For a push that cannot say it is still there (an
   * event stream): one whose network died looks open until TCP gives up, so the page opens a new
   * one before the lease ends (fourth review of #124, item 3). Only the count ends; the stream
   * itself is left alone, so a page that is late renewing loses nothing.
   */
  watch(visible = true, leaseMs = Number.POSITIVE_INFINITY): FillWatcher {
    const entry = { visible, until: this.now() + leaseMs };
    this.watchers.add(entry);
    return {
      setVisible: (v) => {
        entry.visible = v;
      },
      release: () => {
        this.watchers.delete(entry);
      },
    };
  }

  /**
   * A visible dashboard polled for state, its fallback when the push is down. The page marks only
   * its visible polls as watching, so the 15 s grace is for a page someone can see.
   */
  polled(): void {
    this.lastPoll = this.now();
  }

  /**
   * Whether any dashboard would pop a request where someone can see it now: a visible one holds a
   * push open, or polled lately. A device whose "Fill pop-ups on this device" is off still counts:
   * the server cannot see that.
   */
  watched(): boolean {
    const now = this.now();
    for (const w of this.watchers) if (w.visible && now < w.until) return true;
    return now - this.lastPoll < POLL_FRESH_MS;
  }

  private expire(): void {
    this.timer = null;
    if (!this.slot) return;
    this.slot = null;
    this.events.emitChange();
  }
}
