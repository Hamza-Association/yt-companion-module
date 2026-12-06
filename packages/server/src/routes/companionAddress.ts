import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { parseCompanionAddress, type CompanionAddressSetting } from "@app/shared";
import type { AppContext } from "./context.js";
import { AppError, toErrorBody } from "../core/errors.js";
import { noteAudit } from "../audit/middleware.js";

/**
 * The "Companion address" setting (owner's decision, 2026-12-07): the origin the fill page may
 * send the operator back to after applying. See `companionAddress.ts` in `@app/shared` for why it
 * exists — an operator's `companion.hamzacami.org` resolves to 127.0.0.1, and the fill page never
 * looks names up.
 *
 * Two halves, mounted apart in app.ts the way setup's status and setup itself are:
 *
 * - **Reading** is open to any session ({@link companionAddressReadHandler}). The fill page checks
 *   a redirect against it, and runs under whoever opened the link — often a user account on a
 *   phone. It is an address on the operator's network, not a secret.
 * - **Changing** is admin only ({@link companionAddressRouter}, listed in `ADMIN_ONLY`). It is
 *   the allowlist for where this server will send a browser, so getting it wrong is the "losing
 *   control of the server" side of PRD-15 §1's line, not a bad stream.
 */

const body = z.object({
  // Bounded so a pasted novel is refused here rather than validated character by character.
  companionAddress: z.string().max(2048).nullable(),
});

function current(ctx: AppContext): CompanionAddressSetting {
  return { companionAddress: ctx.store.get().companionAddress };
}

/** `GET /api/dashboard/companion-address` — any session. */
export function companionAddressReadHandler(ctx: AppContext): RequestHandler {
  return (_req, res) => {
    res.json(current(ctx));
  };
}

/** `PUT /api/dashboard/companion-address` — admin only, by the mount. */
export function companionAddressRouter(ctx: AppContext): Router {
  const router = Router();

  router.put("/", async (req, res) => {
    const shape = body.safeParse(req.body);
    if (!shape.success) {
      res.status(400).json(
        toErrorBody(
          new AppError(
            "INVALID_REQUEST",
            "Give the Companion address as companionAddress, or null to clear it.",
          ),
        ),
      );
      return;
    }
    const parsed = parseCompanionAddress(shape.data.companionAddress);
    if (!parsed.ok) {
      // The saved value is kept: a typo must not silently switch the return trip off.
      res.status(400).json(toErrorBody(new AppError("INVALID_REQUEST", parsed.reason)));
      return;
    }
    try {
      await ctx.store.update((s) => {
        s.companionAddress = parsed.value;
      });
    } catch (err) {
      console.error("[companion-address] could not save the setting:", err);
      res.status(500).json(toErrorBody(new AppError("SERVER_ERROR")));
      return;
    }
    // The path is the same for setting and clearing, and which one happened — and to what — is
    // what an admin reading the log wants. Same reason the key-requirement switch notes.
    noteAudit(req, {
      action: parsed.value ? "set the Companion address" : "cleared the Companion address",
      target: parsed.value,
      notable: true,
    });
    res.json(current(ctx));
  });

  return router;
}
