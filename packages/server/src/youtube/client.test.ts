import { describe, expect, it } from "vitest";
import { mapYouTubeError, isAuthError, isNetworkError } from "./client.js";
import { AppError } from "../core/errors.js";
import { forgetSecrets, rememberSecret, scrubSecrets } from "../core/secrets.js";

/** A GaxiosError-shaped object with a status and optional reason list. */
function ytError(status: number, reasons: string[] = [], message = "boom") {
  return {
    response: {
      status,
      data: { error: { errors: reasons.map((reason) => ({ reason })) } },
    },
    message,
  };
}

describe("mapYouTubeError", () => {
  it("passes an existing AppError through untouched", () => {
    const original = new AppError("NO_TARGET_FOUND");
    expect(mapYouTubeError(original)).toBe(original);
  });

  it("carries YouTube's reasons and locations on whatever code the refusal maps to", () => {
    // A caller that sees only the AppError (the category retry, after writeBroadcast mapped it)
    // still needs to know what YouTube refused.
    const err = {
      response: {
        status: 403,
        data: { error: { errors: [{ reason: "invalidCategoryId", location: "snippet.categoryId" }, { reason: "forbidden" }] } },
      },
      message: "Forbidden",
    };
    const mapped = mapYouTubeError(err);
    expect(mapped.code).toBe("YOUTUBE_AUTH_ERROR");
    expect(mapped.youtubeErrors).toEqual([
      { reason: "invalidCategoryId", location: "snippet.categoryId" },
      { reason: "forbidden", location: null },
    ]);
    expect(mapYouTubeError(new Error("socket hang up")).youtubeErrors).toEqual([]);
  });

  it("carries the HTTP status, wherever the client library put it, and null when there was none", () => {
    // A caller deciding whether a refusal will repeat (prepare's warnings) reads the status after
    // the call site mapped the error: 429 and 400 both map to YOUTUBE_ERROR.
    expect(mapYouTubeError(ytError(429, ["rateLimitExceeded"])).status).toBe(429);
    expect(mapYouTubeError({ status: 404, message: "Not Found" }).status).toBe(404);
    expect(mapYouTubeError({ code: 400, message: "Bad Request" }).status).toBe(400);
    expect(mapYouTubeError(ytError(403, ["liveStreamingNotEnabled"])).status).toBe(403);
    expect(mapYouTubeError(new Error("socket hang up")).status).toBeNull();
    expect(mapYouTubeError(Object.assign(new Error("refused"), { code: "ECONNREFUSED" })).status).toBeNull();
  });

  it("maps a 403 quotaExceeded to YOUTUBE_QUOTA_EXCEEDED", () => {
    expect(mapYouTubeError(ytError(403, ["quotaExceeded"])).code).toBe("YOUTUBE_QUOTA_EXCEEDED");
  });

  // Its own code: a rate limit passes in a minute, the daily quota at midnight Pacific, and a
  // Companion key or a log filter has to tell them apart by code (caveat rules, 2026-12-15).
  it.each([
    [403, ["rateLimitExceeded"]],
    [403, ["userRateLimitExceeded"]],
    // The Live Streaming API's own: liveBroadcasts.insert, bind and liveStreams.insert (fourth
    // review of #124, item 1). It read as a sign-in failure, with the reconnect banner.
    [403, ["userRequestsExceedRateLimit"]],
    [429, ["rateLimitExceeded"]],
    [429, []],
  ])("maps a rate limit (%i %j) to RATE_LIMITED", (status, reasons) => {
    expect(mapYouTubeError(ytError(status, reasons)).code).toBe("RATE_LIMITED");
  });

  it("keeps the daily quota on YOUTUBE_QUOTA_EXCEEDED, even beside a rate-limit reason", () => {
    expect(mapYouTubeError(ytError(403, ["quotaExceeded"])).code).toBe("YOUTUBE_QUOTA_EXCEEDED");
    expect(mapYouTubeError(ytError(403, ["dailyLimitExceeded"])).code).toBe("YOUTUBE_QUOTA_EXCEEDED");
    expect(mapYouTubeError(ytError(403, ["rateLimitExceeded", "quotaExceeded"])).code).toBe("YOUTUBE_QUOTA_EXCEEDED");
  });

  // A rate limit passes in a minute; the daily quota does not. Telling the operator to wait for
  // midnight Pacific over a rate limit would stop the show for nothing (caveats audit, 2026-12-15).
  it("words a rate limit apart from the daily quota", () => {
    const rate = mapYouTubeError(ytError(403, ["rateLimitExceeded"])).message;
    expect(rate).not.toMatch(/midnight/i);
    expect(rate).toMatch(/press again/i);
    expect(mapYouTubeError(ytError(403, ["quotaExceeded"])).message).toMatch(/midnight Pacific/i);
  });

  // Issue 064: the channel is full of broadcasts, which is a 403 with a limit-shaped reason —
  // before this it fell through to YOUTUBE_AUTH_ERROR and raised a reconnect banner over a
  // perfectly good sign-in, while the actual fix (delete some) went unsaid.
  it.each(["limitExceeded", "userBroadcastsExceedLimit"])(
    "maps a 403 %s to BROADCAST_LIMIT_REACHED, not an auth error",
    (reason) => {
      const err = mapYouTubeError(ytError(403, [reason], "too many broadcasts"));
      expect(err.code).toBe("BROADCAST_LIMIT_REACHED");
      expect(isAuthError(err)).toBe(false);
    },
  );

  it("says what to do about a full channel, since the reason string alone does not", () => {
    const err = mapYouTubeError(ytError(403, ["limitExceeded"]));
    expect(err.message).toMatch(/delete|remove|retire|clean/i);
  });

  it("maps a 401 to YOUTUBE_AUTH_ERROR", () => {
    expect(mapYouTubeError(ytError(401)).code).toBe("YOUTUBE_AUTH_ERROR");
  });

  // Issue 061: all three land on a 403 with a permission-shaped reason, so before this they were
  // indistinguishable from a dead token — and the app answered a channel-eligibility fact with a
  // reconnect banner no reconnect could clear.
  it.each(["insufficientLivePermissions", "livePermissionBlocked", "liveStreamingNotEnabled"])(
    "maps a 403 %s to LIVE_NOT_ELIGIBLE, not an auth error",
    (reason) => {
      const err = mapYouTubeError(ytError(403, [reason], "not enabled for live streaming"));
      expect(err.code).toBe("LIVE_NOT_ELIGIBLE");
      expect(isAuthError(err)).toBe(false);
      expect(isNetworkError(err)).toBe(false);
      expect(err.message).toBe("not enabled for live streaming");
    },
  );

  it("still maps a 403 forbidden alongside an eligibility reason to LIVE_NOT_ELIGIBLE", () => {
    expect(mapYouTubeError(ytError(403, ["forbidden", "livePermissionBlocked"])).code).toBe(
      "LIVE_NOT_ELIGIBLE",
    );
  });

  it("does not read eligibility out of a 5xx", () => {
    expect(mapYouTubeError(ytError(500, ["liveStreamingNotEnabled"])).code).toBe("YOUTUBE_ERROR");
  });

  it("maps a bare 403 (no quota reason) to YOUTUBE_AUTH_ERROR", () => {
    expect(mapYouTubeError(ytError(403)).code).toBe("YOUTUBE_AUTH_ERROR");
  });

  // A revoked or expired refresh token is not refused by the YouTube API at all: the client asks
  // Google's token endpoint for an access token first, and that answers HTTP 400 with an OAuth
  // error body — `{ error: "invalid_grant" }`, a string where the API puts an object. It was read
  // as "any other status", so the one failure that only a reconnect can fix never raised the
  // reconnect banner. The shape below is what googleapis actually throws (captured against a
  // local token endpoint).
  describe("a refresh token Google no longer accepts", () => {
    const invalidGrant = (description?: string) => ({
      message: "invalid_grant",
      status: 400,
      response: {
        status: 400,
        data: { error: "invalid_grant", ...(description ? { error_description: description } : {}) },
      },
    });

    it("is an auth error, so health reaches auth_error and the banner appears", () => {
      const err = mapYouTubeError(invalidGrant("Token has been expired or revoked."));
      expect(err.code).toBe("YOUTUBE_AUTH_ERROR");
      expect(isAuthError(err)).toBe(true);
    });

    // This message travels: the status rail a non-admin reads, the unauthenticated health probe,
    // webhooks, Companion — and other code appends its own next step to it. So it states what is
    // true and leaves "where to click" to whichever surface is showing it.
    it("states the fact, in words that hold wherever the message ends up", () => {
      const err = mapYouTubeError(invalidGrant("Token has been expired or revoked."));
      expect(err.message).toMatch(/no longer accepts this app's sign-in/);
      expect(err.message).toMatch(/must be reconnected/);
      expect(err.message).not.toMatch(/settings|click|press|studio/i);
      // Google's own words are kept: they tell "revoked" from "expired".
      expect(err.message).toContain("Token has been expired or revoked.");
      expect(mapYouTubeError(invalidGrant()).message).toContain("invalid_grant");
    });

    it("scrubs a credential Google quotes back in its description", () => {
      forgetSecrets();
      const token = "1//a-live-refresh-token";
      rememberSecret(token);
      const err = mapYouTubeError(invalidGrant(`Bad Request: token ${token} was revoked`));
      expect(err.message).not.toContain(token);
      expect(err.message).toContain("[redacted]");
      forgetSecrets();
    });

    it("does not catch other 400s — a bad request to the API is not a dead token", () => {
      expect(mapYouTubeError(ytError(400, ["invalidTitle"], "bad title")).code).toBe("YOUTUBE_ERROR");
      const otherOAuth = { message: "invalid_request", response: { status: 400, data: { error: "invalid_request" } } };
      expect(mapYouTubeError(otherOAuth).code).toBe("YOUTUBE_ERROR");
    });
  });

  // The token endpoint's other refusals arrive as 401, so they were already auth errors — but
  // with Google's bare code as the message, under a banner whose only offer is "reconnect". For
  // these two, reconnecting with the same client cannot work, and the message has to say so.
  describe("an OAuth client Google no longer accepts", () => {
    const oauthError = (error: string, description?: string, status = 401) => ({
      message: error,
      status,
      response: { status, data: { error, ...(description ? { error_description: description } : {}) } },
    });

    it("says the client ID and secret must be replaced when the client is gone or its secret rotated", () => {
      const err = mapYouTubeError(oauthError("invalid_client", "The OAuth client was not found."));
      expect(err.code).toBe("YOUTUBE_AUTH_ERROR");
      expect(err.message).toMatch(/client ID and secret must be replaced/);
      expect(err.message).toMatch(/reconnecting alone will not/i);
      expect(err.message).toContain("The OAuth client was not found.");
    });

    it("says the sign-in belongs to a different client when Google answers unauthorized_client", () => {
      const err = mapYouTubeError(oauthError("unauthorized_client", "Unauthorized"));
      expect(err.code).toBe("YOUTUBE_AUTH_ERROR");
      expect(err.message).toMatch(/not allowed to use this sign-in/);
      expect(err.message).toMatch(/must be reconnected/);
      expect(err.message).toContain("Unauthorized");
    });

    it("recognises them by the body, whatever status carries them", () => {
      expect(mapYouTubeError(oauthError("invalid_client", undefined, 400)).code).toBe("YOUTUBE_AUTH_ERROR");
      expect(mapYouTubeError(oauthError("unauthorized_client", undefined, 400)).code).toBe("YOUTUBE_AUTH_ERROR");
    });
  });

  // Callers hand this whatever a catch block caught. `throw null` is legal, and reading a
  // property off it here turned one failure into a TypeError from the error mapper itself.
  it.each([null, undefined, "plain string", 42])("answers YOUTUBE_ERROR for a thrown %j", (thrown) => {
    const err = mapYouTubeError(thrown);
    expect(err).toBeInstanceOf(AppError);
    expect(err.code).toBe("YOUTUBE_ERROR");
  });

  it("maps any other status to YOUTUBE_ERROR and keeps the message", () => {
    const err = mapYouTubeError(ytError(500, [], "server exploded"));
    expect(err.code).toBe("YOUTUBE_ERROR");
    expect(err.message).toBe("server exploded");
  });

  it("reads the status from a top-level `code` when there is no response", () => {
    expect(mapYouTubeError({ code: 401, message: "no creds" }).code).toBe("YOUTUBE_AUTH_ERROR");
  });

  it.each([
    "ECONNREFUSED",
    "ETIMEDOUT",
    "ENOTFOUND",
    "EAI_AGAIN",
    "ECONNRESET",
    // The host/route/abort outage family added in PRD-10 §2 — dropped Wi-Fi and strict firewalls
    // surface these, and they must classify as network (→ offline) rather than a transient error.
    "EHOSTUNREACH",
    "ENETUNREACH",
    "ECONNABORTED",
  ])(
    "maps a Node network code %s to NETWORK_ERROR, not auth",
    (code) => {
      const err = mapYouTubeError({ code, message: `connect ${code}` });
      expect(err.code).toBe("NETWORK_ERROR");
      expect(err.message).toBe(`connect ${code}`);
    },
  );
});

describe("isNetworkError", () => {
  it("is true only for an AppError with code NETWORK_ERROR", () => {
    expect(isNetworkError(new AppError("NETWORK_ERROR"))).toBe(true);
    expect(isNetworkError(new AppError("YOUTUBE_AUTH_ERROR"))).toBe(false);
    expect(isNetworkError(new Error("plain"))).toBe(false);
  });
});

describe("isAuthError", () => {
  it("is true only for an AppError with code YOUTUBE_AUTH_ERROR", () => {
    expect(isAuthError(new AppError("YOUTUBE_AUTH_ERROR"))).toBe(true);
    expect(isAuthError(new AppError("YOUTUBE_QUOTA_EXCEEDED"))).toBe(false);
    expect(isAuthError(new Error("plain"))).toBe(false);
  });
});

// Issue 067 follow-up. logger.ts and errors.ts scrub on the way out, but healthMessage takes
// neither route: it is `mapYouTubeError(err).message`, persisted to store.json and served by the
// *unauthenticated* GET /api/feedback/health, plus the dashboard snapshot and every webhook
// payload. Scrubbing where the upstream text becomes an AppError covers all of them at once.
describe("upstream error text that quoted the credentials", () => {
  it("carries no live credential into the message every consumer reads", () => {
    forgetSecrets();
    const token = "1//a-live-refresh-token";
    rememberSecret(token);

    const mapped = mapYouTubeError(ytError(401, ["authError"], `invalid_grant for ${token}`));

    expect(mapped.code).toBe("YOUTUBE_AUTH_ERROR");
    expect(mapped.message).toBe("invalid_grant for [redacted]");
    expect(scrubSecrets(mapped.message)).toBe(mapped.message);
    forgetSecrets();
  });

  it("scrubs a transport failure's message too", () => {
    forgetSecrets();
    rememberSecret("s3cret-client-secret-value");

    const mapped = mapYouTubeError({
      code: "ECONNREFUSED",
      message: "connect ECONNREFUSED while sending s3cret-client-secret-value",
    });

    expect(mapped.code).toBe("NETWORK_ERROR");
    expect(mapped.message).not.toContain("s3cret-client-secret-value");
    forgetSecrets();
  });
});
