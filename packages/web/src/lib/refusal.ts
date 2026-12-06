import { ApiError } from "../api.js";

/**
 * The server's own words when it refused a request as coming from another website (#71's
 * cross-site protection), else null. The message names PUBLIC_ORIGIN and CROSS_SITE_GUARD, so it
 * is shown as sent.
 *
 * Only for routes any signed-in account may read (the category and stream-key lists, the
 * broadcast list, the signal check). On those, a 403 has no other cause.
 */
export function refusalMessage(err: unknown): string | null {
  return err instanceof ApiError && err.code === "FORBIDDEN" ? err.message : null;
}
