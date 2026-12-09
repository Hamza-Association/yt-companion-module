import { Router } from "express";
import { z } from "zod";
import type { Auth } from "../auth/actor.js";
import { AppError, toErrorBody } from "../core/errors.js";
import { noteAudit } from "../audit/middleware.js";

const body = z.object({ enforcing: z.boolean() });

/**
 * The cross-site guard's switch and what it has refused (audit 2026-12-06, finding S1).
 *
 * Built the way the key requirement's switch is (issue 049, routes/devices.ts):
 *
 * - **One route, both directions.** A PUT, so turning it off is the same motion as turning it on —
 *   the rollback for "it refused something it should not have" must not be a different procedure.
 * - **The evidence beside the switch.** GET answers with what was refused, so the decision to keep
 *   it on is made looking at what it actually stopped.
 * - **Audited both ways**, because the path alone cannot say which direction it went.
 *
 * Unlike that switch it works on a deployment with no accounts — that is the install it exists
 * for. The admin guard on the mount (see ADMIN_ONLY in app.ts) is a pass-through there, and the
 * guard itself is what keeps another website from pressing this: the PUT is a state-changing
 * request like any other.
 */
export function crossSiteRouter(auth: Auth): Router {
  const router = Router();

  router.get("/", (_req, res) => {
    res.json(auth.crossSite.readout());
  });

  router.put("/", async (req, res) => {
    const parsed = body.safeParse(req.body);
    if (!parsed.success) {
      res
        .status(400)
        .json(
          toErrorBody(
            new AppError("INVALID_REQUEST", "Say whether cross-site protection is on or off."),
          ),
        );
      return;
    }
    // The environment outranks the switch. Saving it anyway would answer 200 and change nothing,
    // which is the one thing a control whose state must be believed cannot do.
    if (auth.crossSite.overridden) {
      res
        .status(409)
        .json(
          toErrorBody(
            new AppError(
              "INVALID_REQUEST",
              "Cross-site protection is switched off by CROSS_SITE_GUARD=off in the server's " +
                "environment. Remove that variable and restart the server to use this switch.",
            ),
          ),
        );
      return;
    }
    try {
      await auth.crossSite.setEnforcing(parsed.data.enforcing);
    } catch (err) {
      console.error("[cross-site] could not save the switch:", err);
      res.status(500).json(toErrorBody(new AppError("SERVER_ERROR")));
      return;
    }
    noteAudit(req, {
      action: parsed.data.enforcing
        ? "turned cross-site protection on"
        : "turned cross-site protection off",
      notable: true,
    });
    res.json(auth.crossSite.readout());
  });

  return router;
}
