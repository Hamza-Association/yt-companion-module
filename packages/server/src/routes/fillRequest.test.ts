import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { fillRequestRouter } from "./fillRequest.js";
import type { AppContext } from "./context.js";

/**
 * The phone push link (QA 2026-12-10, CMP-07): Companion in a container called the app on
 * host.containers.internal, and the ntfy notification carried that host, which no phone can open.
 */
describe("POST /api/dashboard/fill-request: the phone push link", () => {
  let pushed: Array<{ click: string }>;
  let server: http.Server | null = null;

  beforeEach(() => {
    pushed = [];
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      if (String(url).startsWith("https://ntfy.test")) {
        pushed.push(JSON.parse(String(init?.body)));
        return new Response("{}", { status: 200 });
      }
      return realFetch(url, init);
    });
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = null;
  });

  /** The link the push carried, or null when the app sent none. */
  async function press(opts: { publicBaseUrl: string; publicOrigin?: string; host: string }): Promise<string | null> {
    const ctx = {
      publicOrigin: opts.publicOrigin,
      store: {
        get: () => ({
          presets: [{ id: "p1", title: "Tafsir" }],
          notify: { ntfyServer: "https://ntfy.test", ntfyTopic: "t", publicBaseUrl: opts.publicBaseUrl },
        }),
      },
      // A dashboard is open, so the push being skipped never refuses the press (review of #124).
      fills: { request: () => ({ id: "r1" }), watched: () => true, cancel: () => undefined },
      logger: { push: () => undefined },
    } as unknown as AppContext;
    const app = express();
    app.use(express.json());
    app.use("/api/dashboard/fill-request", fillRequestRouter(ctx));
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server!.once("listening", resolve));
    const { port } = server.address() as AddressInfo;
    // Sent over a raw request so the Host header can be what Companion in a container sends.
    await new Promise<void>((resolve, reject) => {
      const req = http.request(
        { host: "127.0.0.1", port, path: "/api/dashboard/fill-request", method: "POST", headers: { host: opts.host, "content-type": "application/json" } },
        (res) => {
          res.resume();
          res.on("end", () => resolve());
        },
      );
      req.on("error", reject);
      req.end(JSON.stringify({ presetId: "p1" }));
    });
    expect(pushed.length).toBeLessThanOrEqual(1);
    return pushed[0]?.click ?? null;
  }

  it("builds the link from PUBLIC_ORIGIN, not the host Companion called", async () => {
    const click = await press({ publicBaseUrl: "", publicOrigin: "https://yt.example.org", host: "host.containers.internal:18281" });
    expect(click).toBe("https://yt.example.org/fill?preset=p1");
  });

  it("builds the link from PUBLIC_ORIGIN above the Public base URL, which any operator may set (review of #108)", async () => {
    const click = await press({ publicBaseUrl: "http://studio.ts.net:8080", publicOrigin: "https://yt.example.org", host: "host.containers.internal:18281" });
    expect(click).toBe("https://yt.example.org/fill?preset=p1");
  });

  it("builds the link from the Public base URL when PUBLIC_ORIGIN is not set", async () => {
    const click = await press({ publicBaseUrl: "http://studio.ts.net:8080", host: "host.containers.internal:18281" });
    expect(click).toBe("http://studio.ts.net:8080/fill?preset=p1");
  });

  it("is not steered by a forged Host header (review of #108)", async () => {
    const click = await press({ publicBaseUrl: "", host: "evil.example" });
    expect(click ?? "").not.toContain("evil.example");
  });

  it("never sends a container-only host name to the phone (the LAN address instead, or no push on a box without one)", async () => {
    const click = await press({ publicBaseUrl: "", host: "host.containers.internal:18281" });
    expect(click ?? "").not.toContain("host.containers.internal");
  });

  it("still uses the host Companion called when nothing is configured and a phone can open it", async () => {
    const click = await press({ publicBaseUrl: "", host: "192.168.1.37:18281" });
    expect(click).toBe("http://192.168.1.37:18281/fill?preset=p1");
  });
});
