import { WebSocketServer, type WebSocket } from "ws";
import type { Server } from "node:http";
import type { AppContext } from "./context.js";
import { buildDashboardState, changeSignature } from "../core/snapshot.js";
import { readBearer } from "../auth/actor.js";
import { visibilityFrame, visibleFromQuery } from "../core/fillRequests.js";

const HEARTBEAT_MS = 25000;

/** A live socket, tagged with the device token that opened it (null for a session or a
 * tokenless grace-mode caller) so revocation can find it. `tokenless` is the other half: true only
 * for a socket admitted with no credential under grace mode, so turning the key requirement on can
 * tell it from a session's socket and cut it. */
type SocketWithToken = WebSocket & { deviceTokenId?: string | null; tokenless?: boolean };

/**
 * The upgrade table, and who may reach each entry (issue 044).
 *
 * A WebSocket never runs express middleware: the upgrade is served straight off the HTTP server,
 * so the `/api/dashboard` prefix guard in app.ts cannot see it. The guard is therefore repeated
 * here, from this table — and the audit in `guard.integration.test.ts` walks it, so a socket added
 * without a stated answer fails CI rather than shipping open.
 *
 * Both bases upgrade to the same push stream, matching the by-caller /api/action (Companion) and
 * /api/dashboard/action (dashboard) mounting — both intentional.
 */
export const WS_ROUTES: ReadonlyArray<{
  path: string;
  /** `session` refuses an anonymous caller outright; `companion` defers to grace mode. */
  guard: "session" | "companion";
  /** Whether an anonymous caller is refused *today*, which is what the audit probes. */
  guarded: boolean;
  why: string;
}> = [
  {
    path: "/api/feedback/ws",
    guard: "companion",
    guarded: false,
    why:
      "Companion-facing, exactly as /api/feedback is. Guarding the *handshake* is the point of " +
      "issue 047 — the module uses both HTTP and this socket, so checking one is checking " +
      "nothing — but the module carries no token until issue 048, so a tokenless handshake is " +
      "still accepted and recorded while grace mode is on. Issue 049 put that on a switch: with " +
      "the key requirement turned on, a tokenless handshake is refused and the sockets already " +
      "admitted without one are dropped.",
  },
  {
    path: "/api/dashboard/ws",
    guard: "session",
    guarded: true,
    why: "Browser-facing: it streams the full dashboard state, so it answers to a credential only.",
  },
];

const WS_PATHS = new Map(WS_ROUTES.map((r) => [r.path, r]));

/**
 * WebSocket push of state changes — Bitfocus Companion's WebSocket module prefers this over
 * SSE. Mirrors the SSE stream exactly: a `state` frame on connect, then one per meaningful
 * change (deduped by changeSignature). SSE (/api/feedback/stream) and 5s polling stay
 * available; this is an additional transport, not a replacement.
 *
 * Frame shape: `{ "event": "state", "state": {…} }` — same envelope the change webhook uses.
 */
export function attachStateSocket(server: Server, ctx: AppContext): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (req, socket, head) => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    const route = WS_PATHS.get(pathname);
    if (!route) {
      // No other upgrade handler on this server — close unknown upgrades rather than leak them.
      socket.destroy();
      return;
    }
    const refuse = (): void => {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
    };
    // Before credentials, and whether or not this deployment has any: a browser attaches `Origin`
    // to every WebSocket handshake and applies no same-origin policy to it, so without this any
    // web page could open the socket and read live state (see auth/crossSite.ts). The Companion
    // module's handshake carries no `Origin` and is not affected.
    if (!ctx.auth.crossSite.admitsUpgrade(req)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    // Node hands the socket over with no 'error' listener, and a client that resets the connection
    // while the checks below are awaited raises one: unhandled, it exits the process (fourth review
    // of #124, item 5). ws puts its own in place at the handshake, so this one ends there. A client
    // gone by then is caught by ws too: it destroys the socket and no connection is made.
    const onHandshakeError = (): void => void socket.destroy();
    socket.on("error", onHandshakeError);
    void (async () => {
      // The express guard cannot run here, so the same question is asked directly — and it is
      // asked of the *handshake headers*, cookie and bearer alike (issue 047). The module speaks
      // both HTTP and this socket, so a token checked on one and not the other guards nothing.
      // Pass-through on a deployment with no accounts, exactly as `requireSession()` is.
      let deviceTokenId: string | null = null;
      let tokenless = false;
      if (ctx.auth.required) {
        const caller = await ctx.auth.callerOfHeaders({
          cookie: req.headers.cookie,
          authorization: req.headers.authorization,
        });
        if (caller?.kind === "device") deviceTokenId = caller.token.id;
        if (!caller) {
          if (route.guard === "session") {
            refuse();
            return;
          }
          // Companion-facing and tokenless. Same answers as the HTTP guard: a token that was
          // presented and rejected — revoked, expired, mistyped — is refused whatever grace mode
          // says, or a revoked box would simply reconnect the moment the 4401 below cut it.
          // Silence, meanwhile, is what grace mode covers: admitted, and recorded.
          if (readBearer(req.headers.authorization) || ctx.auth.grace.enforcing) {
            refuse();
            return;
          }
          tokenless = true;
          // Reached by a cross-site page only while the guard is switched off. Admitted and
          // dropped like any keyless socket, but not counted as a keyless Companion machine —
          // see requireCompanion.
          if (!ctx.auth.crossSite.fromAnotherSite(req)) {
            await ctx.auth.grace.recordTokenless({
              client: req.headers["user-agent"] ?? null,
              from: req.socket.remoteAddress ?? null,
              route: pathname,
            });
          }
        }
      }
      if (socket.destroyed) return;
      socket.off("error", onHandshakeError);
      wss.handleUpgrade(req, socket, head, (ws) => {
        // Carried onto the socket so revoking the token can find and drop it. A revocation that
        // only takes effect on the next *request* never takes effect at all on a Companion box,
        // which opens one socket and holds it for weeks.
        (ws as SocketWithToken).deviceTokenId = deviceTokenId;
        (ws as SocketWithToken).tokenless = tokenless;
        wss.emit("connection", ws, req);
      });
    })().catch(() => socket.destroy());
  });

  // Cut every socket a revoked token opened. Nothing else about the connection changes: sockets
  // held by a session, or admitted tokenless under grace mode, are none of this revocation's
  // business.
  const stopWatching = ctx.auth.onDeviceRevoked((tokenId) => {
    for (const client of wss.clients) {
      if ((client as SocketWithToken).deviceTokenId === tokenId) client.close(4401, "revoked");
    }
  });
  // Cut every socket admitted *without* a key the moment the key requirement is turned on
  // (issue 049). Same reasoning as the revocation watcher above, and the same necessity: the
  // handshake guard runs once, so a Companion box that connected keyless in July would otherwise
  // keep streaming state for weeks after the switch, while the dashboard said it had stopped.
  // Sockets held by a session or a device token are unaffected — they have a credential.
  const stopWatchingGrace = ctx.auth.grace.onEnforced(() => {
    for (const client of wss.clients) {
      if ((client as SocketWithToken).tokenless) client.close(4401, "key required");
    }
  });
  wss.on("close", () => {
    stopWatching();
    stopWatchingGrace();
  });

  wss.on("connection", (ws: WebSocket, req: import("node:http").IncomingMessage) => {
    // A dashboard's socket is one that pops a fill request; Companion's is not (caveat rules).
    const dashboard = new URL(req?.url ?? "/", "http://localhost").pathname === "/api/dashboard/ws";
    // Visible or not, as the page says on connect (`?visible=0`) and in `{ "visible": bool }`
    // frames after: a hidden page shows no fill popup (third review of #124, item 3).
    const watcher = dashboard ? ctx.fills.watch(visibleFromQuery(new URL(req?.url ?? "/", "http://localhost").searchParams.get("visible"))) : null;
    let lastSignature: string | null = null;
    // `force` re-delivers the current state even when unchanged — used for resync (inbound
    // request or periodic heartbeat) so a button added after connect isn't stuck blank
    // waiting for the next real change.
    const send = (force = false): void => {
      if (ws.readyState !== ws.OPEN) return;
      const state = buildDashboardState(ctx.store, ctx.cache, ctx.runner, ctx.quota, ctx.fills);
      const signature = changeSignature(state);
      if (!force && signature === lastSignature) return;
      lastSignature = signature;
      ws.send(JSON.stringify({ event: "state", state }));
    };

    send();
    // onChange passes no args, so real changes stay deduped by signature.
    const unsubscribe = ctx.events.onChange(send);
    // A client whose network died sends no close frame, so its socket looks open until TCP gives
    // up, minutes later. Every WebSocket client answers a ping on its own (RFC 6455 §5.5.2: the
    // browser, and Companion's module through ws), so one that has not by the next heartbeat is
    // cut, which ends its watcher too (fourth review of #124, item 3). Any frame it sends counts.
    let answered = true;
    ws.on("pong", () => {
      answered = true;
    });
    // Any inbound frame is a resync request (Companion "send message" action, generic text or
    // hex — content is ignored): a button configured after connect can pull current state on
    // demand instead of waiting for a state change to reach it.
    ws.on("message", (data) => {
      answered = true;
      const visible = watcher ? visibilityFrame(data) : null;
      if (visible !== null) watcher!.setVisible(visible);
      send(true);
    });
    // Ping keeps intermediaries from dropping an idle socket; the client pongs automatically.
    // The forced resend on the same cadence re-delivers full state so a newly configured
    // button converges within one interval even with no state change and no manual pull.
    const heartbeat = setInterval(() => {
      if (ws.readyState !== ws.OPEN) return;
      if (!answered) {
        // Not close(): that waits for an answer this client is not giving.
        ws.terminate();
        return;
      }
      answered = false;
      ws.ping();
      send(true);
    }, HEARTBEAT_MS);

    const teardown = (): void => {
      clearInterval(heartbeat);
      unsubscribe();
      watcher?.release();
    };
    ws.on("close", teardown);
    ws.on("error", teardown);
  });

  return wss;
}

/** "Service restart" (RFC 6455 §7.4.1, IANA registry): the server is going away and coming back. */
export const RESTART_CLOSE_CODE = 1012;

/** How long a client gets to answer the close before it is cut. */
const CLOSE_GRACE_MS = 1000;

/**
 * Closes every push socket, then the push server.
 *
 * `WebSocketServer.close()` alone leaves the clients connected (ws 8: "Existing connections are not
 * closed automatically"), and an HTTP server's closeAllConnections() does not reach a socket that
 * was upgraded. So a shutdown that relied on those two never finished while Companion was
 * connected: the desktop app never exited, and the old process kept the socket and its 25 s
 * frames, which Companion read as a healthy link (tester report 4). Each client is told the server
 * is restarting, so the module shows the link down and reconnects; one that does not answer
 * within `graceMs` is terminated.
 */
export async function closeStateSocket(wss: WebSocketServer, graceMs = CLOSE_GRACE_MS): Promise<void> {
  const clients = [...wss.clients];
  const answered = Promise.all(
    clients.map(
      (client) =>
        new Promise<void>((resolve) => {
          if (client.readyState === client.CLOSED) return resolve();
          client.once("close", () => resolve());
        }),
    ),
  );
  for (const client of clients) client.close(RESTART_CLOSE_CODE, "server restarting");
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, graceMs);
  });
  await Promise.race([answered, deadline]);
  clearTimeout(timer);
  for (const client of wss.clients) client.terminate();
  // Resolves either way: the callback gets an error only when the server was already closed.
  await new Promise<void>((resolve) => wss.close(() => resolve()));
}

/**
 * Shuts an HTTP server and its push socket down, and resolves once both are closed. Safe to run on
 * a server that is already closed.
 */
export async function closeServer(
  server: Server,
  wss: WebSocketServer | null,
  { graceMs = CLOSE_GRACE_MS }: { graceMs?: number } = {},
): Promise<void> {
  // Stop accepting connections first; the callback runs once every connection has gone.
  const closed = new Promise<void>((resolve) => server.close(() => resolve()));
  // Idle keep-alives and open requests (an SSE stream) — every HTTP connection, but no upgraded one.
  server.closeAllConnections();
  if (wss) await closeStateSocket(wss, graceMs);
  await closed;
}
