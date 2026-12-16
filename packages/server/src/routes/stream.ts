import type { Request, Response } from "express";
import type { AppContext } from "./context.js";
import { buildDashboardState, changeSignature } from "../core/snapshot.js";
import { admittedTokenless } from "../auth/actor.js";
import { visibleFromQuery } from "../core/fillRequests.js";
import { FILL_STREAM_LEASE_MS } from "@app/shared";

export const HEARTBEAT_MS = 25000;

export interface StreamOptions {
  /**
   * Fill each heartbeat with the full state, changed or not, instead of a comment ping. For the
   * dashboard's stream only — see {@link streamHandler}.
   */
  resendOnHeartbeat?: boolean;
  /**
   * A dashboard holds this stream, so it pops a fill request: counted while open (caveat rules,
   * 2026-12-15). Not the integrations' /api/feedback/stream.
   */
  dashboard?: boolean;
}

/**
 * Server-Sent Events stream of state changes (PRD feature: push instead of poll). Emits an
 * initial `state` event on connect, then one on every meaningful change — so the dashboard
 * (and any custom integration) reacts instantly instead of polling every 5s.
 *
 * Every {@link HEARTBEAT_MS} it writes a heartbeat, which keeps intermediary proxies from closing
 * the idle connection. By default that is a comment ping, which an EventSource never surfaces:
 * /api/feedback/stream is documented as one event per change, and an integration counting events
 * would read a resend as a change every 25 s.
 *
 * With `resendOnHeartbeat` (the dashboard's /api/dashboard/stream) the heartbeat re-sends the full
 * state instead, exactly as the WebSocket does. A page cannot observe a comment: on this fallback
 * a dashboard could not tell a quiet channel from a dead server, so it showed old state as current
 * (spec 2.3). With the resend, two missed heartbeats mean the picture may be old, whichever
 * transport carried it.
 */
export function streamHandler(ctx: AppContext, opts: StreamOptions = {}) {
  return (req: Request, res: Response): void => {
    // Nothing may be written once the response has ended or its socket is gone. Node reports a
    // write after `end()` as an 'error' on the response, and with no listener that exits the
    // process: the heartbeat or a change landing after a grace-mode cut did exactly that.
    const gone = (): boolean => res.writableEnded || res.destroyed;
    // The client left while the guards ahead of this handler were awaiting the session check. Its
    // 'close' has fired already, so nothing below would ever be torn down: the heartbeat, the
    // subscription, and a watcher counted for good (fourth review of #124, item 5).
    if (gone()) return;

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      // Disable proxy buffering (nginx) so events flush immediately.
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders?.();

    let lastSignature: string | null = null;
    // A change arrived while the client was not reading, and has not been sent.
    let held = false;
    // `force` re-delivers the current state even when unchanged — the resending heartbeat.
    const send = (force = false): void => {
      if (gone()) return;
      // A client that has stopped reading gets no new frame until it drains: each one is a full
      // state, and queuing one per change behind a paused reader grew the server's memory without
      // bound (53.7 MB in the review). It needs only where things stand once it reads again, so the
      // change is noted and the latest state goes out on 'drain'.
      if (res.writableNeedDrain) {
        held = true;
        return;
      }
      const state = buildDashboardState(ctx.store, ctx.cache, ctx.runner, ctx.quota, ctx.fills);
      const signature = changeSignature(state);
      if (!force && signature === lastSignature) return;
      lastSignature = signature;
      res.write(`event: state\ndata: ${JSON.stringify(state)}\n\n`);
    };
    // Built when the client catches up, not when the change happened, so it is the latest state;
    // deduped like any change, so changes that came back to what the client has send nothing.
    const sendHeld = (): void => {
      if (!held) return;
      held = false;
      send();
    };
    res.on("drain", sendHeld);

    send();
    // onChange passes no args, so real changes stay deduped by signature.
    const unsubscribe = ctx.events.onChange(() => send());
    const heartbeat = setInterval(() => {
      // A client that has stopped reading is skipped until it drains, for the same reason a
      // change is held: a frame every 25 s behind a stalled socket only grows memory. Not marked
      // as held either: a heartbeat is no news, and the next one follows the drain anyway.
      if (gone() || res.writableNeedDrain) return;
      if (opts.resendOnHeartbeat) send(true);
      else res.write(": ping\n\n");
    }, HEARTBEAT_MS);

    // Stops everything that writes. Run before ending the response and on any close, because a
    // client that has stopped reading never closes: its socket holds the unflushed frames, so the
    // close handler alone would leave the timer and the subscription writing into an ended stream.
    let stopWatchingGrace: (() => void) | null = null;
    // Visible or not, as the page says on connect (`?visible=0`); the page reopens the stream when
    // that changes, since an event stream carries nothing back (third review of #124, item 3).
    // Nothing to answer a ping with either, so it counts for a lease, which the page renews by
    // opening a new stream. A page that says nothing about visibility is an older one, which does
    // not know to renew: it counts until it closes, as before.
    const watcher = opts.dashboard
      ? ctx.fills.watch(visibleFromQuery(req.query.visible), req.query.visible === undefined ? undefined : FILL_STREAM_LEASE_MS)
      : null;
    const teardown = (): void => {
      clearInterval(heartbeat);
      unsubscribe();
      res.off("drain", sendHeld);
      stopWatchingGrace?.();
      watcher?.release();
    };

    // A stream admitted with no key, under grace mode, is ended the moment the key requirement is
    // turned on (issue 049). The guard runs once, at connect; without this a keyless integration
    // that connected in July would still be reading state in September, and the switch that
    // promised "stops working at once" would have stopped nothing that was already running.
    // `end()` alone only finishes once the queued frames flush, which a client that has stopped
    // reading never allows, so the socket and everything on it would stay held. `destroy()` lets go
    // of both; the client is being cut off, so what it never read is not owed to it.
    if (admittedTokenless(req)) {
      stopWatchingGrace = ctx.auth.grace.onEnforced(() => {
        teardown();
        res.end();
        res.destroy();
      });
    }

    // The response's own close fires however it ended: the client went away, or it was ended here
    // and finished. The request's close is kept as well; teardown is safe to run twice.
    res.on("close", teardown);
    req.on("close", () => {
      teardown();
      if (!gone()) res.end();
    });
  };
}
