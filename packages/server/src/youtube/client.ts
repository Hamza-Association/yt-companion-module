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
  // Whatever a catch block caught lands here, and `throw null` is legal. Nothing below can read a
  // property off it, so the mapper itself used to throw a TypeError in place of the failure.
  if (err === null || typeof err !== "object") {
    return new AppError("YOUTUBE_ERROR", typeof err === "string" ? scrubSecrets(err) : undefined);
  }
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

  // Refusals from Google's *token endpoint*, not from the YouTube API: the client asks it for an
  // access token before every batch of calls, and it answers with an OAuth error body whose
  // `error` is a string (the API's is an object). Matched on that body, not on the status: a bad
  // request to the API is not a dead token.
  //
  // - `invalid_grant` (HTTP 400): the refresh token is revoked or expired. Read by status it fell
  //   through to YOUTUBE_ERROR, so the one failure only a reconnect can fix never raised the
  //   reconnect banner.
  // - `invalid_client` (401): the OAuth client was deleted or its secret rotated.
  // - `unauthorized_client` (401): the client may not use this refresh token — typically one
  //   issued to a different client.
  //
  // The messages state what is true and stop there. They are read on the status rail by
  // non-admins, on the unauthenticated health probe, in webhooks and on Companion, and other code
  // appends its own next step to them — so "where to click" belongs to whichever surface shows it.
  const oauth = (rawErr.response?.data ?? {}) as { error?: unknown; error_description?: unknown };
  const OAUTH_REFUSALS: Record<string, string> = {
    invalid_grant: "YouTube no longer accepts this app's sign-in; the channel must be reconnected.",
    invalid_client:
      "Google no longer accepts this app's OAuth client; its client ID and secret must be replaced. " +
      "Reconnecting alone will not fix it.",
    unauthorized_client:
      "This app's OAuth client is not allowed to use this sign-in; the channel must be reconnected " +
      "with the client it is meant to use.",
  };
  if (typeof oauth.error === "string" && Object.hasOwn(OAUTH_REFUSALS, oauth.error)) {
    const detail =
      typeof oauth.error_description === "string" && oauth.error_description.trim()
        ? scrubSecrets(oauth.error_description.trim())
        : oauth.error;
    return new AppError("YOUTUBE_AUTH_ERROR", `${OAUTH_REFUSALS[oauth.error]} (Google: ${detail})`);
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

  // A rate limit has its own code, apart from the daily quota: it passes in a minute, the quota at
  // midnight Pacific, and the operator's next step differs (caveats audit and caveat rules,
  // 2026-12-15). A 429, or a rate-limit reason on a 403, with no daily-quota reason beside it.
  const dailyReasons = ["quotaExceeded", "dailyLimitExceeded"];
  // `userRequestsExceedRateLimit` is the Live Streaming API's own, documented for
  // liveBroadcasts.insert and bind and for liveStreams.insert
  // (https://developers.google.com/youtube/v3/live/docs/errors; fourth review of #124, item 1).
  const rateReasons = ["rateLimitExceeded", "userRateLimitExceeded", "userRequestsExceedRateLimit"];
  if (
    (status === 429 || (status === 403 && reasons.some((r) => rateReasons.includes(r)))) &&
    !reasons.some((r) => dailyReasons.includes(r))
  ) {
    return new AppError("RATE_LIMITED");
  }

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
    if (reasons.some((r) => dailyReasons.includes(r))) {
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
