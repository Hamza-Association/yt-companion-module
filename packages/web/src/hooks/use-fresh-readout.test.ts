// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFreshReadout } from "./use-fresh-readout.js";

let visibility: DocumentVisibilityState = "visible";

beforeEach(() => {
  vi.useFakeTimers();
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Let the awaited read settle inside act, so state updates land. */
const settle = () => act(async () => {});

describe("useFreshReadout", () => {
  it("reads on mount and records when the answer arrived", async () => {
    vi.setSystemTime(new Date("2026-12-07T10:00:00Z"));
    const read = vi.fn().mockResolvedValue({ refusedCount: 0 });
    const { result } = renderHook(() => useFreshReadout(read));
    await settle();
    expect(read).toHaveBeenCalledTimes(1);
    expect(result.current.data).toEqual({ refusedCount: 0 });
    expect(result.current.readAt).toBe(Date.parse("2026-12-07T10:00:00Z"));
  });

  it("dates an answer by when its request was sent, so a write answered meanwhile is not taken back", async () => {
    vi.setSystemTime(new Date("2026-12-07T10:00:00Z"));
    let answer!: (v: unknown) => void;
    const read = vi.fn(() => new Promise((r) => (answer = r)));
    const { result } = renderHook(() => useFreshReadout(read));
    vi.setSystemTime(new Date("2026-12-07T10:00:05Z"));
    await act(async () => answer({ enforcing: false }));
    expect(result.current.readAt).toBe(Date.parse("2026-12-07T10:00:00Z"));
  });

  it("re-reads on the interval while the page is visible, so the evidence stays current", async () => {
    const read = vi.fn().mockResolvedValueOnce({ refusedCount: 0 }).mockResolvedValue({ refusedCount: 2 });
    const { result } = renderHook(() => useFreshReadout(read, { intervalMs: 10_000 }));
    await settle();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(result.current.data).toEqual({ refusedCount: 2 });
  });

  it("reads nothing while the page is hidden", async () => {
    const read = vi.fn().mockResolvedValue({});
    renderHook(() => useFreshReadout(read, { intervalMs: 10_000 }));
    await settle();
    visibility = "hidden";
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("re-reads at once when the window regains focus or the tab is shown", async () => {
    const read = vi.fn().mockResolvedValue({});
    renderHook(() => useFreshReadout(read, { intervalMs: 60_000 }));
    await settle();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(read).toHaveBeenCalledTimes(2);
    visibility = "hidden";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(read).toHaveBeenCalledTimes(2);
    visibility = "visible";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("keeps the last answer and its time through a failed re-read", async () => {
    vi.setSystemTime(new Date("2026-12-07T10:00:00Z"));
    const read = vi.fn().mockResolvedValueOnce({ refusedCount: 1 }).mockRejectedValue(new Error("offline"));
    const { result } = renderHook(() => useFreshReadout(read, { intervalMs: 10_000 }));
    await settle();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(result.current.data).toEqual({ refusedCount: 1 });
    expect(result.current.readAt).toBe(Date.parse("2026-12-07T10:00:00Z"));
    expect(result.current.error).toBeInstanceOf(Error);
  });

  it("joins a read already in flight instead of starting another", async () => {
    let resolve!: (v: object) => void;
    const read = vi.fn(() => new Promise<object>((r) => (resolve = r)));
    const { result } = renderHook(() => useFreshReadout(read));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      void result.current.reread();
    });
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => resolve({}));
  });

  it("stops reading when it is unmounted or disabled", async () => {
    const read = vi.fn().mockResolvedValue({});
    const { unmount } = renderHook(() => useFreshReadout(read, { intervalMs: 10_000 }));
    await settle();
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
      window.dispatchEvent(new Event("focus"));
    });
    expect(read).toHaveBeenCalledTimes(1);

    const off = vi.fn().mockResolvedValue({});
    renderHook(() => useFreshReadout(off, { enabled: false }));
    await settle();
    expect(off).not.toHaveBeenCalled();
  });
});
