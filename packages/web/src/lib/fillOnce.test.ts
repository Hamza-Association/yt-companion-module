import { describe, expect, it } from "vitest";
import { claimFill, fillOnceKey, releaseFill, type FillOnceStore } from "./fillOnce.js";

function store(): FillOnceStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const blocked: FillOnceStore = {
  getItem: () => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("SecurityError");
  },
  removeItem: () => {
    throw new Error("SecurityError");
  },
};

const route = { presetId: "jumuah", redirect: null };

// Spec 6.2: a preset without variables is applied once, guarded so a reload does not apply it again.
describe("claimFill", () => {
  it("applies on a fresh open", () => {
    expect(claimFill(fillOnceKey(route), "navigate", store())).toBe(true);
  });

  it("does not apply again when this tab reloads, or comes back to it", () => {
    const s = store();
    const key = fillOnceKey(route);
    expect(claimFill(key, "navigate", s)).toBe(true);
    expect(claimFill(key, "reload", s)).toBe(false);
    expect(claimFill(key, "back_forward", s)).toBe(false);
  });

  it("applies again when the link is opened afresh, even in the same tab", () => {
    const s = store();
    const key = fillOnceKey(route);
    claimFill(key, "navigate", s);
    expect(claimFill(key, "navigate", s)).toBe(true);
  });

  it("lets a reload retry after a failed apply was released", () => {
    const s = store();
    const key = fillOnceKey(route);
    claimFill(key, "navigate", s);
    releaseFill(key, s);
    expect(claimFill(key, "reload", s)).toBe(true);
  });

  it("keeps each link apart: another preset or another return is another fill", () => {
    const s = store();
    claimFill(fillOnceKey(route), "navigate", s);
    expect(claimFill(fillOnceKey({ presetId: "isha", redirect: null }), "reload", s)).toBe(true);
    expect(claimFill(fillOnceKey({ presetId: "jumuah", redirect: "companion" }), "reload", s)).toBe(true);
  });

  it("applies when storage is blocked: the operator asked for it, and a guard it cannot keep must not stop it", () => {
    expect(claimFill(fillOnceKey(route), "reload", blocked)).toBe(true);
    expect(claimFill(fillOnceKey(route), "navigate", null)).toBe(true);
    expect(() => releaseFill(fillOnceKey(route), blocked)).not.toThrow();
  });
});
