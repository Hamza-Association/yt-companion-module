import { describe, expect, it, vi } from "vitest";
import { FillRequests } from "./fillRequests.js";
import { StateEvents } from "./events.js";

function harness(startAt = 0) {
  let now = startAt;
  const events = new StateEvents();
  let changes = 0;
  events.onChange(() => changes++);
  const fills = new FillRequests(events, () => now);
  return {
    fills,
    tick: (ms: number) => {
      now += ms;
    },
    changes: () => changes,
  };
}

describe("FillRequests", () => {
  it("starts empty and raises a pending request", () => {
    const h = harness();
    expect(h.fills.pending()).toBeNull();
    const r = h.fills.request("p1");
    expect(h.fills.pending()).toEqual(r);
    expect(h.changes()).toBe(1);
  });

  it("broadcasts — a read never consumes the request, so every dashboard sees it", () => {
    const h = harness();
    const r = h.fills.request("p1");
    expect(h.fills.pending()).toEqual(r);
    expect(h.fills.pending()).toEqual(r);
    // Only the raise signalled; reads are pure.
    expect(h.changes()).toBe(1);
  });

  it("replaces a pending request — the latest key press wins", () => {
    const h = harness();
    h.fills.request("p1");
    const second = h.fills.request("p2");
    expect(h.fills.pending()).toEqual(second);
  });

  it("expires a request after the TTL", () => {
    const h = harness();
    const r = h.fills.request("p1");
    h.tick(29_999);
    expect(h.fills.pending()).toEqual(r);
    h.tick(1);
    expect(h.fills.pending()).toBeNull();
  });

  it("signals subscribers at expiry, so an open popup gets the push that closes it", () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      h.fills.request("p1");
      expect(h.changes()).toBe(1);
      vi.advanceTimersByTime(30_000);
      h.tick(30_000);
      expect(h.changes()).toBe(2);
      expect(h.fills.pending()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a replaced request reschedules expiry — the old timer must not kill the new slot early", () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      h.fills.request("p1");
      vi.advanceTimersByTime(20_000);
      h.tick(20_000);
      const second = h.fills.request("p2");
      vi.advanceTimersByTime(15_000);
      h.tick(15_000);
      expect(h.fills.pending()).toEqual(second);
    } finally {
      vi.useRealTimers();
    }
  });

  // Third review of #124, item 3: a dashboard nobody can see (the desktop window closed to the
  // tray, a phone tab in the background) keeps its push open but shows no pop-up.
  describe("watched", () => {
    it("counts a visible dashboard and not a hidden one", () => {
      const { fills } = harness();
      const hidden = fills.watch(false);
      expect(fills.watched()).toBe(false);
      hidden.setVisible(true);
      expect(fills.watched()).toBe(true);
      hidden.setVisible(false);
      expect(fills.watched()).toBe(false);
      const shown = fills.watch(true);
      expect(fills.watched()).toBe(true);
      shown.release();
      shown.release();
      expect(fills.watched()).toBe(false);
      hidden.release();
    });

    it("counts a dashboard that says nothing about visibility, as an older page", () => {
      const { fills } = harness();
      const w = fills.watch();
      expect(fills.watched()).toBe(true);
      w.release();
      expect(fills.watched()).toBe(false);
    });

    // Fourth review of #124, item 3: an event stream answers nothing back, so one whose network
    // died looks open until TCP gives up. It counts for its lease; the page opens a new one before.
    it("stops counting a leased watcher once its lease runs out, and not one with no lease", () => {
      const { fills, tick } = harness(1_000_000);
      const leased = fills.watch(true, 50_000);
      tick(49_000);
      expect(fills.watched()).toBe(true);
      const renewed = fills.watch(true, 50_000);
      leased.release();
      tick(49_000);
      expect(fills.watched()).toBe(true);
      tick(2_000);
      expect(fills.watched()).toBe(false);
      renewed.release();
      const held = fills.watch(true);
      tick(10_000_000);
      expect(fills.watched()).toBe(true);
      held.release();
    });

    it("keeps a visible poll for 15 s", () => {
      const { fills, tick } = harness(1_000_000);
      fills.polled();
      tick(14_000);
      expect(fills.watched()).toBe(true);
      tick(2_000);
      expect(fills.watched()).toBe(false);
    });
  });
});
