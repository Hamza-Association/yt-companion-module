import { Router } from "express";
import type { AppContext } from "./context.js";
import { reachableBaseUrl } from "../core/baseUrl.js";

/**
 * GET /api/dashboard/base-url — the address other machines use to reach this app (spec 7.1).
 *
 * The dashboard used to build fill links from whatever address it happened to be open at. Opened
 * in the desktop window that is `localhost`, so every link it handed Companion or a phone pointed
 * that machine at itself. The server already knew a better answer (the ntfy push uses it); this
 * hands it to the dashboard, with where it came from.
 *
 * Readable by any session: it is an address, not a secret. Recomputed on every request, so a
 * changed Public base URL or a new network shows at once.
 */
export function baseUrlRouter(ctx: AppContext): Router {
  const router = Router();

  router.get("/", (req, res) => {
    res.json(
      reachableBaseUrl({
        publicBaseUrl: ctx.store.get().notify.publicBaseUrl,
        publicOrigin: ctx.publicOrigin ?? "",
        protocol: req.protocol,
        host: req.get("host"),
      }),
    );
  });

  return router;
}
