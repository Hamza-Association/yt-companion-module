import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import net from "node:net";
import express, { type Request, type Response } from "express";
import { FILL_STREAM_LEASE_MS } from "@app/shared";
import { FillRequests } from "../core/fillRequests.js";
import { HEARTBEAT_MS, streamHandler } from "./stream.js";
import type { AppContext } from "./context.js";
import { cacheSchema, type Store } from "../storage/schema.js";

/** The marker the Companion guard leaves on a request it admitted with no key (auth/actor.ts). */
const GRACE_RECORDED = Symbol.for("app.graceRecorded");

/**
 * A fake context whose state can be made to change (`healthMessage`) and whose grace switch can
 * be flipped, so the stream's whole life — connect, change, heartbeat, cut, close — runs without
 * a server.
 */
function fakeContext() {
  const listeners = new Set<() => void>();
  const enforceWatchers = new Set<() => void>();
  const live = { healthMessage: null as string | null };
  const ctx = {
    store: {
      get: () =>
        ({
          presets: [],
          service: { apiEnabled: true },
          targetPin: null,
          liveEligibility: { mode: "unknown", reason: null, message: null, checkedAt: null },
          preparedBroadcasts: [],
        }) as unknown as Store,
    },
    cache: {
      activePresetId: () => null,
      failurePersists: () => false,
      pressDecision: () => null,
      signalKey: () => null,
      snapshot: () =>
        cacheSchema.parse({
          status: { title: null, privacyStatus: null, isLive: false },
          healthMessage: live.healthMessage,
        }),
    },
    runner: { isBusy: () => false },
    quota: { snapshot: () => ({ date: "2026-12-07", used: 0, limit: 10000, remaining: 10000 }) },
    fills: { pending: () => null },
    events: {
      onChange: (fn: () => void) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    },
    auth: {
      grace: {
        onEnforced: (fn: () => void) => {
          enforceWatchers.add(fn);
          return () => enforceWatchers.delete(fn);
        },
      },
    },
  } as unknown as AppContext;
  return {
    ctx,
    live,
    listeners,
    /** Emits a change, as StateEvents does: every subscriber, no arguments. */
    change: () => {
      for (const fn of [...listeners]) fn();
    },
    /** Turns the key requirement on, as AuthGrace.setEnforcing(true) does. */
    enforce: () => {
      for (const fn of [...enforceWatchers]) fn();
    },
  };
}

/**
 * The SSE fallback's heartbeat (spec 2.3). A dashboard decides the picture may be old when no
 * state has arrived for 60 s, so the stream has to re-send state on a cadence it can observe —
 * a comment ping is invisible to an EventSource.
 *
 * The fake response behaves as Node's does where it matters: a write after `end()` is an error
 * (Node emits ERR_STREAM_WRITE_AFTER_END, and with no listener the process exits), and
 * `writableNeedDrain` says the client has stopped reading.
 */
function harness(opts: { tokenless?: boolean; resendOnHeartbeat?: boolean } = {}) {
  const f = fakeContext();
  const writes: string[] = [];
  let onReqClose: (() => void) | null = null;
  let onResClose: (() => void) | null = null;
  const req = {
    headers: {},
    on: (event: string, fn: () => void) => {
      if (event === "close") onReqClose = fn;
    },
    ...(opts.tokenless ? { [GRACE_RECORDED]: true } : {}),
  } as unknown as Request;
  const res = {
    writableEnded: false,
    destroyed: false,
    writableNeedDrain: false,
    writeHead: () => res,
    flushHeaders: () => {},
    write: (chunk: string) => {
      if (res.writableEnded) {
        throw Object.assign(new Error("write after end"), { code: "ERR_STREAM_WRITE_AFTER_END" });
      }
      writes.push(chunk);
      return true;
    },
    end: () => {
      res.writableEnded = true;
    },
    destroy: () => {
      res.destroyed = true;
    },
    on: (event: string, fn: () => void) => {
      if (event === "close") onResClose = fn;
      if (event === "drain") drainListeners.add(fn);
      return res;
    },
    off: (event: string, fn: () => void) => {
      if (event === "drain") drainListeners.delete(fn);
      return res;
    },
  };
  const drainListeners = new Set<() => void>();
  streamHandler(f.ctx, { resendOnHeartbeat: opts.resendOnHeartbeat })(
    req,
    res as unknown as Response,
  );
  const stateFrames = () => writes.filter((w) => w.startsWith("event: state"));
  const states = () => stateFrames().length;
  const pings = () => writes.filter((w) => w.startsWith(": ping")).length;
  return {
    ...f,
    res,
    states,
    pings,
    /** The last state frame written, parsed. */
    lastState: () => JSON.parse(stateFrames().at(-1)!.split("\ndata: ")[1]!),
    /** The client caught up: Node clears `writableNeedDrain` and emits 'drain'. */
    drain: () => {
      res.writableNeedDrain = false;
      for (const fn of [...drainListeners]) fn();
    },
    drainListeners,
    close: () => onReqClose?.(),
    resClose: () => onResClose?.(),
  };
}

describe("GET /api/dashboard/stream heartbeat (resendOnHeartbeat)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends the state on connect", () => {
    const h = harness();
    expect(h.states()).toBe(1);
    h.close();
  });

  it("still dedupes a change that changes nothing", () => {
    const h = harness();
    h.change();
    expect(h.states()).toBe(1);
    h.close();
  });

  it("re-sends the full state every heartbeat, even when nothing changed", () => {
    const h = harness({ resendOnHeartbeat: true });
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(h.states()).toBe(2);
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(h.states()).toBe(3);
    h.close();
  });

  it("stops the heartbeat when the client goes away", () => {
    const h = harness({ resendOnHeartbeat: true });
    h.close();
    vi.advanceTimersByTime(HEARTBEAT_MS * 3);
    expect(h.states()).toBe(1);
  });
});

/**
 * Review item 15. /api/feedback/stream is documented as one event per change; an integration
 * that counts or logs events would read a resend every 25 s as a change every 25 s. The resend is
 * the dashboard's (spec 2.3), so the feedback stream keeps a plain comment heartbeat, which an
 * EventSource never surfaces and which still keeps proxies from closing the idle connection.
 */
describe("GET /api/feedback/stream heartbeat (the default)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends a comment ping, never a state event, when nothing changed", () => {
    const h = harness();
    vi.advanceTimersByTime(HEARTBEAT_MS * 2);
    expect(h.states()).toBe(1);
    expect(h.pings()).toBe(2);
    h.close();
  });

  it("still sends one event per real change", () => {
    const h = harness();
    h.live.healthMessage = "moved";
    h.change();
    h.change();
    expect(h.states()).toBe(2);
    h.close();
  });

  it("holds the ping too while the client is not reading", () => {
    const h = harness();
    h.res.writableNeedDrain = true;
    vi.advanceTimersByTime(HEARTBEAT_MS * 2);
    expect(h.pings()).toBe(0);
    h.close();
  });
});

/**
 * Review item 6. Grace mode ends a keyless stream with `res.end()`, but the heartbeat and the
 * change subscription used to keep running. A client that is reading closes at once, and the
 * close handler stopped them; a client that has stopped reading never closes, so the next write
 * landed after the end and the process exited on ERR_STREAM_WRITE_AFTER_END.
 */
describe("a stream cut, closed, or not being read", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stops writing once grace mode has ended a keyless stream, even if it never closes", () => {
    const h = harness({ tokenless: true });
    h.enforce();
    expect(h.res.writableEnded).toBe(true);

    h.live.healthMessage = "moved";
    expect(() => h.change()).not.toThrow();
    expect(() => vi.advanceTimersByTime(HEARTBEAT_MS * 3)).not.toThrow();
    expect(h.states()).toBe(1);
    // Torn down, not just muted: nothing is left subscribed to rebuild state for a dead stream.
    expect(h.listeners.size).toBe(0);
  });

  it("destroys the response after the cut, so a client that is not reading cannot hold it open", () => {
    // `end()` alone waits for the buffered frames to flush, which a stalled client never lets
    // happen: the socket and everything queued on it stay held (second review of #85).
    const h = harness({ tokenless: true });
    h.enforce();
    expect(h.res.writableEnded).toBe(true);
    expect(h.res.destroyed).toBe(true);
    expect(h.listeners.size).toBe(0);
  });

  it("tears down when the response closes, whichever side ended it", () => {
    const h = harness();
    h.resClose();
    expect(h.listeners.size).toBe(0);
    vi.advanceTimersByTime(HEARTBEAT_MS * 3);
    expect(h.states()).toBe(1);
  });

  it("writes nothing to a response that has already ended or been destroyed", () => {
    const h = harness();
    h.res.destroyed = true;
    h.live.healthMessage = "moved";
    h.change();
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(h.states()).toBe(1);
    h.close();
  });

  it("holds changes while the client is not reading, and sends only the latest once it drains", () => {
    // Queuing every change behind a client that reads nothing grows memory without bound (the
    // review measured 53.7 MB); the client only needs where things stand once it reads again.
    const h = harness();
    h.res.writableNeedDrain = true;
    for (const message of ["first", "second", "third"]) {
      h.live.healthMessage = message;
      h.change();
    }
    expect(h.states()).toBe(1);

    h.drain();
    expect(h.states()).toBe(2);
    expect(h.lastState().healthMessage).toBe("third");

    // A drain with nothing held sends nothing.
    h.res.writableNeedDrain = true;
    h.drain();
    expect(h.states()).toBe(2);
    h.close();
  });

  it("sends nothing on drain when the held changes came back to what the client already has", () => {
    const h = harness();
    h.res.writableNeedDrain = true;
    h.live.healthMessage = "moved";
    h.change();
    h.live.healthMessage = null;
    h.change();
    h.drain();
    expect(h.states()).toBe(1);
    h.close();
  });

  it("stops listening for drain once the stream is torn down", () => {
    const h = harness();
    h.res.writableNeedDrain = true;
    h.live.healthMessage = "moved";
    h.change();
    h.close();
    expect(h.drainListeners.size).toBe(0);
  });

  it("skips the heartbeat while the client is not reading, and resumes once it drains", () => {
    // Each heartbeat is a full state frame. Queuing one every 25 s for a client that reads
    // nothing grows the server's memory without bound and tells that client nothing.
    const h = harness({ resendOnHeartbeat: true });
    h.res.writableNeedDrain = true;
    vi.advanceTimersByTime(HEARTBEAT_MS * 2);
    expect(h.states()).toBe(1);

    h.res.writableNeedDrain = false;
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(h.states()).toBe(2);
    h.close();
  });
});

/**
 * Changes behind a client that has stopped reading, over a real socket. Each one used to be queued
 * on the response, so a paused reader grew the server's memory by one full state frame per change.
 */
describe("a stream whose client has paused (real socket)", () => {
  it("queues nothing per change while paused, and delivers the latest state when it reads again", async () => {
    const f = fakeContext();
    // Big enough that the first frame cannot fit in the kernel's socket buffers, so the response
    // reports `writableNeedDrain` while the client stays paused.
    f.live.healthMessage = "x".repeat(16 * 1024 * 1024);
    let captured: http.ServerResponse | null = null;
    const handler = streamHandler(f.ctx);
    const server = http.createServer((req, res) => {
      captured = res;
      res.on("error", () => {});
      handler(req as unknown as Request, res as unknown as Response);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as net.AddressInfo;
    const sock = net.connect(port, "127.0.0.1");
    sock.on("error", () => {});
    await new Promise<void>((r) => sock.once("connect", () => r()));
    sock.write(`GET /api/dashboard/stream HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
    sock.pause();
    try {
      await vi.waitFor(() => expect(captured?.writableNeedDrain).toBe(true));
      const held = captured!.writableLength;

      const MB = 1024 * 1024;
      for (let i = 0; i < 20; i++) {
        f.live.healthMessage = `${"y".repeat(MB)}#change-${i}#`;
        f.change();
      }
      // Twenty 1 MB changes, none of them queued behind the paused reader.
      expect(captured!.writableLength - held).toBeLessThan(MB);

      // The client reads again: it gets what it was sent first, then only the latest state.
      let received = "";
      sock.setEncoding("latin1");
      sock.on("data", (chunk: string) => {
        received += chunk;
      });
      sock.resume();
      await vi.waitFor(() => expect(received).toContain("#change-19#"), { timeout: 10_000 });
      expect(received.split("event: state").length - 1).toBe(2);
      expect(received).not.toContain("#change-18#");
    } finally {
      sock.destroy();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

/**
 * The same crash over a real socket: a client that connects and stops reading, so the frames back
 * up behind it and the response can never finish. Grace mode then ends the stream, and a change
 * arrives. Before the fix that change was written after the end.
 */
describe("a keyless stream whose client has stalled (real socket)", () => {
  it("ends without a write after the end", async () => {
    const f = fakeContext();
    // Big enough that the frame cannot fit in the kernel's socket buffers, so it backs up in the
    // response and the stream stays open after `end()` — the only state in which the crash shows.
    f.live.healthMessage = "x".repeat(16 * 1024 * 1024);
    const errors: Error[] = [];
    let captured: http.ServerResponse | null = null;
    const handler = streamHandler(f.ctx);
    const server = http.createServer((req, res) => {
      captured = res;
      // A listener turns Node's crash into something the test can assert on.
      res.on("error", (err) => errors.push(err));
      (req as unknown as Record<symbol, boolean>)[GRACE_RECORDED] = true;
      handler(req as unknown as Request, res as unknown as Response);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as net.AddressInfo;
    const sock = net.connect(port, "127.0.0.1");
    await new Promise<void>((r) => sock.once("connect", () => r()));
    sock.write(`GET /api/feedback/stream HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
    sock.pause();
    try {
      await vi.waitFor(() => expect(captured?.writableNeedDrain).toBe(true));

      f.enforce();
      f.live.healthMessage = "y".repeat(1024);
      f.change();
      await new Promise((r) => setTimeout(r, 50));

      expect(errors.map((e) => (e as NodeJS.ErrnoException).code)).toEqual([]);
      expect(f.listeners.size).toBe(0);
    } finally {
      sock.destroy();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("lets go of the socket and the frames queued on it once cut, though the client never reads", async () => {
    // The reviewer measured 16.8 MB held by one such client after the cut: `end()` waits for the
    // queue to flush, and a client that has stopped reading never lets it.
    const f = fakeContext();
    f.live.healthMessage = "x".repeat(16 * 1024 * 1024);
    let captured: http.ServerResponse | null = null;
    const handler = streamHandler(f.ctx);
    const server = http.createServer((req, res) => {
      captured = res;
      res.on("error", () => {});
      (req as unknown as Record<symbol, boolean>)[GRACE_RECORDED] = true;
      handler(req as unknown as Request, res as unknown as Response);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as net.AddressInfo;
    const connections = () =>
      new Promise<number>((r, j) => server.getConnections((err, n) => (err ? j(err) : r(n))));
    const sock = net.connect(port, "127.0.0.1");
    sock.on("error", () => {});
    await new Promise<void>((r) => sock.once("connect", () => r()));
    sock.write(`GET /api/feedback/stream HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
    sock.pause();
    try {
      await vi.waitFor(() => expect(captured?.writableNeedDrain).toBe(true));
      expect(await connections()).toBe(1);

      f.enforce();

      // The client is still connected and still not reading; the server has let go regardless.
      await vi.waitFor(async () => expect(await connections()).toBe(0));
      expect(captured!.destroyed).toBe(true);
    } finally {
      sock.destroy();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

/**
 * Fourth review of #124, item 5: on a hosted install the session check is awaited before the
 * handler runs, and the client can leave meanwhile. Its 'close' has fired already, so nothing would
 * ever stop what the handler starts: the watcher counted as someone watching for good.
 */
describe("GET /api/dashboard/stream, client gone before the handler runs", () => {
  it("starts nothing: no watcher, no subscription", async () => {
    const f = fakeContext();
    const fills = new FillRequests(f.ctx.events as never);
    (f.ctx as unknown as { fills: unknown }).fills = fills;
    let pass: () => void = () => {};
    let arrived: () => void = () => {};
    const reached = new Promise<void>((r) => (arrived = r));
    let gone: () => void = () => {};
    const left = new Promise<void>((r) => (gone = r));
    let ran = false;
    const app = express();
    app.get(
      "/stream",
      (_req, res, next) => {
        res.on("close", () => gone());
        pass = () => next();
        arrived();
      },
      (req, res) => {
        streamHandler(f.ctx, { dashboard: true, resendOnHeartbeat: true })(req, res);
        ran = true;
      },
    );
    const server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const client = http.get({ port: (server.address() as net.AddressInfo).port, host: "127.0.0.1", path: "/stream?visible=1" });
    client.on("error", () => {});
    await reached;
    client.destroy();
    await left;
    pass();
    expect(ran).toBe(true);
    expect(fills.watched()).toBe(false);
    expect(f.listeners.size).toBe(0);
    await new Promise<void>((r) => server.close(() => r()));
  });
});

/** Fourth review of #124, item 3: which streams are counted only for a lease. */
describe("GET /api/dashboard/stream, how long it counts as watched", () => {
  function open(query: Record<string, string>) {
    let now = 1_000_000;
    const f = fakeContext();
    const fills = new FillRequests(f.ctx.events as never, () => now);
    (f.ctx as unknown as { fills: unknown }).fills = fills;
    const closers: Array<() => void> = [];
    const on = (event: string, fn: () => void) => void (event === "close" && closers.push(fn));
    const res = { writableEnded: false, destroyed: false, writeHead() {}, write: () => true, end() {}, on, off() {} };
    streamHandler(f.ctx, { dashboard: true })({ headers: {}, query, on } as unknown as Request, res as unknown as Response);
    return { fills, tick: (ms: number) => void (now += ms), close: () => closers.forEach((fn) => fn()) };
  }

  it("counts a page that says it is visible for the lease, unless it opens a new stream", () => {
    const h = open({ visible: "1" });
    h.tick(FILL_STREAM_LEASE_MS - 1);
    expect(h.fills.watched()).toBe(true);
    h.tick(1);
    expect(h.fills.watched()).toBe(false);
    h.close();
  });

  it("keeps counting an older page, which says nothing and renews nothing, until it closes", () => {
    const h = open({});
    h.tick(FILL_STREAM_LEASE_MS * 10);
    expect(h.fills.watched()).toBe(true);
    h.close();
    expect(h.fills.watched()).toBe(false);
  });
});
