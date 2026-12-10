import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express, { type Express } from "express";
import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import type { youtube_v3 } from "googleapis";
import { JsonStore } from "../storage/jsonStore.js";
import { StateCache } from "../core/stateCache.js";
import { ActionRunner } from "../core/actionRunner.js";
import { QuotaTracker } from "../core/quota.js";
import { StateEvents } from "../core/events.js";
import { Logger } from "../core/logger.js";
import { FillRequests } from "../core/fillRequests.js";
import { AuditLog, describeAction } from "../audit/log.js";
import { Auth } from "../auth/actor.js";
import { mountApiRoutes, mountBootRoutes } from "../app.js";
import { WS_ROUTES } from "./socket.js";
import type { AppContext } from "./context.js";

/**
 * The API console (public/docs/assets/buses.js) against the real route table. A tester found the
 * console missing every Broadcasts route, the target pin, the ingestion and activity reads and the
 * dashboard's action base: they had been added to the server and never to the console. This walks
 * what express actually mounts and fails on a route the console does not list, and on a console
 * entry no route answers, so the two cannot drift apart again.
 */

/** Routes left out of the console on purpose, each with the reason. A mount and everything under it. */
const UNDOCUMENTED: ReadonlyArray<{ prefix: string; why: string }> = [
  { prefix: "/api/auth", why: "sign-in, sign-out and the session: the dashboard's login form, not an integration surface" },
  { prefix: "/api/setup", why: "first-run setup (credentials and the admin account), answered before anything else exists" },
  { prefix: "/api/dashboard/app", why: "the version and changelog the dashboard shows; nothing to integrate with" },
  { prefix: "/api/dashboard/people", why: "accounts and roles, admin only; managed on the dashboard's Settings page" },
  { prefix: "/api/dashboard/devices", why: "device keys, admin only; a credential is issued on the dashboard, never from a console" },
  { prefix: "/api/dashboard/audit", why: "the audit trail, admin only; read on the dashboard" },
  { prefix: "/api/dashboard/cross-site", why: "the cross-site protection switch, admin only; turning it off from a console is the attack it guards against" },
];

const here = path.dirname(fileURLToPath(import.meta.url));
const busesFile = path.resolve(here, "../../public/docs/assets/buses.js");

interface Endpoint {
  m: string;
  path: string;
}

/** The console's endpoint list, loaded the way the page loads it: a script that sets window.BUSES. */
function documented(): Endpoint[] {
  const sandbox = { window: {} as { BUSES?: Array<{ endpoints: Endpoint[] }> } };
  vm.runInNewContext(readFileSync(busesFile, "utf8"), sandbox);
  return (sandbox.window.BUSES ?? []).flatMap((b) => b.endpoints.map((e) => ({ m: e.m, path: e.path })));
}

/** `/^\/api\/dashboard\/logs\/?(?=\/|$)/i` → `/api/dashboard/logs`, as the guard audit reads it. */
function pathOfMount(regexp: RegExp): string | null {
  const m = /^\/\^(.*?)\\\/\?\(\?=\\\/\|\$\)\$?\/i?$/.exec(String(regexp));
  if (!m) return null;
  return m[1].replace(/\\(.)/g, "$1");
}

/** Every "METHOD /path" express would answer, routers walked into. */
function routesOf(app: Express): Set<string> {
  const found = new Set<string>();
  const walk = (stack: any[], prefix: string): void => {
    for (const layer of stack) {
      if (layer.route) {
        const paths: unknown[] = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
        for (const p of paths) {
          if (typeof p !== "string") continue; // the SPA catch-all, not an API route
          const full = (prefix + (p === "/" ? "" : p)) || "/";
          for (const method of Object.keys(layer.route.methods)) {
            if (method !== "_all") found.add(`${method.toUpperCase()} ${full}`);
          }
        }
        continue;
      }
      if (!Array.isArray(layer.handle?.stack)) continue; // middleware, not a router
      const mount = pathOfMount(layer.regexp);
      if (mount === null) throw new Error(`cannot read the mount ${String(layer.regexp)}`);
      walk(layer.handle.stack, prefix + (mount === "/" ? "" : mount));
    }
  };
  walk((app as any)._router.stack, "");
  return new Set([...found].filter((r) => r.split(" ")[1].startsWith("/api/")));
}

let dir: string;
let routes: Set<string>;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "console-routes-"));
  const store = new JsonStore(path.join(dir, "store.json"));
  await store.init();
  const events = new StateEvents();
  const logger = new Logger();
  const quota = new QuotaTracker(store, 10_000, events, logger);
  const yt = {} as youtube_v3.Youtube; // never called: the table is read, not requested
  const cache = new StateCache(yt, store, { refreshIntervalMs: 60_000, healthFailureThreshold: 3 }, events, logger);
  const auth = new Auth(store);
  const ctx: AppContext = {
    store,
    runner: new ActionRunner(yt, store, cache, events, logger),
    cache,
    yt,
    quota,
    events,
    logger,
    fills: new FillRequests(events),
    auth,
    audit: new AuditLog(path.join(dir, "audit.log")),
    regionCode: "US",
  };
  const app = express();
  mountBootRoutes(app, {
    auth,
    setup: { store, configured: true, requestRestart: () => {} },
    appInfo: { version: "0.0.0-test", changelog: [] },
  });
  mountApiRoutes(app, ctx);
  routes = routesOf(app);
});

afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

const under = (route: string, prefix: string) => {
  const p = route.split(" ")[1];
  return p === prefix || p.startsWith(`${prefix}/`);
};
const left = (route: string) => UNDOCUMENTED.some((u) => under(route, u.prefix));

/** SSE is a GET on the wire; a WebSocket is answered off the HTTP server, not the route table. */
function asRoute(e: Endpoint): string | null {
  if (e.m === "WS") return null;
  return `${e.m === "SSE" ? "GET" : e.m} ${e.path}`;
}

describe("the API console lists the route table", () => {
  it("reads a route table that has the routes it is known to have", () => {
    expect(routes.has("POST /api/action/preset")).toBe(true);
    expect(routes.has("PATCH /api/dashboard/broadcasts/:id")).toBe(true);
    expect(routes.has("POST /api/auth/login")).toBe(true);
  });

  it("documents every route, except the ones left out on purpose", () => {
    const listed = new Set(documented().map(asRoute));
    const missing = [...routes].filter((r) => !left(r) && !listed.has(r)).sort();
    expect(missing).toEqual([]);
  });

  it("documents no route the server does not have", () => {
    const stale = documented()
      .map(asRoute)
      .filter((r): r is string => r !== null && !routes.has(r));
    expect(stale).toEqual([]);
  });

  it("documents only WebSocket routes the server upgrades", () => {
    const ws = documented().filter((e) => e.m === "WS").map((e) => e.path);
    for (const p of ws) expect(WS_ROUTES.map((r) => r.path)).toContain(p);
  });

  it("leaves out only routes that exist", () => {
    for (const u of UNDOCUMENTED) {
      expect([u.prefix, [...routes].some((r) => under(r, u.prefix))]).toEqual([u.prefix, true]);
    }
  });
});

/**
 * The console's confirm question before a live write. The dashboard's Ad-hoc entry asked "…and
 * binds it to the default key from Settings" when no key was named, but the Action-bus entry for
 * the same handler asked a fixed sentence that never mentioned a key — so pressing Send on a
 * title-only body moved the broadcast to the default key without the question saying so.
 */
describe("the console's confirm question for an update names the key it binds", () => {
  type Change = string | ((body: Record<string, unknown>) => string);
  const changesOf = (m: string, p: string): Change | undefined => {
    const sandbox = { window: {} as { BUSES?: Array<{ endpoints: Array<{ m: string; path: string; changes?: Change }> }> } };
    vm.runInNewContext(readFileSync(busesFile, "utf8"), sandbox);
    return (sandbox.window.BUSES ?? []).flatMap((b) => b.endpoints).find((e) => e.m === m && e.path === p)?.changes;
  };
  const ask = (change: Change | undefined, body: Record<string, unknown>) =>
    typeof change === "function" ? change(body) : change;

  for (const p of ["/api/action/update", "/api/dashboard/action/update"]) {
    it(`${p}: says it binds the default key when no key is named`, () => {
      expect(ask(changesOf("POST", p), { title: "T" })).toMatch(/default key/);
    });
    it(`${p}: names the key it binds when one is named`, () => {
      expect(ask(changesOf("POST", p), { title: "T", streamBoundId: "stream-9" })).toMatch(/stream-9/);
    });
    it(`${p}: says nothing about a key when keepStream is sent`, () => {
      expect(ask(changesOf("POST", p), { title: "T", keepStream: true })).not.toMatch(/key/);
    });
  }
});

/**
 * The audit log names each action in words (QA 2026-12-10, ACT-02): a route missing from the naming
 * table in audit/log.ts was recorded as its raw "METHOD /path". Walked from the same route table, so
 * a route added later without a label fails here rather than in an admin's audit view.
 */
describe("the audit log labels every route that changes something", () => {
  it("has a plain label for each, never the raw method and path", () => {
    const unlabelled = [...routes]
      .filter((r) => ["POST", "PUT", "PATCH", "DELETE"].includes(r.split(" ")[0]))
      .map((r) => {
        const [method, p] = r.split(" ");
        return { r, action: describeAction(method, p.replace(/:[^/]+/g, "x1")).action };
      })
      .filter(({ action }) => /^(POST|PUT|PATCH|DELETE) \//.test(action))
      .map(({ r }) => r);
    expect(unlabelled).toEqual([]);
  });
});
