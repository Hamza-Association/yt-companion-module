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

  it("keeps another error's own status without calling it an invalid payload", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const url = await serve((app) => {
      app.get("/api/gone", (_req, _res, next) => next(Object.assign(new Error("Not Found"), { status: 404 })));
      app.get("/api/busy", (_req, _res, next) =>
        next(Object.assign(new Error("upstream down"), { statusCode: 503 })),
      );
    });

    const gone = await fetch(`${url}/api/gone`);
    expect(gone.status).toBe(404);
    const goneBody = (await gone.json()) as { error: { code: string; message: string } };
    expect(goneBody.error.code).not.toBe("INVALID_REQUEST");
    expect(goneBody.error.message).not.toMatch(/payload/i);

    const busy = await fetch(`${url}/api/busy`);
    expect(busy.status).toBe(503);
    expect(await busy.json()).toMatchObject({ success: false, error: { code: "SERVER_ERROR" } });
    expect(logged).toHaveBeenCalled();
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
