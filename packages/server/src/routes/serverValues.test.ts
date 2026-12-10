import http from "node:http";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import type { AppContext } from "./context.js";
import { serverValuesRouter } from "./serverValues.js";

let close: (() => Promise<void>) | null = null;
afterEach(async () => {
  await close?.();
  close = null;
});

async function read(ctx: Partial<AppContext>) {
  const app = express();
  app.use("/v", serverValuesRouter(ctx as AppContext));
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, r));
  close = () => new Promise<void>((r) => server.close(() => r()));
  const { port } = server.address() as { port: number };
  const res = await fetch(`http://127.0.0.1:${port}/v`);
  return { status: res.status, body: await res.json() };
}

const quota = { snapshot: () => ({ date: "2026-12-10", used: 2140, limit: 10_000, remaining: 7860 }) };

describe("GET /api/dashboard/server-values", () => {
  it("lists the values set on the server, with today's spend", async () => {
    const res = await read({
      quota: quota as unknown as AppContext["quota"],
      regionCode: "TR",
      refresh: { refreshIntervalMs: 90_000, healthFailureThreshold: 5 },
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ refreshIntervalSeconds: 90, quotaLimit: 10_000, quotaUsed: 2140, regionCode: "TR", healthFailureThreshold: 5 });
  });

  it("falls back to the server's own defaults when the context carries no poll values", async () => {
    const res = await read({ quota: quota as unknown as AppContext["quota"], regionCode: "US" });
    expect(res.body).toMatchObject({ refreshIntervalSeconds: 60, healthFailureThreshold: 3 });
  });
});
