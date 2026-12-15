import { Router } from "express";
import { z } from "zod";
import type { AppContext } from "./context.js";
import { ACTION_GLOSSARY } from "@app/shared";
import type { Request } from "express";
import { AppError, toErrorBody } from "../core/errors.js";
import { categoryForCode, wasLogged } from "../core/logger.js";
import { noteAudit, sentFrom } from "../audit/middleware.js";
import { buildDashboardState } from "../core/snapshot.js";
import { nonEmptyText, privacy, requiredText, templateVars, text } from "./fields.js";
import type { MetadataPayload } from "../core/resolve.js";

// Companion sends these, so each field carries a short message of its own — see ./fields.ts.
// The broadcast the caller believes the press will land on (review item 2). The dashboard sends
// the one it is showing; when the fresh resolution before the write names another, the runner
// refuses with TARGET_CHANGED and writes nothing. Optional, and absent behaves as it always did:
// Companion never sends it.
// `null` is "the caller showed no broadcast": any target that resolves is refused the same way.
const expectTargetId = nonEmptyText("expectTargetId").nullable().optional();

const presetBody = z.object({
  presetId: requiredText("presetId"),
  // Optional fill-in values for `{name}` template variables (PRD §4).
  vars: templateVars().optional(),
  expectTargetId,
  // Companion's "Only when on air": refused unless the press updates the broadcast on air.
  onAirOnly: z.boolean().optional(),
});

// `keepStream: true` leaves the broadcast on the key it is bound to now. Without it, an update that
// names no `streamBoundId` binds the default key from Settings, as it always has — which moved a
// broadcast to the OBS laptop's key when the operator only meant to change its title. It suppresses
// only that default: the default category still applies. Naming a key and asking to keep the
// current one is a contradiction, refused rather than guessed at.
const updateBody = z
  .object({
    title: requiredText("title"),
    description: text("description").optional(),
    privacyStatus: privacy("privacyStatus").optional(),
    category: nonEmptyText("category").nullable().optional(),
    streamBoundId: nonEmptyText("streamBoundId").nullable().optional(),
    keepStream: z.boolean({ error: "keepStream must be true or false." }).optional(),
    expectTargetId,
  })
  .refine((b) => !(b.keepStream === true && typeof b.streamBoundId === "string"), {
    error: "Send either keepStream or streamBoundId, not both: keepStream keeps the key the broadcast has.",
  });

// `status` sets an explicit privacy; omit it (or pass mode:"toggle") to flip private<->public.
// An unlisted broadcast toggles to private, or to public with `unlistedTo: "public"`, which the
// Companion module sends from 2.16.0 (QA of #124, note 1). Strict: an unknown field is refused,
// not dropped, so a newer caller's request is never quietly read as an older one, the way an app
// before 2.16.0 dropped unlistedTo (second review of #124, item 2). Every caller sends only these
// fields: the dashboard `status` (+ `expectTargetId`), every module version `mode` or `status`.
const privacyBody = z.strictObject({
  status: privacy("status").optional(),
  mode: z.literal("toggle", { error: 'mode can only be "toggle".' }).optional(),
  unlistedTo: z.literal("public", { error: 'unlistedTo can only be "public".' }).optional(),
  expectTargetId,
});

// Undo takes nothing but preconditions: it can put a broadcast back to public, so the dashboard
// names the broadcast it asked about, and the undo point it showed — `expectUndoAt`, that point's
// `capturedAt` — so a press landing in between is not what gets undone (UNDO_CHANGED). An empty
// body (Companion's) is still a valid one.
const undoBody = z.object({
  expectTargetId,
  expectUndoAt: nonEmptyText("expectUndoAt").optional(),
});

/**
 * Action endpoints (PRD §5.3). All ALWAYS return HTTP 200 with success/error in the body
 * (PRD §7), so Companion's HTTP module never has to branch on status codes. That includes
 * TARGET_CHANGED: a refused precondition is a 409 by HTTP's lights, but this router also answers
 * Companion, and the envelope is the contract with it.
 */
export function actionRouter(ctx: AppContext): Router {
  const router = Router();

  router.post("/preset", async (req, res) => {
    try {
      const { presetId, vars, expectTargetId, onAirOnly } = presetBody.parse(req.body);
      const result = await ctx.runner.runPreset(presetId, vars, { expectTargetId, onAirOnly });
      res.json({ success: true, ...result });
    } catch (err) {
      res.json(handle(err, ctx, req));
    }
  });

  router.post("/update", async (req, res) => {
    try {
      // The precondition is not a field of the broadcast: kept out of the payload that is written.
      // So is keepStream: it says how the payload is applied, not a value to write.
      const { expectTargetId, keepStream, ...payload } = updateBody.parse(req.body);
      const result = await ctx.runner.runUpdate(payload satisfies MetadataPayload, {
        expectTargetId,
        keepStream,
      });
      res.json({ success: true, ...result });
    } catch (err) {
      res.json(handle(err, ctx, req));
    }
  });

  router.post("/privacy", async (req, res) => {
    try {
      const { status, unlistedTo, expectTargetId } = privacyBody.parse(req.body);
      const result = await ctx.runner.runPrivacy({ status, unlistedTo, expectTargetId });
      // Echoed when honoured, so the module can tell this app from an older one that dropped it.
      res.json({ success: true, ...result, ...(unlistedTo && !status ? { unlistedTo } : {}) });
    } catch (err) {
      res.json(handle(err, ctx, req));
    }
  });

  router.post("/undo", async (req, res) => {
    try {
      const { expectTargetId, expectUndoAt } = undoBody.parse(req.body ?? {});
      const result = await ctx.runner.runUndo({ expectTargetId, expectUndoAt });
      res.json({ success: true, ...result });
    } catch (err) {
      res.json(handle(err, ctx, req));
    }
  });

  router.post("/refresh", async (req, res) => {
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
      res.json(handle(err, ctx, req));
    }
  });

  return router;
}

/** The press each route is, in the glossary's words, for the refusal line on /activity. */
const PRESS_LABEL: Record<string, string> = {
  "/preset": ACTION_GLOSSARY.applyPreset.label,
  "/update": ACTION_GLOSSARY.update.label,
  "/privacy": ACTION_GLOSSARY.privacyToggle.label,
  "/undo": ACTION_GLOSSARY.undo.label,
  "/refresh": ACTION_GLOSSARY.refreshState.label,
};

/**
 * The refusal envelope, said where an operator looks (tester report 4, item 5). A press refused
 * before it reached the runner's own logging (the switch off, a body that does not parse, a preset
 * that does not exist, nothing to undo) used to leave no trace on /activity; the runner already
 * says the ones it refuses itself, so those are not said twice. The audit entry names the broadcast
 * the press was aimed at: the one the dashboard named, else the target the app holds.
 */
function handle(err: unknown, ctx: AppContext, req: Request) {
  const appErr =
    err instanceof z.ZodError ? new AppError("INVALID_REQUEST", err.issues[0]?.message) : err;
  const body = toErrorBody(appErr);
  if (!wasLogged(err)) {
    const label = PRESS_LABEL[req.path.toLowerCase().replace(/\/+$/, "")] ?? req.path;
    ctx.logger.push({
      level: "warn",
      category: body.error.code === "INVALID_REQUEST" || body.error.code === "SERVICE_DISABLED" ? "action" : categoryForCode(body.error.code),
      code: body.error.code,
      message: `Refused “${label}” from ${sentFrom(ctx.auth, req)}: ${body.error.message}`,
    });
  }
  const status = ctx.cache.snapshot().status;
  const named = (req.body as { expectTargetId?: unknown } | undefined)?.expectTargetId;
  const aimed = typeof named === "string" && named !== "" ? named : status.broadcastId;
  if (aimed) noteAudit(req, { target: aimed, targetTitle: aimed === status.broadcastId ? status.title : null });
  return body;
}
