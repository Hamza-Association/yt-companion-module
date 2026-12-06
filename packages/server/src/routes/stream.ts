import type { Request, Response } from "express";
import type { AppContext } from "./context.js";
import { buildDashboardState, changeSignature } from "../core/snapshot.js";
import { admittedTokenless } from "../auth/actor.js";

export const HEARTBEAT_MS = 25000;

/**
 * Server-Sent Events stream of state changes (PRD feature: push instead of poll). Emits an
 * initial `state` event on connect, then one on every meaningful change — so the dashboard
 * (and any custom integration) reacts instantly instead of polling every 5s.
 *
 * Every {@link HEARTBEAT_MS} it also re-sends the full state, changed or not, exactly as the
 * WebSocket does. A comment ping used to fill that slot, and a page cannot observe a comment: on
 * this fallback a dashboard could not tell a quiet channel from a dead server, so it showed old
 * state as current (spec 2.3). With the resend, two missed heartbeats mean the picture may be
 * old, whichever transport carried it. It also keeps intermediary proxies from closing the idle
 * connection, which is what the ping was for.
 */
export function streamHandler(ctx: AppContext) {
  return (req: Request, res: Response): void => {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      // Disable proxy buffering (nginx) so events flush immediately.
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders?.();

    let lastSignature: string | null = null;
    // `force` re-delivers the current state even when unchanged — the heartbeat (see above).
    const send = (force = false): void => {
      const state = buildDashboardState(ctx.store, ctx.cache, ctx.runner, ctx.quota, ctx.fills);
      const signature = changeSignature(state);
      if (!force && signature === lastSignature) return;
      lastSignature = signature;
      res.write(`event: state\ndata: ${JSON.stringify(state)}\n\n`);
    };

    send();
    // onChange passes no args, so real changes stay deduped by signature.
    const unsubscribe = ctx.events.onChange(() => send());
    const heartbeat = setInterval(() => send(true), HEARTBEAT_MS);

    // A stream admitted with no key, under grace mode, is ended the moment the key requirement is
    // turned on (issue 049). The guard runs once, at connect; without this a keyless integration
    // that connected in July would still be reading state in September, and the switch that
    // promised "stops working at once" would have stopped nothing that was already running.
    const stopWatchingGrace = admittedTokenless(req)
      ? ctx.auth.grace.onEnforced(() => res.end())
      : null;

    req.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
      stopWatchingGrace?.();
      res.end();
    });
  };
}
