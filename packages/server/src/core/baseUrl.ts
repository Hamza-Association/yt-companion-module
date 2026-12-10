import net from "node:net";
import os from "node:os";
import type { BaseUrlInfo } from "@app/shared";

/** One ranked address and where it came from — either half of {@link BaseUrlInfo}. */
type BaseUrlChoice = BaseUrlInfo["companion"];

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * Names that only resolve inside a container: what Companion in podman or docker calls the host
 * on. A phone can never open them, so they are treated like loopback (QA 2026-12-10, CMP-07: the
 * push link read http://host.containers.internal:18281/fill?...).
 */
const CONTAINER_HOSTS = new Set([
  "host.containers.internal",
  "gateway.containers.internal",
  "host.docker.internal",
  "gateway.docker.internal",
]);

/** Container and VM bridges: a phone never reaches these, whatever range they use. */
const BRIDGE_IFACE = /^(docker|br-|veth|podman|cni|virbr)/i;
/** VPN interfaces: a phone on the same VPN can reach them, so they are a last resort. */
const VPN_IFACE = /^(tailscale|wg|tun|zt)/i;

/** An IPv4 address with the interface it is on (the name is what tells a bridge from a NIC). */
export type NamedIPv4 = os.NetworkInterfaceInfo & { name?: string };

/**
 * The machine's LAN IPv4: what a phone on the same network can open. Container and VM bridges
 * are skipped by interface name — podman0's 10.88.0.1 or virbr0's 192.168.122.1 look like LAN
 * ranges and are not (review of #108). Among real interfaces the common private ranges come
 * first; a VPN address only when there is no real one. null when there is none at all.
 */
export function lanIPv4(ifaces: NamedIPv4[] = allIPv4()): string | null {
  const usable = ifaces.filter((ni) => !ni.internal && !BRIDGE_IFACE.test(ni.name ?? ""));
  const rank = (addrs: string[]) =>
    addrs.find((a) => a.startsWith("192.168.")) ??
    addrs.find((a) => a.startsWith("10.")) ??
    addrs.find((a) => /^172\.(1[6-9]|2\d|3[01])\./.test(a)) ??
    addrs[0] ??
    null;
  const isVpn = (ni: NamedIPv4) => VPN_IFACE.test(ni.name ?? "");
  return (
    rank(usable.filter((ni) => !isVpn(ni)).map((ni) => ni.address)) ??
    rank(usable.filter(isVpn).map((ni) => ni.address))
  );
}

function allIPv4(): NamedIPv4[] {
  return Object.entries(os.networkInterfaces()).flatMap(([name, list]) =>
    (list ?? []).filter((ni) => ni.family === "IPv4").map((ni) => ({ ...ni, name })),
  );
}

/**
 * Whether a request's hostname is an IP literal a phone could open: not loopback (127.0.0.0/8,
 * ::1, ::ffff:127.x), not link-local (169.254/16, fe80::/10), not unspecified. A *name* never is,
 * for the phone link: companion.hamzacami.org resolves to 127.0.0.1 on the operator's machine,
 * and a Host header is the caller's to write (review of #108).
 */
function isReachableIpLiteral(hostname: string): boolean {
  const bare = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const kind = net.isIP(bare);
  if (kind === 4) return !/^(127\.|169\.254\.|0\.)/.test(bare);
  if (kind === 6) {
    if (bare === "::1" || bare === "::") return false;
    if (/^fe[89ab][0-9a-f]:/.test(bare)) return false;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(bare);
    return mapped ? isReachableIpLiteral(mapped[1]) : true;
  }
  return false;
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
 * The base URL the operator's *phone* should open for a fill link. The configured address comes
 * first; the host Companion called is only the fallback when nothing is configured:
 *
 * 1. `PUBLIC_ORIGIN`, on a hosted install: the address everyone outside reaches. Set by whoever
 *    runs the server, so it outranks the setting below, which any operator may write.
 * 2. An explicit `publicBaseUrl` (Settings → Companion & phones) — for anything the LAN address can't
 *    cover (a Tailscale hostname, a reverse proxy, a different subnet).
 * 3. The host Companion reached us on, only when it is an IP literal a phone can open — the
 *    common same-network case where Companion points at the server's LAN IP.
 * 4. Anything else — loopback, link-local, a container-only name, or any host *name* — is swapped
 *    for the machine's LAN IPv4, keeping the port. A name is never trusted for the phone: the
 *    operators' companion.hamzacami.org resolves to 127.0.0.1, and a Host header is the caller's
 *    to write, so a forged one must not steer where the phone goes (review of #108).
 *
 * Returns null only when the push cannot produce a phone-reachable link (loopback or container
 * host and no detectable LAN IP); the caller skips the push rather than send a dead link.
 */
export function phoneBaseUrl(
  opts: { publicBaseUrl: string; publicOrigin?: string; protocol: string; host: string | undefined },
  lookup: () => string | null = lanIPv4,
): string | null {
  return rankBaseUrl({ ...opts, publicOrigin: opts.publicOrigin ?? "" }, lookup, null, true).url;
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
    ...rankBaseUrl(opts, lookup, null, true),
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
 * The ranking itself: `PUBLIC_ORIGIN`, Public base URL, the request host, the LAN address (for a
 * loopback or container-only request host).
 *
 * `phoneHost` is a hostname that, as the request host, is swapped for the LAN address the way
 * loopback is: the phone's own route, which the Companion-facing ranking must not hand out.
 *
 * `forPhone` keeps the request host only when it is an IP literal a phone can open (see
 * phoneBaseUrl); the Companion-facing ranking keeps a name, since it only shows the dashboard user
 * the address their own browser used.
 */
function rankBaseUrl(
  opts: { publicBaseUrl: string; publicOrigin: string; protocol: string; host: string | undefined },
  lookup: () => string | null,
  phoneHost: string | null = null,
  forPhone = false,
): BaseUrlChoice {
  const origin = opts.publicOrigin.trim();
  if (origin) return { url: origin.replace(/\/$/, ""), source: "public-origin" };
  const explicit = opts.publicBaseUrl.trim();
  if (explicit) return { url: explicit.replace(/\/$/, ""), source: "public-base-url" };

  const host = opts.host?.trim() ?? "";
  if (!host) {
    const ip = lookup();
    return ip ? { url: `${opts.protocol}://${ip}`, source: "lan-address" } : NONE;
  }

  const { hostname, port } = splitHostPort(host);
  const name = hostname.toLowerCase();
  const swap = forPhone
    ? !isReachableIpLiteral(name)
    : LOOPBACK.has(name) || CONTAINER_HOSTS.has(name) || (phoneHost !== null && name === phoneHost);
  if (swap) {
    const ip = lookup();
    if (!ip) return NONE;
    return { url: `${opts.protocol}://${ip}${port ? `:${port}` : ""}`, source: "lan-address" };
  }
  return { url: `${opts.protocol}://${host}`, source: "request-host" };
}

const NONE: BaseUrlChoice = { url: null, source: null };
