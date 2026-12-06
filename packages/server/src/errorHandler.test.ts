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

  it("leaves a response alone once a route has answered", async () => {
    const url = await serve((app) => app.get("/api/fine", (_req, res) => res.json({ ok: true })));
    const res = await fetch(`${url}/api/fine`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });
});
