import express, { type ErrorRequestHandler, type Express, type RequestHandler } from "express";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { AppContext } from "./routes/context.js";
import { actionRouter } from "./routes/action.js";
import { feedbackRouter } from "./routes/feedback.js";
import { presetsExportHandler, presetsListHandler, presetsRouter } from "./routes/presets.js";
import { settingsReadHandler, settingsRouter } from "./routes/settings.js";
import { stateRouter } from "./routes/state.js";
import { baseUrlRouter } from "./routes/baseUrl.js";
import { serverValuesRouter } from "./routes/serverValues.js";
import { categoriesRouter } from "./routes/categories.js";
import { streamsRouter } from "./routes/streams.js";
import { targetRouter } from "./routes/target.js";
import { presetCreator, broadcastsRouter } from "./routes/broadcasts.js";
import { prepareAndGoRouter } from "./routes/prepareAndGo.js";
import { ingestionRouter } from "./routes/ingestion.js";
import { webhookReadHandler, webhookRouter } from "./routes/webhook.js";
import { serviceRouter } from "./routes/service.js";
import { logsRouter } from "./routes/logs.js";
import { streamHandler } from "./routes/stream.js";
import { fillRequestRouter, notifyReadHandler, notifyRouter } from "./routes/fillRequest.js";
import { companionAddressReadHandler, companionAddressRouter } from "./routes/companionAddress.js";
import {
  setupCallbackHandler,
  setupRouter,
  setupStatusHandler,
  type SetupDeps,
} from "./routes/setup.js";
import { appInfoRouter, type AppInfoDeps } from "./routes/appInfo.js";
import { authRouter } from "./routes/auth.js";
import { peopleRouter } from "./routes/people.js";
import { devicesRouter } from "./routes/devices.js";
import { auditRouter } from "./routes/audit.js";
import { latchRouter } from "./routes/latch.js";
import { crossSiteRouter } from "./routes/crossSite.js";
import type { Auth } from "./auth/actor.js";
import { auditTrail, type AuditTrailDeps } from "./audit/middleware.js";
import { AppError, toErrorBody } from "./core/errors.js";

/**
 * Mounts that answer without a session, each for a stated reason (issue 044).
 *
 * This is the list the route-table audit in `guard.integration.test.ts` checks the *real* mounted
 * app against: a route that is neither behind the guard nor named here fails CI rather than
 * shipping open. Adding an entry is therefore a deliberate, reviewable act — which is the point.
 *
 * Express mounts only. A WebSocket upgrade never runs express middleware, so the sockets carry
 * their own table with the same shape — see `WS_ROUTES` in routes/socket.ts, which the same audit
 * walks.
 */
export const GUARD_EXEMPTIONS: ReadonlyArray<{ mount: string; why: string }> = [
  {
    mount: "/api/auth",
    why: "Sign-in itself. A guard here is a door locked from the inside.",
  },
  {
    mount: "/api/feedback/health",
    why: "Companion reads it as a liveness probe, before any credential exists (PRD-15 §6).",
  },
  {
    mount: "/api/action",
    why:
      "Companion-facing, and behind requireCompanion() rather than open: a device token is " +
      "accepted, and a tokenless caller is accepted *and recorded* only while grace mode is on " +
      "(issue 047). The module in the field had no token field until issue 048, so a hard refusal " +
      "before that was the go-dark outage PRD-15 §4 describes. Issue 049 put the refusal on a " +
      "switch an admin turns: this mount is exempt only while that switch is off, and the " +
      "dashboard's two gauges say when it is safe to turn.",
  },
  {
    mount: "/api/feedback",
    why: "Companion-facing, behind requireCompanion() for the same reason as /api/action.",
  },
  {
    mount: "/api/feedback/stream",
    why: "The Companion-side SSE feed — an alternative to polling /api/feedback, same reasoning.",
  },
  {
    mount: "/guide",
    why: "The static operator manual. No account data, and it is what an operator reads when locked out.",
  },
  {
    mount: "/docs",
    why: "The static API console page. The endpoints it calls are guarded on their own merits.",
  },
  {
    mount: "/theme",
    why: "The manual's and the console's shared stylesheet, script and fonts. Static, no account data, and the manual needs it to render when locked out.",
  },
  {
    mount: "/api/setup/oauth/callback",
    why:
      "Guarded — by requireConnectCallback(), which admits only an admin — but it refuses in the " +
      "currency the route answers in. Google navigates a *browser* here, so a 401 JSON body would " +
      "strand the admin on a page of machine text with the connect lost; a signed-out or " +
      "non-admin caller is instead sent back to the dashboard with a message and changes nothing.",
  },
  {
    mount: "SPA",
    why: "The dashboard bundle's catch-all — it serves the login page itself (PRD-15 §6).",
  },
];

/**
 * The admin guard for the hosted OAuth callback (issue 052), stated as a redirect.
 *
 * Same question as `requireAdmin()` — is this an admin? — and the same answer for the same
 * reasons; only the refusal differs. This route is reached by Google redirecting the admin's
 * browser, and a session that expired while they were choosing a channel would otherwise end the
 * connect on a raw JSON 401, which is precisely the page the callback exists not to render.
 *
 * Nothing is exchanged when this refuses: the state nonce is left unspent, so the same link works
 * again once they have signed back in.
 */
export function requireConnectCallback(auth: Auth): RequestHandler {
  return (req, res, next) => {
    void (async () => {
      // Dormant with the rest of authentication, exactly as the guards it stands in for are: a
      // deployment with no accounts has no admin to be.
      if (!auth.required) {
        next();
        return;
      }
      const caller = await auth.currentCaller(req);
      if (caller?.kind === "session" && caller.actor.account.role === "admin") {
        next();
        return;
      }
      const message = caller
        ? "Only an admin can connect the YouTube channel — ask one to finish the sign-in."
        : "Your sign-in expired while you were at Google. Sign in again, then start the connect once more.";
      res.redirect(`/?${new URLSearchParams({ connect_error: message }).toString()}`);
    })().catch(next);
  };
}

/**
 * Mounts only an admin may reach (issue 045, PRD-15 §1).
 *
 * The dividing line the PRD draws: **if getting it wrong means a bad stream it is a user action;
 * if it means losing control of the channel or the server it is admin.** Everything absent from
 * this table is therefore deliberately open to both roles — running the show is what a user
 * account is *for*, and a per-feature permission here would be the second workspace PRD-15 §1
 * refuses to build.
 *
 * The app-wide settings and the presets are the two stated exceptions (owner's decisions,
 * 2026-12-10). Getting one wrong means a bad stream rather than a lost server, but it means that
 * for every operator at once and for every show after, so *changing* them is an admin's;
 * *reading* them — and applying a preset — stays open.
 *
 * Stated once, here, rather than as a guard remembered inside twelve routers: the role audit in
 * `guard.integration.test.ts` walks the real route table against this list, so an admin guard
 * added without an entry — or an entry with no guard — fails CI either way.
 */
export const ADMIN_ONLY: ReadonlyArray<{ mount: string; why: string }> = [
  {
    mount: "/api/setup",
    why:
      "Connect and disconnect YouTube. Getting this wrong loses the channel, not one stream — " +
      "and it accepts a Google client ID and secret. Read-only status is mounted separately, " +
      "ahead of this, and stays open to both roles.",
  },
  {
    mount: "/api/dashboard/people",
    why: "Who is here and who is an admin. A machine or a user account must not be able to grant itself more.",
  },
  {
    mount: "/api/dashboard/audit",
    why:
      "Who did what, on this deployment, for the last ninety days (issue 050). It names every " +
      "account and every machine attached to the server, and it is the record of the admin " +
      "actions themselves — reading it is the 'losing control of the server' side of the line.",
  },
  {
    mount: "/api/dashboard/devices",
    why:
      "Minting and revoking machine credentials, and the grace-mode evidence beside them " +
      "(issue 047). A device token that could mint another would be an admin with extra steps.",
  },
  {
    mount: "/api/dashboard/companion-address",
    why:
      "Changing the Companion address: the allowlist for where the fill page will send a browser " +
      "after applying. Whoever sets it decides where every fill link returns to. Reading it is " +
      "mounted separately, ahead of this, and stays open to both roles, because the fill page " +
      "checks redirects against it.",
  },
  {
    mount: "/api/dashboard/presets",
    why:
      "Creating, editing, deleting and importing presets (owner's decision, 2026-12-10). A " +
      "preset decides the title, description, privacy, category and stream key of every press " +
      "that names it, for every operator at once, and an import in replace mode swaps the whole " +
      "set. Reading the list and the export is mounted separately, ahead of this, and stays open " +
      "to both roles and to device tokens, because Companion and the dashboard run the show on " +
      "them; applying a preset goes through the action routes, which stay open.",
  },
  {
    mount: "/api/dashboard/settings",
    why:
      "Changing the app's defaults: the default stream key and category, the privacy new " +
      "broadcasts start on, the same-slot window and the shared-key policy (owner's decision, " +
      "2026-12-10). They change where every press lands and what it does, for every operator at " +
      "once. Reading them is mounted separately, ahead of this, and stays open to both roles and " +
      "to device tokens, because the dashboard and Companion run the show on them.",
  },
  {
    mount: "/api/dashboard/notify",
    why:
      "Changing phone push and the Public base URL. The base URL is what every fill link and " +
      "invite link is built from, and the topic decides whose phone a fill request reaches. " +
      "Reading it is mounted separately, ahead of this, and stays open to both roles.",
  },
  {
    mount: "/api/dashboard/webhook",
    why:
      "Changing the state webhook: whoever sets it decides where every state change is sent. " +
      "Reading it is mounted separately, ahead of this, and stays open to both roles.",
  },
  {
    mount: "/api/dashboard/cross-site",
    why:
      "The switch for cross-site protection and the record of what it refused. Turning it off " +
      "re-opens every state-changing route to any web page a browser on the network has open — " +
      "the 'losing control of the server' side of the line, not a way to run a stream.",
  },
  {
    mount: "/api/dashboard/app/update/install",
    why:
      "Installs the staged update, which restarts the app and drops Companion for the length of " +
      "the restart. A user account or a device token that could do that mid-show would be able " +
      "to take the server down; reading update state and checking for one stay open to both roles.",
  },
];

/**
 * What a signed-in user is told when they try to change an app-wide setting. FORBIDDEN, like every
 * admin refusal; worded so a caller that shows the server's message says what was refused.
 */
export const SETTINGS_REFUSAL = "Only an admin can change the app's settings.";

/** What a signed-in user is told when they try to create, edit, delete or import a preset. */
export const PRESETS_REFUSAL = "Only an admin can change presets.";

/**
 * Mounts the cross-site guard (see auth/crossSite.ts).
 *
 * Called **first**, before the body parser and the audit trail: a refused request must cost a
 * look at its headers and a counter, and nothing else. A hostile page can repeat one as fast as
 * it likes; behind the parser each would have its body read, and behind the trail each would be
 * a line in `audit.log`.
 *
 * At the root, like the trail, so it stays out of the route table the guard audit walks — it is
 * middleware, not an endpoint, and it filters to state-changing `/api/` requests itself.
 */
export function mountCrossSiteGuard(app: Express, auth: Auth): void {
  app.use(auth.crossSite.middleware());
}

/**
 * Mounts the audit trail (issue 050, PRD-15 §3).
 *
 * Called **before** every route mount, boot routes included, and that ordering is load-bearing:
 * the middleware registers a `finish` listener on the way in, so a route mounted ahead of it —
 * sign-in, setup, connecting YouTube — would answer without ever being recorded.
 *
 * Mounted at the root rather than at `/api`, so it stays out of the route table the guard audit
 * walks: it is middleware like `express.json`, not an endpoint, and it filters to `/api/` itself.
 */
export function mountAuditTrail(app: Express, deps: AuditTrailDeps): void {
  app.use(auditTrail(deps));
}

/**
 * Routes that must answer in *both* boot modes: before YouTube credentials exist and after. Kept
 * here rather than inline in server.ts so the audit test can mount the real thing, guards
 * included, instead of a hand-rolled copy that can drift (PRD-05 §2.1).
 *
 * `/api/setup` and `/api/dashboard/app` are guarded. On a hosted deployment the admin is seeded,
 * never claimed, so setup belongs to that admin and to nobody who merely found the host first
 * (PRD-15 §2) — and to that admin alone, not to every signed-in account (issue 045; see
 * {@link ADMIN_ONLY}). On a desktop/LAN install no account exists, both guards are pass-throughs,
 * and nothing about first run changes.
 */
export function mountBootRoutes(
  app: Express,
  deps: { auth: Auth; setup: SetupDeps; appInfo: AppInfoDeps },
): void {
  app.use("/api/auth", authRouter(deps.auth));
  // Connection status is the one readable half: booleans, no secrets, and the whole dashboard is
  // built on it (see setupStatusHandler). Registered before the mount below so the admin guard
  // there cannot swallow it, and audited as a mount of its own.
  app.get("/api/setup/status", deps.auth.requireSession(), setupStatusHandler(deps.setup));
  // The hosted flow's return trip. Registered ahead of the admin mount below for the same reason
  // status is — so that mount's guards cannot answer it — but guarded in its own right, with a
  // refusal a browser can read (see requireConnectCallback).
  app.get(
    "/api/setup/oauth/callback",
    requireConnectCallback(deps.auth),
    setupCallbackHandler(deps.setup),
  );
  app.use(
    "/api/setup",
    deps.auth.requireSession(),
    deps.auth.requireAdmin(),
    setupRouter(deps.setup),
  );
  // Ahead of the app-info mount below, so its guards answer first: installing an update restarts
  // the app, and that belongs to an admin (see ADMIN_ONLY). Guards only — the route itself lives
  // in appInfoRouter with the rest of the update surface.
  app.use(
    "/api/dashboard/app/update/install",
    deps.auth.requireSession(),
    deps.auth.requireAdmin(),
  );
  app.use("/api/dashboard/app", deps.auth.requireSession(), appInfoRouter(deps.appInfo));
  // Here rather than in mountApiRoutes because the guard is on in setup mode too — disconnecting
  // and saving credentials are among the requests it protects — so its switch must be reachable
  // there as well.
  app.use(
    "/api/dashboard/cross-site",
    deps.auth.requireSession(),
    deps.auth.requireAdmin(),
    crossSiteRouter(deps.auth),
  );
}

/**
 * Mounts every API route that exists once the server has working credentials. Kept apart from
 * server.ts (which owns config, the YouTube client, the poll loop and the HTTP/WS server) so the
 * route table itself — mount paths included — is what the integration tests exercise, rather than
 * a hand-rolled copy of it that can drift (PRD-05 §2.1).
 *
 * The boot-mode routes are not here — see {@link mountBootRoutes}.
 */
export function mountApiRoutes(app: Express, ctx: AppContext): void {
  // A preset press with nothing to update creates through the prepare route's own code, which
  // needs this context (shared/presetPress.ts, routes/broadcasts.ts presetCreator).
  ctx.runner.setPresetCreator(presetCreator(ctx));
  // Liveness check — unauthenticated (PRD §5.2 exempts /health). Registered ahead of the guard
  // below so the prefix match on /api/dashboard cannot reach it, and ahead of /api/feedback so
  // it is not swallowed by the Companion router.
  app.get("/api/feedback/health", (_req, res) => {
    const c = ctx.cache.snapshot();
    const q = ctx.quota.snapshot();
    res.json({
      status: c.health,
      authenticated: c.health !== "auth_error",
      apiEnabled: ctx.store.get().service.apiEnabled,
      message: c.healthMessage,
      quotaUsed: q.used,
      quotaLimit: q.limit,
      quotaRemaining: q.remaining,
    });
  });

  // Companion-facing endpoints, behind the grace-mode guard (issue 047). It admits a device
  // token, admits a signed-in browser, and — while the key requirement is off — admits a tokenless
  // caller *and records it*, because a module older than issue 048 has no token field to send. It
  // is still listed in GUARD_EXEMPTIONS: a tokenless request gets through on a deployment that has
  // not turned the switch on (issue 049), and that stays a stated, reviewable fact.
  const companion = ctx.auth.requireCompanion();
  app.use("/api/action", companion, actionRouter(ctx));
  app.use("/api/feedback", companion, feedbackRouter(ctx));
  // SSE stream — an alternative to polling for any custom integration. The guard is repeated
  // here even though the `/api/feedback` mount above already prefix-matches this path: a route
  // that carries its own guard cannot be left open by someone moving the mount. Matching twice
  // is why the guard records tokenless callers once per request rather than once per run — it
  // was counting a single Companion connection as two.
  app.get("/api/feedback/stream", companion, streamHandler(ctx));

  // Everything browser-facing, behind one guard (issue 044). A prefix guard rather than a guard
  // per mount, so the default for a route added below is "closed": forgetting to repeat the guard
  // is the mistake this slice exists to make impossible, not one to re-open twelve times.
  //
  // The guard is a pass-through on a deployment with no accounts, so a desktop/LAN install cannot
  // be locked out by it — that switch (issue 043) is what makes widening it safe.
  //
  // "Browser-facing" is not the whole truth: the Companion module also calls five routes under
  // this prefix — GET presets / categories / streams, PUT service, POST fill-request. Issue 047
  // closes the gap issue 044 left open here: requireSession() now also admits a device token, so
  // a token-carrying module reaches these five as it reaches its own bases. What it still cannot
  // reach is anything in ADMIN_ONLY — requireAdmin() refuses a device token outright.
  app.use("/api/dashboard", ctx.auth.requireSession());

  // Presets: read by any session or device token, changed by an admin only, per ADMIN_ONLY
  // above. The reads go first so the admin mount's guard cannot swallow them. Applying a preset
  // is not under this prefix — it is an action route — so a user still runs the show with them.
  app.get("/api/dashboard/presets", presetsListHandler(ctx));
  app.get("/api/dashboard/presets/export", presetsExportHandler(ctx));
  app.use("/api/dashboard/presets", ctx.auth.requireAdmin(PRESETS_REFUSAL), presetsRouter(ctx));
  // App-wide configuration: read by any session, changed by an admin only, per ADMIN_ONLY above.
  // Each read is registered ahead of its admin mount so that mount's guard cannot swallow it, as
  // the Companion address's is below. On an install with no accounts requireAdmin() is a
  // pass-through, so the desktop operator still changes them as before.
  app.get("/api/dashboard/settings", settingsReadHandler(ctx));
  app.use("/api/dashboard/settings", ctx.auth.requireAdmin(SETTINGS_REFUSAL), settingsRouter(ctx));
  app.use("/api/dashboard/state", stateRouter(ctx));
  app.use("/api/dashboard/categories", categoriesRouter(ctx));
  app.use("/api/dashboard/streams", streamsRouter(ctx));
  app.use("/api/dashboard/target", targetRouter(ctx));
  // Disarm the go-live latch (tester report 4, item 2). Behind the session guard above, as the
  // actions are: anyone who may run a preset may drop the one waiting.
  app.use("/api/dashboard/latch", latchRouter(ctx));
  // Ahead of the broadcasts router, so its `/:id` routes can never read "prepare-and-go" as an id.
  app.use("/api/dashboard/broadcasts/prepare-and-go", prepareAndGoRouter(ctx));
  app.use("/api/dashboard/broadcasts", broadcastsRouter(ctx));
  app.use("/api/dashboard/ingestion", ingestionRouter(ctx));
  app.get("/api/dashboard/webhook", webhookReadHandler(ctx));
  app.use("/api/dashboard/webhook", ctx.auth.requireAdmin(SETTINGS_REFUSAL), webhookRouter(ctx));
  app.use("/api/dashboard/service", serviceRouter(ctx));
  app.use("/api/dashboard/logs", logsRouter(ctx));
  // Roles and the people who hold them — admin only, per ADMIN_ONLY above.
  app.use("/api/dashboard/people", ctx.auth.requireAdmin(), peopleRouter({ store: ctx.store, auth: ctx.auth }));
  // Credentials for machines, and the grace-mode readout — admin only, per ADMIN_ONLY above.
  app.use("/api/dashboard/devices", ctx.auth.requireAdmin(), devicesRouter({ store: ctx.store, auth: ctx.auth }));
  // Who did what, and it survived the restart — admin only, per ADMIN_ONLY above.
  app.use("/api/dashboard/audit", ctx.auth.requireAdmin(), auditRouter({ audit: ctx.audit }));
  // Companion key → dashboard-popup/phone-push fill flow (issue 003 trigger).
  app.use("/api/dashboard/fill-request", fillRequestRouter(ctx));
  app.get("/api/dashboard/notify", notifyReadHandler(ctx));
  app.use("/api/dashboard/notify", ctx.auth.requireAdmin(SETTINGS_REFUSAL), notifyRouter(ctx));
  // Where other machines reach this app — fill links and Companion's base URL (spec 7.1).
  app.use("/api/dashboard/base-url", baseUrlRouter(ctx));
  app.use("/api/dashboard/server-values", serverValuesRouter(ctx));
  // Where the fill page may return to. Read by any session — the fill page checks its redirect
  // against it — and registered ahead of the admin mount below so that mount's guard cannot
  // swallow the read. Changed by an admin only, per ADMIN_ONLY above.
  app.get("/api/dashboard/companion-address", companionAddressReadHandler(ctx));
  app.use(
    "/api/dashboard/companion-address",
    ctx.auth.requireAdmin(),
    companionAddressRouter(ctx),
  );
  // Live SSE stream so the dashboard reacts instantly instead of polling. Unlike the feedback
  // stream it re-sends state on every heartbeat, so the page can tell a quiet channel from a dead
  // server (spec 2.3) — see streamHandler.
  app.get("/api/dashboard/stream", streamHandler(ctx, { resendOnHeartbeat: true, dashboard: true }));
  // Same handler under a dashboard-namespaced base. The split is by caller, not
  // legacy: /api/action/* is the Companion base, /api/dashboard/action/* is the
  // dashboard base. Both are intentional and supported (issue 027).
  app.use("/api/dashboard/action", actionRouter(ctx));
}

/**
 * Serves the built React dashboard, when the build is present. The catch-all is deliberately
 * unguarded: it is what hands a signed-out browser the login page (PRD-15 §6). Its negative
 * lookahead keeps it off `/api/`, so it can never answer for a guarded endpoint.
 */
export function mountWebApp(app: Express, webDist: string): void {
  if (!fs.existsSync(webDist)) return;
  app.use(express.static(webDist));
  app.get(/^(?!\/api\/).*/, (_req, res) => {
    res.sendFile(path.join(webDist, "index.html"));
  });
}

/**
 * The last word on a request that failed outside a route's own try/catch: a JSON body in this
 * app's error shape, never express's default page.
 *
 * Two things reached that default page before this existed. A body that is not valid JSON fails
 * inside `express.json()`, ahead of every route, and a route that passes an error to `next()` has
 * nowhere else to send it. Express answers both with an HTML document carrying the stack trace —
 * absolute install paths included — unless NODE_ENV is `production`, which the desktop build does
 * not set. Every caller of this API parses JSON, so that page was also simply the wrong currency.
 *
 * Mounted **last**, after every route and the dashboard catch-all, which is where express looks
 * for an error handler. The status code is kept as the failing middleware set it (400 for a body
 * that does not parse, 413 for one that is too large, 404 for a file that is not there), so only
 * the body changes.
 *
 * A 4xx is the client's: INVALID_REQUEST (FORBIDDEN or UNAUTHENTICATED where the status says
 * so), with the error's own message when it is marked safe to show, and nothing logged. A 5xx is
 * this server failing: SERVER_ERROR with no detail in the body, and the error in the log. And only
 * the API answers in JSON — off it the caller is a browser loading a page, such as `/` with the
 * dashboard build missing, so it gets the status line in plain text.
 */
export function mountErrorHandler(app: Express): void {
  const handler: ErrorRequestHandler = (err: unknown, req, res, next) => {
    // Once the response has started there is nothing left to rewrite; express's own handler
    // closes the connection, which is the documented thing to do here.
    if (res.headersSent) {
      next(err);
      return;
    }
    const status = errorStatus(err);
    if (status >= 500) console.error("[server] request failed:", err);
    if (!API_PATH.test(req.originalUrl)) {
      res.status(status).type("text/plain").send(http.STATUS_CODES[status] ?? "Error");
      return;
    }
    res
      .status(status)
      .json(toErrorBody(status >= 500 ? new AppError("SERVER_ERROR") : clientError(err, status)));
  };
  app.use(handler);
}

/**
 * `/api`, `/api/…` and `/api?…` — not a page whose path merely starts the same, like `/apiary`.
 * Case-insensitive, as express routes: `/API/x` reaches the `/api/x` handler, so it answers alike.
 */
const API_PATH = /^\/api(\/|$|\?)/i;

/** What a client error passed to `next()` says: see {@link mountErrorHandler}. */
function clientError(err: unknown, status: number): AppError {
  const { type, expose, message } = (err ?? {}) as {
    type?: unknown;
    expose?: unknown;
    message?: unknown;
  };
  if (status === 401) return new AppError("UNAUTHENTICATED");
  if (status === 403) return new AppError("FORBIDDEN");
  // http-errors (and so the body parser and express's router) set `expose` on a 4xx whose message
  // is written for the client. Anything else may quote a path or a stack, so it gets the status line.
  const safe = expose === true && typeof message === "string" && message ? message : undefined;
  const curated = typeof type === "string" ? BODY_PARSER_REFUSALS.get(type) : undefined;
  return new AppError("INVALID_REQUEST", curated ?? safe ?? http.STATUS_CODES[status]);
}

/**
 * Plainer words for the body parser's commonest refusals (types from its README, "Errors"). The
 * rest keep the parser's own message, which it marks safe to show. Its 500s are not refusals:
 * they are answered as this server's failure like any other 5xx.
 */
const BODY_PARSER_REFUSALS = new Map<string, string>([
  ["entity.parse.failed", "The request body is not valid JSON."],
  ["entity.too.large", "The request body is too large."],
  ["encoding.unsupported", "The request body's content encoding is not supported."],
  ["charset.unsupported", "The request body's character set is not supported."],
]);

/**
 * The status an error carries (`status` or `statusCode`, as http-errors sets both), else 500. Each
 * is judged on its own, so a `status` that is no error status cannot hide a valid `statusCode`.
 */
function errorStatus(err: unknown): number {
  const { status, statusCode } = (err ?? {}) as { status?: unknown; statusCode?: unknown };
  for (const given of [status, statusCode]) {
    if (typeof given === "number" && Number.isInteger(given) && given >= 400 && given <= 599) return given;
  }
  return 500;
}
