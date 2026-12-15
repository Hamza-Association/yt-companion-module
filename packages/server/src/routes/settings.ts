import { Router, type RequestHandler } from "express";
import { z } from "zod";
import type { AppContext } from "./context.js";
import {
  LATENCY_PREFERENCES,
  TIE_WINDOW_MINUTES,
  defaultSettingsSchema,
  reuseWindowMinutesSchema,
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
  /** Null sends nothing at insert, so YouTube's own default applies. */
  latencyPreference: z
    .enum(LATENCY_PREFERENCES, { error: `latencyPreference must be one of ${LATENCY_PREFERENCES.join(", ")}, or null.` })
    .nullable(),
  /** The reuse window for a preset press, in whole minutes (shared/presetPress.ts). */
  reuseWindowMinutes: reuseWindowMinutesSchema,
};

/**
 * The PUT body. The first two fields replace as they always did (left out is null). The ones
 * added later are optional with no default: a caller written before them leaves them out, and
 * that must not quietly put a saved policy or window back to its default.
 */
const body = z.object({
  defaultCategory: fields.defaultCategory.default(null),
  defaultStreamBoundId: fields.defaultStreamBoundId.default(null),
  defaultPrivacy: fields.defaultPrivacy.optional(),
  tieWindowMinutes: fields.tieWindowMinutes.optional(),
  sharedKeyPolicy: fields.sharedKeyPolicy.optional(),
  latencyPreference: fields.latencyPreference.optional(),
  reuseWindowMinutes: fields.reuseWindowMinutes.optional(),
});

/**
 * The PATCH body: the same rules, every field optional, and no defaults. Not `body.partial()` —
 * Zod 4 applies a default even inside an optional, so that schema hands back `null` for every
 * field left out, which is the blanking the PATCH exists to prevent. Strict, so a misspelt field
 * is a 400 rather than a 200 for a save that changed nothing.
 */
const patchBody = z.strictObject(fields).partial();

/**
 * App-level default settings (PRD §3.1, §8.2): the default category and stream key, the privacy
 * for new broadcasts, the same-slot window and the shared-key policy.
 *
 * Two halves, mounted apart in app.ts the way the Companion address is (owner's decision,
 * 2026-12-10):
 *
 * - **Reading** is open to any session ({@link settingsReadHandler}). The dashboard falls back to
 *   these values on every page, and a user account runs the show with them.
 * - **Changing** is admin only ({@link settingsRouter}, listed in `ADMIN_ONLY`). The tie window and
 *   the shared-key policy change what every press does for every operator, and the default key is
 *   where the show goes when nothing else says.
 */

/** `GET /api/dashboard/settings` — any session. */
export function settingsReadHandler(ctx: AppContext): RequestHandler {
  return (_req, res) => {
    res.json(ctx.store.get().defaults);
  };
}

/** `PUT` and `PATCH /api/dashboard/settings` — admin only, by the mount. */
export function settingsRouter(ctx: AppContext): Router {
  const router = Router();

  /**
   * Replaces the default category and stream key, as it always did: one left out is cleared. Kept
   * as it is for the callers that already use it. The default privacy, the tie window and the
   * shared-key policy are set only when sent: left out, each keeps its saved value, so a caller
   * that knows only the first two cannot reset them. Prefer PATCH, which changes only the fields
   * sent and so cannot write a stale copy of the rest back over another tab's save.
   */
  router.put("/", async (req, res) => {
    try {
      const sent = body.parse(req.body);
      let defaults: DefaultSettings | undefined;
      await ctx.store.update((s) => {
        const kept = s.defaults;
        defaults = defaultSettingsSchema.parse({
          ...sent,
          defaultPrivacy: sent.defaultPrivacy ?? kept.defaultPrivacy,
          tieWindowMinutes: sent.tieWindowMinutes ?? kept.tieWindowMinutes,
          sharedKeyPolicy: sent.sharedKeyPolicy ?? kept.sharedKeyPolicy,
          // Null is a value here ("YouTube's own"), so only a field left out keeps the saved one.
          latencyPreference: sent.latencyPreference === undefined ? kept.latencyPreference : sent.latencyPreference,
          reuseWindowMinutes: sent.reuseWindowMinutes ?? kept.reuseWindowMinutes,
        });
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
   * Changes only the fields sent; a field left out keeps its value. `null` clears the default
   * category or stream key; the other three always hold one of their values, so `null` there is a
   * 400. Answers with the full record — see patchRecord for what keeps it safe.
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
