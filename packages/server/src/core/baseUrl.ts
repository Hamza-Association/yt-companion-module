import os from "node:os";
import type { BaseUrlInfo } from "@app/shared";

/** One ranked address and where it came from — either half of {@link BaseUrlInfo}. */
type BaseUrlChoice = BaseUrlInfo["companion"];

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * The machine's first non-internal IPv4, preferring the common private LAN ranges over
 * virtual/VPN/container interfaces (Docker's 172.17.x, etc.) so a same-network phone gets the
 * address it can actually reach. null when the host has no non-loopback IPv4 at all.
 */
export function lanIPv4(ifaces: os.NetworkInterfaceInfo[] = allIPv4()): string | null {
  const addrs = ifaces.filter((ni) => !ni.internal).map((ni) => ni.address);
  return (
    addrs.find((a) => a.startsWith("192.168.")) ??
    addrs.find((a) => a.startsWith("10.")) ??
    addrs.find((a) => /^172\.(1[6-9]|2\d|3[01])\./.test(a)) ??
    addrs[0] ??
    null
  );
}

function allIPv4(): os.NetworkInterfaceInfo[] {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((ni): ni is os.NetworkInterfaceInfo => ni?.family === "IPv4");
}

/** Splits a `Host` header into hostname + optional port, tolerating an IPv6 `[::1]:8080` form. */
function splitHostPort(host: string): { hostname: string; port: string } {
  const v6 = host.match(/^(\[[^\]]+\])(?::(\d+))?$/);
  if (v6) return { hostname: v6[1], port: v6[2] ?? "" };
  const i = host.lastIndexOf(":");
  if (i === -1) return { hostname: host, port: "" };
  return { hostname: host.slice(0, i), port: host.slice(i + 1) };
}

/**
 * The base URL the operator's *phone* should open for a fill link. Priority:
 *
 * 1. An explicit `publicBaseUrl` — for anything the LAN address can't cover (a Tailscale
 *    hostname, a reverse proxy, a different subnet).
 * 2. The host Companion reached us on — already correct for the common same-network case where
 *    Companion points at the server's LAN IP.
 * 3. If that host is loopback (Companion co-located with the middleware, talking to localhost),
 *    swap the hostname for the machine's LAN IPv4, keeping the port — otherwise the phone would
 *    get a `localhost` link pointing at itself.
 *
 * Returns null only when the push cannot produce a phone-reachable link (loopback host and no
 * detectable LAN IP); the caller skips the push rather than send a dead link.
 */
export function phoneBaseUrl(
  opts: { publicBaseUrl: string; protocol: string; host: string | undefined },
  lookup: () => string | null = lanIPv4,
): string | null {
  return rankBaseUrl({ ...opts, publicOrigin: "" }, lookup).url;
}

/**
 * The address other machines reach this app on, and where it came from (spec 7.1).
 *
 * `url` is the phone's: what the dashboard builds fill links from. The same priority as
 * {@link phoneBaseUrl}, with `PUBLIC_ORIGIN` beside the Public base URL — on a hosted install that
 * is the address everyone outside reaches.
 *
 * `companion` is what the dashboard shows for Companion's "Middleware base URL" (review item 16):
 * the same ranking without the Public base URL. That setting exists for a phone that cannot reach
 * the LAN address (a Tailscale name, a proxy); Companion sits beside the server, and pointing it
 * at the phone's route sends every key press the long way round, or nowhere. For the same reason a
 * request that came in on the Public base URL's host (the dashboard opened over the Tailscale name
 * itself) is treated as loopback is: Companion gets the LAN address, keeping the port.
 *
 * Never rewrites the scheme: a LAN install is plain `http://`, and an `https://` link would not
 * open. Either `url` is null when nothing but loopback answers; a `localhost` link would point
 * every other machine at itself.
 */
export function reachableBaseUrl(
  opts: { publicBaseUrl: string; publicOrigin: string; protocol: string; host: string | undefined },
  lookup: () => string | null = lanIPv4,
): BaseUrlInfo {
  return {
    ...rankBaseUrl(opts, lookup),
    companion: rankBaseUrl({ ...opts, publicBaseUrl: "" }, lookup, hostnameOf(opts.publicBaseUrl)),
  };
}

/** The lower-cased hostname of a URL, or null when it is blank or not a URL. */
function hostnameOf(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

/**
 * The ranking itself: Public base URL, `PUBLIC_ORIGIN`, the request host, the LAN address.
 *
 * `phoneHost` is a hostname that, as the request host, is swapped for the LAN address the way
 * loopback is: the phone's own route, which the Companion-facing ranking must not hand out.
 */
function rankBaseUrl(
  opts: { publicBaseUrl: string; publicOrigin: string; protocol: string; host: string | undefined },
  lookup: () => string | null,
  phoneHost: string | null = null,
): BaseUrlChoice {
  const explicit = opts.publicBaseUrl.trim();
  if (explicit) return { url: explicit.replace(/\/$/, ""), source: "public-base-url" };
  const origin = opts.publicOrigin.trim();
  if (origin) return { url: origin.replace(/\/$/, ""), source: "public-origin" };

  const host = opts.host?.trim() ?? "";
  if (!host) {
    const ip = lookup();
    return ip ? { url: `${opts.protocol}://${ip}`, source: "lan-address" } : NONE;
  }

  const { hostname, port } = splitHostPort(host);
  if (LOOPBACK.has(hostname) || (phoneHost !== null && hostname.toLowerCase() === phoneHost)) {
    const ip = lookup();
    if (!ip) return NONE;
    return { url: `${opts.protocol}://${ip}${port ? `:${port}` : ""}`, source: "lan-address" };
  }
  return { url: `${opts.protocol}://${host}`, source: "request-host" };
}

const NONE: BaseUrlChoice = { url: null, source: null };
