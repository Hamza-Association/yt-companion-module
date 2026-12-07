import { describe, expect, it, vi } from "vitest";
import { COMPANION_ADDRESS_HELP } from "@app/shared";
import {
  ADDRESS_UNREADABLE,
  NOT_LOCAL_UNREADABLE,
  decideReturn,
  needsSavedAddress,
  returnLabel,
  withTimeout,
} from "./fillReturn.js";

describe("returnLabel", () => {
  it("names Companion only for Companion's own address, else the host it goes to", () => {
    expect(returnLabel({ ok: true, url: "http://companion.hamzacami.org:8000/", companion: true })).toBe("Companion");
    expect(returnLabel({ ok: true, url: "http://192.168.1.20:8000/tablet", companion: false })).toBe("192.168.1.20:8000");
  });
});

const origin = "http://192.168.1.9:8080";

// Spec 6.1–6.2 and PR #79: the rule itself is checkFillRedirect's. This is only when to ask for the
// saved address, and what happens when it cannot be had.
describe("needsSavedAddress", () => {
  it("is false for a return the rule allows without the saved address", () => {
    expect(needsSavedAddress("http://192.168.1.20:8000/tablet", origin)).toBe(false);
    expect(needsSavedAddress("http://localhost:8000/", origin)).toBe(false);
    expect(needsSavedAddress("/presets", origin)).toBe(false);
  });

  it("is true for the shorthand and for any other host, which only the saved address can allow", () => {
    expect(needsSavedAddress("companion", origin)).toBe(true);
    expect(needsSavedAddress("http://companion.hamzacami.org:8000/x", origin)).toBe(true);
    expect(needsSavedAddress("https://evil.example/", origin)).toBe(true);
  });
});

describe("decideReturn", () => {
  it("allows a local return without reading the saved address", async () => {
    const read = vi.fn();
    const verdict = await decideReturn("http://192.168.1.20:8000/tablet", { origin, address: read, timeoutMs: 50 });
    expect(verdict).toEqual({ ok: true, url: "http://192.168.1.20:8000/tablet", companion: false });
    expect(read).not.toHaveBeenCalled();
  });

  it("goes to the saved Companion address on redirect=companion", async () => {
    const verdict = await decideReturn("companion", {
      origin,
      address: () => Promise.resolve({ companionAddress: "http://companion.hamzacami.org:8000" }),
      timeoutMs: 50,
    });
    expect(verdict).toEqual({ ok: true, url: "http://companion.hamzacami.org:8000/", companion: true });
  });

  it("refuses another domain, naming it, with where to fix it", async () => {
    const verdict = await decideReturn("https://evil.example/", {
      origin,
      address: () => Promise.resolve({ companionAddress: "http://companion.hamzacami.org:8000" }),
      timeoutMs: 50,
    });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.target).toBe("https://evil.example/");
    expect(verdict.reason).toContain("Settings → Companion address");
  });

  it("refuses the return when the saved address cannot be read", async () => {
    const verdict = await decideReturn("companion", {
      origin,
      address: () => Promise.reject(new Error("Request failed (500)")),
      timeoutMs: 50,
    });
    expect(verdict).toEqual({ ok: false, target: "companion", reason: ADDRESS_UNREADABLE });
    expect(ADDRESS_UNREADABLE).toMatch(/could not read the saved Companion address/i);
    expect(ADDRESS_UNREADABLE).toContain("Settings → Companion address");
  });

  it("refuses the return when the saved address does not answer in time", async () => {
    const verdict = await decideReturn("companion", {
      origin,
      address: () => new Promise(() => {}),
      timeoutMs: 20,
    });
    expect(verdict).toEqual({ ok: false, target: "companion", reason: ADDRESS_UNREADABLE });
  });

  it("points at the setting on a failed read only when the link asked for Companion by name", async () => {
    const verdict = await decideReturn("https://elsewhere.example/", {
      origin,
      address: () => Promise.reject(new Error("Request failed (500)")),
      timeoutMs: 50,
    });
    expect(verdict).toEqual({ ok: false, target: "https://elsewhere.example/", reason: NOT_LOCAL_UNREADABLE });
    expect(NOT_LOCAL_UNREADABLE).toMatch(/not a local address/i);
    expect(NOT_LOCAL_UNREADABLE).not.toContain(COMPANION_ADDRESS_HELP);
  });

  it("accepts a request already under way, so it can start beside the apply", async () => {
    const pending = Promise.resolve({ companionAddress: "http://companion.hamzacami.org:8000" });
    const verdict = await decideReturn("companion", { origin, address: pending, timeoutMs: 50 });
    expect(verdict.ok).toBe(true);
  });
});

describe("withTimeout", () => {
  it("settles with the promise when it is in time", async () => {
    await expect(withTimeout(Promise.resolve(3), 50)).resolves.toBe(3);
  });

  it("rejects when the promise takes too long", async () => {
    await expect(withTimeout(new Promise(() => {}), 10)).rejects.toThrow(/did not answer/);
  });
});
