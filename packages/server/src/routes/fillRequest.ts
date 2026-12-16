import { Router, type RequestHandler } from "express";
import { z } from "zod";
import type { AppContext } from "./context.js";
import { AppError, toErrorBody } from "../core/errors.js";
import { notifySchema, type NotifyState } from "../storage/schema.js";
import { patchRecord } from "./patchRecord.js";
import { pushFillNotification } from "../core/ntfy.js";
import { phoneBaseUrl } from "../core/baseUrl.js";
import { maskTopic } from "../core/mask.js";
import { isolate } from "@app/shared";
import { requiredText } from "./fields.js";

/** FILL_NOT_SHOWN when phone push is set up but has no address a phone could open. */
const FILL_NO_PHONE_ADDRESS =
  "Nothing would show this fill request: no dashboard is open on screen, and phone push has no address a phone can open (Companion called this app over localhost or a container-only name). Set a Public base URL under Settings → Companion & phones, or open the dashboard, then press again.";
/** FILL_NOT_SHOWN when the phone push did not go through and no dashboard is open. */
const FILL_PUSH_FAILED =
  "Nothing would show this fill request: no dashboard is open on screen and the phone push did not go through. Check phone push in Settings → Notifications, or open the dashboard, then press again.";

// Companion sends this (its Request fill action), so the field says what it takes — see ./fields.ts.
const requestBody = z.object({
  presetId: requiredText("presetId"),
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
      const notify = ctx.store.get().notify;
      // The link has to be openable on the phone, not just on this box — see phoneBaseUrl. The
      // configured address wins; the host Companion called is only the fallback.
      const base = notify.ntfyTopic.trim()
        ? phoneBaseUrl({
            publicBaseUrl: notify.publicBaseUrl,
            publicOrigin: ctx.publicOrigin ?? "",
            protocol: req.protocol,
            host: req.get("host"),
          })
        : null;
      // Nothing would show it: no dashboard is open to pop it, and no phone push that can reach a
      // phone. Refused, and nothing raised, rather than a success that leaves the operator waiting
      // (caveat rules, 2026-12-15; a push with no usable address counts as none, review of #124). A
      // dashboard with "Fill pop-ups on this device" off still counts as open: the server cannot
      // see that setting.
      const watched = ctx.fills.watched();
      if (!watched && !base) {
        throw new AppError("FILL_NOT_SHOWN", notify.ntfyTopic.trim() ? FILL_NO_PHONE_ADDRESS : undefined);
      }
      const request = ctx.fills.request(presetId);
      ctx.logger.push({
        level: "info",
        category: "action",
        code: null,
        message: `Fill requested for “${isolate(preset.title)}” — waiting for an operator to pick it up`,
      });
      if (notify.ntfyTopic.trim() && !base) {
        ctx.logger.push({
          level: "warn",
          category: "action",
          code: null,
          message:
            "Phone push skipped: Companion called this app over localhost or a container-only name, " +
            "and no other address of this machine was found, so a phone could not open the link. " +
            "Set a Public base URL under Settings → Companion & phones.",
        });
      } else if (base) {
        const delivered = await pushFillNotification(notify, preset, base);
        if (!delivered) {
          // Asked again: the push can take 5 s, and a dashboard opened meanwhile is showing the
          // pop-up, which a withdrawal would close (fourth review of #124, item 2).
          const shown = watched || ctx.fills.watched();
          ctx.logger.push({
            level: "warn",
            category: "action",
            code: null,
            message: shown
              ? `ntfy push for “${isolate(preset.title)}” failed — dashboard popup still pending`
              : `ntfy push for “${isolate(preset.title)}” failed, and no dashboard is open: the request was withdrawn`,
          });
          // Nothing else would show it: withdrawn, and said (review of #124, item 2).
          if (!shown) {
            ctx.fills.cancel(request.id);
            throw new AppError("FILL_NOT_SHOWN", FILL_PUSH_FAILED);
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

/**
 * Phone-push (ntfy) config for the fill flow, and the Public base URL that decides this app's
 * reachable address (spec 7.1) — same split as the webhook route. Read by any session
 * ({@link notifyReadHandler}): the dashboard shows the address it decides. Changed by an admin only
 * ({@link notifyRouter}, listed in `ADMIN_ONLY`): the base URL is what every fill link and invite
 * link is built from, and the topic decides whose phone a fill request reaches.
 */

/**
 * `GET /api/dashboard/notify` — any session. The topic is masked for anyone but an admin (see
 * core/mask.ts): whoever has it receives every fill link.
 */
export function notifyReadHandler(ctx: AppContext): RequestHandler {
  return (req, res, next) => {
    void (async () => {
      const notify = ctx.store.get().notify;
      if (await ctx.auth.isAdmin(req)) {
        res.json(notify);
        return;
      }
      res.json({ ...notify, ntfyTopic: maskTopic(notify.ntfyTopic) });
    })().catch(next);
  };
}

/** `PUT` and `PATCH /api/dashboard/notify` — admin only, by the mount. */
export function notifyRouter(ctx: AppContext): Router {
  const router = Router();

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
   * Changes only the fields sent; a field left out keeps its value. Answers with the full record
   * — see patchRecord for what keeps it safe.
   */
  router.patch(
    "/",
    patchRecord<NotifyState>(ctx, {
      body: notifyPatchBody,
      read: (s) => s.notify,
      write: (s, next) => {
        s.notify = notifySchema.parse(next);
      },
      labels: {
        changed: "changed the phone push settings",
        unchanged: "saved the phone push settings with no changes",
      },
    }),
  );

  return router;
}
