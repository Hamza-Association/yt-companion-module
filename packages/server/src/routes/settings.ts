import { Router } from "express";
import { z } from "zod";
import type { AppContext } from "./context.js";
import {
  DEFAULT_TIE_WINDOW_MINUTES,
  TIE_WINDOW_MINUTES,
  defaultSettingsSchema,
  sharedKeyPolicySchema,
  type DefaultSettings,
} from "../storage/schema.js";
import { privacy } from "./fields.js";
import { AppError, toErrorBody } from "../core/errors.js";
import { patchRecord } from "./patchRecord.js";

/** Each field's rule, stated once so the PUT and the PATCH cannot validate differently. */
const fields = {
  defaultCategory: z.string().min(1).nullable(),
  defaultStreamBoundId: z.string().min(1).nullable(),
  defaultPrivacy: privacy("defaultPrivacy"),
  tieWindowMinutes: z.literal(TIE_WINDOW_MINUTES, {
    error: `tieWindowMinutes must be one of ${TIE_WINDOW_MINUTES.join(", ")}.`,
  }),
  sharedKeyPolicy: z.enum(sharedKeyPolicySchema.options, { error: "sharedKeyPolicy must be soonest or refuse." }),
};

const body = z.object({
  defaultCategory: fields.defaultCategory.default(null),
  defaultStreamBoundId: fields.defaultStreamBoundId.default(null),
  defaultPrivacy: fields.defaultPrivacy.default("public"),
  tieWindowMinutes: fields.tieWindowMinutes.default(DEFAULT_TIE_WINDOW_MINUTES),
  sharedKeyPolicy: fields.sharedKeyPolicy.default("soonest"),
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
   * Replaces the whole record: a field left out resets (to null, or to its default: public, 30
   * minutes, use the soonest). Kept as it is for the callers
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
   * Changes only the fields sent; a field left out keeps its value, and `null` clears one.
   * Answers with the full record — see patchRecord for what keeps it safe.
   */
  router.patch(
    "/",
    patchRecord<DefaultSettings>(ctx, {
      body: patchBody,
      read: (s) => s.defaults,
      write: (s, next) => {
        s.defaults = defaultSettingsSchema.parse(next);
      },
      labels: { changed: "changed the settings", unchanged: "saved the settings with no changes" },
    }),
  );

  return router;
}
