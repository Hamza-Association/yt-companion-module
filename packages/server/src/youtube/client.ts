import { google, type youtube_v3 } from "googleapis";
import type { AppConfig } from "../config.js";
import { AppError } from "../core/errors.js";
import { scrubSecrets } from "../core/secrets.js";
import { eligibilityRefusal } from "./eligibility.js";

/**
 * Builds an authenticated YouTube Data API client from the server-side OAuth refresh
 * token (PRD §5.1). The refresh token is never exposed to any client-facing endpoint.
 */
export function createYouTubeClient(config: AppConfig): youtube_v3.Youtube {
  const oauth2 = new google.auth.OAuth2(
    config.youtube.clientId,
    config.youtube.clientSecret,
  );
  oauth2.setCredentials({ refresh_token: config.youtube.refreshToken });
  return google.youtube({ version: "v3", auth: oauth2 });
}

/**
 * Node/undici error codes that mean "the request never reached YouTube" — a firewall, dead
 * DNS, or no internet. These must be classified apart from auth so a blocked outbound 443
 * does not masquerade as a revoked token (PRD-06 §0).
 */
const NETWORK_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ECONNABORTED",
]);

/** Maps a googleapis/GaxiosError into one of the PRD §7 error codes. */
export function mapYouTubeError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  const mapped = classifyYouTubeError(err);
  // YouTube's errors[] and the HTTP status ride along on whatever code the refusal maps to, so a
  // caller reading the AppError later (the category retry, prepare's warnings) can still see what
  // YouTube actually refused, and how.
  const raw = err as {
    code?: unknown;
    status?: unknown;
    response?: { status?: unknown; data?: { error?: { errors?: Array<{ reason?: unknown; location?: unknown }> } } };
  } | null;
  const youtubeErrors = (raw?.response?.data?.error?.errors ?? []).map((e) => ({
    reason: typeof e?.reason === "string" ? e.reason : "",
    location: typeof e?.location === "string" ? e.location : null,
  }));
  const status = Number(raw?.response?.status ?? raw?.status ?? raw?.code);
  const httpStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
  if (youtubeErrors.length === 0 && httpStatus === null) return mapped;
  return new AppError(mapped.code, mapped.message, { reason: mapped.reason, youtubeErrors, status: httpStatus });
}

function classifyYouTubeError(err: unknown): AppError {
  const rawErr = err as {
    code?: number | string;
    status?: number;
    response?: { status?: number; data?: { error?: { errors?: Array<{ reason?: string }> } } };
    message?: string;
  };
  // Scrubbed here, at the one place upstream text becomes an AppError, rather than at each of the
  // dozen call sites (issue 067). googleapis quotes the request it failed on, and this message
  // travels a long way: into `healthMessage`, which is persisted to store.json, returned by the
  // unauthenticated GET /api/feedback/health, and posted to webhooks.
  const anyErr =
    typeof rawErr?.message === "string"
      ? { ...rawErr, message: scrubSecrets(rawErr.message) }
      : rawErr;

  // A transport-level failure carries a string code and no HTTP response — classify it before
  // any status math (Number("ECONNREFUSED") is NaN and would fall through to YOUTUBE_ERROR).
  if (typeof anyErr.code === "string" && NETWORK_ERROR_CODES.has(anyErr.code)) {
    return new AppError("NETWORK_ERROR", anyErr.message);
  }

  const status = Number(anyErr.response?.status ?? anyErr.status ?? anyErr.code);
  const reasons = anyErr.response?.data?.error?.errors?.map((e) => e.reason ?? "") ?? [];
  const message = anyErr.message;

  // Before anything else in the 403 family, and deliberately so: all three eligibility reasons
  // are 403s with a permission-shaped reason, so without this they land on YOUTUBE_AUTH_ERROR —
  // which escalates health to auth_error and raises the reconnect banner over a channel whose
  // sign-in is perfectly good and whose problem no reconnect can fix (issue 061).
  const refusal = eligibilityRefusal(err);
  if (refusal) return new AppError("LIVE_NOT_ELIGIBLE", message ?? undefined, { reason: refusal });

  if (status === 401 || status === 403) {
    // Before the quota and auth families for the same reason eligibility is: a full channel is a
    // 403 whose reason looks like a permission, so without this it lands on YOUTUBE_AUTH_ERROR
    // and raises a reconnect banner that cannot help (issue 064). The message is the app's own,
    // not YouTube's — "limitExceeded" does not tell an operator to go and delete something.
    const limitReasons = ["limitExceeded", "userBroadcastsExceedLimit"];
    if (status === 403 && reasons.some((r) => limitReasons.includes(r))) {
      return new AppError("BROADCAST_LIMIT_REACHED");
    }
    // Before the auth family, and for the same reason the two above are: a rebind YouTube
    // refuses because the broadcast has moved past `ready` is a 403 with a permission-shaped
    // reason, and read as an auth failure it raises a reconnect banner that cannot help
    // (issue 070). The state is the fact, and the operator can act on it.
    if (reasons.includes("liveBroadcastBindingNotAllowed")) {
      return new AppError("BROADCAST_STATE_LOCKED");
    }
    const quotaReasons = ["quotaExceeded", "dailyLimitExceeded", "rateLimitExceeded"];
    if (reasons.some((r) => quotaReasons.includes(r))) {
      return new AppError("YOUTUBE_QUOTA_EXCEEDED");
    }
    const authReasons = ["authError", "forbidden", "insufficientPermissions"];
    if (status === 401 || reasons.some((r) => authReasons.includes(r))) {
      return new AppError("YOUTUBE_AUTH_ERROR", message);
    }
    // A bare 403 without a quota reason is most likely an auth/permission problem.
    return new AppError("YOUTUBE_AUTH_ERROR", message);
  }

  return new AppError("YOUTUBE_ERROR", message);
}

/** True when the error should escalate health toward auth_error (not retryable). */
export function isAuthError(err: unknown): boolean {
  return err instanceof AppError && err.code === "YOUTUBE_AUTH_ERROR";
}

/** True for a transport-level failure (firewall / DNS / no internet), which drives `offline`. */
export function isNetworkError(err: unknown): boolean {
  return err instanceof AppError && err.code === "NETWORK_ERROR";
}
