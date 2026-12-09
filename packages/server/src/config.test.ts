import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "./config.js";

/**
 * Config is read once at boot, and two of its answers decide whether a hosted deployment is
 * guarded at all — so the failure modes worth testing are the ones that fail *open*.
 */

const KEYS = ["ADMIN_USERNAME", "ADMIN_PASSWORD", "TRUST_PROXY", "PUBLIC_ORIGIN", "CROSS_SITE_GUARD"] as const;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const key of KEYS) delete process.env[key];
});
afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe("the admin seed", () => {
  it("is absent when neither variable is set — the desktop and LAN case", () => {
    expect(loadConfig().admin).toBeNull();
  });

  it("refuses to boot on half a seed rather than coming up with no accounts", () => {
    // The dangerous shape: a typo'd variable name used to yield authRequired=false, which on a
    // public host is an open server that looks deliberate.
    process.env.ADMIN_USERNAME = "operator";
    expect(() => loadConfig()).toThrow(/ADMIN_PASSWORD/);

    delete process.env.ADMIN_USERNAME;
    process.env.ADMIN_PASSWORD = "a-long-enough-secret";
    expect(() => loadConfig()).toThrow(/ADMIN_USERNAME/);
  });
});

describe("TRUST_PROXY", () => {
  it("trusts nobody unless asked", () => {
    expect(loadConfig().trustProxy).toBe(false);
  });

  it("reads a hop count as a number, and anything else as express's own vocabulary", () => {
    process.env.TRUST_PROXY = "1";
    expect(loadConfig().trustProxy).toBe(1);
    process.env.TRUST_PROXY = "true";
    expect(loadConfig().trustProxy).toBe(true);
    process.env.TRUST_PROXY = "loopback";
    expect(loadConfig().trustProxy).toBe("loopback");
  });
});

/**
 * PUBLIC_ORIGIN is what makes the hosted connect flow possible (issue 052): it is the origin
 * Google redirects the admin's browser back to, and it must match the redirect URI registered on
 * the OAuth client character for character. A wrong value does not fail at boot — it fails at
 * consent, in a browser, with Google's own `redirect_uri_mismatch`, which is exactly the moment
 * nobody wants to be debugging. So the parsing is strict and the failures are loud.
 */
describe("PUBLIC_ORIGIN", () => {
  it("is empty unless set — the desktop, LAN and direct-Docker case", () => {
    expect(loadConfig().publicOrigin).toBe("");
  });

  it("keeps scheme, host and port, and drops a trailing slash", () => {
    process.env.PUBLIC_ORIGIN = "https://live.example.org/";
    expect(loadConfig().publicOrigin).toBe("https://live.example.org");
    process.env.PUBLIC_ORIGIN = "http://192.168.1.10:8080";
    expect(loadConfig().publicOrigin).toBe("http://192.168.1.10:8080");
  });

  it("refuses a value that is not an absolute http(s) origin", () => {
    // The shapes an operator actually types: a bare hostname, and an origin with a path on it.
    // Both would build a redirect URI that silently does not match the registered one.
    process.env.PUBLIC_ORIGIN = "live.example.org";
    expect(() => loadConfig()).toThrow(/PUBLIC_ORIGIN/);
    process.env.PUBLIC_ORIGIN = "https://live.example.org/app";
    expect(() => loadConfig()).toThrow(/PUBLIC_ORIGIN/);
    process.env.PUBLIC_ORIGIN = "ftp://live.example.org";
    expect(() => loadConfig()).toThrow(/PUBLIC_ORIGIN/);
  });
});

/**
 * CROSS_SITE_GUARD is the way out when the guard refuses the dashboard itself, switch included —
 * so the value that matters is `off`, and a typo must not be read as it. A security control that
 * a misspelt variable silently disables is not one.
 */
describe("CROSS_SITE_GUARD", () => {
  it("leaves the guard to its switch unless told otherwise", () => {
    expect(loadConfig().crossSiteGuardOff).toBe(false);
    process.env.CROSS_SITE_GUARD = "on";
    expect(loadConfig().crossSiteGuardOff).toBe(false);
  });

  it("turns the guard off for `off`, whatever the case", () => {
    process.env.CROSS_SITE_GUARD = "off";
    expect(loadConfig().crossSiteGuardOff).toBe(true);
    process.env.CROSS_SITE_GUARD = " OFF ";
    expect(loadConfig().crossSiteGuardOff).toBe(true);
  });

  it("refuses to boot on any other value rather than guessing", () => {
    for (const value of ["false", "0", "disabled", "of"]) {
      process.env.CROSS_SITE_GUARD = value;
      expect(() => loadConfig(), value).toThrow(/CROSS_SITE_GUARD/);
    }
  });
});

/**
 * The numeric knobs. A zero or negative interval is not a slow poll or a paused one — a timer
 * treats it as "now", so the poll loop spun without a pause and spent the day's YouTube quota in
 * minutes. Fall back to the default and say so; do not honour it.
 */
describe("numeric settings", () => {
  const NUMERIC = ["REFRESH_INTERVAL_SECONDS", "HEALTH_FAILURE_THRESHOLD", "YT_QUOTA_LIMIT"] as const;
  let before: Record<string, string | undefined>;

  beforeEach(() => {
    before = Object.fromEntries(NUMERIC.map((k) => [k, process.env[k]]));
    for (const key of NUMERIC) delete process.env[key];
  });
  afterEach(() => {
    for (const key of NUMERIC) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
    vi.restoreAllMocks();
  });

  it("uses the documented defaults when unset", () => {
    const config = loadConfig();
    expect(config.refreshIntervalMs).toBe(60_000);
    expect(config.healthFailureThreshold).toBe(3);
    expect(config.quotaLimit).toBe(10_000);
  });

  it("honours a positive value", () => {
    process.env.REFRESH_INTERVAL_SECONDS = "15";
    process.env.HEALTH_FAILURE_THRESHOLD = "5";
    process.env.YT_QUOTA_LIMIT = "50000";
    const config = loadConfig();
    expect(config.refreshIntervalMs).toBe(15_000);
    expect(config.healthFailureThreshold).toBe(5);
    expect(config.quotaLimit).toBe(50_000);
  });

  it("honours the longest interval a timer can wait", () => {
    // setTimeout holds a signed 32-bit millisecond count: 2147483 s is the last whole second in it.
    process.env.REFRESH_INTERVAL_SECONDS = "2147483";
    expect(loadConfig().refreshIntervalMs).toBe(2_147_483_000);
  });

  it("falls back for an interval past what a timer can wait, rather than polling every millisecond", () => {
    // Past 2^31-1 ms setTimeout fires after 1 ms instead: a "once a month" poll became a loop
    // spending the day's quota.
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    process.env.REFRESH_INTERVAL_SECONDS = "2147484";
    expect(loadConfig().refreshIntervalMs).toBe(60_000);
    expect(warned).toHaveBeenCalledTimes(1);
    expect(String(warned.mock.calls[0]?.[0])).toMatch(/REFRESH_INTERVAL_SECONDS.*2147483/);
  });

  it.each(["1.5", "15s", "1e5"])("refuses the part-number %s instead of reading it as another one", (value) => {
    // parseInt read these as 1, 15 and 1 — a value nobody typed.
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    process.env.REFRESH_INTERVAL_SECONDS = value;
    process.env.HEALTH_FAILURE_THRESHOLD = value;
    process.env.YT_QUOTA_LIMIT = value;
    const config = loadConfig();
    expect(config.refreshIntervalMs).toBe(60_000);
    expect(config.healthFailureThreshold).toBe(3);
    expect(config.quotaLimit).toBe(10_000);
    expect(warned).toHaveBeenCalledTimes(3);
  });

  it.each(["0", "-5", "soon"])("falls back to the default for %s, and warns", (value) => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    process.env.REFRESH_INTERVAL_SECONDS = value;
    process.env.HEALTH_FAILURE_THRESHOLD = value;
    process.env.YT_QUOTA_LIMIT = value;
    const config = loadConfig();
    expect(config.refreshIntervalMs).toBe(60_000);
    expect(config.healthFailureThreshold).toBe(3);
    expect(config.quotaLimit).toBe(10_000);
    expect(warned).toHaveBeenCalledTimes(3);
    expect(String(warned.mock.calls[0]?.[0])).toContain("REFRESH_INTERVAL_SECONDS");
  });
});
