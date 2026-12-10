import { afterEach, beforeEach, describe, expect, it } from "vitest";
import express, { type Express } from "express";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { youtube_v3 } from "googleapis";
import { JsonStore } from "../storage/jsonStore.js";
import { StateCache } from "../core/stateCache.js";
import { ActionRunner } from "../core/actionRunner.js";
import { QuotaTracker } from "../core/quota.js";
import { StateEvents } from "../core/events.js";
import { Logger } from "../core/logger.js";
import { FillRequests } from "../core/fillRequests.js";
import WebSocket from "ws";
import {
  ADMIN_ONLY,
  GUARD_EXEMPTIONS,
  SETTINGS_REFUSAL,
  mountApiRoutes,
  mountAuditTrail,
  mountBootRoutes,
  mountCrossSiteGuard,
  mountWebApp,
} from "../app.js";
import { AuditLog } from "../audit/log.js";
import { createAccount } from "../auth/accounts.js";
import { attachStateSocket, WS_ROUTES } from "./socket.js";
import { QUOTA_SPENDING_READS } from "../auth/crossSite.js";
import { mountDocsRoutes } from "./docs.js";
import type { AppContext } from "./context.js";
import { Auth, SESSION_COOKIE } from "../auth/actor.js";

/**
 * The guard audit (issue 044). Not a list of routes someone remembered to test: it walks the
 * **real** mounted route table and requires every mount to be either behind the session guard or
 * named in `GUARD_EXEMPTIONS` with a reason. A route added without either fails here rather than
 * shipping open, which is the whole point of the slice (PRD-05 §2.1, PRD-15 §6).
 */

const ADMIN = { name: "operator", password: "a-long-enough-secret" };
/** A second account, so the role split can be probed rather than assumed (issue 045). */
const USER = { name: "camera", password: "another-long-secret", role: "user" as const };

/** One mount as express recorded it, recovered from the layer it built. */
interface Mount {
  /** The path to aim a request at. */
  probe: string;
  /** How it reads in a failure message and in GUARD_EXEMPTIONS. */
  label: string;
}

/**
 * Recovers the mount table from a built express app. Express 4 keeps no copy of the original
 * path string, so `app.use("/a/b", …)` has to be read back out of the layer's regexp — the
 * escaping is mechanical and the alternative (a hand-maintained list) is exactly the drift this
 * test exists to catch.
 */
function mountsOf(app: Express): Mount[] {
  const found: Mount[] = [];
  const seen = new Set<string>();
  const push = (label: string, probe: string): void => {
    if (seen.has(label)) return;
    seen.add(label);
    found.push({ label, probe });
  };

  for (const layer of (app as any)._router.stack as any[]) {
    if (layer.route) {
      // `app.get(path)` accepts a string, a regexp, or an array of either.
      const paths: unknown[] = Array.isArray(layer.route.path)
        ? layer.route.path
        : [layer.route.path];
      for (const p of paths) {
        if (typeof p === "string") push(p, p);
        // The SPA catch-all is the one regexp route this app has, and it has no path to print,
        // so it is named. Any *other* non-string path is unrecognised — probed at "/" so it
        // answers 200 and lands in the audit's failure list rather than being waved through as
        // the exempt SPA.
        else if (String(p) === String(SPA_CATCHALL)) push("SPA", "/");
        else push(`unrecognised route ${String(p)}`, "/");
      }
      continue;
    }
    const mount = pathOfMount(layer.regexp);
    // A shape the reader below does not know. Probed at "/" for the same reason: an unreadable
    // mount must fail the audit, not disappear from it.
    if (mount === null) {
      push(`unparsed mount ${String(layer.regexp)}`, "/");
      continue;
    }
    // Global middleware (json parsing, express.static, the guard's own prefix layer) mounts at
    // "/" and is not a route table entry.
    if (mount === "" || mount === "/") continue;
    push(mount, `${mount}/__guard_audit__`);
  }
  return found;
}

/** The dashboard bundle's catch-all, as app.ts registers it. */
const SPA_CATCHALL = /^(?!\/api\/).*/;

/** `/^\/api\/dashboard\/logs\/?(?=\/|$)/i` → `/api/dashboard/logs`. */
function pathOfMount(regexp: RegExp): string | null {
  const m = /^\/\^(.*?)\\\/\?\(\?=\\\/\|\$\)\$?\/i?$/.exec(String(regexp));
  if (!m) return null;
  return m[1].replace(/\\(.)/g, "$1");
}

interface Harness {
  url: string;
  auth: Auth;
  store: JsonStore;
  app: Express;
  close: () => Promise<void>;
}

/** Boots the whole route table — boot routes, credentialed routes, docs and the SPA. */
async function boot(seed: { name: string; password: string } | null): Promise<Harness> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "guard-audit-"));
  const store = new JsonStore(path.join(dir, "store.json"));
  await store.init();
  const auth = new Auth(store);
  await auth.seed(seed);
  if (seed) await createAccount(store, USER);

  const events = new StateEvents();
  const logger = new Logger();
  const quota = new QuotaTracker(store, 10_000, events, logger);
  quota.init();
  const yt = {
    liveBroadcasts: { list: async () => ({ data: { items: [] } }) },
    liveStreams: { list: async () => ({ data: { items: [] } }) },
    videoCategories: { list: async () => ({ data: { items: [] } }) },
  } as unknown as youtube_v3.Youtube;
  // Never started: this test asks who may reach a route, not what it answers.
  const cache = new StateCache(
    yt,
    store,
    { refreshIntervalMs: 60_000, healthFailureThreshold: 3 },
    events,
    logger,
  );
  const runner = new ActionRunner(yt, store, cache, events, logger);
  const audit = new AuditLog(path.join(dir, "audit.log"));
  const ctx: AppContext = {
    store,
    runner,
    cache,
    yt,
    quota,
    events,
    logger,
    fills: new FillRequests(events),
    auth,
    audit,
    regionCode: "US",
  };

  // A stand-in dashboard build, so the SPA catch-all is really mounted and really answers.
  const webDist = path.join(dir, "web");
  await fs.mkdir(webDist);
  await fs.writeFile(path.join(webDist, "index.html"), "<!doctype html><title>dashboard</title>");
  const docsDir = path.join(dir, "public");
  await fs.mkdir(docsDir);
  await fs.writeFile(path.join(docsDir, "guide.html"), "<!doctype html><title>guide</title>");
  await fs.writeFile(path.join(docsDir, "docs.html"), "<!doctype html><title>docs</title>");

  const app = express();
  // The same order server.ts mounts in — the order is half of what the audit is checking. The
  // audit trail goes on first, exactly as it does there, so the mount walk sees what ships.
  mountCrossSiteGuard(app, auth);
  app.use(express.json());
  mountAuditTrail(app, { audit, auth });
  mountBootRoutes(app, {
    auth,
    setup: { store, configured: true, requestRestart: () => {} },
    appInfo: { version: "9.9.9", changelog: [] },
  });
  mountApiRoutes(app, ctx);
  mountDocsRoutes(app, docsDir);
  mountWebApp(app, webDist);

  const server = http.createServer(app);
  // Attached exactly as server.ts does: the upgrade handler answers off the bare HTTP server,
  // below every express middleware, so it is the half of the surface the mount walk cannot see.
  const wss = attachStateSocket(server, ctx);
  await new Promise<void>((r) => server.listen(0, r));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}`,
    auth,
    store,
    app,
    close: async () => {
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((r) => wss.close(() => r()));
      server.closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
      // The trail appends after the response has gone, so an entry can still be in flight here —
      // removing the directory under it is an ENOTEMPTY that has nothing to do with the test.
      await audit.settled();
      await fs.rm(dir, { recursive: true, force: true });
    },
  };
}

/**
 * Opens a socket and reports how it went: "open" when the upgrade succeeded, or the HTTP status
 * the server refused it with. A refusal arrives as an `unexpected-server-response` error, not a
 * close frame — there is no socket to close in that case.
 */
async function upgrade(
  h: Harness,
  route: string,
  cookie?: string,
  headers: Record<string, string> = {},
): Promise<"open" | number> {
  const ws = new WebSocket(`${h.url.replace("http://", "ws://")}${route}`, {
    headers: { ...(cookie ? { cookie } : {}), ...headers },
  });
  try {
    return await new Promise<"open" | number>((resolve, reject) => {
      ws.once("open", () => resolve("open"));
      ws.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      ws.once("error", (err) => {
        const status = /Unexpected server response: (\d+)/.exec(String(err))?.[1];
        if (status) resolve(Number(status));
        else reject(err);
      });
    });
  } finally {
    ws.close();
  }
}

/**
 * Status only. The body is never read: two of these mounts are SSE streams that would hold the
 * response open forever, and the status line is the entire question anyway.
 */
async function probe(h: Harness, route: string, cookie?: string): Promise<number> {
  const res = await fetch(`${h.url}${route}`, { headers: cookie ? { cookie } : {} });
  await res.body?.cancel();
  return res.status;
}

/** Signs the seeded admin in and returns the `Cookie` header for their session. */
async function signIn(h: Harness, who: { name: string; password: string } = ADMIN): Promise<string> {
  const res = await fetch(`${h.url}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: who.name, password: who.password }),
  });
  await res.text();
  const jar = res.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  return jar!.split(";")[0];
}

let h: Harness;
afterEach(async () => {
  await h?.close();
});

describe("the route-table audit", () => {
  beforeEach(async () => {
    h = await boot(ADMIN);
  });

  it("guards every mount that is not an explicit, reasoned exemption", async () => {
    const exempt = new Set(GUARD_EXEMPTIONS.map((e) => e.mount));
    const open: string[] = [];
    for (const mount of mountsOf(h.app)) {
      if (exempt.has(mount.label)) continue;
      if ((await probe(h, mount.probe)) !== 401) open.push(mount.label);
    }
    // Reads as the list of routes a signed-out stranger can reach without anyone having said so.
    expect(open).toEqual([]);
  });

  it("has no stale exemptions — every one names a mount that exists", () => {
    const mounted = new Set(mountsOf(h.app).map((m) => m.label));
    expect(GUARD_EXEMPTIONS.map((e) => e.mount).filter((m) => !mounted.has(m))).toEqual([]);
  });

  it("gives every exemption a stated reason", () => {
    expect(GUARD_EXEMPTIONS.filter((e) => e.why.trim().length < 20)).toEqual([]);
  });

  it("sees the mounts it thinks it sees", () => {
    // Guards the audit itself: a regexp-parsing slip that returned an empty table would make
    // every assertion above pass vacuously.
    const labels = mountsOf(h.app).map((m) => m.label);
    expect(labels).toContain("/api/dashboard/logs");
    expect(labels).toContain("/api/feedback/health");
    expect(labels).toContain("SPA");
    expect(labels.length).toBeGreaterThan(15);
  });
});

describe("the socket audit", () => {
  beforeEach(async () => {
    h = await boot(ADMIN);
  });

  it("guards every socket that is not an explicit, reasoned exemption", async () => {
    // The express walk above cannot see these: an upgrade is served off the HTTP server and runs
    // no middleware, so /api/dashboard/ws would otherwise have shipped open with the audit green.
    const open: string[] = [];
    for (const route of WS_ROUTES) {
      if (!route.guarded) continue;
      if ((await upgrade(h, route.path)) !== 401) open.push(route.path);
    }
    expect(open).toEqual([]);
  });

  it("gives every unguarded socket a stated reason", () => {
    expect(WS_ROUTES.filter((r) => !r.guarded && r.why.trim().length < 20)).toEqual([]);
  });

  it("leaves the Companion socket open, as its base is", async () => {
    expect(await upgrade(h, "/api/feedback/ws")).toBe("open");
  });

  it("lets the signed-in admin through", async () => {
    expect(await upgrade(h, "/api/dashboard/ws", await signIn(h))).toBe("open");
  });

  it("covers every path the upgrade handler answers on", () => {
    // The guard is only worth as much as this list: a socket added to socket.ts without an entry
    // here would be answered and never audited.
    expect(WS_ROUTES.map((r) => r.path).sort()).toEqual(["/api/dashboard/ws", "/api/feedback/ws"]);
  });
});

describe("device tokens at the handshake", () => {
  // The half of issue 047 the HTTP tests cannot reach. The module speaks both HTTP and this
  // socket, so a token checked on one and not the other guards nothing.
  beforeEach(async () => {
    h = await boot(ADMIN);
  });

  /**
   * Mints a token the way an admin would. Straight through the store rather than over HTTP: the
   * route that does this is covered in devices.integration.test.ts, and what these tests are
   * about is the *handshake*, not how the credential was obtained.
   */
  async function mint(name = "companion machine"): Promise<{ token: string; id: string }> {
    const admin = h.store.get().accounts.find((a) => a.role === "admin")!;
    const created = await h.auth.devices.create({ name, createdBy: admin.id });
    return { token: created.token, id: created.record.id };
  }

  it("admits a device token on the dashboard socket, which a cookie-only guard would refuse", async () => {
    const { token } = await mint();
    expect(await upgrade(h, "/api/dashboard/ws", undefined, { authorization: `Bearer ${token}` })).toBe(
      "open",
    );
  });

  it("still refuses a bad token, so the header is a check and not a bypass", async () => {
    expect(
      await upgrade(h, "/api/dashboard/ws", undefined, { authorization: "Bearer ytm_nonsense" }),
    ).toBe(401);
  });

  it("drops the live socket when the token is revoked", async () => {
    const { token, id } = await mint();
    const ws = new WebSocket(`${h.url.replace("http://", "ws://")}/api/dashboard/ws`, {
      headers: { authorization: `Bearer ${token}` },
    });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });

    const closed = new Promise<number>((resolve) => ws.once("close", (code) => resolve(code)));
    await h.auth.devices.revoke(id);
    h.auth.announceDeviceRevoked(id);

    // Not "on its next request": a Companion box opens one socket and holds it for weeks, so a
    // revocation that waits for a reconnect never takes effect at all.
    expect(await closed).toBe(4401);
  });

  it("drops a keyless socket the moment the key requirement is turned on", async () => {
    // The other half of the switch (issue 049). Refusing the *handshake* leaves every box that
    // connected keyless before the flip running for weeks, because a Companion machine opens one
    // socket and holds it — the dashboard would say the requirement was on while the keyless
    // machine it named kept streaming.
    const ws = new WebSocket(`${h.url.replace("http://", "ws://")}/api/feedback/ws`);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    const closed = new Promise<number>((resolve) => ws.once("close", (code) => resolve(code)));

    await h.auth.grace.setEnforcing(true);
    expect(await closed).toBe(4401);
    // And the handshake is refused too, so it cannot simply come straight back.
    expect(await upgrade(h, "/api/feedback/ws")).toBe(401);
  });

  it("leaves a credentialled socket alone when the key requirement is turned on", async () => {
    // Only the keyless connections are the switch's business. A machine that already carries a
    // token is exactly what the requirement is asking for, and cutting it would make turning the
    // switch on an outage for the boxes that had done the migration.
    const { token } = await mint();
    const ws = new WebSocket(`${h.url.replace("http://", "ws://")}/api/feedback/ws`, {
      headers: { authorization: `Bearer ${token}` },
    });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    let closedCode: number | null = null;
    ws.once("close", (code) => {
      closedCode = code;
    });

    await h.auth.grace.setEnforcing(true);
    await new Promise((r) => setTimeout(r, 50));
    expect(closedCode).toBeNull();
    ws.close();
  });

  it("ends a keyless SSE stream when the key requirement is turned on", async () => {
    // Same reasoning as the socket, and the same hole: the guard runs once, at connect. A keyless
    // integration on /api/feedback/stream would otherwise read state indefinitely after the flip.
    const ac = new AbortController();
    const res = await fetch(`${h.url}/api/feedback/stream`, { signal: ac.signal });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    await reader.read(); // the initial state frame, so the stream is really open

    await h.auth.grace.setEnforcing(true);
    // `done` rather than another frame: the server ended the response from under it.
    expect((await reader.read()).done).toBe(true);
    ac.abort();
  });

  it("records a tokenless Companion handshake rather than letting it pass unseen", async () => {
    expect(h.auth.grace.readout().tokenlessCount).toBe(0);
    expect(await upgrade(h, "/api/feedback/ws")).toBe("open");
    const g = h.auth.grace.readout();
    expect(g.tokenlessCount).toBe(1);
    expect(g.lastTokenlessRoute).toBe("/api/feedback/ws");
  });

  it("refuses a revoked token on the Companion endpoints instead of admitting it as tokenless", async () => {
    // The loophole revocation had: verify() returns null for a revoked token, and the guard read
    // that as "sent no token" and handed it the grace path. The box carried on running the show,
    // and its socket reconnected the moment the 4401 above cut it.
    const { token, id } = await mint();
    await h.auth.devices.revoke(id);
    const auth = { authorization: `Bearer ${token}` };

    const action = await fetch(`${h.url}/api/action`, {
      method: "POST",
      headers: { "content-type": "application/json", ...auth },
      body: JSON.stringify({ action: "refresh" }),
    });
    await action.body?.cancel();
    expect(action.status).toBe(401);

    const feedback = await fetch(`${h.url}/api/feedback`, { headers: auth });
    await feedback.body?.cancel();
    expect(feedback.status).toBe(401);

    expect(await upgrade(h, "/api/feedback/ws", undefined, auth)).toBe(401);
    // And it is a refusal, not a recorded tokenless connection: the exit condition must not be
    // reset by a caller that did present a credential.
    expect(h.auth.grace.readout().tokenlessCount).toBe(0);
  });

  it("counts one tokenless SSE connect once, not once per guard the path matches", async () => {
    // /api/feedback/stream matches both the /api/feedback mount and its own app.get, so the
    // guard runs twice on it. It used to record twice, inflating the number the exit condition
    // is read from — the one thing the counter has to get right.
    expect(await probe(h, "/api/feedback/stream")).toBe(200);
    expect(h.auth.grace.readout().tokenlessCount).toBe(1);
  });

  it("still answers the liveness probe once enforcement is on", async () => {
    await h.auth.grace.setEnforcing(true);
    // Companion reads /health *before* it has a key to read it with, and on a machine whose key
    // is wrong it is the only thing that can say the server is up rather than unreachable.
    // Enforcement must not reach it — it is exempt from the guard entirely, not merely allowed.
    expect(await probe(h, "/api/feedback/health")).toBe(200);
    expect(await probe(h, "/api/feedback")).toBe(401);
  });

  it("refuses a tokenless handshake once enforcement is on, and admits a token", async () => {
    const { token } = await mint();
    await h.auth.grace.setEnforcing(true);
    expect(await upgrade(h, "/api/feedback/ws")).toBe(401);
    expect(
      await upgrade(h, "/api/feedback/ws", undefined, { authorization: `Bearer ${token}` }),
    ).toBe("open");
  });
});

describe("what a signed-out browser can reach", () => {
  beforeEach(async () => {
    h = await boot(ADMIN);
  });

  it("refuses every dashboard route", async () => {
    for (const route of [
      "/api/dashboard/state",
      "/api/dashboard/settings",
      "/api/dashboard/presets",
      "/api/dashboard/categories",
      "/api/dashboard/streams",
      "/api/dashboard/target",
      "/api/dashboard/webhook",
      "/api/dashboard/service",
      "/api/dashboard/logs",
      "/api/dashboard/notify",
      "/api/dashboard/fill-request",
      "/api/dashboard/stream",
      "/api/dashboard/action/refresh",
      "/api/dashboard/app",
    ]) {
      expect(await probe(h, route), route).toBe(401);
    }
  });

  it("still answers the liveness probe Companion polls", async () => {
    expect(await probe(h, "/api/feedback/health")).toBe(200);
  });

  it("still serves the login page — the catch-all is what hands it over", async () => {
    expect(await probe(h, "/")).toBe(200);
    expect(await probe(h, "/anything-the-spa-routes")).toBe(200);
  });

  it("leaves the Companion endpoints exactly as they were", async () => {
    // Not 401: guarding these before the module can carry a token is the outage in PRD-15 §4.
    // 200-with-an-error-body is the action bus's envelope contract (PRD-01 §7).
    const res = await fetch(`${h.url}/api/action/preset`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ presetId: "nope" }),
    });
    expect(res.status).toBe(200);
    expect((await res.json()) as { success: boolean }).toMatchObject({ success: false });
    expect(await probe(h, "/api/feedback/status")).not.toBe(401);
  });

  it("refuses setup, so a stranger who finds the host first cannot claim it", async () => {
    expect(await probe(h, "/api/setup/status")).toBe(401);
  });

  /**
   * The hosted OAuth callback is the one guarded route that must not answer 401 (issue 052).
   * Google navigates the admin's *browser* here, so a JSON refusal is a page of machine text and
   * a lost connect — and a session that expires while they are picking a channel is the ordinary
   * way to arrive without one.
   */
  it("turns a signed-out browser away from the connect callback with a page, not a JSON 401", async () => {
    const res = await fetch(`${h.url}/api/setup/oauth/callback?code=planted&state=guessed`, {
      redirect: "manual",
    });
    await res.body?.cancel();
    expect(res.status).toBe(302);
    const back = new URL(res.headers.get("location")!, "http://x");
    expect(back.pathname).toBe("/");
    expect(back.searchParams.get("connect_error")).toMatch(/sign in again/i);
  });

  it("turns a signed-in user away from it too — connecting the channel is an admin's", async () => {
    const res = await fetch(`${h.url}/api/setup/oauth/callback?code=abc&state=xyz`, {
      redirect: "manual",
      headers: { cookie: await signIn(h, USER) },
    });
    await res.body?.cancel();
    expect(res.status).toBe(302);
    const back = new URL(res.headers.get("location")!, "http://x");
    expect(back.searchParams.get("connect_error")).toMatch(/only an admin/i);
  });

  it("lets the admin through to the handler, which answers for itself", async () => {
    // This harness boots with no hosted flow, so the handler's own "not available here" is the
    // right answer — what matters is that the guard was not the thing that stopped it.
    const res = await fetch(`${h.url}/api/setup/oauth/callback?code=abc&state=xyz`, {
      redirect: "manual",
      headers: { cookie: await signIn(h) },
    });
    await res.body?.cancel();
    const back = new URL(res.headers.get("location")!, "http://x");
    expect(back.searchParams.get("connect_error")).toMatch(/isn't available/i);
  });
});

describe("what the seeded admin can reach", () => {
  beforeEach(async () => {
    h = await boot(ADMIN);
  });

  it("reaches setup, app info and the dashboard", async () => {
    const cookie = await signIn(h);
    expect(await probe(h, "/api/setup/status", cookie)).toBe(200);
    expect(await probe(h, "/api/dashboard/app", cookie)).toBe(200);
    expect(await probe(h, "/api/dashboard/state", cookie)).toBe(200);
    expect(await probe(h, "/api/dashboard/settings", cookie)).toBe(200);
  });
});

describe("the role audit", () => {
  // The second half of the same question the guard audit asks. That audit fixes the line between
  // signed-out and signed-in; this one fixes the line between a user and an admin, and it walks
  // the same real route table so an admin guard added without a listing — or a listing without a
  // guard — fails here rather than being discovered by whoever it locks out (issue 045).
  beforeEach(async () => {
    h = await boot(ADMIN);
  });

  it("refuses a user on every admin-only mount, and admits the admin", async () => {
    const user = await signIn(h, USER);
    const admin = await signIn(h);
    for (const entry of ADMIN_ONLY) {
      const route = `${entry.mount}/__guard_audit__`;
      expect(await probe(h, route, user), entry.mount).toBe(403);
      // Not asserting 200: the audit path is a route nobody serves. 403 is the only wrong answer.
      expect(await probe(h, route, admin), entry.mount).not.toBe(403);
    }
  });

  it("lets a user reach everything that is not listed — the show is theirs to run", async () => {
    const user = await signIn(h, USER);
    const admins = new Set(ADMIN_ONLY.map((e) => e.mount));
    const refused: string[] = [];
    for (const mount of mountsOf(h.app)) {
      if (admins.has(mount.label)) continue;
      if ((await probe(h, mount.probe, user)) === 403) refused.push(mount.label);
    }
    // Reads as the list of routes an admin quietly took away from the person running the stream.
    expect(refused).toEqual([]);
  });

  it("names real mounts, each with a stated reason", () => {
    const mounted = new Set(mountsOf(h.app).map((m) => m.label));
    expect(ADMIN_ONLY.map((e) => e.mount).filter((m) => !mounted.has(m))).toEqual([]);
    expect(ADMIN_ONLY.filter((e) => e.why.trim().length < 20)).toEqual([]);
    // Vacuity check, as above: an empty table would make both assertions pass saying nothing.
    expect(ADMIN_ONLY.length).toBeGreaterThan(0);
  });

  it("keeps the show-running routes open to a user", async () => {
    const user = await signIn(h, USER);
    for (const route of [
      "/api/dashboard/state",
      "/api/dashboard/presets",
      "/api/dashboard/presets/export",
      "/api/dashboard/settings",
      "/api/dashboard/target",
      "/api/dashboard/streams",
      "/api/dashboard/categories",
      "/api/dashboard/service",
      "/api/dashboard/app",
    ]) {
      expect(await probe(h, route, user), route).toBe(200);
    }
  });

  it("refuses a user the routes that could lose the channel or the server", async () => {
    const user = await signIn(h, USER);
    expect(await probe(h, "/api/setup/disconnect", user)).toBe(403);
    expect(await probe(h, "/api/dashboard/people", user)).toBe(403);
  });

  it("still tells a user whether YouTube is connected", async () => {
    // Read-only booleans, and the dashboard is built on them: the setup gate and the connection
    // card both read this. Hiding it would leave a user staring at a dashboard that cannot say
    // why nothing works.
    const user = await signIn(h, USER);
    expect(await probe(h, "/api/setup/status", user)).toBe(200);
  });
});

describe("a deployment with no accounts", () => {
  beforeEach(async () => {
    h = await boot(null);
  });

  it("locks nothing — the desktop and LAN installs are untouched", async () => {
    // The switch from issue 043. Widening the guard is only safe because of it, so the audit
    // above is worth nothing without this test beside it.
    expect(h.auth.required).toBe(false);
    for (const route of [
      "/api/setup/status",
      "/api/dashboard/app",
      "/api/dashboard/state",
      "/api/dashboard/settings",
      "/api/dashboard/logs",
      "/api/feedback/health",
    ]) {
      expect(await probe(h, route), route).toBe(200);
    }
    // Including the socket guard, which asks the same dormant question the express one does.
    expect(await upgrade(h, "/api/dashboard/ws")).toBe("open");
  });

  it("will not let an anonymous caller arm the key requirement here", async () => {
    // The admin guard is a pass-through on this deployment, so without a check of its own the
    // switch would be reachable by anyone on the LAN. The flip would look harmless — nothing is
    // enforced while there are no accounts — and then lock out every Companion the moment someone
    // claimed an account. The route refuses, and nothing is written.
    const res = await fetch(`${h.url}/api/dashboard/devices/grace`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enforcing: true }),
    });
    await res.body?.cancel();
    expect(res.status).toBe(403);
    expect(h.auth.grace.enforcing).toBe(false);
  });
});

/**
 * Who may change the app-wide settings (owner's decision, 2026-12-10). Reading them stays open —
 * the dashboard and Companion run the show on them — but changing the defaults, phone push and
 * the Public base URL, or the state webhook, is an admin's. The role audit above already proves
 * each mount refuses a user's GET on an unknown path; this block asks the real questions: does a
 * write land or not, and what does the caller get told.
 */
describe("who may change the app's settings", () => {
  /** One write per route, each a change from what a fresh store holds. */
  const WRITES: ReadonlyArray<{ method: "PUT" | "PATCH"; route: string; body: unknown }> = [
    { method: "PATCH", route: "/api/dashboard/settings", body: { tieWindowMinutes: 60 } },
    { method: "PATCH", route: "/api/dashboard/settings", body: { sharedKeyPolicy: "refuse" } },
    { method: "PATCH", route: "/api/dashboard/settings", body: { defaultPrivacy: "private" } },
    {
      method: "PUT",
      route: "/api/dashboard/settings",
      body: { defaultCategory: "27", defaultStreamBoundId: "stream-planted" },
    },
    { method: "PATCH", route: "/api/dashboard/notify", body: { publicBaseUrl: "https://elsewhere.example" } },
    {
      method: "PUT",
      route: "/api/dashboard/notify",
      body: { ntfyServer: "", ntfyTopic: "planted-topic", publicBaseUrl: "" },
    },
    { method: "PUT", route: "/api/dashboard/webhook", body: { url: "https://hooks.example.test/state" } },
  ];

  /** The three records these routes write, as the store holds them now. */
  const saved = () => {
    const s = h.store.get();
    return JSON.stringify({ defaults: s.defaults, notify: s.notify, webhook: s.webhook });
  };

  async function write(
    w: (typeof WRITES)[number],
    headers: Record<string, string> = {},
  ): Promise<{ status: number; body: any }> {
    const res = await fetch(`${h.url}${w.route}`, {
      method: w.method,
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(w.body),
    });
    return { status: res.status, body: await res.json() };
  }

  async function mint(): Promise<string> {
    const admin = h.store.get().accounts.find((a) => a.role === "admin")!;
    return (await h.auth.devices.create({ name: "companion machine", createdBy: admin.id })).token;
  }

  describe("with accounts", () => {
    beforeEach(async () => {
      h = await boot(ADMIN);
    });

    it("lets an admin write each of them", async () => {
      const cookie = await signIn(h);
      for (const w of WRITES) {
        expect((await write(w, { cookie })).status, `${w.method} ${w.route}`).toBe(200);
      }
      const s = h.store.get();
      expect(s.defaults).toMatchObject({
        tieWindowMinutes: 60,
        sharedKeyPolicy: "refuse",
        defaultPrivacy: "private",
        defaultCategory: "27",
        defaultStreamBoundId: "stream-planted",
      });
      expect(s.notify.ntfyTopic).toBe("planted-topic");
      expect(s.webhook.url).toBe("https://hooks.example.test/state");
    });

    it("refuses a user with FORBIDDEN and says what was refused, and nothing is written", async () => {
      const cookie = await signIn(h, USER);
      const before = saved();
      for (const w of WRITES) {
        const res = await write(w, { cookie });
        expect(res.status, `${w.method} ${w.route}`).toBe(403);
        expect(res.body.error, `${w.method} ${w.route}`).toEqual({
          code: "FORBIDDEN",
          message: SETTINGS_REFUSAL,
        });
      }
      expect(saved()).toBe(before);
    });

    it("refuses a device token, however the module is configured, and nothing is written", async () => {
      const authorization = `Bearer ${await mint()}`;
      const before = saved();
      for (const w of WRITES) {
        const res = await write(w, { authorization });
        expect(res.status, `${w.method} ${w.route}`).toBe(403);
        expect(res.body.error.code, `${w.method} ${w.route}`).toBe("FORBIDDEN");
      }
      expect(saved()).toBe(before);
    });

    it("refuses a caller with no credential with a 401, not a 403", async () => {
      for (const w of WRITES) expect((await write(w)).status, `${w.method} ${w.route}`).toBe(401);
    });

    it("still lets a user and a device token read them", async () => {
      const cookie = await signIn(h, USER);
      const authorization = `Bearer ${await mint()}`;
      for (const route of ["/api/dashboard/settings", "/api/dashboard/notify", "/api/dashboard/webhook"]) {
        for (const headers of [{ cookie }, { authorization }] as Array<Record<string, string>>) {
          const res = await fetch(`${h.url}${route}`, { headers });
          expect(res.status, route).toBe(200);
          await res.json();
        }
      }
      const res = await fetch(`${h.url}/api/dashboard/settings`, { headers: { cookie } });
      expect(await res.json()).toEqual(h.store.get().defaults);
    });
  });

  /**
   * The ntfy topic and the webhook URL work as secrets: anyone with the topic receives every fill
   * link, and a webhook's path often carries a token. Only someone who may change them sees them.
   */
  describe("the topic and the webhook, masked for anyone who cannot change them", () => {
    const TOPIC = "masjid-fill-8k2j";
    const HOOK = "https://hooks.example.test/services/T00/secret-token";

    beforeEach(async () => {
      h = await boot(ADMIN);
      await h.store.update((s) => {
        s.notify = { ntfyServer: "https://ntfy.sh", ntfyTopic: TOPIC, publicBaseUrl: "https://studio.example" };
        s.webhook = { url: HOOK };
      });
    });

    const read = async (headers: Record<string, string>) => {
      const notify = (await (await fetch(`${h.url}/api/dashboard/notify`, { headers })).json()) as Record<string, unknown>;
      const webhook = (await (await fetch(`${h.url}/api/dashboard/webhook`, { headers })).json()) as Record<string, unknown>;
      return { notify, webhook };
    };

    it("shows an admin the full values", async () => {
      const { notify, webhook } = await read({ cookie: await signIn(h) });
      expect(notify).toEqual({ ntfyServer: "https://ntfy.sh", ntfyTopic: TOPIC, publicBaseUrl: "https://studio.example" });
      expect(webhook).toEqual({ url: HOOK });
    });

    it("masks them for a user, and leaves the rest of the record as it is", async () => {
      const { notify, webhook } = await read({ cookie: await signIn(h, USER) });
      expect(notify).toEqual({ ntfyServer: "https://ntfy.sh", ntfyTopic: "ma•••", publicBaseUrl: "https://studio.example" });
      expect(webhook).toEqual({ url: "https://hooks.example.test/•••" });
    });

    it("masks them for a device token", async () => {
      const { notify, webhook } = await read({ authorization: `Bearer ${await mint()}` });
      expect(notify.ntfyTopic).toBe("ma•••");
      expect(webhook.url).toBe("https://hooks.example.test/•••");
    });

    it("never writes the mask back: the store keeps the real values", async () => {
      await read({ cookie: await signIn(h, USER) });
      expect(h.store.get().notify.ntfyTopic).toBe(TOPIC);
      expect(h.store.get().webhook.url).toBe(HOOK);
    });
  });

  describe("with no accounts — the desktop and LAN install", () => {
    beforeEach(async () => {
      h = await boot(null);
    });

    it("shows the operator the full topic and webhook: with no accounts they are the admin", async () => {
      await h.store.update((s) => {
        s.notify = { ...s.notify, ntfyTopic: "masjid-fill-8k2j" };
        s.webhook = { url: "https://hooks.example.test/secret" };
      });
      const notify = (await (await fetch(`${h.url}/api/dashboard/notify`)).json()) as { ntfyTopic: string };
      const webhook = (await (await fetch(`${h.url}/api/dashboard/webhook`)).json()) as { url: string };
      expect(notify.ntfyTopic).toBe("masjid-fill-8k2j");
      expect(webhook.url).toBe("https://hooks.example.test/secret");
    });

    it("lets the operator change them as before: with no accounts there is no one else to be admin", async () => {
      for (const w of WRITES) {
        expect((await write(w)).status, `${w.method} ${w.route}`).toBe(200);
      }
      expect(h.store.get().defaults.tieWindowMinutes).toBe(60);
      expect(h.store.get().webhook.url).toBe("https://hooks.example.test/state");
    });
  });
});

/**
 * The cross-site guard (auth/crossSite.ts), against the real route table. Every test above this
 * one already ran with the guard mounted and on — that is the proof it leaves the callers this
 * server is built for alone. These pin what it refuses, on the install it exists for: one with
 * no accounts, where every other guard is a pass-through.
 *
 * Headers are sent with `node:http` rather than `fetch`, which is free to drop or rewrite the
 * ones a browser controls.
 */
describe("cross-site protection", () => {
  beforeEach(async () => {
    h = await boot(null);
  });

  function send(
    method: string,
    route: string,
    headers: Record<string, string> = {},
    body?: string,
  ): Promise<{ status: number; body: any }> {
    const { hostname, port } = new URL(h.url);
    return new Promise((resolve, reject) => {
      const req = http.request({ hostname, port, path: route, method, headers, agent: false }, (res) => {
        let text = "";
        res.on("data", (d) => (text += String(d)));
        res.on("end", () => {
          let parsed: unknown = null;
          try {
            parsed = text ? JSON.parse(text) : null;
          } catch {
            parsed = text;
          }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      });
      req.on("error", reject);
      req.end(body);
    });
  }
  const host = () => new URL(h.url).host;
  const json = (value: unknown) => {
    const body = JSON.stringify(value);
    return {
      headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) },
      body,
    };
  };

  it("is on by default", () => {
    expect(h.auth.crossSite.enforcing).toBe(true);
  });

  it("refuses another website's bodiless POST — the request a browser sends without asking", async () => {
    // The shape of the hole: no body, no preflight, and on this deployment no account to check.
    for (const route of ["/api/action/privacy", "/api/action/undo", "/api/setup/disconnect"]) {
      const viaOrigin = await send("POST", route, { origin: "https://evil.example" });
      expect(viaOrigin.status, route).toBe(403);
      expect(viaOrigin.body.error.code).toBe("FORBIDDEN");
      const viaFetchMetadata = await send("POST", route, { "sec-fetch-site": "cross-site" });
      expect(viaFetchMetadata.status, route).toBe(403);
    }
    // Sandboxed frames and file: pages announce themselves as `null`.
    expect((await send("POST", "/api/action/undo", { origin: "null" })).status).toBe(403);
    // Another port on the same machine is a different origin, whatever `same-site` suggests.
    expect(
      (
        await send("POST", "/api/action/undo", {
          origin: "http://127.0.0.1:1",
          "sec-fetch-site": "same-site",
        })
      ).status,
    ).toBe(403);
    expect(h.auth.crossSite.readout().refusedCount).toBe(8);
    expect(h.auth.crossSite.readout().lastRefused).toMatchObject({
      origin: "http://127.0.0.1:1",
      route: "/api/action/undo",
      reason: "cross-site",
    });
  });

  it("refuses another website's change to the Companion address, and keeps the saved one", async () => {
    // The address is where every fill link may send a browser, so a page that could set it could
    // send the next operator anywhere.
    const set = json({ companionAddress: "https://evil.example" });
    const refused: Record<string, string>[] = [{ origin: "https://evil.example" }, { "sec-fetch-site": "cross-site" }];
    for (const headers of refused) {
      const res = await send("PUT", "/api/dashboard/companion-address", { ...set.headers, ...headers }, set.body);
      expect(res.status).toBe(403);
    }
    expect(h.store.get().companionAddress).toBeNull();
    const own = await send("PUT", "/api/dashboard/companion-address", { ...set.headers, origin: `http://${host()}` }, set.body);
    expect(own.status).toBe(200);
  });

  it("lets through everything that is not another website", async () => {
    const reached = (status: number) => status !== 403 && status !== 415;
    // The Companion module, Companion's HTTP module, curl: no browser labels at all.
    expect(reached((await send("POST", "/api/action/undo")).status)).toBe(true);
    // Node's fetch — what the module uses — adds this and nothing else.
    expect(reached((await send("POST", "/api/action/undo", { "sec-fetch-mode": "cors" })).status)).toBe(true);
    // The dashboard, the fill page and the Electron window: the browser says same-origin.
    expect(
      reached(
        (await send("POST", "/api/action/undo", { origin: `http://${host()}`, "sec-fetch-site": "same-origin" }))
          .status,
      ),
    ).toBe(true);
    // An older browser with no Sec-Fetch-Site: the Origin matches the host it reached us on.
    expect(reached((await send("POST", "/api/action/undo", { origin: `http://${host()}` })).status)).toBe(true);
    // A JSON body from the dashboard.
    const put = json({ apiEnabled: true });
    expect(
      (
        await send(
          "PUT",
          "/api/dashboard/service",
          { ...put.headers, origin: `http://${host()}`, "sec-fetch-site": "same-origin" },
          put.body,
        )
      ).status,
    ).toBe(200);
    // Reads are never in scope: a page cannot read the answer without CORS, which is not granted.
    expect((await send("GET", "/api/dashboard/state", { origin: "https://evil.example" })).status).toBe(200);
    expect(h.auth.crossSite.readout().refusedCount).toBe(0);
  });

  it("accepts the public origin of a hosted deployment even when a proxy rewrote Host", async () => {
    h.auth.crossSite.configure({ publicOrigin: "https://live.example.org" });
    expect((await send("POST", "/api/action/undo", { origin: "https://live.example.org" })).status).not.toBe(403);
  });

  // X-Forwarded-Host is a header the caller can type. It is believed on exactly the terms
  // TRUST_PROXY sets for X-Forwarded-For — express's own evaluation of the peer address — and not
  // merely because TRUST_PROXY is set to something. These requests arrive from 127.0.0.1.
  it("believes X-Forwarded-Host only from a peer TRUST_PROXY actually trusts", async () => {
    const forwarded = { origin: "https://other.example.org", "x-forwarded-host": "other.example.org" };
    const tryIt = async () => (await send("POST", "/api/action/undo", forwarded)).status;

    expect(await tryIt()).toBe(403); // unset: trust nobody
    h.auth.crossSite.configure({ trustProxy: false });
    expect(await tryIt()).toBe(403);
    // A subnet the caller is not in: the setting is "on", and this peer is still a stranger.
    h.auth.crossSite.configure({ trustProxy: "10.0.0.0/8" });
    expect(await tryIt()).toBe(403);
    // The caller's own address, as a name, a subnet, and a hop count of one.
    h.auth.crossSite.configure({ trustProxy: "loopback" });
    expect(await tryIt()).not.toBe(403);
    h.auth.crossSite.configure({ trustProxy: "127.0.0.0/8" });
    expect(await tryIt()).not.toBe(403);
    h.auth.crossSite.configure({ trustProxy: 1 });
    expect(await tryIt()).not.toBe(403);
    // The socket handshake is judged the same way.
    h.auth.crossSite.configure({ trustProxy: "10.0.0.0/8" });
    expect(await upgrade(h, "/api/dashboard/ws", undefined, forwarded)).toBe(403);
    h.auth.crossSite.configure({ trustProxy: "loopback" });
    expect(await upgrade(h, "/api/dashboard/ws", undefined, forwarded)).toBe("open");
  });

  // The switch is a request like any other, so when the guard misjudges the dashboard itself —
  // a proxy that rewrites Host, no PUBLIC_ORIGIN, a browser with no Sec-Fetch-Site — the dashboard
  // cannot press it. Exempting the switch would let any page turn the guard off, so the way out
  // is on the operator's side of the server instead: an environment variable.
  describe("the operator's override", () => {
    const misjudged = { origin: "https://live.example.org" }; // Host is 127.0.0.1:<port>

    it("is the way out when the dashboard's own writes are refused, switch included", async () => {
      const off = json({ enforcing: false });
      expect((await send("POST", "/api/action/undo", misjudged)).status).toBe(403);
      expect(
        (await send("PUT", "/api/dashboard/cross-site", { ...off.headers, ...misjudged }, off.body)).status,
      ).toBe(403);

      h.auth.crossSite.configure({ disabledByOperator: true });

      expect((await send("POST", "/api/action/undo", misjudged)).status).not.toBe(403);
      expect(await upgrade(h, "/api/dashboard/ws", undefined, misjudged)).toBe("open");
      // Said out loud, so nobody wonders why the switch below reads "on" and nothing is refused.
      const readout = (await send("GET", "/api/dashboard/cross-site")).body;
      expect(readout).toMatchObject({ enforcing: false, disabledByOperator: true });
      // Still counted — as let through, apart from the two that really were refused above.
      expect(readout.refusedCount).toBe(2);
      expect(readout.letThroughCount).toBe(2);
    });

    it("refuses to pretend the switch works while the override is in force", async () => {
      h.auth.crossSite.configure({ disabledByOperator: true });
      const on = json({ enforcing: true });
      const res = await send("PUT", "/api/dashboard/cross-site", on.headers, on.body);
      expect(res.status).toBe(409);
      expect(res.body.error.message).toMatch(/CROSS_SITE_GUARD/);
    });

    it("is named, with PUBLIC_ORIGIN, in the refusals a locked-out operator will read", async () => {
      const refused = await send("POST", "/api/action/undo", misjudged);
      expect(refused.body.error.message).toMatch(/PUBLIC_ORIGIN/);
      expect(refused.body.error.message).toMatch(/CROSS_SITE_GUARD=off/);
      const text = "x";
      const wrongType = await send(
        "POST",
        "/api/action/undo",
        { "content-type": "text/plain", "content-length": "1" },
        text,
      );
      expect(wrongType.status).toBe(415);
      expect(wrongType.body.error.message).toMatch(/CROSS_SITE_GUARD=off/);
    });
  });

  it("refuses a body that is not sent as JSON, and leaves a bodiless request alone", async () => {
    // express.json() ignores other types, so this body was discarded and the action ran with its
    // defaults — for /privacy, a toggle nobody asked for.
    const text = '{"status":"public"}';
    const res = await send(
      "POST",
      "/api/action/privacy",
      { "content-type": "text/plain", "content-length": String(text.length) },
      text,
    );
    expect(res.status).toBe(415);
    expect(res.body.error.code).toBe("INVALID_REQUEST");
    // What a browser and Node's fetch send with no body. Not a body; not asked for a type.
    expect((await send("POST", "/api/action/undo", { "content-length": "0" })).status).not.toBe(415);
  });

  // The guard sits ahead of the body parser. A refused request must cost a header check and a
  // counter — not the parsing of whatever the page chose to send.
  it("refuses before the body is read, so a refused request's body is never parsed", async () => {
    const junk = "{not json";
    const res = await send(
      "POST",
      "/api/action/undo",
      {
        origin: "https://evil.example",
        "content-type": "application/json",
        "content-length": String(junk.length),
      },
      junk,
    );
    // 403 from the guard. Had the parser run first, this would be its 400 for the bad JSON.
    expect(res.status).toBe(403);
  });

  it("does not mistake chunked framing for a body", async () => {
    // Transfer-Encoding says how a body *would* arrive, not that one does. Some HTTP clients
    // send every POST chunked; an empty one with no content type is a bodiless request.
    expect((await send("POST", "/api/action/undo", { "transfer-encoding": "chunked" })).status).not.toBe(415);
    // Chunked and labelled as something other than JSON is a body that is not JSON.
    const labelled = await send(
      "POST",
      "/api/action/privacy",
      { "transfer-encoding": "chunked", "content-type": "text/plain" },
      '{"status":"public"}',
    );
    expect(labelled.status).toBe(415);
    // And chunked JSON is fine.
    const ok = await send(
      "PUT",
      "/api/dashboard/service",
      { "transfer-encoding": "chunked", "content-type": "application/json" },
      '{"apiEnabled":true}',
    );
    expect(ok.status).toBe(200);
  });

  // A GET changes nothing here — but some of them *spend*. The broadcast list costs YouTube quota
  // on every call, a page needs no permission to fire `new Image().src = …` in a loop, and ten
  // thousand units are gone in seconds: privacy, title and undo then fail for the rest of the day.
  describe("reads that spend YouTube quota", () => {
    // What a browser sends for a no-cors GET from another site: the marker, and no Origin.
    const image = { "sec-fetch-site": "cross-site", "sec-fetch-dest": "image" };

    it("refuses another website's GET on every one of them", async () => {
      for (const route of [
        "/api/dashboard/broadcasts",
        "/api/dashboard/broadcasts?1",
        "/api/dashboard/broadcasts/abc123/edit",
        "/api/dashboard/ingestion",
        "/api/dashboard/streams",
        "/api/dashboard/categories",
      ]) {
        expect((await send("GET", route, image)).status, route).toBe(403);
        expect((await send("GET", route, { origin: "https://evil.example" })).status, route).toBe(403);
      }
      expect(h.auth.crossSite.readout().refusedCount).toBe(12);
      expect(h.auth.crossSite.readout().lastRefused).toMatchObject({ route: "/api/dashboard/categories" });
    });

    // Express answers HEAD with the GET handler — the YouTube calls included — and HEAD is as
    // permission-free for a page as GET is.
    it("refuses HEAD exactly as it refuses GET", async () => {
      for (const route of ["/api/dashboard/broadcasts", "/api/dashboard/ingestion", "/api/dashboard/streams"]) {
        expect((await send("HEAD", route, image)).status, route).toBe(403);
        expect((await send("HEAD", route, { origin: "https://evil.example" })).status, route).toBe(403);
        expect((await send("HEAD", route)).status, route).not.toBe(403);
      }
      expect(h.auth.crossSite.readout().refusedCount).toBe(6);
      // And only there: a HEAD on a read that spends nothing is nobody's business.
      expect((await send("HEAD", "/api/feedback/slug.png", image)).status).toBe(200);
    });

    // `same-site` is not `same-origin`: another port on this machine, or a sibling subdomain,
    // is a different site's page as far as trust goes. A no-cors GET carries no Origin to
    // compare, so the label itself has to be enough — "no Origin" only means "not a browser"
    // when the browser's own label is missing too.
    it("refuses a same-site page, and any Sec-Fetch-Site it does not recognise", async () => {
      for (const site of ["same-site", "SAME-SITE", "something-new"]) {
        expect((await send("GET", "/api/dashboard/broadcasts", { "sec-fetch-site": site })).status, site).toBe(403);
        expect((await send("HEAD", "/api/dashboard/broadcasts", { "sec-fetch-site": site })).status, site).toBe(403);
      }
      // Same-site with an Origin that *is* this server: an older browser's same-origin request.
      expect(
        (
          await send("GET", "/api/dashboard/broadcasts", {
            "sec-fetch-site": "same-site",
            origin: `http://${host()}`,
          })
        ).status,
      ).not.toBe(403);
      // The same holds for a write that somehow arrives labelled and without an Origin.
      expect((await send("POST", "/api/action/undo", { "sec-fetch-site": "same-site" })).status).toBe(403);
    });

    it("names real mounts — a renamed route must not silently fall out of the list", () => {
      const mounted = new Set(mountsOf(h.app).map((m) => m.label));
      expect(QUOTA_SPENDING_READS.filter((prefix) => !mounted.has(prefix))).toEqual([]);
      expect(QUOTA_SPENDING_READS.length).toBeGreaterThan(0);
    });

    it("lets the dashboard and the Companion module read them", async () => {
      const reached = (status: number) => status !== 403;
      for (const route of ["/api/dashboard/broadcasts", "/api/dashboard/streams", "/api/dashboard/categories"]) {
        // The module: Node fetch, no Origin, no Sec-Fetch-Site.
        expect(reached((await send("GET", route, { "sec-fetch-mode": "cors" })).status), route).toBe(true);
        // The dashboard.
        expect(reached((await send("GET", route, { "sec-fetch-site": "same-origin" })).status), route).toBe(true);
        // Typed into the address bar.
        expect(reached((await send("GET", route, { "sec-fetch-site": "none" })).status), route).toBe(true);
      }
      expect(h.auth.crossSite.readout().refusedCount).toBe(0);
    });

    it("leaves every other read embeddable — key images, health, cached state", async () => {
      for (const route of [
        "/api/feedback/slug.png",
        "/api/feedback/health",
        "/api/feedback/status",
        "/api/dashboard/state",
        "/api/dashboard/presets",
      ]) {
        expect((await send("GET", route, image)).status, route).toBe(200);
      }
      expect(h.auth.crossSite.readout().refusedCount).toBe(0);
    });

    it("follows the switch and the operator's override like every other refusal", async () => {
      await h.auth.crossSite.setEnforcing(false);
      expect((await send("GET", "/api/dashboard/broadcasts", image)).status).not.toBe(403);
      await h.auth.crossSite.setEnforcing(true);
      h.auth.crossSite.configure({ disabledByOperator: true });
      expect((await send("GET", "/api/dashboard/broadcasts", image)).status).not.toBe(403);
      expect(h.auth.crossSite.readout()).toMatchObject({ refusedCount: 0, letThroughCount: 2 });
    });
  });

  // The notify settings are an admin's to change now, but they were open to every account and
  // device token when this was written, and an admin is not the right person to widen this guard
  // either. If it trusted the "public base URL" stored there, saving one setting would name an
  // attacker's site as this server's own — the admin-only off switch, by another door.
  it("does not let the saved Public base URL widen what it trusts", async () => {
    const put = json({ ntfyServer: "", ntfyTopic: "", publicBaseUrl: "https://evil.example" });
    expect((await send("PUT", "/api/dashboard/notify", put.headers, put.body)).status).toBe(200);
    expect((await send("POST", "/api/action/undo", { origin: "https://evil.example" })).status).toBe(403);
  });

  it("guards the socket handshake too — a page needs no permission to open one", async () => {
    expect(await upgrade(h, "/api/dashboard/ws", undefined, { origin: "https://evil.example" })).toBe(403);
    expect(await upgrade(h, "/api/feedback/ws", undefined, { origin: "https://evil.example" })).toBe(403);
    // The dashboard's own socket, and the Companion module's (no Origin at all).
    expect(await upgrade(h, "/api/dashboard/ws", undefined, { origin: `http://${host()}` })).toBe("open");
    expect(await upgrade(h, "/api/feedback/ws")).toBe("open");
  });

  it("is a switch: off lets the request through but still counts it, and on is one PUT away", async () => {
    const off = json({ enforcing: false });
    const flipped = await send("PUT", "/api/dashboard/cross-site", off.headers, off.body);
    expect(flipped.status).toBe(200);
    expect(flipped.body.enforcing).toBe(false);

    expect((await send("POST", "/api/action/undo", { origin: "https://evil.example" })).status).not.toBe(403);
    expect(await upgrade(h, "/api/dashboard/ws", undefined, { origin: "https://evil.example" })).toBe("open");
    // Still counted, so the evidence for turning it back on is there to read.
    const readout = await send("GET", "/api/dashboard/cross-site");
    // Two numbers, because one count labelled by the switch's *current* state lies as soon as
    // the switch changes: these two were let through, and stay so after it is turned back on.
    expect(readout.body).toMatchObject({ enforcing: false, refusedCount: 0, letThroughCount: 2 });
    expect(readout.body.lastRefused.enforced).toBe(false);

    const on = json({ enforcing: true });
    expect((await send("PUT", "/api/dashboard/cross-site", on.headers, on.body)).body.enforcing).toBe(true);
    expect((await send("POST", "/api/action/undo", { origin: "https://evil.example" })).status).toBe(403);
    const after = (await send("GET", "/api/dashboard/cross-site")).body;
    expect(after).toMatchObject({ refusedCount: 1, letThroughCount: 2 });
    expect(after.lastRefused.enforced).toBe(true);
  });

  it("cannot be switched off by the website it is refusing", async () => {
    const off = json({ enforcing: false });
    const res = await send(
      "PUT",
      "/api/dashboard/cross-site",
      { ...off.headers, origin: "https://evil.example" },
      off.body,
    );
    expect(res.status).toBe(403);
    expect(h.auth.crossSite.enforcing).toBe(true);
  });

  it("rejects a switch value that is not a boolean", async () => {
    const bad = json({ enforcing: "yes" });
    const res = await send("PUT", "/api/dashboard/cross-site", bad.headers, bad.body);
    expect(res.status).toBe(400);
    expect(h.auth.crossSite.enforcing).toBe(true);
  });
});

/**
 * Grace mode counts tokenless Companion callers, and that count is the evidence an admin reads
 * before turning the key requirement on. A web page can reach the Companion-facing GETs too — an
 * `EventSource` on /api/feedback/stream, or the socket while the guard is switched off — and it
 * carries no key either. Counted, it would read as "a Companion machine is still connecting
 * without a key" forever. A page is not a Companion machine.
 */
describe("a web page is not counted as a keyless Companion", () => {
  beforeEach(async () => {
    h = await boot(ADMIN);
  });

  /** Opens a streaming GET, waits for the response head, and hangs up. */
  function openStream(headers: Record<string, string> = {}): Promise<number> {
    const { hostname, port } = new URL(h.url);
    return new Promise((resolve, reject) => {
      const req = http.get(
        { hostname, port, path: "/api/feedback/stream", headers, agent: false },
        (res) => {
          const status = res.statusCode ?? 0;
          res.destroy();
          resolve(status);
        },
      );
      req.on("error", reject);
    });
  }
  const counted = () => h.auth.grace.readout().tokenlessCount;

  it("does not count a cross-site EventSource, and still counts a real keyless caller", async () => {
    expect(await openStream({ origin: "https://evil.example" })).toBe(200);
    expect(await openStream({ "sec-fetch-site": "cross-site" })).toBe(200);
    expect(await openStream({ "sec-fetch-site": "same-site" })).toBe(200);
    expect(counted()).toBe(0);

    expect(await openStream()).toBe(200);
    expect(counted()).toBe(1);
  });

  it("does not count a cross-site socket admitted while the guard is off", async () => {
    await h.auth.crossSite.setEnforcing(false);
    expect(await upgrade(h, "/api/feedback/ws", undefined, { origin: "https://evil.example" })).toBe("open");
    expect(counted()).toBe(0);
    expect(await upgrade(h, "/api/feedback/ws")).toBe("open");
    expect(counted()).toBe(1);
  });
});
