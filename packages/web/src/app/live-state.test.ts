// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, type DashboardState } from "../api.js";
import { fakeState } from "./dashboard-fixture.js";
import { POLL_MS, useLiveState } from "./live-state.js";

/**
 * Review of #85, item 7: a stream that goes quiet without erroring (a proxy holding frames, a
 * socket that never closed) used to leave the dashboard stale for good. Past the stale mark it now
 * reads every 5 s and opens the stream again; the first frame the stream brings stops the reads.
 */

type Sub = { onState: (s: DashboardState) => void; onError: () => void; close: ReturnType<typeof vi.fn> };

let subs: Sub[];

beforeEach(() => {
  vi.useFakeTimers();
  subs = [];
  vi.spyOn(api, "state").mockResolvedValue(fakeState());
  vi.spyOn(api, "streamState").mockImplementation((onState, onError) => {
    const close = vi.fn();
    subs.push({ onState, onError, close });
    return close;
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

describe("useLiveState when the stream goes quiet", () => {
  it("reads every 5 s and re-opens the stream once a minute passes with no frame, then stops on a fresh frame", async () => {
    const { result } = renderHook(() => useLiveState());
    await advance(0);
    act(() => subs[0]!.onState(fakeState()));
    expect(api.state).toHaveBeenCalledTimes(1);
    // Its reads say a dashboard is watching, so a Request fill key is not refused while the push
    // is down and this page polls (caveat rules, 2026-12-15).
    expect(api.state).toHaveBeenCalledWith({ watching: true });
    expect(subs).toHaveLength(1);

    await advance(65_000);
    expect(result.current.liveness.kind).not.toBe("waiting");
    // The quiet stream was closed and a new one opened.
    expect(subs[0]!.close).toHaveBeenCalled();
    expect(subs).toHaveLength(2);
    const readsWhileQuiet = vi.mocked(api.state).mock.calls.length;
    await advance(POLL_MS * 2);
    expect(vi.mocked(api.state).mock.calls.length).toBeGreaterThan(readsWhileQuiet);
    // The reads keep the picture current meanwhile.
    expect(result.current.liveness.kind).toBe("live");

    // A frame on the new stream proves it works: the reads stop.
    act(() => subs[1]!.onState(fakeState()));
    const reads = vi.mocked(api.state).mock.calls.length;
    await advance(POLL_MS * 4);
    expect(vi.mocked(api.state).mock.calls.length).toBe(reads);
  });

  it("does not re-open a stream that keeps sending", async () => {
    renderHook(() => useLiveState());
    await advance(0);
    for (let i = 0; i < 6; i++) {
      act(() => subs[0]!.onState(fakeState()));
      await advance(25_000);
    }
    expect(subs).toHaveLength(1);
    expect(api.state).toHaveBeenCalledTimes(1);
  });
});

// Third review of #124, item 3: only a page someone can see counts as watching for a fill request,
// so the server's 15 s polling grace is for visible polls only.
describe("useLiveState reads say watching only while the page is visible", () => {
  it("marks a read watching while visible, and not while hidden", async () => {
    let visibility: DocumentVisibilityState = "hidden";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    renderHook(() => useLiveState());
    await advance(0);
    expect(api.state).toHaveBeenLastCalledWith({ watching: false });
    // The stream errors: the page polls, still hidden.
    act(() => subs[0]!.onError());
    await advance(POLL_MS);
    expect(api.state).toHaveBeenLastCalledWith({ watching: false });
    visibility = "visible";
    await advance(POLL_MS);
    expect(api.state).toHaveBeenLastCalledWith({ watching: true });
  });
});
