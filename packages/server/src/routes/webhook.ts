import { Router, type RequestHandler } from "express";
import { z } from "zod";
import type { AppContext } from "./context.js";
import { AppError, toErrorBody } from "../core/errors.js";

// Empty string clears the webhook; otherwise it must be an http(s) URL. `z.string().url()` alone
// also accepts `file:///etc/passwd` or `javascript:…` — neither can ever be delivered to (fetch
// refuses them), so they were saved without complaint and then failed silently on every state
// change. Refused here, the operator is told at the moment they can fix it.
const body = z.object({
  url: z
    .string()
    .trim()
    .transform((v) => (v === "" ? null : v))
    .pipe(
      z
        .string()
        .url()
        .refine((v) => /^https?:\/\//i.test(v), {
          message: "The webhook URL must start with http:// or https://",
        })
        .nullable(),
    ),
});

/**
 * Outbound state-change webhook config (PRD feature: push on state change). Read by any session
 * ({@link webhookReadHandler}); changed by an admin only ({@link webhookRouter}, listed in
 * `ADMIN_ONLY`): whoever sets it decides where every state change is sent.
 */

/** `GET /api/dashboard/webhook` — any session. */
export function webhookReadHandler(ctx: AppContext): RequestHandler {
  return (_req, res) => {
    res.json(ctx.store.get().webhook);
  };
}

/** `PUT /api/dashboard/webhook` — admin only, by the mount. */
export function webhookRouter(ctx: AppContext): Router {
  const router = Router();

  router.put("/", async (req, res) => {
    try {
      const { url } = body.parse(req.body);
      await ctx.store.update((s) => {
        s.webhook = { url };
      });
      res.json(ctx.store.get().webhook);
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
