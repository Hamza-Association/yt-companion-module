import type { IncomingMessage } from "node:http";
import express, { type NextFunction, type Request, type RequestHandler, type Response } from "express";
import type { CrossSiteReadout } from "@app/shared";
import type { JsonStore } from "../storage/jsonStore.js";
import { AppError, toErrorBody } from "../core/errors.js";

/**
 * The cross-site guard (audit 2026-12-06, finding S1).
 *
 * **The hole.** A browser will send a state-changing request to this server on behalf of *any*
 * page the person has open. A POST with no body, or with a `text/plain` one, is a "simple
 * request": it needs no CORS preflight, so the absence of CORS headers here stops the page from
 * reading the answer and does nothing to stop the request from running. On an install with no
 * accounts every guard is a pass-through, so a page open on the operator's PC — or on any PC on
 * the LAN — could `POST /api/action/privacy` and flip a live broadcast public. (With accounts the
 * SameSite=Lax session cookie already keeps such a request signed out.)
 *
 * **The check.** Browsers label where a request comes from, in headers a page cannot set:
 *
 * - `Sec-Fetch-Site` — `same-origin`, `same-site`, `cross-site`, or `none` (typed, bookmarked).
 * - `Origin` — sent on every cross-origin request that is not a plain GET.
 *
 * A request that carries neither did not come from a browser at all: the Companion module (Node's
 * `fetch` and `ws` send no `Origin`), Companion's generic HTTP module, curl, a script. Those are
 * let through untouched — this guard is about pages, and a caller that is not a page has nothing
 * to be confused about.
 *
 * So: `same-origin` and `none` pass. `cross-site` is refused. `same-site` (another port on the
 * same host, a sibling subdomain — a different origin) and a bare `Origin` are decided by
 * comparing the origin with the host this server was reached on; a request labelled `same-site`
 * that carries no `Origin` to compare is refused, since the label alone says it is not ours.
 *
 * **The second check.** A body on a state-changing request must be sent as JSON. `express.json()`
 * silently ignores any other type, and several actions have nothing but optional fields — so a
 * `text/plain` body was accepted, discarded, and the action ran with its defaults. A JSON content
 * type is also what forces a browser to ask permission (a preflight) first, which this server
 * never grants. A request with no body is not asked for a content type: there is nothing to label.
 *
 * **Reads that spend.** GETs are otherwise out of scope — a page cannot read the answer without
 * CORS, which is never granted — but a few of them cost YouTube quota on every call, and a page
 * needs no permission to fire `new Image().src = …` at one in a loop. Ten thousand units go in
 * seconds, and privacy, title and undo then fail for the rest of the day. Those routes, listed in
 * {@link QUOTA_SPENDING_READS}, get the same origin check on GET. Only those: the key images,
 * health and the cached feedback routes are meant to be fetched or embedded from elsewhere.
 *
 * **Not covered:** a browser too old to send `Sec-Fetch-Site` gives a no-cors GET no marking at
 * all (no `Origin` either), so the read rule cannot see it. And DNS rebinding (a page whose own hostname is re-pointed at this server is
 * "same-origin" by every header there is). That needs a Host allow-list, which a LAN install
 * reached by IP address cannot have without configuration.
 */

const STATE_CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * GET mounts whose handlers call YouTube, so every request can cost quota (audited 2026-12-07 by
 * reading each GET route for `ctx.yt` use):
 *
 * - `/api/dashboard/broadcasts` — the list (three calls, uncached) and `/:id/edit` (one or two).
 * - `/api/dashboard/ingestion` — one `liveStreams.list`, uncached.
 * - `/api/dashboard/streams` — one call whenever its 1-minute cache is cold or the call failed.
 * - `/api/dashboard/categories` — one call until the first success is cached.
 *
 * Prefixes, so everything under a mount is covered. A route added under one of these is covered
 * without anyone remembering to list it; a *new* quota-spending mount has to be added here, and
 * the guard test fails if an entry stops naming a real mount.
 */
export const QUOTA_SPENDING_READS: readonly string[] = [
  "/api/dashboard/broadcasts",
  "/api/dashboard/ingestion",
  "/api/dashboard/streams",
  "/api/dashboard/categories",
];

function spendsQuota(path: string): boolean {
  const p = path.toLowerCase();
  return QUOTA_SPENDING_READS.some((prefix) => p === prefix || p.startsWith(`${prefix}/`));
}

export type CrossSiteVerdict =
  | { allowed: true }
  | { allowed: false; reason: "cross-site" | "content-type"; origin: string | null };

export interface CrossSiteRequest {
  /** `Sec-Fetch-Site`, as sent. */
  site?: string;
  /** `Origin`, as sent. */
  origin?: string;
  /** Every host this server may legitimately be addressed as for this request, `host[:port]`. */
  hosts: Array<string | undefined>;
  /** Full origins that are this deployment by configuration (PUBLIC_ORIGIN). */
  ownOrigins?: string[];
}

function first(value: string | string[] | undefined): string | undefined {
  const one = Array.isArray(value) ? value[0] : value;
  return one?.split(",")[0]?.trim() || undefined;
}

/**
 * Whether the request carries a body that has to be labelled. Not express's own test, which
 * counts `Content-Length: 0` as one — and that is exactly what a browser and Node's `fetch` send
 * with a bodiless POST, so the "press undo" kind of request would be asked to label a body it
 * lacks.
 *
 * `Transfer-Encoding` alone proves nothing either: it says how a body would be framed, and some
 * clients send every POST chunked, empty ones included. Without reading the stream the only
 * evidence of a chunked body is that the sender labelled it — so chunked counts when a
 * Content-Type came with it. A chunked body with no type at all is let through; express ignores
 * it, which leaves a request no different from the bodiless one that is allowed anyway.
 */
function carriesBody(req: IncomingMessage): boolean {
  const length = Number(req.headers["content-length"]);
  if (Number.isFinite(length) && length > 0) return true;
  return (
    req.headers["transfer-encoding"] !== undefined && req.headers["content-type"] !== undefined
  );
}

/** `host[:port]` of an origin, with the scheme's default port dropped — how a Host header reads. */
function hostOf(origin: string): string | null {
  try {
    return new URL(origin).host.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Whether a browser-labelled request comes from this server's own pages. Pure, so the table of
 * cases can be tested without a socket.
 */
export function judgeOrigin(req: CrossSiteRequest): CrossSiteVerdict {
  const site = req.site?.trim().toLowerCase();
  const origin = req.origin?.trim() || null;

  // The browser's own verdict, where it gives a decisive one.
  if (site === "same-origin" || site === "none") return { allowed: true };
  if (site === "cross-site") return { allowed: false, reason: "cross-site", origin };

  // No Origin to compare. That means "not a browser" only when the browser's own label is
  // missing as well. A label that is present and is neither `same-origin` nor `none` —
  // `same-site` (another port on this host, a sibling subdomain), or a value this code does
  // not know — came from a page that is not this server's, and a no-cors GET or HEAD from such
  // a page carries no Origin at all. Letting it through on "no Origin" was a way round.
  if (!origin) {
    return site ? { allowed: false, reason: "cross-site", origin: null } : { allowed: true };
  }

  // `Origin: null` is what a sandboxed frame, a `file:` page or a `data:` URL sends. None of
  // those is this server's dashboard.
  const host = hostOf(origin);
  if (!host) return { allowed: false, reason: "cross-site", origin };

  const reachedAs = req.hosts
    .filter((h): h is string => Boolean(h))
    .map((h) => h.toLowerCase());
  if (reachedAs.includes(host)) return { allowed: true };

  const own = (req.ownOrigins ?? []).map((o) => hostOf(o)).filter(Boolean);
  if (own.includes(host)) return { allowed: true };

  return { allowed: false, reason: "cross-site", origin };
}


/** Express's own answer to "is this peer a proxy we trust?", for one `trust proxy` setting. */
type TrustFn = (address: string, hop: number) => boolean;

/**
 * Compiled by express itself rather than re-implemented: `trust proxy` may be `true`, a hop count,
 * `loopback`, or a list of addresses and subnets, and the meaning of each is express's to define.
 * A throwaway app compiles the setting, and `trust proxy fn` is where express keeps the result — the
 * function behind `req.ip` and `req.hostname`. It is an express-internal name, so the guard tests
 * pin every form (off, subnet, name, hop count) and fail if a future express moves it.
 */
function compileTrust(setting: boolean | number | string): TrustFn {
  const probe = express();
  probe.set("trust proxy", setting);
  return probe.get("trust proxy fn") as TrustFn;
}

/** What a refused caller is told to do about it — the same two routes in both refusals. */
const WAY_OUT =
  "If this request should have worked: on a hosted install set PUBLIC_ORIGIN to the address the " +
  "dashboard is opened at; an admin can turn cross-site protection off in Settings; and if " +
  "Settings itself is refused, start the server with CROSS_SITE_GUARD=off.";

/**
 * How often a refused cross-site request is reported to the activity feed and the audit log, at
 * most. The first is reported at once; the rest within the window are counted into one report at
 * the window's end (a timer, so a burst followed by silence is still told), and a page repeating
 * the request as fast as it likes costs one line a minute. With the protection off, a let-through
 * request is reported once per period it is off: the count in Settings carries the rest.
 */
export const CROSS_SITE_REPORT_EVERY_MS = 60_000;

/** What the guard tells its listener about a refused (or, while off, let-through) request. */
export interface CrossSiteReport {
  at: string;
  method: string;
  /** Capped, like `lastRefused`: a stranger wrote it. */
  origin: string | null;
  route: string;
  reason: "cross-site" | "content-type";
  /** True when it was refused; false when the protection is off and it was only counted. */
  enforced: boolean;
  /** The status a refusal answered with (403, or 415 for a body not sent as JSON); null let through. */
  status: number | null;
  /** How many more were seen since the last report and not reported on their own. */
  heldBack: number;
}

export class CrossSiteGuard {
  private readonly store: JsonStore;
  private readonly now: () => number;
  private publicOrigin = "";
  private trusts: TrustFn = () => false;
  private disabledByOperator = false;
  private refusedCount = 0;
  private letThroughCount = 0;
  private lastRefused: CrossSiteReadout["lastRefused"] = null;
  private reporter: ((report: CrossSiteReport) => void) | null = null;
  private lastReportAt = Number.NEGATIVE_INFINITY;
  private heldBack = 0;
  /** The latest refusal held back, told when the window ends if nothing else told it first. */
  private pending: CrossSiteReport | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  /** A let-through request has been reported since the protection last went off. */
  private offReported = false;

  constructor(store: JsonStore, now: () => number = Date.now) {
    this.store = store;
    this.now = now;
  }

  /**
   * What only the boot configuration knows. Each field is applied only when given, so a caller
   * can set one without resetting the others.
   *
   * - `publicOrigin`: the public origin of a hosted deployment (PUBLIC_ORIGIN).
   * - `trustProxy`: express's `trust proxy` setting (TRUST_PROXY). `X-Forwarded-Host` is believed
   *   on exactly the terms that setting gives `X-Forwarded-For`: only when the *peer address* is
   *   one express would trust. A hop count or a subnet is therefore honoured as written — "a
   *   proxy is configured somewhere" is not a reason to believe a header any caller can type.
   * - `disabledByOperator`: CROSS_SITE_GUARD=off. The guard still judges and counts, and refuses
   *   nothing, whatever the switch says. It exists because the switch is itself a request the
   *   guard can refuse: when the guard misjudges the dashboard (a proxy that rewrites Host, no
   *   PUBLIC_ORIGIN, a browser that sends no Sec-Fetch-Site) the dashboard cannot turn it off.
   *   Exempting the switch from the check would hand that same button to any web page.
   */
  configure(opts: {
    publicOrigin?: string;
    trustProxy?: boolean | number | string;
    disabledByOperator?: boolean;
  }): void {
    if (opts.publicOrigin !== undefined) this.publicOrigin = opts.publicOrigin;
    if (opts.trustProxy !== undefined) this.trusts = compileTrust(opts.trustProxy);
    if (opts.disabledByOperator !== undefined) this.disabledByOperator = opts.disabledByOperator;
  }

  /** True while cross-site requests are refused rather than only counted. */
  get enforcing(): boolean {
    return !this.disabledByOperator && this.store.get().crossSite.enforcing;
  }

  /** True when CROSS_SITE_GUARD=off is in force, so the switch has no effect. */
  get overridden(): boolean {
    return this.disabledByOperator;
  }

  async setEnforcing(enforcing: boolean): Promise<void> {
    await this.store.update((s) => {
      s.crossSite.enforcing = enforcing;
    });
    // A new period either way: the next let-through request after turning it off is told again.
    this.offReported = false;
  }

  /**
   * Who hears about refused requests (the activity feed and the audit log, wired in runtime.ts).
   * Null stops the reports: a restarted server must not keep reporting into a dead feed.
   */
  setReporter(fn: ((report: CrossSiteReport) => void) | null): void {
    this.reporter = fn;
    if (!fn) {
      if (this.flushTimer) clearTimeout(this.flushTimer);
      this.flushTimer = null;
      this.pending = null;
      this.heldBack = 0;
    }
  }

  readout(): CrossSiteReadout {
    return {
      enforcing: this.enforcing,
      disabledByOperator: this.disabledByOperator,
      refusedCount: this.refusedCount,
      letThroughCount: this.letThroughCount,
      lastRefused: this.lastRefused,
    };
  }

  /**
   * The express half. Mounted ahead of everything — the body parser and the audit trail
   * included: a hostile page can repeat a refused request as fast as it likes, and each one must
   * cost a look at its headers and a counter, not the parsing of its body, a line in `audit.log`
   * or a write to the store. It reads headers only, so it needs nothing parsed.
   */
  middleware(): RequestHandler {
    return (req: Request, res: Response, next: NextFunction) => {
      const writes = STATE_CHANGING.has(req.method) && req.path.toLowerCase().startsWith("/api/");
      // A read is judged only where reading costs quota — see QUOTA_SPENDING_READS. HEAD with
      // GET: express answers a HEAD by running the GET handler, YouTube calls and all, and a
      // page may send one as freely.
      const costlyRead = (req.method === "GET" || req.method === "HEAD") && spendsQuota(req.path);
      if (!writes && !costlyRead) {
        next();
        return;
      }
      let verdict = this.judge(req);
      if (writes && verdict.allowed && carriesBody(req) && !req.is("application/json")) {
        verdict = { allowed: false, reason: "content-type", origin: first(req.headers.origin) ?? null };
      }
      if (verdict.allowed) {
        next();
        return;
      }
      this.record(verdict, req.originalUrl.split("?")[0], req.method);
      if (!this.enforcing) {
        next();
        return;
      }
      if (verdict.reason === "content-type") {
        res
          .status(415)
          .json(
            toErrorBody(
              new AppError(
                "INVALID_REQUEST",
                `Send the request body as JSON (Content-Type: application/json). ${WAY_OUT}`,
              ),
            ),
          );
        return;
      }
      res
        .status(403)
        .json(
          toErrorBody(
            new AppError(
              "FORBIDDEN",
              `Refused: this request came from another website, not from this app's own pages. ${WAY_OUT}`,
            ),
          ),
        );
    };
  }

  /**
   * The WebSocket half. An upgrade never runs express middleware, and it is a GET — but it is not
   * read-only in effect: the socket streams live state, and a browser attaches `Origin` to every
   * WebSocket handshake while applying no same-origin policy to it at all. Returns false when the
   * handshake must be refused.
   */
  admitsUpgrade(req: IncomingMessage): boolean {
    const verdict = this.judge(req);
    if (verdict.allowed) return true;
    this.record(verdict, (req.url ?? "/").split("?")[0], "GET");
    return !this.enforcing;
  }

  /**
   * Whether a browser marks this request as coming from another website. For callers that are
   * not refusing anything — grace mode asks, so that a web page reaching a Companion-facing GET
   * is not counted as a Companion machine connecting without a key. Counts nothing itself.
   */
  fromAnotherSite(req: IncomingMessage): boolean {
    return !this.judge(req).allowed;
  }

  private judge(req: IncomingMessage): CrossSiteVerdict {
    // PUBLIC_ORIGIN only — set at boot, by whoever runs the server. Deliberately not the notify
    // settings' "public base URL": every signed-in account and device token can write that, so
    // trusting it would let any of them name another site as this server's own, which is the
    // admin-only off switch by another door.
    const ownOrigins = [this.publicOrigin].filter(Boolean);
    const peer = req.socket.remoteAddress;
    const forwardedHost =
      peer && this.trusts(peer, 0) ? first(req.headers["x-forwarded-host"]) : undefined;
    return judgeOrigin({
      site: first(req.headers["sec-fetch-site"]),
      origin: first(req.headers.origin),
      hosts: [first(req.headers.host), forwardedHost],
      ownOrigins,
    });
  }

  private record(verdict: Extract<CrossSiteVerdict, { allowed: false }>, route: string, method: string): void {
    const enforced = this.enforcing;
    if (enforced) this.refusedCount += 1;
    else this.letThroughCount += 1;
    const last = {
      at: new Date(this.now()).toISOString(),
      // Capped: this is a header a stranger wrote, shown on a settings page.
      origin: verdict.origin ? verdict.origin.slice(0, 200) : null,
      route: route.slice(0, 200),
      reason: verdict.reason,
      enforced,
    };
    this.lastRefused = last;
    const report: CrossSiteReport = {
      ...last,
      method,
      status: enforced ? (verdict.reason === "content-type" ? 415 : 403) : null,
      heldBack: 0,
    };
    if (enforced) {
      this.offReported = false;
      this.report(report);
      return;
    }
    // Off: once per period, outside the refusal window. Settings counts every one.
    if (this.offReported || !this.reporter) return;
    this.offReported = true;
    this.reporter(report);
  }

  /** Hands a refusal to the listener, at most once per {@link CROSS_SITE_REPORT_EVERY_MS}. */
  private report(report: CrossSiteReport): void {
    if (!this.reporter) return;
    const t = this.now();
    const wait = this.lastReportAt + CROSS_SITE_REPORT_EVERY_MS - t;
    if (wait > 0) {
      this.heldBack += 1;
      this.pending = report;
      if (!this.flushTimer) {
        this.flushTimer = setTimeout(() => this.flush(), wait);
        // A pending report never keeps the process alive on its own.
        this.flushTimer.unref?.();
      }
      return;
    }
    this.emit(report, t);
  }

  /** The window's end: tells the latest refusal held back, counting the others with it. */
  private flush(): void {
    this.flushTimer = null;
    const pending = this.pending;
    if (!this.reporter || !pending) return;
    // The one described is no longer "more since".
    this.heldBack -= 1;
    this.emit(pending, this.now());
  }

  private emit(report: CrossSiteReport, t: number): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.pending = null;
    this.lastReportAt = t;
    const heldBack = this.heldBack;
    this.heldBack = 0;
    this.reporter?.({ ...report, heldBack });
  }
}
