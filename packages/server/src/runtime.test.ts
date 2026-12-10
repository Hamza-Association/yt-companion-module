import { afterEach, describe, expect, it } from "vitest";
import express from "express";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { youtube_v3 } from "googleapis";
import { JsonStore } from "./storage/jsonStore.js";
import { Auth } from "./auth/actor.js";
import { AuditLog } from "./audit/log.js";
import { fileURLToPath } from "node:url";
import { mountRequestGuards, startServices, type Services } from "./runtime.js";

/**
 * The wiring server.ts and the dev fake share (QA 2026-12-10). The fake had its own copy, which
 * left out the store-write announcements and the webhook dispatcher, so a store-only change reached
 * sockets only on the heartbeat and webhooks never fired; and both mounted the cross-site guard
 * twice, so one request counted twice.
 */
describe("shared runtime wiring", () => {
  const closers: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    while (closers.length) await closers.pop()!();
  });

  async function fixture(): Promise<{ store: JsonStore; auth: Auth; audit: AuditLog; dir: string }> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "runtime-"));
    const store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
    return { store, auth: new Auth(store), audit: new AuditLog(path.join(dir, "audit.log")), dir };
  }

  async function listen(app: express.Express): Promise<string> {
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  it("counts a cross-site request once: the guard is mounted once (QA SET-04)", async () => {
    const { auth, audit } = await fixture();
    await auth.crossSite.setEnforcing(false);
    const app = express();
    mountRequestGuards(app, { auth, audit });
    app.post("/api/thing", (_req, res) => res.json({ ok: true }));
    const url = await listen(app);

    const res = await fetch(`${url}/api/thing`, {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "cross-site" },
      body: "{}",
    });

    expect(res.status).toBe(200);
    expect(auth.crossSite.readout().letThroughCount).toBe(1);
  });

  const emptyYouTube = {
    liveBroadcasts: { list: async () => ({ data: { items: [] } }) },
    liveStreams: { list: async () => ({ data: { items: [] } }) },
    videoCategories: { list: async () => ({ data: { items: [] } }) },
  } as unknown as youtube_v3.Youtube;

  async function services(): Promise<{ s: Services; store: JsonStore }> {
    const { store, auth, audit } = await fixture();
    const s = startServices({
      store,
      auth,
      audit,
      quotaLimit: 10_000,
      refresh: { refreshIntervalMs: 60_000, healthFailureThreshold: 3 },
      regionCode: "US",
      youtube: () => emptyYouTube,
    });
    closers.push(() => s.stop());
    return { s, store };
  }

  it("announces a store-only write to the state push at once, not on the heartbeat", async () => {
    const { s, store } = await services();
    let changes = 0;
    s.events.onChange(() => changes++);

    await store.update((st) => {
      st.defaults = { ...st.defaults, defaultStreamBoundId: "stream-x" };
    });

    expect(changes).toBeGreaterThan(0);
  });

  it("fires the webhook on a change once started", async () => {
    const { s, store } = await services();
    const posts: string[] = [];
    const hook = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        posts.push(body);
        res.end("{}");
      });
    });
    hook.listen(0, "127.0.0.1");
    await new Promise((resolve) => hook.once("listening", resolve));
    closers.push(() => new Promise<void>((resolve) => hook.close(() => resolve())));
    await store.update((st) => {
      st.webhook = { ...st.webhook, url: `http://127.0.0.1:${(hook.address() as AddressInfo).port}/hook` };
    });
    s.start();

    await store.update((st) => {
      st.defaults = { ...st.defaults, defaultStreamBoundId: "stream-y" };
    });

    await expect.poll(() => posts.length, { timeout: 3000 }).toBeGreaterThan(0);
    expect(JSON.parse(posts[0]).event).toBe("state");
  });

  // Tester report 4, item 5: cross-site blocks never reached /activity or the audit log. They are
  // reported once a minute at most, with a count of the rest, so a hostile page cannot flood either.
  it("puts a refused cross-site request on the activity feed and in the audit log, rate-limited", async () => {
    const { s, store } = await services();
    void store;
    const app = express();
    mountRequestGuards(app, { auth: s.ctx.auth, audit: s.ctx.audit });
    app.post("/api/thing", (_req, res) => res.json({ ok: true }));
    const url = await listen(app);
    const hit = () =>
      fetch(`${url}/api/thing`, {
        method: "POST",
        headers: { "content-type": "application/json", "sec-fetch-site": "cross-site", origin: "https://evil.example" },
        body: "{}",
      });

    for (let i = 0; i < 5; i++) expect((await hit()).status).toBe(403);
    await s.ctx.audit.settled();

    const feed = s.logger.list().filter((e) => /another website/.test(e.message));
    expect(feed).toHaveLength(1);
    expect(feed[0]).toMatchObject({ level: "warn" });
    expect(feed[0].message).toContain("https://evil.example");
    const logged = (await s.ctx.audit.list()).filter((e) => e.action === "blocked a cross-site request");
    expect(logged).toHaveLength(1);
    // Review of #118: the entry carries a code, so it can be filtered on.
    expect(logged[0]).toMatchObject({ outcome: "refused", status: 403, notable: true, path: "/api/thing", code: "CROSS_SITE" });
  });

  it("is what server.ts and the dev fake both use, so neither wires its own copy", async () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    for (const file of ["server.ts", "../scripts/dev-fake-youtube.mjs"]) {
      const src = await fs.readFile(path.join(here, file), "utf8");
      expect(src, file).toMatch(/mountRequestGuards\(app/);
      expect(src, file).toMatch(/startServices\(\{/);
      // The pieces runtime.ts owns are not wired a second time beside it.
      expect(src, file).not.toMatch(/mountCrossSiteGuard\(|announceStoreWrites\(|new WebhookDispatcher\(/);
    }
  });
});
