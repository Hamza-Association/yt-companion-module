import { Router } from "express";
import type { ServerValues } from "@app/shared";
import type { AppContext } from "./context.js";

/** The poll loop's own defaults (envNumbers.ts, config.ts), for a context that carries none. */
const DEFAULT_REFRESH_SECONDS = 60;
const DEFAULT_HEALTH_THRESHOLD = 3;

/**
 * GET /api/dashboard/server-values — the values set on the server's environment, for Settings →
 * Advanced to list read-only (settings proposal 2.14). Readable by any session: they are numbers
 * an operator may need to see without a shell, not secrets, and nothing here writes them.
 */
export function serverValuesRouter(ctx: AppContext): Router {
  const router = Router();

  router.get("/", (_req, res) => {
    const q = ctx.quota.snapshot();
    const body: ServerValues = {
      refreshIntervalSeconds: Math.round((ctx.refresh?.refreshIntervalMs ?? DEFAULT_REFRESH_SECONDS * 1000) / 1000),
      quotaLimit: q.limit,
      quotaUsed: q.used,
      regionCode: ctx.regionCode,
      healthFailureThreshold: ctx.refresh?.healthFailureThreshold ?? DEFAULT_HEALTH_THRESHOLD,
    };
    res.json(body);
  });

  return router;
}
