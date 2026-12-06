import { config as loadEnv } from "dotenv";
import path from "node:path";
import { rememberSecret } from "./core/secrets.js";
import type { CredentialsState } from "./storage/schema.js";

loadEnv();

function optional(name: string): string {
  return process.env[name]?.trim() ?? "";
}

function optionalInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * A count or a duration that only means something above zero. Anything else falls back to the
 * default and says so, rather than being honoured: `REFRESH_INTERVAL_SECONDS=0` (or a negative
 * number, which a timer treats the same way) made the poll loop reschedule itself with no delay
 * and spend the day's YouTube quota in minutes, and a threshold or budget of zero is never what
 * the person who typed it meant.
 */
function positiveInt(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  console.warn(`[config] ${name}=${raw} is not a positive whole number — using the default (${fallback})`);
  return fallback;
}

export interface AppConfig {
  youtube: {
    clientId: string;
    clientSecret: string;
    refreshToken: string;
  };
  port: number;
  dataDir: string;
  storePath: string;
  refreshIntervalMs: number;
  healthFailureThreshold: number;
  /** Region used to fetch the assignable video-category list (ISO 3166-1 alpha-2). */
  regionCode: string;
  /** Daily YouTube Data API quota budget in cost-weighted units (default 10,000). */
  quotaLimit: number;
  /**
   * The admin seeded at boot (PRD-15 §2). Null when unset, which leaves the deployment with no
   * accounts and authentication dormant — the desktop and LAN case. Setting both variables is
   * what turns authentication on, and it is deliberately the only way in: a hosted server must
   * never offer an open "claim this deployment" page to whoever reaches it first.
   */
  admin: { name: string; password: string } | null;
  /**
   * Express's `trust proxy` setting (PRD-15: Cloudflare terminates TLS in front of this origin).
   * Off by default — turning it on makes `X-Forwarded-For` authoritative for `req.ip`, and a
   * directly reachable server that trusts that header lets any caller mint a fresh sign-in
   * throttle key per attempt. Set TRUST_PROXY only when something you control is in front.
   */
  trustProxy: boolean | number | string;
  /**
   * The public origin this deployment answers on, e.g. `https://live.example.org` (PRD-15). Empty
   * on the desktop, LAN and direct-Docker cases, and that emptiness is meaningful: it is what
   * decides whether the hosted connect flow exists at all (issue 052). Google redirects the
   * admin's browser back here after consent, so it must match the redirect URI registered on the
   * OAuth client exactly — see {@link hostedRedirectUri}.
   */
  publicOrigin: string;
  /**
   * CROSS_SITE_GUARD=off. Disables cross-site protection from the operator's side of the server,
   * whatever the dashboard switch says. It exists because that switch is itself a request the
   * guard can refuse: when the guard misjudges the dashboard (a proxy that rewrites Host with no
   * PUBLIC_ORIGIN, and a browser that sends no Sec-Fetch-Site), nothing in the dashboard can turn
   * it off. See auth/crossSite.ts.
   */
  crossSiteGuardOff: boolean;
}

/**
 * Loads runtime config. YouTube credentials are NOT required here: the desktop build can boot
 * without them and collect them through the setup screen. Any credential absent from the
 * environment is left blank and later resolved from the persisted store by {@link resolveCredentials}.
 */
export function loadConfig(): AppConfig {
  const dataDir = path.resolve(process.env.DATA_DIR?.trim() || "./data");
  return {
    youtube: {
      clientId: optional("YT_CLIENT_ID"),
      clientSecret: optional("YT_CLIENT_SECRET"),
      refreshToken: optional("YT_REFRESH_TOKEN"),
    },
    port: optionalInt("PORT", 8080),
    dataDir,
    storePath: path.join(dataDir, "store.json"),
    refreshIntervalMs: positiveInt("REFRESH_INTERVAL_SECONDS", 60) * 1000,
    healthFailureThreshold: positiveInt("HEALTH_FAILURE_THRESHOLD", 3),
    regionCode: (process.env.YT_REGION_CODE?.trim() || "US").toUpperCase(),
    quotaLimit: positiveInt("YT_QUOTA_LIMIT", 10000),
    admin: adminSeed(),
    trustProxy: trustProxySetting(),
    publicOrigin: publicOrigin(),
    crossSiteGuardOff: crossSiteGuardOff(),
  };
}

/**
 * CROSS_SITE_GUARD: unset or `on` leaves the guard to its dashboard switch; `off` disables it.
 * Anything else stops the boot. This is a security control with exactly one value that turns it
 * off, and a typo read as "off" — or, just as bad, a deliberate `off` misspelt and ignored while
 * the operator is locked out — is not something to guess about.
 */
function crossSiteGuardOff(): boolean {
  const raw = optional("CROSS_SITE_GUARD").toLowerCase();
  if (!raw || raw === "on") return false;
  if (raw === "off") return true;
  throw new Error(
    `CROSS_SITE_GUARD must be "on" or "off", not "${raw}" — leave it unset to keep cross-site protection on`,
  );
}

/**
 * TRUST_PROXY, in express's own vocabulary: unset/`false` trusts nobody (the default — the
 * desktop, LAN and direct-Docker cases), a number trusts that many hops, and anything else is
 * passed through as express understands it (`loopback`, a comma-separated address/subnet list).
 * `true` trusts every hop and is only safe when the origin is unreachable except through a proxy.
 */
function trustProxySetting(): AppConfig["trustProxy"] {
  const raw = optional("TRUST_PROXY");
  if (!raw || raw.toLowerCase() === "false") return false;
  if (raw.toLowerCase() === "true") return true;
  const hops = Number.parseInt(raw, 10);
  return String(hops) === raw ? hops : raw;
}

/**
 * PUBLIC_ORIGIN, normalised to a bare scheme://host[:port] with no trailing slash.
 *
 * Strict on purpose. A malformed origin does not break anything at boot — it builds a redirect URI
 * that no longer matches the one registered on the Google client, and the first symptom is
 * `redirect_uri_mismatch` in a browser, minutes into a connect attempt. Refusing the value here
 * costs a restart; accepting it costs a debugging session at the wrong moment.
 */
function publicOrigin(): string {
  const raw = optional("PUBLIC_ORIGIN");
  if (!raw) return "";
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(
      `PUBLIC_ORIGIN is not a URL: ${raw} — set it to the full origin this server answers on, e.g. https://live.example.org`,
    );
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`PUBLIC_ORIGIN must be http or https, not ${url.protocol.replace(":", "")}`);
  }
  // A path, query or fragment means the value is not an origin, and quietly trimming it would
  // hide a typo that only ever shows up as a redirect mismatch.
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new Error(
      `PUBLIC_ORIGIN must be an origin with no path: ${raw} — use ${url.protocol}//${url.host}`,
    );
  }
  return `${url.protocol}//${url.host}`;
}

function adminSeed(): AppConfig["admin"] {
  const name = optional("ADMIN_USERNAME");
  const password = process.env.ADMIN_PASSWORD ?? "";
  if (name && password) return { name, password };
  // Half a seed is never what anyone meant, and silently ignoring it boots a public host with no
  // accounts — which is to say wide open. Fail the same way a too-short password does.
  if (name || password) {
    const missing = name ? "ADMIN_PASSWORD" : "ADMIN_USERNAME";
    throw new Error(
      `${missing} is missing: set both ADMIN_USERNAME and ADMIN_PASSWORD to seed an admin, or neither to leave authentication off`,
    );
  }
  return null;
}

/**
 * Resolves the effective YouTube credentials: values saved through the setup screen take
 * precedence, falling back to the environment/.env for headless (Docker/CLI) deployments.
 */
export function resolveCredentials(
  config: AppConfig,
  stored: CredentialsState,
): AppConfig["youtube"] {
  const creds = {
    clientId: stored.clientId || config.youtube.clientId,
    clientSecret: stored.clientSecret || config.youtube.clientSecret,
    refreshToken: stored.refreshToken || config.youtube.refreshToken,
  };
  // The one place the effective values are decided — at boot and again on a hot re-apply after
  // reconnecting — so it is the one place that can keep the scrubber current (issue 067).
  // Registering anywhere else leaves it holding the previous token after a reconnect.
  rememberSecret(creds.clientSecret);
  rememberSecret(creds.refreshToken);
  return creds;
}

/** True when all three YouTube credentials are present, so the API client can be built. */
export function isConfigured(creds: AppConfig["youtube"]): boolean {
  return Boolean(creds.clientId && creds.clientSecret && creds.refreshToken);
}
