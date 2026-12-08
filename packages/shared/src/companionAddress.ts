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

/** Where the fill page may send the operator, or why it will not. */
export type FillRedirectVerdict =
  | {
      ok: true;
      url: string;
      /**
       * True when the return is Companion's own — the `companion` shorthand or the saved address —
       * so the page can say "Returning to Companion"; false for any other allowed return.
       */
      companion: boolean;
    }
  | {
      ok: false;
      /** The redirect as the link carried it, for the page to name. */
      target: string;
      /** Why it is refused, ending with where to fix it. */
      reason: string;
    };

export interface FillRedirectContext {
  /** The saved setting, as `GET /api/dashboard/companion-address` returns it. */
  companionAddress: string | null;
  /** The fill page's own origin (`window.location.origin`). */
  origin: string;
}

/** The value of `redirect` that means "the saved Companion address". */
export const COMPANION_REDIRECT = "companion";

/**
 * True when `redirect` is the shorthand for the saved Companion address. Trimmed and
 * case-insensitive, and used by everything that reads it — the link builder and the rule — so a
 * link one accepts is never one the other reads differently.
 */
export function isCompanionShorthand(value: string): boolean {
  return value.trim().toLowerCase() === COMPANION_REDIRECT;
}

/**
 * Where an admin sets the Companion address, as every refusal names it. One constant, so the
 * dashboard's Settings card can take over in one place once it ships ("Settings → Companion
 * address"); until then the guide section explains the API console's PUT.
 */
export const COMPANION_ADDRESS_HELP =
  "the fill-flow guide, “Where the fill page may return” (/guide/fill-flow.html#companion-address)";

/**
 * Decides whether the fill page may follow `redirect` after applying. Allowed:
 *
 * 1. `companion` (trimmed, any case) — the saved Companion address;
 * 2. an http(s) URL on exactly the saved address's origin (scheme, host and port);
 * 3. an http(s) URL whose host is, by its text alone, local: `localhost`, a loopback, private,
 *    Tailscale or link-local IP literal (127/8, 10/8, 172.16/12, 192.168/16, 100.64/10,
 *    169.254/16, `::1`, fc00::/7), a name ending in `.local`, or a single-label name with no dot
 *    (`stream-pc`), which only local DNS, mDNS or a hosts file can answer for. A dotted name —
 *    `companion.hamzacami.org`, or a Tailscale MagicDNS `*.ts.net` — goes through the saved
 *    address, whatever it resolves to;
 * 4. a URL on the fill page's own origin — a relative path such as `/presets`.
 *
 * Everything else is refused: other domains, other schemes (`javascript:`, `data:`), and
 * `companion` with no address saved. **No name is ever looked up**: a domain whose DNS points at
 * 127.0.0.1 is allowed only through the saved address, which is why the setting exists.
 *
 * Targets are parsed with `new URL(raw, origin)` and judged by the parsed origin, never by string
 * prefix — `//evil.example` and `/\evil.example` read like paths and are other hosts. An allowed
 * verdict carries the parsed `href`, so the page navigates to exactly what was checked.
 *
 * Refusing never touches the fill itself: the caller applies the preset either way and only
 * skips the return trip.
 */
export function checkFillRedirect(raw: string, ctx: FillRedirectContext): FillRedirectVerdict {
  const parsedSaved = parseCompanionAddress(ctx.companionAddress);
  // A stored value that no longer parses (a hand-edited store) counts as none, not as a crash.
  const saved = parsedSaved.ok ? parsedSaved.value : null;
  const refuse = (reason: string): FillRedirectVerdict => ({ ok: false, target: raw, reason });
  const notAllowed = saved
    ? `It is not the saved Companion address or a local address, so the fill page will not go there. To allow it, an admin can save it as the Companion address: see ${COMPANION_ADDRESS_HELP}.`
    : `No Companion address is saved and this is not a local address, so the fill page will not go there. An admin can set one: see ${COMPANION_ADDRESS_HELP}.`;

  if (isCompanionShorthand(raw)) {
    if (!saved) {
      return refuse(
        `The link asks to return to Companion, but no Companion address is saved. An admin can set one: see ${COMPANION_ADDRESS_HELP}.`,
      );
    }
    return { ok: true, url: new URL(saved).href, companion: true };
  }

  let url: URL;
  let ownOrigin: string | null;
  try {
    url = new URL(raw, ctx.origin);
  } catch {
    return refuse(notAllowed);
  }
  try {
    ownOrigin = new URL(ctx.origin).origin;
  } catch {
    ownOrigin = null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return refuse(`Only an http or https address can be returned to. To allow Companion's address, see ${COMPANION_ADDRESS_HELP}.`);
  }
  if (url.origin === ownOrigin || url.origin === saved || isLocalHostname(url.hostname)) {
    return { ok: true, url: url.href, companion: url.origin === saved };
  }
  return refuse(notAllowed);
}

/**
 * True when a URL's hostname is local by its text alone. Expects the WHATWG parser's canonical
 * form — lowercased, IPv4 in dotted decimal (so `0x7f.1` arrives as `127.0.0.1`), IPv6 bracketed
 * and compressed — which is what `URL.hostname` gives.
 */
function isLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  // One label, no dot (`stream-pc`): only local DNS, mDNS or a hosts file can answer for it, never
  // the public internet, so links written that way before this rule existed keep working. Tested
  // before the trailing dot is dropped: `ai.` is fully qualified — the public top-level domain —
  // not a machine name. IPv4 is always dotted once the URL parser has written it out, and IPv6
  // keeps its colons inside brackets, so neither can pass for one.
  if (lower !== "" && !lower.includes(".") && !lower.startsWith("[")) return true;
  const host = lower.replace(/\.$/, "");
  if (host === "localhost") return true;
  if (host.length > ".local".length && host.endsWith(".local")) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      // 100.64.0.0/10, carrier-grade NAT: the range Tailscale hands its devices.
      (a === 100 && b >= 64 && b <= 127) ||
      // Link-local: a cable straight between two machines, no DHCP.
      (a === 169 && b === 254)
    );
  }
  if (host.startsWith("[") && host.endsWith("]")) {
    const v6 = host.slice(1, -1);
    // fc00::/7 is a first group of fc00–fdff, which the canonical form always writes in full.
    return v6 === "::1" || /^f[cd][0-9a-f]{2}:/.test(v6);
  }
  return false;
}
