import { Router } from "express";
import { z } from "zod";
import type { AppContext } from "./context.js";
import { AppError, toErrorBody } from "../core/errors.js";
import { notifySchema, type NotifyState } from "../storage/schema.js";
import { applyPatch } from "../core/applyPatch.js";
import { noteAudit } from "../audit/middleware.js";
import { pushFillNotification } from "../core/ntfy.js";
import { phoneBaseUrl } from "../core/baseUrl.js";
import { isolate } from "@app/shared";

const requestBody = z.object({
  presetId: z.string().min(1),
});

/**
 * The Companion side of the fill flow (issue 003). Companion has no "open URL" action — a key
 * cannot open a browser anywhere, least of all on the operator's phone — so a key press instead
 * POSTs here. Two things then reach the operator: every open dashboard receives the request over
 * the state push and pops the fill popup (broadcast, not claimed — see FillRequests), and, when
 * configured, an ntfy notification carries the `/fill` deep link to the phone.
 *
 * Same envelope contract as the action bus: always HTTP 200 with success/error in the body.
 */
export function fillRequestRouter(ctx: AppContext): Router {
  const router = Router();

  router.post("/", async (req, res) => {
    try {
      const { presetId } = requestBody.parse(req.body);
      const preset = ctx.store.get().presets.find((p) => p.id === presetId);
      if (!preset) throw new AppError("INVALID_PRESET");
      const request = ctx.fills.request(presetId);
      ctx.logger.push({
        level: "info",
        category: "action",
        code: null,
        message: `Fill requested for “${isolate(preset.title)}” — waiting for an operator to pick it up`,
      });
      const notify = ctx.store.get().notify;
      if (notify.ntfyTopic.trim()) {
        // The link has to be openable on the phone, not just on this box — see phoneBaseUrl.
        const base = phoneBaseUrl({
          publicBaseUrl: notify.publicBaseUrl,
          protocol: req.protocol,
          host: req.get("host"),
        });
        if (!base) {
          ctx.logger.push({
            level: "warn",
            category: "action",
            code: null,
            message:
              "Phone push skipped: this host is only reachable over localhost, so the link would " +
              "point at the phone itself. Set a Public base URL in the dashboard.",
          });
        } else {
          const delivered = await pushFillNotification(notify, preset, base);
          if (!delivered) {
            ctx.logger.push({
              level: "warn",
              category: "action",
              code: null,
              message: `ntfy push for “${isolate(preset.title)}” failed — dashboard popup still pending`,
            });
          }
        }
      }
      res.json({ success: true, id: request.id });
    } catch (err) {
      if (err instanceof z.ZodError) {
        res.json(toErrorBody(new AppError("INVALID_REQUEST", err.issues[0]?.message)));
        return;
      }
      res.json(toErrorBody(err));
    }
  });

  return router;
}

// Empty topic disables the push; the server must stay a URL so the fill link builder can trust it.
const notifyFields = {
  ntfyServer: z
    .string()
    .trim()
    .transform((v) => (v === "" ? "https://ntfy.sh" : v))
    .pipe(z.string().url()),
  ntfyTopic: z.string().trim(),
  publicBaseUrl: z
    .string()
    .trim()
    .refine((v) => v === "" || z.string().url().safeParse(v).success, {
      message: "publicBaseUrl must be empty or a valid URL",
    }),
};

const notifyBody = z.object(notifyFields);

/**
 * The PATCH body: the PUT's rules, every field optional. None of them carries a default, so a
 * field left out stays absent rather than arriving as a blank — the blank that, for the topic,
 * turns the push off. Strict, so a misspelt field is a 400 rather than a save that did nothing.
 */
const notifyPatchBody = z.strictObject(notifyFields).partial();

/** Phone-push (ntfy) config for the fill flow — same GET/PUT shape as the webhook route. */
export function notifyRouter(ctx: AppContext): Router {
  const router = Router();

  router.get("/", (_req, res) => {
    res.json(ctx.store.get().notify);
  });

  /**
   * Replaces the whole record, so every field is required. Kept as it is for the callers that
   * already use it — prefer PATCH: a card that sends its whole copy back here writes a stale or
   * blank value over every field it did not mean to touch, and a blank topic silences the push.
   */
  router.put("/", async (req, res) => {
    try {
      const notify = notifySchema.parse(notifyBody.parse(req.body));
      await ctx.store.update((s) => {
        s.notify = notify;
      });
      res.json(ctx.store.get().notify);
    } catch (err) {
      if (err instanceof z.ZodError) {
        res.status(400).json(toErrorBody(new AppError("INVALID_REQUEST", err.issues[0]?.message)));
        return;
      }
      res.status(400).json(toErrorBody(err));
    }
  });

  /**
   * Changes only the fields sent; a field left out keeps its value. The whole request is
   * validated before anything is written, so an invalid field saves nothing. Answers with the full
   * record as saved.
   */
  router.patch("/", async (req, res) => {
    try {
      const patch = notifyPatchBody.parse(req.body);
      let changed: Partial<NotifyState> = {};
      // Merged inside the write, against the record as it stands then, so a save queued behind
      // another tab's lands on top of it rather than instead of it.
      const saved = await ctx.store.update((s) => {
        const merged = applyPatch(s.notify, patch);
        changed = merged.changed;
        s.notify = notifySchema.parse(merged.next);
      });
      const moved = Object.keys(changed).length > 0;
      noteAudit(req, {
        action: moved
          ? "changed the phone push settings"
          : "saved the phone push settings with no changes",
        notable: false,
        body: changed,
      });
      res.json(saved.notify);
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
