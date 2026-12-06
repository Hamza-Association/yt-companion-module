/**
 * The "Companion address" setting and the fill page's redirect rule (owner's decision,
 * 2026-12-07).
 *
 * `/fill?preset=…&redirect=<url>` used to follow any http(s) URL after a fill — an open redirect
 * on a hosted install. Checking the target's IP would refuse the names operators actually type:
 * `http://companion.hamzacami.org:8000` is a real domain whose DNS points at 127.0.0.1, and the
 * fill page never looks a name up. So the operator says where their Companion is, once, and the
 * rule trusts that origin plus the addresses that are local by their text alone.
 *
 * Pure and DOM-free, so the server validates the setting and the fill page checks a redirect with
 * the same code.
 */

/** What became of an address typed into the setting. */
export type CompanionAddressParse =
  | { ok: true; value: string | null }
  | { ok: false; reason: string };

/**
 * Validates and normalises the setting. Empty (or null) clears it. Anything else must be an
 * `http(s)` origin: scheme, host and optional port, with no path, query or fragment. Trailing
 * slashes are forgiven, since that is how a browser's address bar shows an origin.
 *
 * The stored value is the URL's own `origin` — lowercased host, default port dropped — so the
 * redirect rule can compare it to a target's origin as plain strings.
 */
export function parseCompanionAddress(raw: string | null | undefined): CompanionAddressParse {
  const trimmed = (raw ?? "").trim();
  if (trimmed === "") return { ok: true, value: null };
  const stripped = trimmed.replace(/\/+$/, "");
  let url: URL;
  try {
    url = new URL(stripped);
  } catch {
    return {
      ok: false,
      reason: `That is not a web address. Give it like ${EXAMPLE_ADDRESS}.`,
    };
  }
  // Before anything else: `companion.local:8000` parses, as a URL whose *scheme* is
  // `companion.local:` — the commonest slip, and one that deserves its own answer.
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return {
      ok: false,
      reason: `Start the address with http:// or https://, like ${EXAMPLE_ADDRESS}.`,
    };
  }
  if (url.username !== "" || url.password !== "") {
    return { ok: false, reason: "Leave the user name or password out of the address." };
  }
  // Read off the text as well as the parsed URL: a bare `?` or `#` parses to an empty search or
  // hash, and is still not part of an origin.
  if (url.pathname !== "/" || /[?#]/.test(stripped)) {
    return {
      ok: false,
      reason: `Give only the address — scheme, host and port, like ${EXAMPLE_ADDRESS} — without a path, query or fragment.`,
    };
  }
  return { ok: true, value: url.origin };
}

const EXAMPLE_ADDRESS = "http://companion.local:8000";
