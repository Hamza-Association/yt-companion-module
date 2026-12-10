// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FILL_POPUPS_KEY, fillPopupsOn, setFillPopups, useFillPopups } from "./fillPopups.js";

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, String(v)),
  };
}

beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));
afterEach(() => vi.unstubAllGlobals());

describe("fill pop-ups on this device", () => {
  it("is on until this browser turns it off", () => {
    expect(fillPopupsOn()).toBe(true);
    setFillPopups(false);
    expect(localStorage.getItem(FILL_POPUPS_KEY)).toBe("off");
    expect(fillPopupsOn()).toBe(false);
    setFillPopups(true);
    expect(fillPopupsOn()).toBe(true);
  });

  it("reads anything but off as on, so a hand-edited value never silences the form", () => {
    localStorage.setItem(FILL_POPUPS_KEY, "nonsense");
    expect(fillPopupsOn()).toBe(true);
  });

  it("keeps the choice for this page when storage is blocked", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    expect(fillPopupsOn()).toBe(true);
    setFillPopups(false);
    expect(fillPopupsOn()).toBe(false);
    setFillPopups(true);
  });

  it("tells a mounted switch when it changes here or in another tab", () => {
    const { result } = renderHook(() => useFillPopups());
    expect(result.current).toBe(true);
    act(() => setFillPopups(false));
    expect(result.current).toBe(false);
    act(() => {
      localStorage.setItem(FILL_POPUPS_KEY, "on");
      window.dispatchEvent(new StorageEvent("storage", { key: FILL_POPUPS_KEY }));
    });
    expect(result.current).toBe(true);
  });
});
