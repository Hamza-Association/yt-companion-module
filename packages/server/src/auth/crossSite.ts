import type { IncomingMessage } from "node:http";
import type { NextFunction, Request, RequestHandler, Response } from "express";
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
 * same host — a different origin) and a bare `Origin` are decided by comparing the origin with
 * the host this server was reached on.
 *
 * **The second check.** A body on a state-changing request must be sent as JSON. `express.json()`
 * silently ignores any other type, and several actions have nothing but optional fields — so a
 * `text/plain` body was accepted, discarded, and the action ran with its defaults. A JSON content
 * type is also what forces a browser to ask permission (a preflight) first, which this server
 * never grants. A request with no body is not asked for a content type: there is nothing to label.
 *
 * **Not covered:** DNS rebinding (a page whose own hostname is re-pointed at this server is
 * "same-origin" by every header there is). That needs a Host allow-list, which a LAN install
 * reached by IP address cannot have without configuration.
 */

const STATE_CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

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
  /** Full origins that are this deployment by configuration (PUBLIC_ORIGIN, the public base URL). */
  ownOrigins?: string[];
}

function first(value: string | string[] | undefined): string | undefined {
  const one = Array.isArray(value) ? value[0] : value;
  return one?.split(",")[0]?.trim() || undefined;
}

/**
 * Whether the request actually has a body. Not express's own test, which counts
 * `Content-Length: 0` as one — and that is exactly what a browser and Node's `fetch` send with a
 * bodiless POST, so the "press undo" kind of request would be asked to label a body it lacks.
 */
function carriesBody(req: IncomingMessage): boolean {
  if (req.headers["transfer-encoding"] !== undefined) return true;
  const length = Number(req.headers["content-length"]);
  return Number.isFinite(length) && length > 0;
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

  // No browser labels at all: not a page.
  if (!origin) return { allowed: true };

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

export class CrossSiteGuard {
  private readonly store: JsonStore;
  private readonly now: () => number;
  private publicOrigin = "";
  private trustForwardedHost = false;
  private refusedCount = 0;
  private lastRefused: CrossSiteReadout["lastRefused"] = null;

  constructor(store: JsonStore, now: () => number = Date.now) {
    this.store = store;
    this.now = now;
  }

  /**
   * What only the boot configuration knows: the public origin of a hosted deployment, and whether
   * a proxy's `X-Forwarded-Host` may be believed (the same TRUST_PROXY that governs
   * `X-Forwarded-For` — unset, the header is whatever the caller typed and is ignored).
   */
  configure(opts: { publicOrigin?: string; trustForwardedHost?: boolean }): void {
    this.publicOrigin = opts.publicOrigin ?? "";
    this.trustForwardedHost = Boolean(opts.trustForwardedHost);
  }

  /** True while cross-site requests are refused rather than only counted. */
  get enforcing(): boolean {
    return this.store.get().crossSite.enforcing;
  }

  async setEnforcing(enforcing: boolean): Promise<void> {
    await this.store.update((s) => {
      s.crossSite.enforcing = enforcing;
    });
  }

  readout(): CrossSiteReadout {
    return {
      enforcing: this.enforcing,
      refusedCount: this.refusedCount,
      lastRefused: this.lastRefused,
    };
  }

  /**
   * The express half. Mounted ahead of everything, the audit trail included: a hostile page can
   * repeat a refused request as fast as it likes, and each one must cost a counter, not a line in
   * `audit.log` or a write to the store.
   */
  middleware(): RequestHandler {
    return (req: Request, res: Response, next: NextFunction) => {
      if (!STATE_CHANGING.has(req.method) || !req.path.toLowerCase().startsWith("/api/")) {
        next();
        return;
      }
      let verdict = this.judge(req);
      if (verdict.allowed && carriesBody(req) && !req.is("application/json")) {
        verdict = { allowed: false, reason: "content-type", origin: first(req.headers.origin) ?? null };
      }
      if (verdict.allowed) {
        next();
        return;
      }
      this.record(verdict, req.originalUrl.split("?")[0]);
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
                "Send the request body as JSON (Content-Type: application/json).",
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
              "Refused: this request came from another website, not from this app's own pages. " +
                "If it should have worked, an admin can turn off cross-site protection in Settings.",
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
    this.record(verdict, (req.url ?? "/").split("?")[0]);
    return !this.enforcing;
  }

  private judge(req: IncomingMessage): CrossSiteVerdict {
    const ownOrigins = [this.publicOrigin, this.store.get().notify.publicBaseUrl].filter(Boolean);
    return judgeOrigin({
      site: first(req.headers["sec-fetch-site"]),
      origin: first(req.headers.origin),
      hosts: [
        first(req.headers.host),
        this.trustForwardedHost ? first(req.headers["x-forwarded-host"]) : undefined,
      ],
      ownOrigins,
    });
  }

  private record(verdict: Extract<CrossSiteVerdict, { allowed: false }>, route: string): void {
    this.refusedCount += 1;
    this.lastRefused = {
      at: new Date(this.now()).toISOString(),
      // Capped: this is a header a stranger wrote, shown on a settings page.
      origin: verdict.origin ? verdict.origin.slice(0, 200) : null,
      route: route.slice(0, 200),
      reason: verdict.reason,
    };
  }
}
