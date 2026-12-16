// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FILL_STREAM_RENEW_MS } from "@app/shared";
import { api } from "./api.js";

/**
 * Third review of #124, item 3: the server counts only a dashboard someone can see as one that
 * shows a fill pop-up. The page says whether it is visible when it connects, and again when that
 * changes: a frame on the socket, or a new event stream (which carries nothing back).
 */

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  private listeners: Record<string, Array<(e?: unknown) => void>> = {};
  constructor(public url: string) {
    FakeSocket.all.push(this);
  }
  addEventListener(type: string, fn: (e?: unknown) => void) {
    (this.listeners[type] ??= []).push(fn);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
  fire(type: string) {
    if (type === "open") this.readyState = 1;
    if (type === "close") this.readyState = 3;
    for (const fn of this.listeners[type] ?? []) fn();
  }
}
(FakeSocket as unknown as { OPEN: number }).OPEN = 1;

class FakeEventSource {
  static all: FakeEventSource[] = [];
  closed = false;
  private listeners: Record<string, Array<() => void>> = {};
  constructor(public url: string) {
    FakeEventSource.all.push(this);
  }
  addEventListener(type: string, fn: () => void) {
    (this.listeners[type] ??= []).push(fn);
  }
  fire(type: string) {
    for (const fn of this.listeners[type] ?? []) fn();
  }
  close() {
    this.closed = true;
  }
}

let visibility: DocumentVisibilityState = "visible";
const setVisibility = (v: DocumentVisibilityState) => {
  visibility = v;
  document.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => {
  FakeSocket.all = [];
  FakeEventSource.all = [];
  visibility = "visible";
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("api.streamState says whether the page is visible", () => {
  it("connects the socket with the page's visibility, and sends each change", () => {
    visibility = "hidden";
    const stop = api.streamState(() => {}, () => {});
    const ws = FakeSocket.all[0]!;
    expect(ws.url).toMatch(/\/api\/dashboard\/ws\?visible=0$/);
    ws.fire("open");
    setVisibility("visible");
    setVisibility("hidden");
    expect(ws.sent.map((d) => JSON.parse(d))).toEqual([{ visible: true }, { visible: false }]);
    stop();
    // Stopped: no more frames, and no listener left behind.
    setVisibility("visible");
    expect(ws.sent).toHaveLength(2);
  });

  it("says a change made before the socket opened once it opens", () => {
    const stop = api.streamState(() => {}, () => {});
    const ws = FakeSocket.all[0]!;
    expect(ws.url).toMatch(/\?visible=1$/);
    setVisibility("hidden");
    ws.fire("open");
    expect(ws.sent.map((d) => JSON.parse(d))).toEqual([{ visible: false }]);
    stop();
  });

  it("reopens the event stream with the new visibility when on the fallback", () => {
    const stop = api.streamState(() => {}, () => {});
    FakeSocket.all[0]!.fire("close");
    const first = FakeEventSource.all[0]!;
    expect(first.url).toBe("/api/dashboard/stream?visible=1");
    setVisibility("hidden");
    expect(first.closed).toBe(true);
    expect(FakeEventSource.all[1]!.url).toBe("/api/dashboard/stream?visible=0");
    stop();
    expect(FakeEventSource.all[1]!.closed).toBe(true);
    setVisibility("visible");
    expect(FakeEventSource.all).toHaveLength(2);
  });
});

/**
 * Fourth review of #124, item 3: an event stream whose network died looks open to the server, so it
 * counts a visible one only for a while. A visible page opens a new stream before that runs out,
 * and lets go of the old one once the new one is open, so it is never uncounted in between.
 */
describe("api.streamState renews a visible event stream", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const openCount = () => FakeEventSource.all.filter((es) => !es.closed).length;

  it("opens a new one on time, and closes the old one once the new one is open", () => {
    const stop = api.streamState(() => {}, () => {});
    FakeSocket.all[0]!.fire("close");
    FakeEventSource.all[0]!.fire("open");
    vi.advanceTimersByTime(FILL_STREAM_RENEW_MS);
    const [first, second] = FakeEventSource.all;
    expect(second!.url).toBe("/api/dashboard/stream?visible=1");
    expect(first!.closed).toBe(false);
    second!.fire("open");
    expect(first!.closed).toBe(true);
    vi.advanceTimersByTime(FILL_STREAM_RENEW_MS);
    expect(FakeEventSource.all).toHaveLength(3);
    stop();
    expect(openCount()).toBe(0);
    vi.advanceTimersByTime(FILL_STREAM_RENEW_MS * 3);
    expect(FakeEventSource.all).toHaveLength(3);
  });

  it("lets go of the old ones when each new one fails, so they do not pile up", () => {
    const onError = vi.fn();
    const stop = api.streamState(() => {}, onError);
    FakeSocket.all[0]!.fire("close");
    FakeEventSource.all[0]!.fire("open");
    FakeEventSource.all[0]!.fire("error");
    for (let i = 1; i <= 4; i++) {
      vi.advanceTimersByTime(FILL_STREAM_RENEW_MS);
      FakeEventSource.all[i]!.fire("error");
      expect(openCount()).toBe(1);
    }
    expect(onError).toHaveBeenCalledTimes(5);
    stop();
    expect(openCount()).toBe(0);
  });

  it("does not renew while hidden, and hiding mid-renewal leaves only a hidden stream", () => {
    const stop = api.streamState(() => {}, () => {});
    FakeSocket.all[0]!.fire("close");
    vi.advanceTimersByTime(FILL_STREAM_RENEW_MS);
    setVisibility("hidden");
    expect(FakeEventSource.all.filter((es) => !es.closed).map((es) => es.url)).toEqual(["/api/dashboard/stream?visible=0"]);
    const opened = FakeEventSource.all.length;
    vi.advanceTimersByTime(FILL_STREAM_RENEW_MS * 5);
    expect(FakeEventSource.all).toHaveLength(opened);
    setVisibility("visible");
    expect(FakeEventSource.all.at(-1)!.url).toBe("/api/dashboard/stream?visible=1");
    vi.advanceTimersByTime(FILL_STREAM_RENEW_MS);
    expect(FakeEventSource.all).toHaveLength(opened + 2);
    stop();
  });

  // Fifth review of #124, item 1: a renewal that neither opens nor fails (a network that swallows
  // the connection), then another one. Every stream still open has to be let go of, not only the
  // one before the newest.
  describe("with a renewal that stalls", () => {
    const stalled = () => {
      const onError = vi.fn();
      const stop = api.streamState(() => {}, onError);
      FakeSocket.all[0]!.fire("close");
      FakeEventSource.all[0]!.fire("open");
      vi.advanceTimersByTime(FILL_STREAM_RENEW_MS * 2);
      expect(FakeEventSource.all).toHaveLength(3);
      const [first, second, third] = FakeEventSource.all as [FakeEventSource, FakeEventSource, FakeEventSource];
      return { onError, stop, first, second, third };
    };

    it("keeps the one that delivers, drops the stalled one, and closes all when the page stops", () => {
      const { stop, first, second, third } = stalled();
      expect([first.closed, second.closed, third.closed]).toEqual([false, true, false]);
      stop();
      expect(openCount()).toBe(0);
    });

    it("leaves only a hidden stream when the page hides", () => {
      const { stop } = stalled();
      setVisibility("hidden");
      expect(FakeEventSource.all.filter((es) => !es.closed).map((es) => es.url)).toEqual(["/api/dashboard/stream?visible=0"]);
      stop();
      expect(openCount()).toBe(0);
    });

    it("closes all the others once the newest opens", () => {
      const { stop, third } = stalled();
      third.fire("open");
      expect(FakeEventSource.all.filter((es) => !es.closed)).toEqual([third]);
      stop();
    });

    it("does not pile up when every renewal stalls", () => {
      const { stop } = stalled();
      vi.advanceTimersByTime(FILL_STREAM_RENEW_MS * 10);
      expect(openCount()).toBe(2);
      stop();
      expect(openCount()).toBe(0);
    });
  });

  it("says the link is lost only when no stream delivers any more", () => {
    const onError = vi.fn();
    const stop = api.streamState(() => {}, onError);
    FakeSocket.all[0]!.fire("close");
    const first = FakeEventSource.all[0]!;
    first.fire("open");
    vi.advanceTimersByTime(FILL_STREAM_RENEW_MS);
    const second = FakeEventSource.all[1]!;
    // The renewal fails while the first still delivers: the link is fine, and the first stays.
    second.fire("error");
    expect(onError).not.toHaveBeenCalled();
    expect(first.closed).toBe(false);
    // Then the first dies too.
    first.fire("error");
    expect(onError).toHaveBeenCalledTimes(1);
    // The browser reconnects the newest by itself: it takes over.
    second.fire("open");
    expect(first.closed).toBe(true);
    second.fire("error");
    expect(onError).toHaveBeenCalledTimes(2);
    stop();
  });

  it("says the link is lost when the old stream died and the renewal never answers", () => {
    const onError = vi.fn();
    const stop = api.streamState(() => {}, onError);
    FakeSocket.all[0]!.fire("close");
    FakeEventSource.all[0]!.fire("open");
    vi.advanceTimersByTime(FILL_STREAM_RENEW_MS);
    FakeEventSource.all[0]!.fire("error");
    expect(onError).not.toHaveBeenCalled();
    vi.advanceTimersByTime(FILL_STREAM_RENEW_MS);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(openCount()).toBe(1);
    stop();
  });

  it("leaves an old stream's error to the renewal that is about to answer", () => {
    const onError = vi.fn();
    const stop = api.streamState(() => {}, onError);
    FakeSocket.all[0]!.fire("close");
    FakeEventSource.all[0]!.fire("open");
    vi.advanceTimersByTime(FILL_STREAM_RENEW_MS);
    FakeEventSource.all[0]!.fire("error");
    expect(onError).not.toHaveBeenCalled();
    FakeEventSource.all[1]!.fire("open");
    expect(openCount()).toBe(1);
    // A closed stream's late event says nothing.
    FakeEventSource.all[0]!.fire("error");
    expect(onError).not.toHaveBeenCalled();
    stop();
  });
});
