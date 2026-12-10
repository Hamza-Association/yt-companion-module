import { Router } from "express";
import { isolate } from "@app/shared";
import type { AppContext } from "./context.js";
import { noteAudit, sentFrom } from "../audit/middleware.js";

/**
 * The go-live latch's Disarm (tester report 4, item 2). A preset or update applied while nothing
 * is on air is kept for six hours and re-applied to the broadcast YouTube starts on that key; the
 * only way to drop it used to be editing store.json. `DELETE /` clears it, says so on /activity and
 * is recorded with the broadcast it was waiting for. Nothing is written to YouTube.
 */
export function latchRouter(ctx: AppContext): Router {
  const router = Router();

  router.delete("/", async (req, res, next) => {
    try {
      const pending = ctx.store.get().cache.pendingMetadata;
      if (!pending) {
        // Nothing changed, and the audit log says so rather than recording a disarm.
        noteAudit(req, { action: "found nothing waiting to disarm" });
        res.json({ disarmed: false });
        return;
      }
      await ctx.cache.setPendingMetadata(null);
      const title = pending.payload.title;
      ctx.logger.push({
        level: "info",
        category: "action",
        code: null,
        message: `Disarmed: ${title ? `“${isolate(title)}”` : "the waiting change"} will not be applied when a broadcast goes live (from ${sentFrom(ctx.auth, req)}).`,
      });
      noteAudit(req, { target: pending.targetId, targetTitle: title ?? null });
      res.json({ disarmed: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
