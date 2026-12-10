import { describe, expect, it } from "vitest";
import type { NextFunction, Request, Response } from "express";
import type { JsonStore } from "../storage/jsonStore.js";
import { CROSS_SITE_REPORT_EVERY_MS, CrossSiteGuard, type CrossSiteReport } from "./crossSite.js";

/**
 * Tester report 4, item 5: a refused cross-site request reached neither the activity feed nor the
 * audit log. The guard now hands a report to whoever listens, at most once a minute, carrying a
 * count of the ones it held back, so a page repeating the request cannot flood either log.
 */
describe("CrossSiteGuard reports", () => {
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

  it("reports nothing once the listener is gone", () => {
    const guard = new CrossSiteGuard(store, () => 0);
    const reports: CrossSiteReport[] = [];
    guard.setReporter((r) => reports.push(r));
    guard.setReporter(null);
    refuse(guard);
    expect(reports).toHaveLength(0);
  });
});
