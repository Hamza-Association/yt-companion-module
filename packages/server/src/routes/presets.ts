import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { nanoid } from "nanoid";
import type { AppContext } from "./context.js";
import { presetSchema, privacyStatusSchema } from "../storage/schema.js";
import { AppError, toErrorBody } from "../core/errors.js";

const upsertBody = z.object({
  title: z.string().min(1),
  // Short button label; may be Arabic (rendered to the slug PNG). Empty = fall back to the id.
  slug: z.string().default(""),
  description: z.string().default(""),
  privacyStatus: privacyStatusSchema,
  category: z.string().min(1).nullable().default(null),
  streamBoundId: z.string().min(1).nullable().default(null),
  // "Keep the broadcast's key". False when absent, so an API caller and a backup written before
  // the field keep binding the default key, as they always did; the editor sends it.
  keepStream: z.boolean({ error: "keepStream must be true or false." }).default(false),
  // Whole-sentence fallbacks for templated fields (PRD §3); optional for backward compat.
  titleFallback: z.string().nullable().default(null),
  descriptionFallback: z.string().nullable().default(null),
});

/** A preset keeps the broadcast's key or names one, never both: the two say opposite things. */
const oneKeyChoice = <T extends { keepStream: boolean; streamBoundId: string | null }>(schema: z.ZodType<T>) =>
  schema.refine((b) => !(b.keepStream && b.streamBoundId !== null), {
    error: "Choose either keepStream or a streamBoundId, not both: keepStream keeps the key the broadcast has.",
  });

const presetBody = oneKeyChoice(upsertBody);
// An imported preset: the same fields plus an optional id (present in exported backups).
const importItem = oneKeyChoice(upsertBody.extend({ id: z.string().min(1).optional() }));
const importBody = z.object({
  presets: z.array(importItem),
  // replace: swap the whole set (restore a backup, ids preserved).
  // merge: append copies with fresh ids (clone into the existing set).
  mode: z.enum(["replace", "merge"]).default("merge"),
});

const EXPORT_VERSION = 2;

/**
 * Presets for the dashboard and Companion (PRD §4, §8.1).
 *
 * Two halves, mounted apart in app.ts the way the settings are (owner's decision, 2026-12-10):
 *
 * - **Reading** is open to any session and device token ({@link presetsListHandler},
 *   {@link presetsExportHandler}). Companion builds its dropdowns and Presets tab from the list,
 *   and a user account runs the show with them. Applying one is not here at all: it goes through
 *   the action routes (`/api/action/preset`, the fill request, prepare), which stay open.
 * - **Changing** is admin only ({@link presetsRouter}, listed in `ADMIN_ONLY`): create, edit,
 *   delete and import. A preset decides the title, privacy and stream key of every press that
 *   names it, for every operator at once.
 */

/** `GET /api/dashboard/presets` — any session or device token. */
export function presetsListHandler(ctx: AppContext): RequestHandler {
  return (_req, res) => {
    res.json(ctx.store.get().presets);
  };
}

/**
 * `GET /api/dashboard/presets/export` — any session or device token. Download all presets as a
 * portable backup (PRD feature: bulk export). A read: it hands back what the list already shows.
 */
export function presetsExportHandler(ctx: AppContext): RequestHandler {
  return (_req, res) => {
    res.json({
      version: EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      presets: ctx.store.get().presets,
    });
  };
}

/** `POST`, `PUT` and `DELETE /api/dashboard/presets…` — admin only, by the mount. */
export function presetsRouter(ctx: AppContext): Router {
  const router = Router();

  // Restore or clone presets from a backup (PRD feature: bulk import).
  router.post("/import", async (req, res) => {
    try {
      const { presets, mode } = importBody.parse(req.body);
      const seen = new Set<string>();
      const imported = presets.map(({ id, ...fields }) => {
        // merge always mints a fresh id; replace keeps the id unless it's absent/duplicated.
        const keep = mode === "replace" && id !== undefined && !seen.has(id);
        const finalId = keep ? id : nanoid(10);
        seen.add(finalId);
        return presetSchema.parse({ id: finalId, ...fields });
      });
      await ctx.store.update((s) => {
        s.presets = mode === "replace" ? imported : [...s.presets, ...imported];
      });
      res.json({ success: true, count: imported.length, presets: ctx.store.get().presets });
    } catch (err) {
      res.status(400).json(handle(err));
    }
  });

  router.post("/", async (req, res) => {
    try {
      const body = presetBody.parse(req.body);
      const preset = presetSchema.parse({ id: nanoid(10), ...body });
      await ctx.store.update((s) => {
        s.presets.push(preset);
      });
      res.status(201).json(preset);
    } catch (err) {
      res.status(400).json(handle(err));
    }
  });

  router.put("/:id", async (req, res) => {
    try {
      const body = presetBody.parse(req.body);
      const id = req.params.id;
      let found = false;
      await ctx.store.update((s) => {
        const idx = s.presets.findIndex((p) => p.id === id);
        if (idx === -1) return;
        found = true;
        s.presets[idx] = presetSchema.parse({ id, ...body });
      });
      if (!found) {
        res.status(404).json(toErrorBody(new AppError("INVALID_PRESET")));
        return;
      }
      res.json(ctx.store.get().presets.find((p) => p.id === id));
    } catch (err) {
      res.status(400).json(handle(err));
    }
  });

  router.delete("/:id", async (req, res) => {
    const id = req.params.id;
    const existed = ctx.store.get().presets.some((p) => p.id === id);
    if (!existed) {
      res.status(404).json(toErrorBody(new AppError("INVALID_PRESET")));
      return;
    }
    await ctx.store.update((s) => {
      s.presets = s.presets.filter((p) => p.id !== id);
      if (s.cache.activePresetId === id) {
        s.cache.activePresetId = null;
        s.cache.activePresetTitle = null;
        s.cache.activePresetTargetId = null;
      }
    });
    res.json({ success: true });
  });

  return router;
}

function handle(err: unknown) {
  if (err instanceof z.ZodError) {
    return toErrorBody(new AppError("INVALID_REQUEST", err.issues[0]?.message));
  }
  return toErrorBody(err);
}
