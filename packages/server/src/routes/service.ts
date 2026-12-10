import { Router } from "express";
import { z } from "zod";
import type { AppContext } from "./context.js";
import { AppError, toErrorBody } from "../core/errors.js";
import { noteAudit, sentFrom } from "../audit/middleware.js";

// Companion sends this (its API switch action), so the field says what it takes — see ./fields.ts.
const body = z.object({ apiEnabled: z.boolean({ error: "apiEnabled must be true or false." }) });

/**
 * Master API switch (dashboard kill-switch). When off, the middleware makes no YouTube calls
 * at all — the background poll idles and every action is rejected — so an idle service (with
 * Companion still polling) stops burning quota. Flip it back on to resume.
 */
export function serviceRouter(ctx: AppContext): Router {
  const router = Router();

  router.get("/", (_req, res) => {
    res.json(ctx.store.get().service);
  });

  router.put("/", async (req, res) => {
    try {
      const { apiEnabled } = body.parse(req.body);
      const was = ctx.store.get().service.apiEnabled;
      await ctx.store.update((s) => {
        s.service = { apiEnabled };
      });
      // Turning the API back on: warm the cache right away so status isn't stale.
      if (apiEnabled && !was) void ctx.cache.refresh();
      // Said on /activity, and named in the audit log with where it came from: on a desktop
      // install with no accounts the actor is anonymous either way (tester report 4, item 5).
      if (apiEnabled !== was) {
        const from = sentFrom(ctx.auth, req);
        ctx.logger.push({
          level: apiEnabled ? "info" : "warn",
          category: "system",
          code: null,
          message: apiEnabled
            ? `YouTube API switched on from ${from}.`
            : `YouTube API switched off from ${from}. Nothing is sent to YouTube until it is on again.`,
        });
        noteAudit(req, { action: `switched the YouTube API ${apiEnabled ? "on" : "off"} (from ${from})`, notable: true });
      }
      res.json(ctx.store.get().service);
    } catch (err) {
      if (err instanceof z.ZodError) {
        res.status(400).json(toErrorBody(new AppError("INVALID_REQUEST", err.issues[0]?.message)));
        return;
      }
      res.status(400).json(toErrorBody(err));
    }
  });

  return router;
}
