import { COMPANION_REDIRECT, isCompanionShorthand } from "@app/shared";

/**
 * Parses the Companion deep-link route `GET /fill?preset=<id>&redirect=<url>` (PRD §6).
 * Pure: takes the location parts so it is testable without a DOM.
 */
export interface FillRoute {
  presetId: string;
  /**
   * Where the link asks to return after a successful apply, exactly as it carried it, or null
   * when absent. **Not checked here**: the fill page checks it against the saved Companion address
   * (`checkFillRedirect` in `@app/shared`) and, when it refuses, says why — which it could not do
   * for a value this parser had already thrown away.
   */
  redirect: string | null;
}

/** True for an absolute http(s) URL. */
export function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Builds the absolute Companion deep-link `GET /fill?preset=<id>[&redirect=<url>]`.
 * Absolute so it pastes straight into a Companion HTTP action. The redirect is kept when it is
 * `companion` (the saved Companion address) or an http(s) URL, and dropped otherwise; whether the
 * fill page then follows it is decided there, against the saved address.
 */
export function buildFillUrl(
  origin: string,
  presetId: string,
  redirect?: string | null,
): string {
  const params = new URLSearchParams({ preset: presetId });
  // The shorthand is read exactly as the fill page reads it (isCompanionShorthand), and written
  // in its plain form.
  if (redirect && isCompanionShorthand(redirect)) params.set("redirect", COMPANION_REDIRECT);
  else if (redirect && isHttpUrl(redirect)) params.set("redirect", redirect);
  return `${origin.replace(/\/$/, "")}/fill?${params.toString()}`;
}

export function parseFillRoute(loc: { pathname: string; search: string }): FillRoute | null {
  if (loc.pathname !== "/fill") return null;
  const params = new URLSearchParams(loc.search);
  const presetId = params.get("preset");
  if (!presetId) return null;
  const redirect = params.get("redirect")?.trim();
  return { presetId, redirect: redirect ? redirect : null };
}
