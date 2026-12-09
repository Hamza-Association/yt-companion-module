import { describe, expect, it } from "vitest";
import { FILL_MEMORY_PREFIX, readLastFill, rememberFill, type FillMemoryStore } from "./fillMemory.js";

function memoryStore(seed: Record<string, string> = {}): FillMemoryStore & { data: Map<string, string> } {
  const data = new Map(Object.entries(seed));
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
  };
}

const blocked: FillMemoryStore = {
  getItem: () => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("QuotaExceededError");
  },
};

// Spec 4.12, prefill: each preset keeps its own last successful fill, in the browser.
describe("fill memory", () => {
  it("keeps each preset's values under its own key", () => {
    const store = memoryStore();
    rememberFill("jumuah", { speaker: "الشيخ يوسف" }, store);
    rememberFill("lesson", { topic: "Tafsir" }, store);
    expect(store.data.get(`${FILL_MEMORY_PREFIX}jumuah`)).toBeTruthy();
    expect(readLastFill("jumuah", store)).toEqual({ speaker: "الشيخ يوسف" });
    expect(readLastFill("lesson", store)).toEqual({ topic: "Tafsir" });
  });

  it("uses the yt-fill-last:{presetId} key", () => {
    expect(FILL_MEMORY_PREFIX).toBe("yt-fill-last:");
  });

  it("remembers only what was typed: a blank fell to its default and is not a value", () => {
    const store = memoryStore();
    rememberFill("p", { speaker: "Omar", topic: "  ", ep: "" }, store);
    expect(readLastFill("p", store)).toEqual({ speaker: "Omar" });
  });

  it("reads nothing for a preset never filled", () => {
    expect(readLastFill("never", memoryStore())).toEqual({});
  });

  it("tolerates corrupt storage: bad JSON, a non-object, or non-string values", () => {
    expect(readLastFill("p", memoryStore({ [`${FILL_MEMORY_PREFIX}p`]: "{not json" }))).toEqual({});
    expect(readLastFill("p", memoryStore({ [`${FILL_MEMORY_PREFIX}p`]: "[1,2]" }))).toEqual({});
    expect(readLastFill("p", memoryStore({ [`${FILL_MEMORY_PREFIX}p`]: "null" }))).toEqual({});
    expect(
      readLastFill("p", memoryStore({ [`${FILL_MEMORY_PREFIX}p`]: JSON.stringify({ a: "ok", b: 3, c: null }) })),
    ).toEqual({ a: "ok" });
  });

  it("tolerates blocked storage on read and on write", () => {
    expect(readLastFill("p", blocked)).toEqual({});
    expect(() => rememberFill("p", { a: "x" }, blocked)).not.toThrow();
  });

  it("tolerates no storage at all", () => {
    expect(readLastFill("p", null)).toEqual({});
    expect(() => rememberFill("p", { a: "x" }, null)).not.toThrow();
  });
});
