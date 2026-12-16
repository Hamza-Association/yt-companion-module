import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { AppContext } from "./context.js";

/**
 * Review of #124, item 2: a phone push counts as "something will show the request" only when it can
 * reach a phone. With no address a phone can open, or a push ntfy did not accept, and no dashboard
 * open, the press is refused with FILL_NOT_SHOWN, saying why, and nothing is left raised.
 */
const base = vi.hoisted(() => ({ value: "http://studio.test:8080" as string | null }));
const delivered = vi.hoisted(() => ({ value: true, during: () => {} }));
vi.mock("../core/baseUrl.js", () => ({ phoneBaseUrl: () => base.value }));
vi.mock("../core/ntfy.js", () => ({
  pushFillNotification: async () => {
    delivered.during();
    return delivered.value;
  },
}));

const { fillRequestRouter } = await import("./fillRequest.js");

let server: Server | null = null;
let raised: string[];
let cancelled: string[];

beforeEach(() => {
  base.value = "http://studio.test:8080";
  delivered.value = true;
  delivered.during = () => {};
  raised = [];
  cancelled = [];
});
afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = null;
});

async function press(opts: { watched: boolean }): Promise<any> {
  const ctx = {
    store: {
      get: () => ({
        presets: [{ id: "p1", title: "Tafsir" }],
        notify: { ntfyServer: "https://ntfy.test", ntfyTopic: "t", publicBaseUrl: "" },
      }),
    },
    fills: {
      watched: () => opts.watched,
      request: () => {
        raised.push("r1");
        return { id: "r1" };
      },
      cancel: (id: string) => cancelled.push(id),
    },
    logger: { push: () => undefined },
  } as unknown as AppContext;
  const app = express();
  app.use(express.json());
  app.use("/api/dashboard/fill-request", fillRequestRouter(ctx));
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server!.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  const res = await fetch(`http://127.0.0.1:${port}/api/dashboard/fill-request`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ presetId: "p1" }),
  });
  return res.json();
}

describe("a fill request whose phone push cannot reach a phone", () => {
  it("is refused when the push has no address a phone can open and no dashboard is open, raising nothing", async () => {
    base.value = null;
    const body = await press({ watched: false });
    expect(body).toMatchObject({ success: false, error: { code: "FILL_NOT_SHOWN" } });
    expect(body.error.message).toMatch(/Public base URL/);
    expect(raised).toEqual([]);
  });

  it("is refused when ntfy did not accept the push and no dashboard is open, withdrawing the request", async () => {
    delivered.value = false;
    const body = await press({ watched: false });
    expect(body).toMatchObject({ success: false, error: { code: "FILL_NOT_SHOWN" } });
    expect(body.error.message).toMatch(/did not go through/);
    expect(cancelled).toEqual(["r1"]);
  });

  it("goes through on either failure while a dashboard is open", async () => {
    base.value = null;
    expect((await press({ watched: true })).success).toBe(true);
    base.value = "http://studio.test:8080";
    delivered.value = false;
    expect((await press({ watched: true })).success).toBe(true);
  });

  // Fourth review of #124, item 2: the push takes up to 5 s, and whoever opened the dashboard
  // meanwhile is looking at the pop-up. Withdrawing it then closes it under them.
  it("keeps the request when a dashboard opened while the push was failing", async () => {
    const opts = { watched: false };
    delivered.value = false;
    delivered.during = () => {
      opts.watched = true;
    };
    expect((await press(opts)).success).toBe(true);
    expect(cancelled).toEqual([]);
  });

  it("goes through with no dashboard open when the push was delivered", async () => {
    expect((await press({ watched: false })).success).toBe(true);
  });
});
