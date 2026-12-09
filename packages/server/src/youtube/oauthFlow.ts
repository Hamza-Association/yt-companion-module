import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import { google } from "googleapis";
import { AppError } from "../core/errors.js";

/**
 * In-app YouTube OAuth flow (PRD-03 §2). Moves the loopback dance from
 * `scripts/get-refresh-token.mjs` into the app so no one copies a refresh token by hand:
 * start a loopback catcher, open the real consent screen in the system browser, exchange the
 * code, and hand back the refresh token for the caller to persist. The token is returned to the
 * caller (the Electron/server process) only — never to a browser-facing endpoint.
 */

/** Loopback port the consent redirect lands on. Registered on the OAuth client's redirect URI. */
export const OAUTH_PORT = 53682;
export const OAUTH_REDIRECT = `http://localhost:${OAUTH_PORT}/oauth2callback`;
/** Single read+write YouTube scope — a Google "sensitive" scope (PRD-03 §1). No split. */
export const OAUTH_SCOPES = ["https://www.googleapis.com/auth/youtube"];

/**
 * The guidance for the case Google answers consent without a refresh token — it does that when
 * the account has already granted this client and `prompt=consent` did not force a re-grant.
 * Worded once here because both connect flows hit it and the fix is the same either way.
 */
export const NO_REFRESH_TOKEN_GUIDANCE =
  "Google returned no refresh token because this app was already authorised. " +
  "Revoke its access at https://myaccount.google.com/permissions and reconnect.";

/** The slice of the googleapis OAuth2 client both flows use. Injectable so tests stay offline. */
export interface OAuthClientLike {
  generateAuthUrl(opts: {
    access_type: string;
    prompt: string;
    scope: string[];
    /** Round-tripped through Google: each flow's CSRF nonce, checked when the redirect comes back. */
    state?: string;
    /** PKCE (RFC 7636). Sent by the loopback flow, per Google's installed-app guidance. */
    code_challenge?: string;
    code_challenge_method?: "S256";
  }): string;
  /** `codeVerifier` is the PKCE secret matching the `code_challenge` the consent URL carried. */
  getToken(
    code: string,
    codeVerifier?: string,
  ): Promise<{ tokens: { refresh_token?: string | null } }>;
}

export type OAuthClientFactory = (
  clientId: string,
  clientSecret: string,
  redirect: string,
  /**
   * `signal` calls off the client's requests — the loopback flow aborts it when it gives up on an
   * exchange, so the request stops instead of running on unwatched. Optional: the hosted flow
   * passes none.
   */
  opts?: { signal?: AbortSignal },
) => OAuthClientLike;

export interface RunOAuthFlowDeps {
  clientId: string;
  clientSecret: string;
  /** Opens the consent URL in the system browser (shell.openExternal in Electron). */
  openBrowser: (url: string) => void | Promise<void>;
  /** Override the loopback port (tests only); production always uses {@link OAUTH_PORT}. */
  port?: number;
  /** Override the OAuth client (tests only); production uses the real googleapis client. */
  oauthFactory?: OAuthClientFactory;
  /** How long to wait for consent before giving up and freeing the port. Default 5 minutes. */
  timeoutMs?: number;
  /** How long Google gets to answer the token exchange. Default {@link OAUTH_EXCHANGE_TIMEOUT_MS}. */
  exchangeTimeoutMs?: number;
}

/**
 * How long the catcher waits for the browser to come back. Before this existed there was no limit:
 * an operator who closed the consent tab left the request hanging and the port bound, and every
 * later Connect failed with "address in use" until the app was restarted.
 */
export const OAUTH_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * How long Google gets to answer the token exchange once the code is back. The consent timer stops
 * when the code arrives, since the operator has done their part; without a limit of its own a
 * `getToken` that never settled kept the port bound until the app restarted. One round trip to
 * Google's token endpoint, so 30 s is generous.
 */
export const OAUTH_EXCHANGE_TIMEOUT_MS = 30 * 1000;

/** The real googleapis client. Shared with the hosted flow, which differs only in its redirect. */
export const defaultOAuthFactory: OAuthClientFactory = (clientId, clientSecret, redirect, opts) => {
  // `getToken` takes no signal of its own, so it rides on the client's transport defaults, which
  // gaxios hands to every request this client makes. An aborted request is not retried.
  const client = new google.auth.OAuth2({
    clientId,
    clientSecret,
    redirectUri: redirect,
    ...(opts?.signal ? { transporterOptions: { signal: opts.signal } } : {}),
  });
  return {
    generateAuthUrl: (opts) =>
      client.generateAuthUrl(opts as Parameters<typeof client.generateAuthUrl>[0]),
    getToken: async (code, codeVerifier) => {
      // Already called off: stop here. node-fetch 3 (under gaxios 8) rejects a pre-aborted request
      // and then also destroys its body stream with an error nothing listens to, which is thrown
      // uncaught and can take the server down.
      if (opts?.signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
      const { tokens } = await client.getToken({ code, codeVerifier });
      return { tokens };
    },
  };
};

/** A PKCE verifier and its S256 challenge (RFC 7636 §4.1–4.2): 43 base64url characters each. */
function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

/** Constant-time comparison of the returned `state` with the one this flow issued. */
function sameState(given: string | null, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Loopback ports a flow in this process is listening on right now. A port-in-use error is only
 * "another sign-in is still waiting" when one of these holds it; anything else holding the port
 * is another program — the CLI helper `scripts/get-refresh-token.mjs` uses the same one.
 */
const portsHeldHere = new Set<number>();

/** What to tell the operator when the catcher cannot listen. */
function listenFailure(err: NodeJS.ErrnoException, port: number): string {
  if (err.code !== "EADDRINUSE") return `Could not start the loopback catcher: ${err.message}`;
  if (portsHeldHere.has(port)) {
    return (
      "Another YouTube sign-in is still waiting in the browser — finish or close it, " +
      "wait a few minutes, then press Connect again."
    );
  }
  return (
    `Port ${port} on this computer is in use by another program, so the YouTube sign-in has ` +
    "nowhere to land. Close that program (a get-refresh-token script left running, for " +
    "example) and press Connect again."
  );
}

/**
 * Runs the consent → code → token exchange and resolves with the refresh token. Rejects with an
 * {@link AppError} when credentials are missing, the exchange fails, consent is refused or never
 * finished, or Google returns no refresh token (already-granted case — the caller surfaces the
 * revoke-and-retry guidance).
 *
 * Three protections follow Google's installed-app guidance
 * (developers.google.com/identity/protocols/oauth2/native-app):
 *
 * - **`state`.** A random nonce goes out in the consent URL and must come back on the redirect.
 *   Without it, anything able to reach the port during a connect could hand the app an
 *   authorization code for a *different* channel, and the app would connect to it. A redirect
 *   with the wrong `state` is refused and the flow keeps waiting for the real one — failing the
 *   flow instead would let the same stray request cancel every connect attempt.
 * - **PKCE.** The code is only redeemable with a verifier that never leaves this process.
 * - **Loopback only.** The catcher listens on 127.0.0.1 (and ::1 where the host has IPv6), not on
 *   every interface, so the rest of the LAN cannot reach it at all. The redirect URI itself stays
 *   `http://localhost:<port>/…` — it is registered character for character on existing OAuth
 *   clients — and both loopback families are covered because a browser may resolve `localhost`
 *   to either.
 *
 * And it gives up after {@link OAUTH_TIMEOUT_MS}, so an abandoned consent tab frees the port. That
 * limit is on the operator: once the code is back it stops, and Google gets
 * {@link OAUTH_EXCHANGE_TIMEOUT_MS} of its own to answer the exchange, so a request that never
 * settles cannot hold the port either.
 */
export async function runOAuthFlow(deps: RunOAuthFlowDeps): Promise<{ refreshToken: string }> {
  const { clientId, clientSecret, openBrowser } = deps;
  const port = deps.port ?? OAUTH_PORT;
  const timeoutMs = deps.timeoutMs ?? OAUTH_TIMEOUT_MS;
  const exchangeTimeoutMs = deps.exchangeTimeoutMs ?? OAUTH_EXCHANGE_TIMEOUT_MS;
  const redirect = `http://localhost:${port}/oauth2callback`;

  if (!clientId || !clientSecret) {
    throw new AppError("OAUTH_FAILED", "Missing OAuth client ID or secret.");
  }

  const state = randomBytes(24).toString("hex");
  const pkce = pkcePair();
  // Aborted when the flow ends, however it ends: nothing of it is left running afterwards.
  const requests = new AbortController();
  const oauth = (deps.oauthFactory ?? defaultOAuthFactory)(clientId, clientSecret, redirect, {
    signal: requests.signal,
  });
  const authUrl = oauth.generateAuthUrl({
    access_type: "offline", // ask Google for a refresh token
    prompt: "consent", // force it even if the user previously granted
    scope: OAUTH_SCOPES,
    state,
    code_challenge: pkce.challenge,
    code_challenge_method: "S256",
  });

  return await new Promise<{ refreshToken: string }>((resolve, reject) => {
    let done = false;
    let exchanging = false;
    // Set when Google ran out of time: the outcome is reported, the 504 is on its way to the tab,
    // and close() waits for it to leave. Nothing else may answer or close in the meantime.
    let timedOut = false;
    let holdingPort = false;
    const servers: http.Server[] = [];
    let timer: NodeJS.Timeout | null = null;

    const close = () => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      requests.abort();
      if (holdingPort) portsHeldHere.delete(port);
      for (const server of servers) {
        server.closeAllConnections?.();
        server.close();
      }
    };

    /** The catcher could not listen: let go of whatever did bind, and say why. */
    const failToListen = (err: NodeJS.ErrnoException) => {
      close();
      reject(new AppError("OAUTH_FAILED", listenFailure(err, port)));
    };

    /** The catcher was listening and then failed: not a port it could not take. */
    const failWhileRunning = (err: Error) => {
      if (done || timedOut) return;
      console.error("[oauth] the loopback catcher failed:", err);
      close();
      reject(
        new AppError(
          "OAUTH_FAILED",
          `The YouTube sign-in catcher stopped: ${err.message}. Press Connect to try again.`,
        ),
      );
    };

    const onRequest: http.RequestListener = (req, res) => {
      // The browser fetches favicon etc. against the loopback host — ignore anything that
      // isn't the OAuth redirect so a stray request can't resolve the flow.
      if (!req.url?.startsWith("/oauth2callback")) {
        res.writeHead(404).end();
        return;
      }
      const params = new URL(req.url, redirect).searchParams;
      // Not ours: wrong or missing nonce. Refuse it and keep waiting for the real redirect.
      if (!sameState(params.get("state"), state)) {
        res.writeHead(400, { "Content-Type": "text/plain" });
        res.end("This sign-in link was not issued by the app. Start the connect again from the app.");
        return;
      }
      // Google reports a refusal on the same redirect (`error=access_denied` when the operator
      // presses Cancel). That is an answer, not noise: end the flow now and free the port.
      const refused = params.get("error");
      if (refused) {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("The sign-in was not completed. You can close this tab and return to the app.");
        close();
        reject(new AppError("OAUTH_FAILED", `Google refused the sign-in: ${refused}`));
        return;
      }
      const code = params.get("code");
      if (!code) {
        res.writeHead(400).end("No authorization code in the callback.");
        return;
      }
      // One exchange only: a reloaded tab must not redeem the same code twice.
      if (exchanging) {
        res.writeHead(409).end("This sign-in is already being completed.");
        return;
      }
      exchanging = true;
      // Consent is in. The consent timer was for an operator who never came back, and they have:
      // left armed, it fired on a consent at 4:59 with a slow exchange, reset the tab and threw
      // away the refresh token Google had just issued. Google gets a limit of its own instead —
      // without one, an exchange that never settled kept the port bound until the app restarted.
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        requests.abort();
        // Closed once the 504 has left: close() drops every connection, and doing that the moment
        // the answer was written could cut the tab off before it arrived. `close` too, for a tab
        // that hung up first, so the port is let go either way.
        res.once("finish", close);
        res.once("close", close);
        res.writeHead(504, { "Content-Type": "text/plain" });
        res.end("Google did not answer in time. Return to the app and press Connect again.");
        reject(
          new AppError(
            "OAUTH_FAILED",
            "Google did not answer the sign-in in time — press Connect to try again.",
          ),
        );
      }, exchangeTimeoutMs);
      void (async () => {
        try {
          const { tokens } = await oauth.getToken(code, pkce.verifier);
          // Given up on already: the tab has had its answer and the request was called off.
          if (done || timedOut) return;
          if (!tokens.refresh_token) {
            res.writeHead(200, { "Content-Type": "text/plain" });
            res.end("Connected, but no refresh token was returned — see the app.");
            reject(new AppError("OAUTH_NO_REFRESH_TOKEN", NO_REFRESH_TOKEN_GUIDANCE));
            return;
          }
          res.writeHead(200, { "Content-Type": "text/plain" });
          res.end("YouTube connected. You can close this tab and return to the app.");
          resolve({ refreshToken: tokens.refresh_token });
        } catch (err) {
          // The abort that follows giving up lands here; that outcome is already reported.
          if (done || timedOut) return;
          res.writeHead(500).end("Token exchange failed. Return to the app.");
          reject(
            new AppError(
              "OAUTH_FAILED",
              err instanceof Error ? err.message : "Token exchange failed.",
            ),
          );
        } finally {
          // After a timeout, close() waits for the 504 to leave (see the timer above).
          if (!timedOut) close();
        }
      })();
    };

    const start = () => {
      if (exchanging) return;
      timer = setTimeout(() => {
        close();
        reject(
          new AppError(
            "OAUTH_FAILED",
            "The YouTube sign-in was not finished in time — press Connect to try again.",
          ),
        );
      }, timeoutMs);
      void Promise.resolve(openBrowser(authUrl)).catch((err) => {
        close();
        reject(
          new AppError(
            "OAUTH_FAILED",
            err instanceof Error ? err.message : "Could not open the browser.",
          ),
        );
      });
    };

    // IPv4 loopback is the one that must work. IPv6 loopback is added beside it when the host
    // lets it be, and only one refusal there is fatal: the port taken. A browser that resolves
    // localhost to ::1 would hand the code to whatever holds it, and the flow would sit out its
    // whole timeout waiting for a redirect that went elsewhere. Every other refusal — no IPv6
    // (EADDRNOTAVAIL, EAFNOSUPPORT), or a sandbox, container or Windows host saying EACCES, EPERM
    // or EINVAL — means nothing is listening on ::1 at all, and IPv4 alone will do.
    const v4 = http.createServer(onRequest);
    servers.push(v4);
    v4.on("error", failToListen);
    v4.listen(port, "127.0.0.1", () => {
      holdingPort = true;
      portsHeldHere.add(port);
      // Listening now: a later error is the running catcher failing, not a port it could not take.
      v4.removeListener("error", failToListen);
      v4.on("error", failWhileRunning);
      const v6 = http.createServer(onRequest);
      v6.on("error", (err: NodeJS.ErrnoException) => {
        if (err.code === "EADDRINUSE") {
          failToListen(err);
          return;
        }
        // No usable IPv6 loopback on this host — the IPv4 listener is enough.
        start();
      });
      v6.listen(port, "::1", () => {
        servers.push(v6);
        // From here on a late error on ::1 must not start the flow a second time.
        v6.removeAllListeners("error");
        v6.on("error", () => {});
        start();
      });
    });
  });
}
