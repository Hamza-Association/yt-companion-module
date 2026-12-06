import { describe, it, expect, vi, afterEach } from "vitest";
import express from "express";
import http from "node:http";
import { appInfoRouter, type AppInfoDeps, type UpdateHost } from "./appInfo.js";
import { parseChangelog } from "../core/changelog.js";

const changelog = parseChangelog(`## [2.2.0] - 2026-08-01

### Added

- **desktop:** auto-update

## [2.1.0] - 2026-07-10

### Fixed

- health probe 500
`);

/** Boots the router on an ephemeral port — same shape as the route integration tests. */
async function boot(deps: Partial<AppInfoDeps> = {}) {
  const app = express();
  app.use(express.json());
  app.use("/api/dashboard/app", appInfoRouter({ version: "2.1.0", changelog, ...deps }));
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, r));
  const { port } = server.address() as { port: number };
  servers.push(server);
  return `http://127.0.0.1:${port}`;
}

const servers: http.Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
});

async function call(url: string, method: "GET" | "POST" = "GET", body?: unknown) {
  const res = await fetch(url, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

describe("GET /api/dashboard/app", () => {
  it("reports the running version with its own notes", async () => {
    const url = await boot();
    const { status, body } = await call(`${url}/api/dashboard/app`);
    expect(status).toBe(200);
    expect(body.version).toBe("2.1.0");
    expect(body.notes).toEqual({
      version: "2.1.0",
      date: "2026-07-10",
      sections: [{ title: "Fixed", items: ["health probe 500"] }],
    });
  });

  it("says updates are unsupported when the host has no updater (Docker, portable, dev)", async () => {
    const url = await boot();
    const { body } = await call(`${url}/api/dashboard/app`);
    expect(body.update).toEqual({ status: "unsupported" });
    expect(body.updateNotes).toBeNull();
  });

  it("surfaces the OFFERED version's notes from the update feed, not the bundled changelog (PRD-10 §3)", async () => {
    // The feed threads the offered version's notes onto the updater state; the app-info route
    // must prefer those — the bundled changelog cannot describe a version this build predates.
    const updates: UpdateHost = {
      getState: () => ({ status: "downloaded", version: "2.2.0", notes: "Streaming-safe auto-update." }),
      installAndRestart: () => true,
      check: async () => ({ state: { status: "downloaded", version: "2.2.0" }, checked: true }),
    };
    const url = await boot({ updates });
    const { body } = await call(`${url}/api/dashboard/app`);
    expect(body.update).toMatchObject({ status: "downloaded", version: "2.2.0" });
    expect(body.updateNotes).toBe("Streaming-safe auto-update.");
    expect(body.notes.version).toBe("2.1.0"); // still the running version's own notes
  });

  it("has no update notes when the feed carried none, even for a known changelog version", async () => {
    const updates: UpdateHost = {
      getState: () => ({ status: "downloaded", version: "2.2.0" }),
      installAndRestart: () => true,
      check: async () => ({ state: { status: "downloaded", version: "2.2.0" }, checked: true }),
    };
    const url = await boot({ updates });
    const { body } = await call(`${url}/api/dashboard/app`);
    expect(body.updateNotes).toBeNull();
  });

  it("returns null notes rather than the wrong ones when the changelog has no such version", async () => {
    const url = await boot({ version: "9.9.9" });
    const { body } = await call(`${url}/api/dashboard/app`);
    expect(body.notes).toBeNull();
  });
});

describe("POST /api/dashboard/app/update/check", () => {
  it("triggers a re-check and answers with the settled state", async () => {
    const check = vi.fn(
      async () => ({ state: { status: "downloading", version: "2.3.0" }, checked: true }) as const,
    );
    const updates: UpdateHost = {
      getState: () => ({ status: "idle" }),
      installAndRestart: () => false,
      check,
    };
    const url = await boot({ updates });
    const { status, body } = await call(`${url}/api/dashboard/app/update/check`, "POST");
    expect(status).toBe(200);
    expect(body.update).toEqual({ status: "downloading", version: "2.3.0" });
    expect(body.checked).toBe(true);
    expect(check).toHaveBeenCalledTimes(1);
  });

  // A check already in flight makes the request a no-op. The dashboard needs to know, or it
  // reports "you're up to date" off a check that never ran.
  it("reports checked:false when the updater no-opped the request", async () => {
    const updates: UpdateHost = {
      getState: () => ({ status: "checking" }),
      installAndRestart: () => false,
      check: async () => ({ state: { status: "checking" }, checked: false }),
    };
    const url = await boot({ updates });
    const { status, body } = await call(`${url}/api/dashboard/app/update/check`, "POST");
    expect(status).toBe(200);
    expect(body.checked).toBe(false);
  });

  it("refuses on a host with no updater at all", async () => {
    const url = await boot();
    const { status, body } = await call(`${url}/api/dashboard/app/update/check`, "POST");
    expect(status).toBe(409);
    expect(body.error).toEqual({ code: "UPDATE_UNSUPPORTED", message: expect.stringMatching(/does not update itself/i) });
  });
});

describe("POST /api/dashboard/app/update/install", () => {
  it("installs when an update is staged", async () => {
    const installAndRestart = vi.fn(() => true);
    const updates: UpdateHost = {
      getState: () => ({ status: "downloaded", version: "2.2.0" }),
      installAndRestart,
      check: async () => ({ state: { status: "downloaded", version: "2.2.0" }, checked: true }),
    };
    const url = await boot({ updates });
    const { status } = await call(`${url}/api/dashboard/app/update/install`, "POST", {
      confirm: true,
    });
    expect(status).toBe(202);
    expect(installAndRestart).toHaveBeenCalledTimes(1);
  });

  // A restart mid-show is the one thing the updater must never cause, and a bare POST used to be
  // enough to cause it. The tray asks first; so does this.
  it.each([undefined, {}, { confirm: false }, { confirm: "true" }])(
    "does not restart without an explicit confirm: true (body %j)",
    async (body) => {
      const installAndRestart = vi.fn(() => true);
      const updates: UpdateHost = {
        getState: () => ({ status: "downloaded", version: "2.2.0" }),
        installAndRestart,
        check: async () => ({ state: { status: "downloaded", version: "2.2.0" }, checked: true }),
      };
      const url = await boot({ updates });
      const res = await call(`${url}/api/dashboard/app/update/install`, "POST", body);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("CONFIRMATION_REQUIRED");
      // The refusal carries the question, so a caller that is not the dashboard can still ask it.
      expect(res.body.confirmation.warning).toMatch(/mid-stream/);
      expect(res.body.confirmation.field).toBe("confirm");
      expect(installAndRestart).not.toHaveBeenCalled();
    },
  );

  it("refuses when nothing is staged — never a no-op restart", async () => {
    const updates: UpdateHost = {
      getState: () => ({ status: "checking" }),
      installAndRestart: () => false,
      check: async () => ({ state: { status: "checking" }, checked: false }),
    };
    const url = await boot({ updates });
    const { status, body } = await call(`${url}/api/dashboard/app/update/install`, "POST");
    expect(status).toBe(409);
    expect(body.error).toEqual({ code: "NO_UPDATE_STAGED", message: expect.stringMatching(/no downloaded update/i) });
  });

  it("refuses on a host with no updater at all", async () => {
    const url = await boot();
    const { status, body } = await call(`${url}/api/dashboard/app/update/install`, "POST");
    expect(status).toBe(409);
    expect(body.error).toEqual({ code: "UPDATE_UNSUPPORTED", message: expect.stringMatching(/does not update itself/i) });
  });
});

// Spec 5.9: every update refusal reaches the operator as a sentence, so every one answers in the
// standard error body the dashboard reads — never a bare string it cannot.
describe("update route refusals use the standard error body", () => {
  it("answers a failed check with a code and a sentence", async () => {
    const updates: UpdateHost = {
      getState: () => ({ status: "idle" }),
      installAndRestart: () => false,
      check: async () => {
        throw new Error("feed unreachable");
      },
    };
    const url = await boot({ updates });
    const { status, body } = await call(`${url}/api/dashboard/app/update/check`, "POST");
    expect(status).toBe(500);
    expect(body.error.code).toBe("UPDATE_CHECK_FAILED");
    expect(body.error.message).toMatch(/could not check for updates/i);
  });
});
