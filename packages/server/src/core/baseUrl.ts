import os from "node:os";
import type { BaseUrlInfo } from "@app/shared";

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
  return reachableBaseUrl({ ...opts, publicOrigin: "" }, lookup).url;
}

/**
 * The address other machines reach this app on, and where it came from (spec 7.1): what the
 * dashboard builds fill links from and shows for Companion's "Middleware base URL". The same
 * priority as {@link phoneBaseUrl}, with `PUBLIC_ORIGIN` beside the Public base URL — on a hosted
 * install that is the address everyone outside reaches.
 *
 * Never rewrites the scheme: a LAN install is plain `http://`, and an `https://` link would not
 * open. `url` is null when nothing but loopback answers; a `localhost` link would point every
 * other machine at itself.
 */
export function reachableBaseUrl(
  opts: { publicBaseUrl: string; publicOrigin: string; protocol: string; host: string | undefined },
  lookup: () => string | null = lanIPv4,
): BaseUrlInfo {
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
  if (LOOPBACK.has(hostname)) {
    const ip = lookup();
    if (!ip) return NONE;
    return { url: `${opts.protocol}://${ip}${port ? `:${port}` : ""}`, source: "lan-address" };
  }
  return { url: `${opts.protocol}://${host}`, source: "request-host" };
}

const NONE: BaseUrlInfo = { url: null, source: null };
