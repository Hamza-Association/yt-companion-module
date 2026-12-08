import type { RequestHandler } from "express";
import type { z } from "zod";
import type { AppContext } from "./context.js";
import type { Store } from "../storage/schema.js";
import { AppError, toErrorBody } from "../core/errors.js";
import { applyPatch } from "../core/applyPatch.js";
import { noteAudit } from "../audit/middleware.js";

/** How one flat config record in the store is patched. */
export interface PatchRecordOptions<T extends object> {
  /** The request body: every field optional, no defaults, unknown fields refused. */
  body: z.ZodType<Partial<T>>;
  read: (store: Store) => T;
  /** Puts the merged record back, through its storage schema. */
  write: (store: Store, next: T) => void;
  /** What the audit trail calls a save that moved something, and one that moved nothing. */
  labels: { changed: string; unchanged: string };
}

/**
 * A PATCH on one flat config record: only the fields sent change, the rest are kept, and the full
 * record comes back. Shared by the settings and phone push routes, so that what makes it safe is
 * written once:
 *
 * - the whole request is validated before anything is written, so an invalid field saves nothing;
 * - a save that moves nothing writes nothing;
 * - a real save merges inside the write, against the record as it stands then, so a save queued
 *   behind another tab's lands on top of it rather than instead of it;
 * - a write that fails is the server's 500, never a 400 telling the caller to fix a request that
 *   was fine.
 */
export function patchRecord<T extends object>(
  ctx: AppContext,
  opts: PatchRecordOptions<T>,
): RequestHandler {
  return async (req, res, next) => {
    const parsed = opts.body.safeParse(req.body);
    if (!parsed.success) {
      const message = parsed.error.issues[0]?.message;
      res.status(400).json(toErrorBody(new AppError("INVALID_REQUEST", message)));
      return;
    }
    const patch = parsed.data;
    try {
      // Read from what the store has committed, so a no-op is decided against a record that is
      // on disk — never one still being written — and answered without touching the file.
      if (isEmpty(applyPatch(opts.read(ctx.store.get()), patch).changed)) {
        noteAudit(req, { action: opts.labels.unchanged, notable: false, body: {} });
        res.json(opts.read(ctx.store.get()));
        return;
      }
      let changed: Partial<T> = {};
      const saved = await ctx.store.update((s) => {
        const merged = applyPatch(opts.read(s), patch);
        changed = merged.changed;
        opts.write(s, merged.next);
      });
      noteAudit(req, {
        // Can still be nothing: another tab may have saved the same values in the meantime.
        action: isEmpty(changed) ? opts.labels.unchanged : opts.labels.changed,
        notable: false,
        body: changed,
      });
      res.json(opts.read(saved));
    } catch (err) {
      // The request was valid before this block began, so what failed here is the server's — a
      // full disk, a read-only file, a rename. The error handler answers it with the standard 500
      // and logs the cause, which the caller has no use for and this box's paths stay out of.
      next(err);
    }
  };
}

function isEmpty(record: object): boolean {
  return Object.keys(record).length === 0;
}
