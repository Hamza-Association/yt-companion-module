import { afterEach, describe, expect, it, vi } from "vitest";
import type { NextFunction, Request, Response } from "express";
import type { JsonStore } from "../storage/jsonStore.js";
import { CROSS_SITE_REPORT_EVERY_MS, CrossSiteGuard, type CrossSiteReport } from "./crossSite.js";

/**
 * Tester report 4, item 5: a refused cross-site request reached neither the activity feed nor the
 * audit log. The guard now hands a report to whoever listens, at most once a minute, carrying a
 * count of the ones it held back, so a page repeating the request cannot flood either log.
 */
describe("CrossSiteGuard reports", () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  const store = { get: () => ({ crossSite: { enforcing: true } }) } as unknown as JsonStore;

  function refuse(guard: CrossSiteGuard): number {
    let status = 0;
    const req = {
      method: "POST",
      path: "/api/action/preset",
      originalUrl: "/api/action/preset?x=1",
      headers: { "sec-fetch-site": "cross-site", origin: "https://evil.example", host: "127.0.0.1:1" },
      socket: { remoteAddress: "127.0.0.1" },
      is: () => "application/json",
    } as unknown as Request;
    const res = {
      status(code: number) {
        status = code;
        return this;
      },
      json() {
        return this;
      },
    } as unknown as Response;
    guard.middleware()(req, res, (() => {}) as NextFunction);
    return status;
  }

  it("reports the first refusal at once, then at most once a minute with the count held back", () => {
    let now = 1_000_000;
    const guard = new CrossSiteGuard(store, () => now);
    const reports: CrossSiteReport[] = [];
    guard.setReporter((r) => reports.push(r));

    expect(refuse(guard)).toBe(403);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      origin: "https://evil.example",
      route: "/api/action/preset",
      method: "POST",
      enforced: true,
      status: 403,
      heldBack: 0,
    });

    for (let i = 0; i < 4; i++) refuse(guard);
    expect(reports).toHaveLength(1);

    now += CROSS_SITE_REPORT_EVERY_MS;
    refuse(guard);
    expect(reports).toHaveLength(2);
    expect(reports[1].heldBack).toBe(4);
  });

  // Review of #118: a burst followed by silence left its count held back forever.
  it("reports the held-back count at the end of the window, even when nothing else arrives", () => {
    vi.useFakeTimers();
    const guard = new CrossSiteGuard(store, () => Date.now());
    const reports: CrossSiteReport[] = [];
    guard.setReporter((r) => reports.push(r));
    for (let i = 0; i < 5; i++) refuse(guard);
    expect(reports).toHaveLength(1);
    vi.advanceTimersByTime(CROSS_SITE_REPORT_EVERY_MS);
    expect(reports).toHaveLength(2);
    // The last one held back is the one described; the other three are counted with it.
    expect(reports[1]).toMatchObject({ enforced: true, status: 403, heldBack: 3 });
    // Nothing more to say, so no more reports.
    vi.advanceTimersByTime(5 * CROSS_SITE_REPORT_EVERY_MS);
    expect(reports).toHaveLength(2);
  });

  it("drops a pending flush when the listener is gone", () => {
    vi.useFakeTimers();
    const guard = new CrossSiteGuard(store, () => Date.now());
    const reports: CrossSiteReport[] = [];
    guard.setReporter((r) => reports.push(r));
    refuse(guard);
    refuse(guard);
    guard.setReporter(null);
    vi.advanceTimersByTime(CROSS_SITE_REPORT_EVERY_MS);
    expect(reports).toHaveLength(1);
  });

  // Review of #118: with the protection off, every minute added a "Let through" line.
  it("reports a let-through request once per period the protection is off", async () => {
    vi.useFakeTimers();
    let enforcing = false;
    const switchable = {
      get: () => ({ crossSite: { enforcing } }),
      update: async (fn: (s: { crossSite: { enforcing: boolean } }) => void) => {
        const s = { crossSite: { enforcing } };
        fn(s);
        enforcing = s.crossSite.enforcing;
      },
    } as unknown as JsonStore;
    const guard = new CrossSiteGuard(switchable, () => Date.now());
    const reports: CrossSiteReport[] = [];
    guard.setReporter((r) => reports.push(r));
    for (let minute = 0; minute < 5; minute++) {
      refuse(guard);
      refuse(guard);
      vi.advanceTimersByTime(CROSS_SITE_REPORT_EVERY_MS);
    }
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ enforced: false, status: null });
    // Still counted for Settings.
    expect(guard.readout().letThroughCount).toBe(10);
    // On, then off again: a new period, reported once more.
    await guard.setEnforcing(true);
    await guard.setEnforcing(false);
    vi.advanceTimersByTime(CROSS_SITE_REPORT_EVERY_MS);
    refuse(guard);
    refuse(guard);
    expect(reports.filter((r) => !r.enforced)).toHaveLength(2);
  });

  it("reports nothing once the listener is gone", () => {
    const guard = new CrossSiteGuard(store, () => 0);
    const reports: CrossSiteReport[] = [];
    guard.setReporter((r) => reports.push(r));
    guard.setReporter(null);
    refuse(guard);
    expect(reports).toHaveLength(0);
  });
});
