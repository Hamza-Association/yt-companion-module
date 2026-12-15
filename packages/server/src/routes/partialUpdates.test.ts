import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import http from "node:http";
import type { AddressInfo } from "node:net";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AuditEntry } from "@app/shared";
import { JsonStore } from "../storage/jsonStore.js";
import { Auth } from "../auth/actor.js";
import { AuditLog } from "../audit/log.js";
import { mountAuditTrail, mountErrorHandler } from "../app.js";
import { settingsReadHandler, settingsRouter } from "./settings.js";
import { notifyReadHandler, notifyRouter } from "./fillRequest.js";
import type { AppContext } from "./context.js";

/**
 * PATCH on the two config records a dashboard card edits: the defaults and the phone push.
 *
 * The PUTs replace the whole record, and a card sends back the copy it read at load. Two tabs, or
 * two operators, and saving one field writes a stale value over everything else; a card whose
 * read failed writes blanks, which for the phone push means the topic and with it the push. The
 * PATCH changes only the fields sent, so that write has nothing stale to carry.
 *
 * Mounted behind the real audit trail, because "only the fields that changed are recorded" is
 * half of what is under test.
 */

let dir: string;
let store: JsonStore;
let audit: AuditLog;
let server: http.Server;
let base: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "partial-updates-"));
  store = new JsonStore(path.join(dir, "store.json"));
  await store.init();
  // No admin seeded: authentication is dormant, as on a desktop install. Who may reach these
  // routes is the guard audit's business; this file asks what a write does.
  const auth = new Auth(store);
  audit = new AuditLog(path.join(dir, "audit.log"));

  const app = express();
  app.use(express.json());
  mountAuditTrail(app, { audit, auth });
  const ctx = { store } as unknown as AppContext;
  app.get("/api/dashboard/settings", settingsReadHandler(ctx));
  app.use("/api/dashboard/settings", settingsRouter(ctx));
  app.get("/api/dashboard/notify", notifyReadHandler(ctx));
  app.use("/api/dashboard/notify", notifyRouter(ctx));
  // Last, as server.ts mounts it: a failure a route hands on is answered here.
  mountErrorHandler(app);
  server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await new Promise<void>((r) => server.close(() => r()));
  await audit.settled();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function send(
  method: "GET" | "PUT" | "PATCH",
  route: string,
  body?: unknown,
): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}${route}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/**
 * The newest audit entry, once `count` have landed. The trail records from a response that has
 * already been sent, so the request returning is not the entry existing.
 */
async function newestAuditEntry(count: number): Promise<AuditEntry> {
  return vi.waitFor(
    async () => {
      await audit.settled();
      const entries = await audit.list();
      expect(entries).toHaveLength(count);
      return entries[0];
    },
    { timeout: 5000, interval: 10 },
  );
}

const SETTINGS = "/api/dashboard/settings";
/** The two settings added after the first two, at their defaults: what every record carries. */
const NEW_FIELDS = { defaultPrivacy: "public", tieWindowMinutes: 30, sharedKeyPolicy: "soonest", latencyPreference: null, reuseWindowMinutes: 120 };
const NOTIFY = "/api/dashboard/notify";

describe("PATCH /api/dashboard/settings", () => {
  it("keeps both fields when two saves each change a different one", async () => {
    // Two tabs, each holding the record it read at load and each changing one field.
    const first = await send("PATCH", SETTINGS, { defaultCategory: "22" });
    expect(first.status).toBe(200);
    const second = await send("PATCH", SETTINGS, { defaultStreamBoundId: "s1" });
    expect(second.status).toBe(200);

    const both = { ...NEW_FIELDS, defaultCategory: "22", defaultStreamBoundId: "s1" };
    expect(store.get().defaults).toEqual(both);
    // The full record comes back, not just the field sent.
    expect(second.body).toEqual(both);
  });

  it("keeps both fields when two saves land at the same moment", async () => {
    // Both are in flight together, so each is checked against the record before the other's
    // write; only a merge made inside the write keeps the first one's field.
    const [a, b] = await Promise.all([
      send("PATCH", SETTINGS, { defaultCategory: "22" }),
      send("PATCH", SETTINGS, { defaultStreamBoundId: "s1" }),
    ]);

    expect([a.status, b.status]).toEqual([200, 200]);
    expect(store.get().defaults).toEqual({ ...NEW_FIELDS, defaultCategory: "22", defaultStreamBoundId: "s1" });
  });

  it("changes nothing on an empty PATCH", async () => {
    await send("PUT", SETTINGS, { defaultCategory: "22", defaultStreamBoundId: "s1" });

    const res = await send("PATCH", SETTINGS, {});

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ...NEW_FIELDS, defaultCategory: "22", defaultStreamBoundId: "s1" });
    expect(store.get().defaults).toEqual({ ...NEW_FIELDS, defaultCategory: "22", defaultStreamBoundId: "s1" });
  });

  it("clears a field sent as null, and only that field", async () => {
    await send("PUT", SETTINGS, { defaultCategory: "22", defaultStreamBoundId: "s1" });

    const res = await send("PATCH", SETTINGS, { defaultStreamBoundId: null });

    expect(res.status).toBe(200);
    expect(store.get().defaults).toEqual({ ...NEW_FIELDS, defaultCategory: "22", defaultStreamBoundId: null });
  });

  it("refuses an invalid field with a 400 and saves none of the request", async () => {
    await send("PUT", SETTINGS, { defaultCategory: "22", defaultStreamBoundId: "s1" });

    // The valid half must not land on its own: a save is all of it or none of it.
    const res = await send("PATCH", SETTINGS, { defaultCategory: "10", defaultStreamBoundId: "" });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_REQUEST");
    expect(store.get().defaults).toEqual({ ...NEW_FIELDS, defaultCategory: "22", defaultStreamBoundId: "s1" });
  });

  it("refuses a field it does not know, rather than answering 200 for a save that did nothing", async () => {
    const res = await send("PATCH", SETTINGS, { defaultCategry: "22" });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_REQUEST");
    expect(store.get().defaults).toEqual({ ...NEW_FIELDS, defaultCategory: null, defaultStreamBoundId: null });
  });

  it("records only the fields that changed", async () => {
    await send("PUT", SETTINGS, { defaultCategory: "22", defaultStreamBoundId: "s1" });

    // The card sends its whole copy; only the category actually moves.
    await send("PATCH", SETTINGS, { defaultCategory: "10", defaultStreamBoundId: "s1" });

    const entry = await newestAuditEntry(2);
    expect(entry.method).toBe("PATCH");
    expect(entry.action).toBe("changed the settings");
    expect(entry.detail).toEqual({ defaultCategory: "10" });
  });

  it("does not record a save that changed nothing as a change", async () => {
    await send("PUT", SETTINGS, { defaultCategory: "22", defaultStreamBoundId: null });

    await send("PATCH", SETTINGS, { defaultCategory: "22" });

    const entry = await newestAuditEntry(2);
    expect(entry.action).toBe("saved the settings with no changes");
    expect(entry.detail).toBeNull();
  });

  it("leaves the PUT replacing the whole record, as existing callers expect", async () => {
    await send("PUT", SETTINGS, { defaultCategory: "22", defaultStreamBoundId: "s1" });

    const res = await send("PUT", SETTINGS, { defaultCategory: "10" });

    expect(res.status).toBe(200);
    expect(store.get().defaults).toEqual({ ...NEW_FIELDS, defaultCategory: "10", defaultStreamBoundId: null });
  });

  it("saves the default privacy, the tie window and the shared-key policy, and only them", async () => {
    await send("PUT", SETTINGS, { defaultCategory: "22", defaultStreamBoundId: "s1" });

    const privacy = await send("PATCH", SETTINGS, { defaultPrivacy: "unlisted" });
    const window = await send("PATCH", SETTINGS, { tieWindowMinutes: 45 });
    const policy = await send("PATCH", SETTINGS, { sharedKeyPolicy: "refuse" });

    expect([privacy.status, window.status, policy.status]).toEqual([200, 200, 200]);
    const all = {
      defaultCategory: "22",
      defaultStreamBoundId: "s1",
      defaultPrivacy: "unlisted",
      tieWindowMinutes: 45,
      sharedKeyPolicy: "refuse",
      latencyPreference: null,
      reuseWindowMinutes: 120,
    };
    expect(policy.body).toEqual(all);
    expect(store.get().defaults).toEqual(all);
  });

  it.each([
    [{ defaultPrivacy: "secret" }, "defaultPrivacy must be public, unlisted or private."],
    [{ defaultPrivacy: null }, "defaultPrivacy must be public, unlisted or private."],
    [{ tieWindowMinutes: 20 }, "tieWindowMinutes must be one of 15, 30, 45, 60."],
    [{ tieWindowMinutes: "30" }, "tieWindowMinutes must be one of 15, 30, 45, 60."],
    [{ sharedKeyPolicy: "guess" }, "sharedKeyPolicy must be soonest or refuse."],
    [{ latencyPreference: "fastest" }, "latencyPreference must be one of normal, low, ultraLow, or null."],
    [{ reuseWindowMinutes: 1441 }, "reuseWindowMinutes must be a whole number of minutes from 0 to 1440."],
    [{ reuseWindowMinutes: -1 }, "reuseWindowMinutes must be a whole number of minutes from 0 to 1440."],
    [{ reuseWindowMinutes: 30.5 }, "reuseWindowMinutes must be a whole number of minutes from 0 to 1440."],
    [{ reuseWindowMinutes: "120" }, "reuseWindowMinutes must be a whole number of minutes from 0 to 1440."],
    [{ reuseWindowMinutes: null }, "reuseWindowMinutes must be a whole number of minutes from 0 to 1440."],
  ])("refuses %j with a 400 and keeps what was saved", async (field, message) => {
    await send("PATCH", SETTINGS, { defaultPrivacy: "private", tieWindowMinutes: 60 });

    const res = await send("PATCH", SETTINGS, field);

    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe(message);
    expect(store.get().defaults).toMatchObject({ defaultPrivacy: "private", tieWindowMinutes: 60 });
  });

  // A caller written before these settings PUTs only the first two. Before the #110 review it put
  // a saved policy, window and privacy back to their defaults without a word.
  it("keeps the newer settings on a PUT that leaves them out, and sets them on one that sends them", async () => {
    const saved = { defaultPrivacy: "private", tieWindowMinutes: 60, sharedKeyPolicy: "refuse" };
    await send("PATCH", SETTINGS, saved);

    const res = await send("PUT", SETTINGS, { defaultCategory: "10" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ...saved, defaultCategory: "10", defaultStreamBoundId: null, latencyPreference: null, reuseWindowMinutes: 120 });
    expect(store.get().defaults).toEqual({ ...saved, defaultCategory: "10", defaultStreamBoundId: null, latencyPreference: null, reuseWindowMinutes: 120 });

    await send("PUT", SETTINGS, { defaultCategory: "10", defaultPrivacy: "unlisted", tieWindowMinutes: 15, sharedKeyPolicy: "soonest" });
    expect(store.get().defaults).toEqual({
      defaultCategory: "10",
      defaultStreamBoundId: null,
      defaultPrivacy: "unlisted",
      tieWindowMinutes: 15,
      sharedKeyPolicy: "soonest",
      latencyPreference: null,
      reuseWindowMinutes: 120,
    });
  });

  it("saves the reuse window by itself, keeps it on a PUT that leaves it out, and sets it on one that sends it", async () => {
    const res = await send("PATCH", SETTINGS, { reuseWindowMinutes: 45 });
    expect(res.status).toBe(200);
    expect(store.get().defaults.reuseWindowMinutes).toBe(45);
    await send("PUT", SETTINGS, { defaultCategory: "10" });
    expect(store.get().defaults.reuseWindowMinutes).toBe(45);
    await send("PUT", SETTINGS, { defaultCategory: "10", reuseWindowMinutes: 0 });
    expect(store.get().defaults.reuseWindowMinutes).toBe(0);
  });

  it.each([
    [{ defaultPrivacy: null }, "defaultPrivacy must be public, unlisted or private."],
    [{ tieWindowMinutes: 20 }, "tieWindowMinutes must be one of 15, 30, 45, 60."],
    [{ sharedKeyPolicy: "guess" }, "sharedKeyPolicy must be soonest or refuse."],
  ])("refuses a PUT with %j and keeps what was saved", async (field, message) => {
    await send("PATCH", SETTINGS, { defaultCategory: "22", defaultPrivacy: "private" });

    const res = await send("PUT", SETTINGS, { defaultCategory: "10", ...field });

    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe(message);
    expect(store.get().defaults).toMatchObject({ defaultCategory: "22", defaultPrivacy: "private" });
  });
});

describe("the latency for new broadcasts", () => {
  it("saves a latency by itself, and null puts YouTube's own back", async () => {
    const low = await send("PATCH", SETTINGS, { latencyPreference: "ultraLow" });
    expect(low.status).toBe(200);
    expect(store.get().defaults.latencyPreference).toBe("ultraLow");
    expect(store.get().defaults.defaultPrivacy).toBe("public");

    const none = await send("PATCH", SETTINGS, { latencyPreference: null });
    expect(none.status).toBe(200);
    expect(none.body.latencyPreference).toBeNull();
  });

  it("keeps it on a PUT that leaves it out, and clears it on one that sends null", async () => {
    await send("PATCH", SETTINGS, { latencyPreference: "low" });
    await send("PUT", SETTINGS, { defaultCategory: "10" });
    expect(store.get().defaults.latencyPreference).toBe("low");
    await send("PUT", SETTINGS, { defaultCategory: "10", latencyPreference: null });
    expect(store.get().defaults.latencyPreference).toBeNull();
  });
});

describe("PATCH /api/dashboard/notify", () => {
  const configured = {
    ntfyServer: "https://ntfy.example.org",
    ntfyTopic: "masjid-fill",
    publicBaseUrl: "http://studio.tail1234.ts.net:8080",
  };

  it("keeps both fields when two saves each change a different one", async () => {
    await send("PATCH", NOTIFY, { ntfyTopic: "masjid-fill" });
    const second = await send("PATCH", NOTIFY, { publicBaseUrl: "http://studio.tail1234.ts.net:8080" });

    expect(second.status).toBe(200);
    expect(second.body).toEqual({
      ntfyServer: "https://ntfy.sh",
      ntfyTopic: "masjid-fill",
      publicBaseUrl: "http://studio.tail1234.ts.net:8080",
    });
    expect(store.get().notify).toEqual(second.body);
  });

  it("cannot turn the phone push off by saving another field", async () => {
    await send("PUT", NOTIFY, configured);

    // What a card whose read failed still sends: the one field the operator typed into. Through
    // the PUT this was a full record with the topic blank, and the push went quiet.
    const res = await send("PATCH", NOTIFY, { publicBaseUrl: "http://192.168.1.20:8080" });

    expect(res.status).toBe(200);
    expect(store.get().notify).toEqual({ ...configured, publicBaseUrl: "http://192.168.1.20:8080" });
    expect(store.get().notify.ntfyTopic).toBe("masjid-fill");
  });

  it("changes nothing on an empty PATCH", async () => {
    await send("PUT", NOTIFY, configured);

    const res = await send("PATCH", NOTIFY, {});

    expect(res.status).toBe(200);
    expect(res.body).toEqual(configured);
    expect(store.get().notify).toEqual(configured);
  });

  it("validates each field by the PUT's rules", async () => {
    await send("PUT", NOTIFY, configured);

    // An empty server still means the public default, and a topic is still trimmed.
    const res = await send("PATCH", NOTIFY, { ntfyServer: "", ntfyTopic: "  new-topic  " });

    expect(res.status).toBe(200);
    expect(store.get().notify).toEqual({ ...configured, ntfyServer: "https://ntfy.sh", ntfyTopic: "new-topic" });
  });

  it("still lets an operator turn the push off on purpose", async () => {
    await send("PUT", NOTIFY, configured);

    const res = await send("PATCH", NOTIFY, { ntfyTopic: "" });

    expect(res.status).toBe(200);
    expect(store.get().notify).toEqual({ ...configured, ntfyTopic: "" });
  });

  it("refuses an invalid field with a 400 and saves none of the request", async () => {
    await send("PUT", NOTIFY, configured);

    const res = await send("PATCH", NOTIFY, { ntfyTopic: "other", ntfyServer: "not a url" });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_REQUEST");
    expect(store.get().notify).toEqual(configured);
  });

  it("refuses a field it does not know", async () => {
    const res = await send("PATCH", NOTIFY, { topic: "masjid-fill" });

    expect(res.status).toBe(400);
    expect(store.get().notify.ntfyTopic).toBe("");
  });

  it("records only the fields that changed, under its own name", async () => {
    await send("PUT", NOTIFY, configured);

    await send("PATCH", NOTIFY, { ...configured, publicBaseUrl: "http://192.168.1.20:8080" });

    const entry = await newestAuditEntry(2);
    expect(entry.action).toBe("changed the phone push settings");
    // Masked to scheme and host by the trail's redaction, as every URL-shaped value is.
    expect(entry.detail).toEqual({ publicBaseUrl: "http://192.168.1.20:8080" });
  });

  it("records that the topic changed, never the topic itself", async () => {
    // The topic is the password to the phone push. Set through the PUT, changed through the
    // PATCH, and sent in a PATCH that is refused — none of them may leave it in the log.
    const secret = "masjid-fill-x7k2";
    await send("PUT", NOTIFY, { ...configured, ntfyTopic: `${secret}-old` });
    await send("PATCH", NOTIFY, { ntfyTopic: secret });
    await send("PATCH", NOTIFY, { ntfyTopic: `${secret}-refused`, ntfyServer: "not a url" });

    const changed = await newestAuditEntry(3).then(async () => (await audit.list())[1]);
    expect(changed.method).toBe("PATCH");
    expect(changed.status).toBe(200);
    expect(changed.detail).toEqual({ ntfyTopic: "[redacted]" });
    expect(await fs.readFile(audit.path, "utf8")).not.toContain(secret);
  });

  it("does not record a save that changed nothing as a change", async () => {
    await send("PUT", NOTIFY, configured);

    await send("PATCH", NOTIFY, configured);

    const entry = await newestAuditEntry(2);
    expect(entry.action).toBe("saved the phone push settings with no changes");
    expect(entry.detail).toBeNull();
  });
});

/** Both PATCHes, for what they share: when they write, and whose fault a failed write is. */
describe.each([
  {
    route: SETTINGS,
    change: { defaultCategory: "22" },
    record: () => store.get().defaults,
  },
  {
    route: NOTIFY,
    change: { ntfyTopic: "masjid-fill" },
    record: () => store.get().notify,
  },
])("PATCH $route writes", ({ route, change, record }) => {
  it("leaves the store file alone when nothing would move", async () => {
    await send("PATCH", route, change);
    const update = vi.spyOn(store, "update");

    const empty = await send("PATCH", route, {});
    const same = await send("PATCH", route, change);

    expect(empty.status).toBe(200);
    expect(same.status).toBe(200);
    // Still the full record, read from what the store holds.
    expect(same.body).toEqual(record());
    expect(update).not.toHaveBeenCalled();
  });

  it("answers a store that cannot write with a 500, not a 400 blaming the request", async () => {
    const before = structuredClone(record());
    const disk = Object.assign(
      new Error("ENOSPC: no space left on device, open '/srv/yt/data/store.json.tmp'"),
      { code: "ENOSPC" },
    );
    vi.spyOn(store, "update").mockRejectedValue(disk);
    // The error handler logs the real cause for whoever runs the box; kept out of the test output.
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await send("PATCH", route, change);

    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe("SERVER_ERROR");
    // The standard body: nothing of the server's own paths goes back over the wire.
    expect(JSON.stringify(res.body)).not.toContain("/srv/yt");
    expect(logged).toHaveBeenCalled();
    expect(record()).toEqual(before);
  });
});
