import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { HEARTBEAT_MS, streamHandler } from "./stream.js";
import type { AppContext } from "./context.js";
import { cacheSchema, type Store } from "../storage/schema.js";

/**
 * The SSE fallback's heartbeat (spec 2.3). A dashboard decides the picture may be old when no
 * state has arrived for 60 s, so the stream has to re-send state on a cadence it can observe —
 * a comment ping is invisible to an EventSource.
 */
function harness() {
  const writes: string[] = [];
  let onChange: (() => void) | null = null;
  let onClose: (() => void) | null = null;
  const ctx = {
    store: {
      get: () =>
        ({
          presets: [],
          service: { apiEnabled: true },
          targetPin: null,
          liveEligibility: { mode: "unknown", reason: null, message: null, checkedAt: null },
          preparedBroadcasts: [],
        }) as unknown as Store,
    },
    cache: {
      snapshot: () =>
        cacheSchema.parse({ status: { title: null, privacyStatus: null, isLive: false } }),
    },
    runner: { isBusy: () => false },
    quota: { snapshot: () => ({ date: "2026-12-07", used: 0, limit: 10000, remaining: 10000 }) },
    fills: { pending: () => null },
    events: {
      onChange: (fn: () => void) => {
        onChange = fn;
        return () => {
          onChange = null;
        };
      },
    },
    auth: { grace: { onEnforced: () => () => {} } },
  } as unknown as AppContext;
  const req = {
    headers: {},
    on: (event: string, fn: () => void) => {
      if (event === "close") onClose = fn;
    },
  } as unknown as Request;
  const res = {
    writeHead: () => res,
    flushHeaders: () => {},
    write: (chunk: string) => {
      writes.push(chunk);
      return true;
    },
    end: () => {},
  } as unknown as Response;
  streamHandler(ctx)(req, res);
  const states = () => writes.filter((w) => w.startsWith("event: state")).length;
  return { states, change: () => onChange?.(), close: () => onClose?.() };
}

describe("GET /api/dashboard/stream heartbeat", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends the state on connect", () => {
    const h = harness();
    expect(h.states()).toBe(1);
    h.close();
  });

  it("still dedupes a change that changes nothing", () => {
    const h = harness();
    h.change();
    expect(h.states()).toBe(1);
    h.close();
  });

  it("re-sends the full state every heartbeat, even when nothing changed", () => {
    const h = harness();
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(h.states()).toBe(2);
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(h.states()).toBe(3);
    h.close();
  });

  it("stops the heartbeat when the client goes away", () => {
    const h = harness();
    h.close();
    vi.advanceTimersByTime(HEARTBEAT_MS * 3);
    expect(h.states()).toBe(1);
  });
});
