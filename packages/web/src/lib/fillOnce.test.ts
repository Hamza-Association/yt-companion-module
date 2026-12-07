import { describe, expect, it } from "vitest";
import { alreadyFilled, fillOnceKey, markFilled, releaseFill, type FillOnceStore } from "./fillOnce.js";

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
// The check on load and the mark before sending are two steps: a question can sit between them.
describe("the apply-once guard", () => {
  const key = fillOnceKey(route);

  it("does not apply again when this tab reloads, or comes back to it", () => {
    const s = store();
    expect(alreadyFilled(key, "navigate", s)).toBe(false);
    markFilled(key, s);
    expect(alreadyFilled(key, "reload", s)).toBe(true);
    expect(alreadyFilled(key, "back_forward", s)).toBe(true);
    expect(alreadyFilled(key, "reload", s)).toBe(true);
  });

  it("does not count a load that sent nothing: checking writes no mark", () => {
    const s = store();
    expect(alreadyFilled(key, "navigate", s)).toBe(false);
    expect(alreadyFilled(key, "reload", s)).toBe(false);
    expect(s.data.size).toBe(0);
  });

  it("forgets the last fill's mark when the link is opened afresh, so a reload before sending is not taken for it", () => {
    const s = store();
    markFilled(key, s);
    expect(alreadyFilled(key, "navigate", s)).toBe(false);
    expect(alreadyFilled(key, "reload", s)).toBe(false);
  });

  it("lets a reload retry after a failed apply was released", () => {
    const s = store();
    markFilled(key, s);
    releaseFill(key, s);
    expect(alreadyFilled(key, "reload", s)).toBe(false);
  });

  it("keeps each link apart: another preset or another return is another fill", () => {
    const s = store();
    markFilled(key, s);
    expect(alreadyFilled(fillOnceKey({ presetId: "isha", redirect: null }), "reload", s)).toBe(false);
    expect(alreadyFilled(fillOnceKey({ presetId: "jumuah", redirect: "companion" }), "reload", s)).toBe(false);
  });

  it("applies when storage is blocked: the operator asked for it, and a guard it cannot keep must not stop it", () => {
    expect(alreadyFilled(key, "reload", blocked)).toBe(false);
    expect(alreadyFilled(key, "navigate", blocked)).toBe(false);
    expect(alreadyFilled(key, "reload", null)).toBe(false);
    expect(() => markFilled(key, blocked)).not.toThrow();
    expect(() => releaseFill(key, blocked)).not.toThrow();
  });
});
