import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { AuditActor } from "@app/shared";
import type { Auth } from "../auth/actor.js";
import type { AuditLog } from "./log.js";

/**
 * The audit trail as one middleware rather than a line remembered inside twenty routers (issue
 * 050, PRD-15 §3).
 *
 * Written this way for the same reason the session guard is a prefix guard: the default for a
 * route added next month has to be "recorded". A per-route `audit.record(…)` is a thing to
 * forget, and the one route somebody forgets is the one an admin comes looking for.
 *
 * It records on `finish`, so the entry carries what actually happened — a refusal is as much a
 * part of the record as a success, and the guard has by then resolved the caller onto the request,
 * which is what lets this name a device token by its name instead of "unknown".
 */

/** Methods that change something. A GET is a read, and reads are the feed's business, not this. */
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * The reads that are nonetheless actions.
 *
 * The hosted OAuth callback (issue 052) is a GET only because Google *navigates a browser* to it;
 * what happens behind it is the channel's credentials being replaced — the most consequential
 * thing on this server. A method-only filter skipped it, and "who reconnected the channel" was
 * unanswerable on exactly the deployments that have more than one admin to ask about.
 */
const AUDITED_READS = new Set(["/api/setup/oauth/callback"]);

/** Where a handler leaves its own account of what it did. See {@link noteAudit}. */
const NOTE = Symbol("auditNote");

/** What a handler can say about its own request when the path alone does not carry it. */
export interface AuditNote {
  /** Absent: the naming table's label for the route. */
  action?: string;
  /** Absent: the naming table's. */
  notable?: boolean;
  target?: string | null;
  /** The title of `target`, when the handler knows it and its answer does not carry it. */
  targetTitle?: string | null;
  /**
   * What to record in place of the request body, when what was sent is not what happened — a
   * PATCH that resends fields already set records only the ones that moved. Redacted the same way.
   */
  body?: unknown;
}

/**
 * Lets a handler name what it actually did, overriding the naming table.
 *
 * Needed where one route has two outcomes that are not the same event: the OAuth callback answers
 * with a 302 whether it connected the channel or refused a planted code, so the status the
 * middleware sees cannot tell them apart and a table keyed on the path alone would record every
 * abandoned attempt as a reconnect.
 */
export function noteAudit(req: Request, note: AuditNote): void {
  (req as Request & { [NOTE]?: AuditNote })[NOTE] = note;
}

function noteOf(req: Request): AuditNote | undefined {
  return (req as Request & { [NOTE]?: AuditNote })[NOTE];
}

export interface AuditTrailDeps {
  audit: AuditLog;
  auth: Auth;
}

export function auditTrail({ audit, auth }: AuditTrailDeps): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    // Lowercased for the prefix test only: Express routes case-insensitively by default, so
    // `/API/Dashboard/...` reaches the same handler and has to reach the log the same way. The
    // path stored below is still the one the caller actually used.
    const route = req.path.toLowerCase().replace(/\/+$/, "");
    if ((!MUTATING.has(req.method) && !AUDITED_READS.has(route)) || !route.startsWith("/api/")) {
      next();
      return;
    }
    // The path as called, without the query string: a query is where a token would be if anyone
    // ever put one there, and the audit log is the last place that should keep a copy.
    const calledPath = req.originalUrl.split("?")[0];
    // Captured now: a handler is free to reassign req.body, and the entry should describe what
    // was asked for, not what the handler left behind.
    const body: unknown = req.body;
    // What the handler answered, so the entry records what happened rather than only the status:
    // the action bus answers 200 with `success: false` for a refused or failed press, and says
    // which broadcast a press changed only in its body.
    let reply: unknown;
    const json = res.json.bind(res);
    res.json = (payload?: unknown) => {
      reply = payload;
      return json(payload);
    };

    // Once, on the response finishing. Not on `close`, which also fires for a client that hung
    // up mid-request — an aborted request is not an action anybody took.
    res.once("finish", () => {
      audit.record({
        actor: actorOf(auth, req),
        method: req.method,
        path: calledPath,
        status: res.statusCode,
        body,
        reply,
        ...namedTarget(calledPath, body),
        // Last, so a handler's own account of what it did beats anything derived from the path.
        ...noteOf(req),
      });
    });
    next();
  };
}

/**
 * Which surface sent a request, for the words on the activity feed and the audit log: "Companion"
 * or "the dashboard". A device token is Companion's; a signed-in session is a browser's. With no
 * accounts (the desktop install) neither is there, so the request says it: a browser marks every
 * fetch with `Sec-Fetch-Site`, and Companion's Node fetch sends none (it sends `Sec-Fetch-Mode`
 * only). A script calling the API by hand reads as Companion, which is the machine side it is on.
 */
export function sentFrom(auth: Auth, req: Request): "Companion" | "the dashboard" {
  const caller = auth.callerOf(req);
  if (caller?.kind === "device") return "Companion";
  if (caller?.kind === "session") return "the dashboard";
  return req.headers["sec-fetch-site"] ? "the dashboard" : "Companion";
}

/**
 * Who the guard decided was asking. Read from the request rather than resolved again: the guard
 * memoizes the caller there, so this costs nothing and — importantly — cannot slide a session's
 * idle clock a second time after the response has gone.
 */
export function actorOf(auth: Auth, req: Request): AuditActor {
  const caller = auth.callerOf(req);
  if (!caller) return { kind: "anonymous", id: null, name: "anonymous" };
  if (caller.kind === "device") {
    return { kind: "machine", id: caller.token.id, name: caller.token.name };
  }
  return { kind: "person", id: caller.actor.account.id, name: caller.actor.account.name };
}

/**
 * The two routes whose actor is anonymous by definition — signing in, and redeeming an invite —
 * carry the name that was attempted as their target. Without it the record of a hosted
 * deployment's sign-ins would be a column of "anonymous signed in", which answers nothing.
 *
 * The name is not a secret; the password beside it is, and {@link redact} never lets it through.
 */
function namedTarget(path: string, body: unknown): { target?: string | null } {
  // Lowercased for the same reason the prefix test is: Express does not care about the casing,
  // so neither can this.
  const route = path.toLowerCase().replace(/\/+$/, "");
  if (route !== "/api/auth/login" && route !== "/api/auth/invite") return {};
  const name = (body as { name?: unknown } | null | undefined)?.name;
  return { target: typeof name === "string" ? name : null };
}
