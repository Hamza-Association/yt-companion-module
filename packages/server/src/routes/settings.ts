import { Router } from "express";
import { z } from "zod";
import type { AppContext } from "./context.js";
import { defaultSettingsSchema, type DefaultSettings } from "../storage/schema.js";
import { AppError, toErrorBody } from "../core/errors.js";
import { applyPatch } from "../core/applyPatch.js";
import { noteAudit } from "../audit/middleware.js";

/** Each field's rule, stated once so the PUT and the PATCH cannot validate differently. */
const fields = {
  defaultCategory: z.string().min(1).nullable(),
  defaultStreamBoundId: z.string().min(1).nullable(),
};

const body = z.object({
  defaultCategory: fields.defaultCategory.default(null),
  defaultStreamBoundId: fields.defaultStreamBoundId.default(null),
});

/**
 * The PATCH body: the same rules, every field optional, and no defaults. Not `body.partial()` —
 * Zod 4 applies a default even inside an optional, so that schema hands back `null` for every
 * field left out, which is the blanking the PATCH exists to prevent. Strict, so a misspelt field
 * is a 400 rather than a 200 for a save that changed nothing.
 */
const patchBody = z.strictObject(fields).partial();

/** App-level default settings (PRD §3.1, §8.2). */
export function settingsRouter(ctx: AppContext): Router {
  const router = Router();

  router.get("/", (_req, res) => {
    res.json(ctx.store.get().defaults);
  });

  /**
   * Replaces the whole record: a field left out resets to null. Kept as it is for the callers
   * that already use it — prefer PATCH, which changes only the fields sent and so cannot write a
   * stale copy of the rest back over another tab's save.
   */
  router.put("/", async (req, res) => {
    try {
      const defaults = defaultSettingsSchema.parse(body.parse(req.body));
      await ctx.store.update((s) => {
        s.defaults = defaults;
      });
      res.json(defaults);
    } catch (err) {
      if (err instanceof z.ZodError) {
        res.status(400).json(toErrorBody(new AppError("INVALID_REQUEST", err.issues[0]?.message)));
        return;
      }
      res.status(400).json(toErrorBody(err));
    }
  });

  /**
   * Changes only the fields sent; a field left out keeps its value, and `null` clears one. The
   * whole request is validated before anything is written, so an invalid field saves nothing.
   * Answers with the full record as saved.
   */
  router.patch("/", async (req, res) => {
    try {
      const patch = patchBody.parse(req.body);
      let changed: Partial<DefaultSettings> = {};
      // Merged inside the write, against the record as it stands then — not as this request
      // found it — so a save queued behind another tab's lands on top of it, not instead of it.
      const saved = await ctx.store.update((s) => {
        const merged = applyPatch(s.defaults, patch);
        changed = merged.changed;
        s.defaults = defaultSettingsSchema.parse(merged.next);
      });
      const moved = Object.keys(changed).length > 0;
      noteAudit(req, {
        action: moved ? "changed the settings" : "saved the settings with no changes",
        notable: false,
        body: changed,
      });
      res.json(saved.defaults);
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
