import { Router } from "express";
import type { AppInfo, ReleaseNotes, UpdateState } from "@app/shared";
import { findRelease } from "../core/changelog.js";
import { AppError, toErrorBody } from "../core/errors.js";

/**
 * The host's update capability (PRD-09 §A.1). Supplied by the Electron main process; absent on a
 * Docker/CLI boot, where there is no updater and the dashboard shows nothing about updates.
 */
export interface UpdateHost {
  getState(): UpdateState;
  /** Installs the downloaded update and restarts. Returns false when nothing is staged. */
  installAndRestart(): boolean;
  /**
   * Operator-triggered re-check. Resolves to the state once the check settles; `checked` is false
   * when the request was a no-op (a check or download was already in flight, or this build has no
   * updater) so the dashboard can avoid claiming a check it never ran.
   */
  check(): Promise<{ state: UpdateState; checked: boolean }>;
}

/**
 * A refusal in this app's one error shape. These routes used to answer `{ error: "text" }`, a
 * string where every client reads `error.message` — so the dashboard showed "Request failed (409)"
 * in place of the sentence that said why.
 */
function refusal(message: string) {
  return toErrorBody(new AppError("INVALID_REQUEST", message));
}

export interface AppInfoDeps {
  version: string;
  /** The bundled changelog, already parsed. Empty when the build carries none. */
  changelog: ReleaseNotes[];
  updates?: UpdateHost;
}

/**
 * GET /api/dashboard/app and the install trigger behind it (issue 040).
 *
 * Mounted in both boot modes — the What's New panel must work before YouTube is connected, since
 * the first launch after an update is often the first launch, full stop.
 */
export function appInfoRouter({ version, changelog, updates }: AppInfoDeps): Router {
  const router = Router();

  router.get("/", (_req, res) => {
    const update: UpdateState = updates?.getState() ?? { status: "unsupported" };
    const info: AppInfo = {
      version,
      // The running version's What's New — the bundled changelog is exactly right here: it always
      // matches the binary in front of the operator and works offline.
      notes: findRelease(changelog, version),
      update,
      // The offered version's notes come from the update feed, threaded through the updater state.
      // The bundled changelog can never carry them — this build predates that version (PRD-10 §3).
      updateNotes: update.notes ?? null,
    };
    res.json(info);
  });

  // Operator-triggered re-check (issue: the launch check is the only one, so a release published
  // while the app runs is invisible until restart). Answers with the settled state so the
  // dashboard can say "up to date" or "found one — downloading" without polling.
  router.post("/update/check", (_req, res) => {
    if (!updates) {
      res.status(409).json(refusal("This build does not update itself."));
      return;
    }
    void updates.check().then(
      ({ state, checked }) => res.json({ update: state, checked }),
      () => res.status(500).json(toErrorBody(new AppError("SERVER_ERROR", "Update check failed."))),
    );
  });

  // The one path to an install. Deliberately a POST the operator triggers — the app never restarts
  // itself, because a restart mid-stream is exactly what this updater exists to prevent.
  //
  // Admin-only — the guards are on the mount in app.ts (see ADMIN_ONLY). And it must say it means
  // it: the tray's install entry asks "do not do this mid-stream" before it restarts anything, and
  // this route used to restart on a bare POST with no body, which is a request any script, any
  // device token and (before the cross-site guard) any web page could send by accident or on
  // purpose. The refusal carries the question, as the delete routes' does, so a caller that is not
  // the dashboard can still put it to a person.
  router.post("/update/install", (req, res) => {
    if (!updates) {
      res.status(409).json(refusal("This build does not update itself."));
      return;
    }
    // Asked first, so a caller with nothing to install is told that rather than being asked to
    // confirm a restart that would not happen.
    if (updates.getState().status !== "downloaded") {
      res.status(409).json(refusal("No update is staged to install."));
      return;
    }
    if ((req.body as { confirm?: unknown } | undefined)?.confirm !== true) {
      const warning =
        "Installing restarts the app. Companion loses its connection for a few seconds — " +
        "do not do this mid-stream.";
      res.status(409).json({
        ...toErrorBody(new AppError("CONFIRMATION_REQUIRED", warning)),
        confirmation: { warning, field: "confirm" },
      });
      return;
    }
    if (!updates.installAndRestart()) {
      res.status(409).json(refusal("No update is staged to install."));
      return;
    }
    res.status(202).json({ installing: true });
  });

  return router;
}
