import { afterEach, describe, expect, it, vi } from "vitest";
import express, { type Express } from "express";
import http from "node:http";
import { mountErrorHandler } from "./app.js";

/**
 * What a request gets back when it fails outside a route's own try/catch. Every caller of this
 * API parses JSON, and express's default page is HTML carrying a stack trace with the install
 * path in it — so the two things worth pinning are the currency and what it does not contain.
 */

let close: (() => Promise<void>) | null = null;

async function serve(build: (app: Express) => void): Promise<string> {
  const app = express();
  app.use(express.json());
  build(app);
  mountErrorHandler(app);
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, r));
  close = () => new Promise<void>((r) => server.close(() => r()));
  const { port } = server.address() as { port: number };
  return `http://127.0.0.1:${port}`;
}

afterEach(async () => {
  await close?.();
  close = null;
  vi.restoreAllMocks();
});

describe("the last-resort error handler", () => {
  it("answers a body that is not JSON with a JSON 400, not a stack trace", async () => {
    const url = await serve((app) => app.post("/api/thing", (_req, res) => res.json({ ok: true })));
    const res = await fetch(`${url}/api/thing`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad",
    });
    expect(res.status).toBe(400);
    expect(res.headers.get("content-type")).toMatch(/application\/json/);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      success: false,
      error: { code: "INVALID_REQUEST", message: "The request body is not valid JSON." },
    });
    // The point of the handler: no stack frames, no filesystem paths.
    expect(text).not.toMatch(/node_modules|SyntaxError|\bat /);
  });

  it("keeps 413 for a body over the limit and says so", async () => {
    const url = await serve((app) => app.post("/api/thing", (_req, res) => res.json({ ok: true })));
    const res = await fetch(`${url}/api/thing`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ blob: "a".repeat(200_000) }),
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({
      success: false,
      error: { code: "INVALID_REQUEST", message: "The request body is too large." },
    });
  });

  it("turns an error a route passed on into a JSON 500 that does not quote it", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const url = await serve((app) =>
      app.get("/api/boom", (_req, _res, next) => next(new Error("ENOSPC: /srv/data/store.json"))),
    );
    const res = await fetch(`${url}/api/boom`);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ success: false, error: { code: "SERVER_ERROR" } });
    expect(text).not.toContain("/srv/data");
    // Not swallowed either — the detail goes to the server's own log.
    expect(logged).toHaveBeenCalled();
  });

  it("leaves a response alone once a route has started it, handing the error to express", async () => {
    // Nothing can be rewritten once the headers are out; express's own handler cuts the
    // connection. This handler must not try — or log the error as if it had answered it.
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const url = await serve((app) =>
      app.get("/api/half", (_req, res, next) => {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.write("partial");
        next(new Error("failed halfway"));
      }),
    );
    const res = await fetch(`${url}/api/half`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/plain/);
    const body = await res.text().catch(() => "partial");
    expect(body).toBe("partial");
    expect(logged).not.toHaveBeenCalled();
  });

  it("keeps the code INVALID_REQUEST for the body parser's own refusals", async () => {
    const url = await serve((app) => app.post("/api/thing", (_req, res) => res.json({ ok: true })));
    const res = await fetch(`${url}/api/thing`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Encoding": "bogus" },
      body: "{}",
    });
    expect(res.status).toBe(415);
    expect(await res.json()).toMatchObject({ success: false, error: { code: "INVALID_REQUEST" } });
  });

  it("answers another client error under its own status, as the client's fault, without logging it", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const url = await serve((app) => {
      // http-errors marks 4xx messages safe to show (`expose`); those are kept.
      app.get("/api/decode", (_req, _res, next) =>
        next(Object.assign(new Error("Failed to decode param '%E0%A4%A'"), { status: 400, expose: true })),
      );
      // One without `expose` gets the status line instead of its own text.
      app.get("/api/gone", (_req, _res, next) =>
        next(Object.assign(new Error("ENOENT /srv/data/thing"), { status: 404 })),
      );
      app.get("/api/locked", (_req, _res, next) => next(Object.assign(new Error("Forbidden"), { status: 403, expose: true })));
    });

    const decode = await fetch(`${url}/api/decode`);
    expect(decode.status).toBe(400);
    expect(await decode.json()).toEqual({
      success: false,
      error: { code: "INVALID_REQUEST", message: "Failed to decode param '%E0%A4%A'" },
    });

    const gone = await fetch(`${url}/api/gone`);
    expect(gone.status).toBe(404);
    const goneText = await gone.text();
    expect(JSON.parse(goneText)).toEqual({ success: false, error: { code: "INVALID_REQUEST", message: "Not Found" } });
    expect(goneText).not.toContain("/srv/data");

    const locked = await fetch(`${url}/api/locked`);
    expect(locked.status).toBe(403);
    expect(await locked.json()).toMatchObject({ error: { code: "FORBIDDEN" } });

    // A client's mistake is not a server failure.
    expect(logged).not.toHaveBeenCalled();
  });

  it("answers a 5xx under its own status as a server failure, and logs it", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const url = await serve((app) =>
      app.get("/api/busy", (_req, _res, next) =>
        next(Object.assign(new Error("upstream down at /srv/data"), { statusCode: 503 })),
      ),
    );
    const busy = await fetch(`${url}/api/busy`);
    expect(busy.status).toBe(503);
    const text = await busy.text();
    expect(JSON.parse(text)).toMatchObject({ success: false, error: { code: "SERVER_ERROR" } });
    expect(text).not.toContain("/srv/data");
    expect(logged).toHaveBeenCalled();
  });

  it("answers in JSON on /api itself and /api?query, and in plain text on a path that only starts the same", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const boom = (_req: unknown, _res: unknown, next: (err: unknown) => void) => next(new Error("boom"));
    const url = await serve((app) => {
      app.get("/api", boom);
      app.get("/apiary", boom);
    });
    for (const path of ["/api", "/api?x=1"]) {
      const res = await fetch(`${url}${path}`);
      expect(res.headers.get("content-type"), path).toMatch(/application\/json/);
    }
    const page = await fetch(`${url}/apiary`);
    expect(page.headers.get("content-type")).toMatch(/text\/plain/);
  });

  it("treats /API as /api, the way express routes it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const boom = (_req: unknown, _res: unknown, next: (err: unknown) => void) => next(new Error("boom"));
    // Express matches routes case-insensitively, so `/API/x` reaches the `/api/x` handler.
    const url = await serve((app) => app.get("/api/x", boom));
    for (const path of ["/API/x", "/Api/x?y=1"]) {
      const res = await fetch(`${url}${path}`);
      expect(res.status, path).toBe(500);
      expect(res.headers.get("content-type"), path).toMatch(/application\/json/);
    }
  });

  it.each([
    ["a status that is not an error, with a valid statusCode", { status: 200, statusCode: 404 }, 404],
    ["a fractional status, with a valid statusCode", { status: 404.5, statusCode: 409 }, 409],
    ["a status out of range, with a valid statusCode", { status: 600, statusCode: 418 }, 418],
    ["a valid status, with a statusCode that is not", { status: 404, statusCode: 99 }, 404],
    ["neither valid", { status: 302, statusCode: "404" }, 500],
  ])("judges status and statusCode each on its own: %s", async (_name, fields, expected) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const url = await serve((app) =>
      app.get("/api/x", (_req, _res, next) => next(Object.assign(new Error("x"), fields))),
    );
    const res = await fetch(`${url}/api/x`);
    expect(res.status).toBe(expected);
  });

  it("answers off /api/ in plain text, so a missing dashboard build is not a JSON body", async () => {
    const url = await serve((app) =>
      app.get("/", (_req, res) => res.sendFile("/no/such/build/index.html")),
    );
    const res = await fetch(`${url}/`);
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toMatch(/text\/plain/);
    const text = await res.text();
    expect(text).not.toMatch(/^\s*\{/);
    expect(text).not.toContain("/no/such/build");
  });
});
