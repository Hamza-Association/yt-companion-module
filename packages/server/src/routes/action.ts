import { Router } from "express";
import { z } from "zod";
import type { AppContext } from "./context.js";
import { AppError, toErrorBody } from "../core/errors.js";
import { buildDashboardState } from "../core/snapshot.js";
import { nonEmptyText, privacy, requiredText, templateVars, text } from "./fields.js";
import type { MetadataPayload } from "../core/resolve.js";

// Companion sends these, so each field carries a short message of its own — see ./fields.ts.
const presetBody = z.object({
  presetId: requiredText("presetId"),
  // Optional fill-in values for `{name}` template variables (PRD §4).
  vars: templateVars().optional(),
});

const updateBody = z.object({
  title: requiredText("title"),
  description: text("description").optional(),
  privacyStatus: privacy("privacyStatus").optional(),
  category: nonEmptyText("category").nullable().optional(),
  streamBoundId: nonEmptyText("streamBoundId").nullable().optional(),
});

// `status` sets an explicit privacy; omit it (or pass mode:"toggle") to flip private<->public.
const privacyBody = z.object({
  status: privacy("status").optional(),
  mode: z.literal("toggle", { error: 'mode can only be "toggle".' }).optional(),
});

/**
 * Action endpoints (PRD §5.3). All ALWAYS return HTTP 200 with success/error in the body
 * (PRD §7), so Companion's HTTP module never has to branch on status codes.
 */
export function actionRouter(ctx: AppContext): Router {
  const router = Router();

  router.post("/preset", async (req, res) => {
    try {
      const { presetId, vars } = presetBody.parse(req.body);
      const result = await ctx.runner.runPreset(presetId, vars);
      res.json({ success: true, ...result });
    } catch (err) {
      res.json(handle(err));
    }
  });

  router.post("/update", async (req, res) => {
    try {
      const parsed = updateBody.parse(req.body);
      const payload: MetadataPayload = parsed;
      const result = await ctx.runner.runUpdate(payload);
      res.json({ success: true, ...result });
    } catch (err) {
      res.json(handle(err));
    }
  });

  router.post("/privacy", async (req, res) => {
    try {
      const { status } = privacyBody.parse(req.body);
      const result = await ctx.runner.runPrivacy({ status });
      res.json({ success: true, ...result });
    } catch (err) {
      res.json(handle(err));
    }
  });

  router.post("/undo", async (_req, res) => {
    try {
      const result = await ctx.runner.runUndo();
      res.json({ success: true, ...result });
    } catch (err) {
      res.json(handle(err));
    }
  });

  router.post("/refresh", async (_req, res) => {
    try {
      if (!ctx.store.get().service.apiEnabled) throw new AppError("SERVICE_DISABLED");
      // force: this route is an explicit "look again now" — the dashboard's Re-check button after
      // the operator deleted a stray broadcast. Joining a refresh that started before the deletion
      // would answer from a stale read and report the fix as unfixed.
      await ctx.cache.refresh({ force: true });
      // Respond with the same fully-assembled dashboard state the state route, SSE, and webhook
      // produce — never the raw cache snapshot, which carries no quota/undo/busy/apiEnabled/label
      // and would make the client blank those fields until the next background push (PRD-10 §1).
      res.json({
        success: true,
        ...buildDashboardState(ctx.store, ctx.cache, ctx.runner, ctx.quota, ctx.fills),
      });
    } catch (err) {
      res.json(handle(err));
    }
  });

  return router;
}

function handle(err: unknown) {
  if (err instanceof z.ZodError) {
    return toErrorBody(new AppError("INVALID_REQUEST", err.issues[0]?.message));
  }
  return toErrorBody(err);
}
