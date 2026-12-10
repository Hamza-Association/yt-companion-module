import { createHash } from "node:crypto";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import { google } from "googleapis";
import { describe, expect, it, vi } from "vitest";
import {
  defaultOAuthFactory,
  runOAuthFlow,
  OAUTH_EXCHANGE_TIMEOUT_MS,
  OAUTH_SCOPES,
  OAUTH_TIMEOUT_MS,
  type OAuthClientFactory,
} from "./oauthFlow.js";
import { AppError } from "../core/errors.js";

// A test port distinct from the real 53682 so the suite never fights a running app for the port.
const TEST_PORT = 53999;

interface AuthOpts {
  access_type: string;
  prompt: string;
  scope: string[];
  state?: string;
  code_challenge?: string;
  code_challenge_method?: string;
}

/**
 * A fake googleapis OAuth2 client. Records the auth-url options it was asked for and returns a
 * canned token from getToken — no network, no real Google. `refreshToken` controls what the
 * exchange yields (undefined models Google's "already granted, no refresh token" case). The
 * consent URL carries `state` the way Google's does, so the fake browser can send it back.
 */
function fakeOAuth(refreshToken: string | undefined) {
  const calls = {
    authOpts: null as AuthOpts | null,
    code: null as string | null,
    verifier: null as string | null | undefined,
    exchanges: 0,
  };
  const factory = (clientId: string, clientSecret: string, redirect: string) => ({
    clientId,
    clientSecret,
    redirect,
    generateAuthUrl(opts: AuthOpts) {
      calls.authOpts = opts;
      const q = new URLSearchParams({ redirect_uri: redirect, state: opts.state ?? "" });
      return `https://accounts.google.com/o/oauth2/v2/auth?${q.toString()}`;
    },
    async getToken(code: string, codeVerifier?: string) {
      calls.code = code;
      calls.verifier = codeVerifier;
      calls.exchanges += 1;
      return { tokens: { refresh_token: refreshToken } };
    },
  });
  return { factory, calls };
}

/** The `state` Google would send back, read off the consent URL the app opened. */
function stateOf(consentUrl: string): string {
  return new URL(consentUrl).searchParams.get("state") ?? "";
}

/**
 * One request to the loopback redirect, on its own connection. Not `fetch`: its keep-alive pool
 * would hand a second flow in the same test a socket the first flow's shutdown already closed.
 */
function callback(
  query: Record<string, string>,
  host = "127.0.0.1",
  port = TEST_PORT,
): Promise<{ status: number }> {
  const path = `/oauth2callback?${new URLSearchParams(query).toString()}`;
  return new Promise((resolve, reject) => {
    const req = http.get({ host, port, path, agent: false }, (res) => {
      res.resume();
      res.on("end", () => resolve({ status: res.statusCode ?? 0 }));
    });
    req.on("error", reject);
  });
}

/** Simulates the user completing consent: the system browser lands on the loopback redirect. */
function completeConsent(code = "auth-code-xyz") {
  return (url: string) => {
    void callback({ code, state: stateOf(url) }).catch(() => {});
  };
}

const base = { clientId: "id", clientSecret: "secret", port: TEST_PORT };

/** True when something is accepting connections on host:port. */
function reachable(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get({ host, port, path: "/", timeout: 500, agent: false }, (res) => {
      res.resume();
      resolve(true);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}

describe("runOAuthFlow", () => {
  it("opens the consent URL, catches the loopback code, and returns the refresh token", async () => {
    const { factory, calls } = fakeOAuth("rt-happy");
    const openBrowser = vi.fn(completeConsent());

    const result = await runOAuthFlow({ ...base, openBrowser, oauthFactory: factory });

    expect(result).toEqual({ refreshToken: "rt-happy" });
    // Consent opened in the (system) browser, offline + forced consent, single youtube scope.
    expect(openBrowser).toHaveBeenCalledOnce();
    expect(calls.authOpts).toMatchObject({
      access_type: "offline",
      prompt: "consent",
      scope: OAUTH_SCOPES,
    });
    expect(calls.code).toBe("auth-code-xyz");
  });

  it("rejects with revoke-and-retry guidance when Google returns no refresh token", async () => {
    const { factory } = fakeOAuth(undefined); // already-granted: no refresh_token
    const openBrowser = vi.fn(completeConsent());

    const err = await runOAuthFlow({ ...base, openBrowser, oauthFactory: factory }).catch((e) => e);

    expect(err).toBeInstanceOf(AppError);
    expect(err.code).toBe("OAUTH_NO_REFRESH_TOKEN");
    expect(err.message).toMatch(/myaccount\.google\.com\/permissions/);
  });

  it("rejects before opening the browser when credentials are missing", async () => {
    const openBrowser = vi.fn();
    const err = await runOAuthFlow({ ...base, clientId: "", openBrowser }).catch((e) => e);

    expect(err).toBeInstanceOf(AppError);
    expect(err.code).toBe("OAUTH_FAILED");
    expect(openBrowser).not.toHaveBeenCalled();
  });

  it("wraps a token-exchange failure as OAUTH_FAILED", async () => {
    const factory = () => ({
      generateAuthUrl: (opts: AuthOpts) =>
        `https://accounts.google.com/consent?state=${opts.state ?? ""}`,
      getToken: async () => {
        throw new Error("invalid_grant");
      },
    });
    const err = await runOAuthFlow({
      ...base,
      openBrowser: completeConsent(),
      oauthFactory: factory,
    }).catch((e) => e);

    expect(err).toBeInstanceOf(AppError);
    expect(err.code).toBe("OAUTH_FAILED");
    expect(err.message).toMatch(/invalid_grant/);
  });

  it("ignores a callback with no code and still resolves on the real redirect", async () => {
    const { factory } = fakeOAuth("rt-late");
    // First hit the loopback with no code (a stray/favicon-style request), then the real code.
    const openBrowser = vi.fn((url: string) => {
      const state = stateOf(url);
      void callback({ state }).then(() => {
        void callback({ code: "real", state }).catch(() => {});
      });
    });

    const result = await runOAuthFlow({ ...base, openBrowser, oauthFactory: factory });

    expect(result).toEqual({ refreshToken: "rt-late" });
  });
});

/**
 * The three protections Google's installed-app guidance asks for, and the timeout. Each of these
 * was absent before: the catcher took any code from anyone who could reach the port, on every
 * interface, for as long as the app stayed open.
 */
describe("runOAuthFlow protections", () => {
  it("sends a fresh state and a PKCE challenge, and redeems the code with the matching verifier", async () => {
    const first = fakeOAuth("rt");
    await runOAuthFlow({ ...base, openBrowser: completeConsent(), oauthFactory: first.factory });
    const second = fakeOAuth("rt");
    await runOAuthFlow({ ...base, openBrowser: completeConsent(), oauthFactory: second.factory });

    const opts = first.calls.authOpts!;
    expect(opts.state).toMatch(/^[0-9a-f]{48}$/);
    expect(second.calls.authOpts!.state).not.toBe(opts.state);
    expect(opts.code_challenge_method).toBe("S256");
    // RFC 7636: the challenge is the base64url SHA-256 of the verifier sent at redemption.
    const verifier = first.calls.verifier!;
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(opts.code_challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
  });

  it("refuses a code that arrives with the wrong state or none, and keeps waiting", async () => {
    const { factory, calls } = fakeOAuth("rt-real");
    const refusals: number[] = [];
    const openBrowser = vi.fn(async (url: string) => {
      // Someone else's authorization code, injected while the operator is still at Google.
      refusals.push((await callback({ code: "attacker-code", state: "not-the-state" })).status);
      refusals.push((await callback({ code: "attacker-code" })).status);
      expect(calls.exchanges).toBe(0);
      void callback({ code: "real-code", state: stateOf(url) }).catch(() => {});
    });

    const result = await runOAuthFlow({ ...base, openBrowser, oauthFactory: factory });

    expect(refusals).toEqual([400, 400]);
    expect(result).toEqual({ refreshToken: "rt-real" });
    expect(calls.code).toBe("real-code");
    expect(calls.exchanges).toBe(1);
  });

  it("ends the flow when Google reports the operator declined", async () => {
    const { factory, calls } = fakeOAuth("rt");
    const openBrowser = (url: string) => {
      void callback({ error: "access_denied", state: stateOf(url) }).catch(() => {});
    };

    const err = await runOAuthFlow({ ...base, openBrowser, oauthFactory: factory }).catch((e) => e);

    expect(err).toBeInstanceOf(AppError);
    expect(err.code).toBe("OAUTH_FAILED");
    expect(err.message).toMatch(/access_denied/);
    expect(calls.exchanges).toBe(0);
    expect(await reachable("127.0.0.1", TEST_PORT)).toBe(false);
  });

  it("gives up after the timeout and frees the port for the next attempt", async () => {
    const { factory } = fakeOAuth("rt-second");
    const err = await runOAuthFlow({
      ...base,
      openBrowser: () => {}, // the operator closed the tab
      oauthFactory: factory,
      timeoutMs: 50,
    }).catch((e) => e);

    expect(err).toBeInstanceOf(AppError);
    expect(err.code).toBe("OAUTH_FAILED");
    expect(err.message).toMatch(/not finished in time/);

    // The whole point: the second press works without restarting the app.
    const result = await runOAuthFlow({
      ...base,
      openBrowser: completeConsent(),
      oauthFactory: factory,
    });
    expect(result).toEqual({ refreshToken: "rt-second" });
  });

  it("does not let the consent timer kill an exchange already under way", async () => {
    // Consent at 4:59, then a slow token exchange. The timer must not reset the tab and throw
    // away the refresh token Google has just issued. Only the flow's own timer is faked: the
    // sockets keep real time.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { factory } = fakeOAuth("rt-late");
      let exchangeStarted: () => void = () => {};
      const started = new Promise<void>((r) => (exchangeStarted = r));
      let finishExchange: () => void = () => {};
      const answered = new Promise<void>((r) => (finishExchange = r));
      const slow: typeof factory = (...args) => {
        const client = factory(...args);
        return {
          ...client,
          getToken: async (code: string, verifier?: string) => {
            exchangeStarted();
            await answered;
            return client.getToken(code, verifier);
          },
        };
      };
      let consentUrl = "";
      let opened: () => void = () => {};
      const browserOpened = new Promise<void>((r) => (opened = r));
      const flow = runOAuthFlow({
        ...base,
        oauthFactory: slow,
        openBrowser: (url) => {
          consentUrl = url;
          opened();
        },
      });
      await browserOpened;

      // The operator comes back with a second to spare…
      vi.advanceTimersByTime(OAUTH_TIMEOUT_MS - 1000);
      const browser = callback({ code: "c", state: stateOf(consentUrl) }).catch(() => ({ status: -1 }));
      await started;
      // …and Google takes 20 s to answer: past the five minutes, inside the exchange's own limit.
      vi.advanceTimersByTime(20_000);
      finishExchange();

      await expect(flow).resolves.toEqual({ refreshToken: "rt-late" });
      expect(await browser).toEqual({ status: 200 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up on a token exchange Google never answers, and frees the port", async () => {
    // Without a limit of its own, a getToken that never settled kept port 53682 bound until the
    // app restarted, and every later Connect said the port was taken.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let signal: AbortSignal | undefined;
    try {
      const { factory } = fakeOAuth("rt");
      let exchangeStarted: () => void = () => {};
      const started = new Promise<void>((r) => (exchangeStarted = r));
      const silent: OAuthClientFactory = (clientId, clientSecret, redirect, opts) => {
        signal = opts?.signal;
        return {
          ...factory(clientId, clientSecret, redirect),
          getToken: () => {
            exchangeStarted();
            return new Promise(() => {});
          },
        };
      };
      let browser: Promise<{ status: number }> = Promise.resolve({ status: 0 });
      const flow = runOAuthFlow({
        ...base,
        oauthFactory: silent,
        openBrowser: (url) => {
          browser = callback({ code: "c", state: stateOf(url) }).catch(() => ({ status: -1 }));
        },
      }).catch((e) => e);
      await started;

      vi.advanceTimersByTime(OAUTH_EXCHANGE_TIMEOUT_MS);

      const err = await flow;
      expect(err).toBeInstanceOf(AppError);
      expect(err.code).toBe("OAUTH_FAILED");
      expect(err.message).toMatch(/Google did not answer the sign-in in time/);
      // The tab is told too, rather than left loading.
      expect(await browser).toEqual({ status: 504 });
      // And the request itself is called off, not just ignored.
      expect(signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    expect(await reachable("127.0.0.1", TEST_PORT)).toBe(false);
  });

  it("builds Google's client from the ID and redirect it is given, with or without a signal", () => {
    // Shared with the hosted flow, which passes no signal. Offline: only the consent URL is built.
    const redirect = `http://localhost:${TEST_PORT}/oauth2callback`;
    for (const opts of [undefined, { signal: new AbortController().signal }]) {
      const url = new URL(
        defaultOAuthFactory("id.apps.googleusercontent.com", "secret", redirect, opts).generateAuthUrl({
          access_type: "offline",
          prompt: "consent",
          scope: OAUTH_SCOPES,
        }),
      );
      expect(url.searchParams.get("client_id")).toBe("id.apps.googleusercontent.com");
      expect(url.searchParams.get("redirect_uri")).toBe(redirect);
    }
  });

  it("hands Google's client the abort signal, so a called-off exchange stops its request", async () => {
    // A signal already aborted: node-fetch refuses before opening a connection. The proxy is a
    // dead local port, so even a client that ignored the signal could never reach Google here.
    const proxy = process.env.HTTPS_PROXY;
    process.env.HTTPS_PROXY = "http://127.0.0.1:9";
    try {
      const client = defaultOAuthFactory("id.apps.googleusercontent.com", "secret", `http://localhost:${TEST_PORT}/oauth2callback`, {
        signal: AbortSignal.abort(),
      });
      const err = await client.getToken("code", "verifier").catch((e) => e);
      expect(`${err?.name} ${err?.message}`).toMatch(/abort/i);
    } finally {
      if (proxy === undefined) delete process.env.HTTPS_PROXY;
      else process.env.HTTPS_PROXY = proxy;
    }
  });

  it("calls off an exchange already on its way to Google when the signal fires, and nothing is thrown uncaught", async () => {
    // The request is held at a local stand-in proxy that accepts the connection and never answers,
    // so it is genuinely in flight when the signal fires and nothing can reach Google. Only the
    // signal handed to Google's client can end it.
    const held = new Set<net.Socket>();
    let arrived!: () => void;
    const reachedProxy = new Promise<void>((resolve) => (arrived = resolve));
    const standIn = net.createServer((socket) => {
      held.add(socket);
      socket.on("error", () => {});
      arrived();
    });
    await new Promise<void>((resolve) => standIn.listen(0, "127.0.0.1", resolve));
    const { port } = standIn.address() as net.AddressInfo;
    const env = { HTTPS_PROXY: process.env.HTTPS_PROXY, NO_PROXY: process.env.NO_PROXY, no_proxy: process.env.no_proxy };
    process.env.HTTPS_PROXY = `http://127.0.0.1:${port}`;
    delete process.env.NO_PROXY;
    delete process.env.no_proxy;
    const uncaught: unknown[] = [];
    const onUncaught = (e: unknown) => uncaught.push(e);
    process.on("uncaughtException", onUncaught);
    const controller = new AbortController();
    try {
      const client = defaultOAuthFactory("id.apps.googleusercontent.com", "secret", `http://localhost:${TEST_PORT}/oauth2callback`, {
        signal: controller.signal,
      });
      const exchange = client.getToken("code", "verifier").then(
        () => "resolved",
        (e: unknown) => e,
      );
      await reachedProxy;
      controller.abort();
      // A client that never got the signal would sit on the held connection; give it 2 s.
      const outcome = await Promise.race([
        exchange,
        new Promise((resolve) => setTimeout(() => resolve("still waiting after the abort"), 2000)),
      ]);
      await new Promise((resolve) => setImmediate(resolve));
      expect(outcome).toBeInstanceOf(Error);
      // gaxios wraps the fetch's AbortError in a GaxiosError and keeps it as the cause.
      const err = outcome as Error & { cause?: Error };
      expect([err.name, err.cause?.name]).toContain("AbortError");
      expect(uncaught).toEqual([]);
    } finally {
      process.off("uncaughtException", onUncaught);
      for (const [key, value] of Object.entries(env)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      for (const socket of held) socket.destroy();
      await new Promise((resolve) => standIn.close(resolve));
    }
  });

  it("refuses an exchange whose signal is already aborted without handing it to Google's client, so nothing is thrown uncaught", async () => {
    // node-fetch 3 (under gaxios 8) rejects a pre-aborted request and then also destroys its body
    // stream with the same error, which nothing listens to: an uncaught exception that can take
    // the server down. The exchange must stop before Google's client is ever asked.
    const proxy = process.env.HTTPS_PROXY;
    process.env.HTTPS_PROXY = "http://127.0.0.1:9";
    const uncaught: unknown[] = [];
    const onUncaught = (e: unknown) => uncaught.push(e);
    process.on("uncaughtException", onUncaught);
    const reached = vi.spyOn(google.auth.OAuth2.prototype, "getToken");
    try {
      const client = defaultOAuthFactory("id.apps.googleusercontent.com", "secret", `http://localhost:${TEST_PORT}/oauth2callback`, {
        signal: AbortSignal.abort(),
      });
      const err = await client.getToken("code", "verifier").catch((e) => e);
      // Let any stream error that would follow the rejection surface before checking.
      await new Promise((resolve) => setImmediate(resolve));
      expect(reached).not.toHaveBeenCalled();
      expect(uncaught).toEqual([]);
      expect(err?.name).toBe("AbortError");
    } finally {
      reached.mockRestore();
      process.off("uncaughtException", onUncaught);
      if (proxy === undefined) delete process.env.HTTPS_PROXY;
      else process.env.HTTPS_PROXY = proxy;
    }
  });

  it("refuses to start when another program holds the port on ::1, instead of waiting on a catcher the browser may never reach", async () => {
    // A browser that resolves localhost to ::1 would hand the code to that program, and the flow
    // would sit out its whole timeout.
    const squatter = http.createServer((_req, res) => res.end("not the app"));
    const onV6 = await new Promise<boolean>((resolve) => {
      squatter.once("error", () => resolve(false));
      squatter.listen(TEST_PORT, "::1", () => resolve(true));
    });
    // No IPv6 loopback on this host: there is nothing to squat on.
    if (!onV6) return;
    try {
      const opened = vi.fn();
      const err = await runOAuthFlow({
        ...base,
        openBrowser: opened,
        oauthFactory: fakeOAuth("rt").factory,
        timeoutMs: 2000,
      }).catch((e) => e);

      expect(err.code).toBe("OAUTH_FAILED");
      expect(err.message).toMatch(/in use by another program/);
      expect(opened).not.toHaveBeenCalled();
      // And the IPv4 half is let go, so the next press can start cleanly.
      expect(await reachable("127.0.0.1", TEST_PORT)).toBe(false);
    } finally {
      await new Promise<void>((r) => squatter.close(() => r()));
    }
  });

  it("lets the 504 reach the tab before letting go of its connection", async () => {
    // Closing every connection the moment the 504 was written could cut the tab off before the
    // answer left, leaving it on a reset instead of "Google did not answer in time".
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const realWriteHead = http.ServerResponse.prototype.writeHead;
    const realCloseAll = http.Server.prototype.closeAllConnections;
    let timeoutAnswer: http.ServerResponse | null = null;
    const finishedWhenClosed: boolean[] = [];
    vi.spyOn(http.ServerResponse.prototype, "writeHead").mockImplementation(function (
      this: http.ServerResponse,
      ...args: unknown[]
    ) {
      if (args[0] === 504) timeoutAnswer = this;
      return (realWriteHead as (...a: unknown[]) => http.ServerResponse).apply(this, args);
    } as typeof realWriteHead);
    vi.spyOn(http.Server.prototype, "closeAllConnections").mockImplementation(function (this: http.Server) {
      if (timeoutAnswer) finishedWhenClosed.push(timeoutAnswer.writableFinished);
      return realCloseAll.call(this);
    });
    try {
      const { factory } = fakeOAuth("rt");
      let exchangeStarted: () => void = () => {};
      const started = new Promise<void>((r) => (exchangeStarted = r));
      const silent: OAuthClientFactory = (clientId, clientSecret, redirect) => ({
        ...factory(clientId, clientSecret, redirect),
        getToken: () => {
          exchangeStarted();
          return new Promise(() => {});
        },
      });
      let browser: Promise<{ status: number }> = Promise.resolve({ status: 0 });
      const flow = runOAuthFlow({
        ...base,
        oauthFactory: silent,
        openBrowser: (url) => {
          browser = callback({ code: "c", state: stateOf(url) }).catch(() => ({ status: -1 }));
        },
      }).catch((e) => e);
      await started;

      vi.advanceTimersByTime(OAUTH_EXCHANGE_TIMEOUT_MS);
      await flow;

      expect(await browser).toEqual({ status: 504 });
      expect(finishedWhenClosed.length).toBeGreaterThan(0);
      expect(finishedWhenClosed.every(Boolean)).toBe(true);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
    expect(await reachable("127.0.0.1", TEST_PORT)).toBe(false);
  });

  it("reports a failure of the running catcher as such, not as a port it could not take", async () => {
    // Once listening, an error on the IPv4 server is the catcher failing at run time. Read by the
    // listen handler it came out as "could not start", or a port in use that never was.
    const real = http.createServer.bind(http);
    const made: http.Server[] = [];
    const servers = vi.spyOn(http, "createServer").mockImplementation(((...args: unknown[]) => {
      const server = (real as (...a: unknown[]) => http.Server)(...args);
      made.push(server);
      return server;
    }) as unknown as typeof http.createServer);
    try {
      const { factory } = fakeOAuth("rt");
      const err = await runOAuthFlow({
        ...base,
        oauthFactory: factory,
        openBrowser: () => {
          made[0].emit("error", Object.assign(new Error("accept EMFILE"), { code: "EMFILE" }));
        },
      }).catch((e) => e);

      expect(err).toBeInstanceOf(AppError);
      expect(err.code).toBe("OAUTH_FAILED");
      expect(err.message).not.toMatch(/could not start|in use|still waiting/i);
      expect(err.message).toMatch(/stopped/i);
      expect(err.message).toContain("accept EMFILE");
    } finally {
      servers.mockRestore();
    }
    expect(await reachable("127.0.0.1", TEST_PORT)).toBe(false);
  });

  it.each(["EACCES", "EPERM", "EINVAL", "EADDRNOTAVAIL", "EAFNOSUPPORT"])(
    "falls back to IPv4 alone when ::1 answers %s — only a taken port is fatal",
    async (code) => {
      // Sandboxed, containerised and Windows hosts refuse ::1 in more ways than "no IPv6 here".
      // None of them means another program holds the port, so none may break Connect.
      const real = http.createServer.bind(http);
      let made = 0;
      const servers = vi.spyOn(http, "createServer").mockImplementation(((...args: unknown[]) => {
        const server = (real as (...a: unknown[]) => http.Server)(...args);
        made += 1;
        if (made === 2) {
          server.listen = (() => {
            process.nextTick(() =>
              server.emit("error", Object.assign(new Error(`listen ${code} ::1`), { code })),
            );
            return server;
          }) as unknown as typeof server.listen;
        }
        return server;
      }) as unknown as typeof http.createServer);
      try {
        const { factory } = fakeOAuth("rt-v4");
        await expect(
          runOAuthFlow({ ...base, openBrowser: completeConsent(), oauthFactory: factory }),
        ).resolves.toEqual({ refreshToken: "rt-v4" });
      } finally {
        servers.mockRestore();
      }
    },
  );

  it("says another program holds the port when no sign-in from this app is waiting", async () => {
    // The CLI helper scripts/get-refresh-token.mjs listens on the same port, for one.
    const squatter = http.createServer((_req, res) => res.end("not the app"));
    await new Promise<void>((r) => squatter.listen(TEST_PORT, "127.0.0.1", () => r()));
    try {
      const err = await runOAuthFlow({
        ...base,
        openBrowser: () => {},
        oauthFactory: fakeOAuth("rt").factory,
      }).catch((e) => e);

      expect(err.code).toBe("OAUTH_FAILED");
      expect(err.message).toMatch(/in use by another program/);
      expect(err.message).not.toMatch(/still waiting/);
    } finally {
      await new Promise<void>((r) => squatter.close(() => r()));
    }
  });

  it("says a sign-in is already waiting when the port is taken, not a raw socket error", async () => {
    const { factory } = fakeOAuth("rt");
    let finishFirst: () => void = () => {};
    const first = runOAuthFlow({
      ...base,
      openBrowser: (url) => {
        finishFirst = () => void callback({ code: "c", state: stateOf(url) }).catch(() => {});
      },
      oauthFactory: factory,
    });
    await vi.waitFor(async () => expect(await reachable("127.0.0.1", TEST_PORT)).toBe(true));

    const err = await runOAuthFlow({ ...base, openBrowser: () => {}, oauthFactory: factory }).catch(
      (e) => e,
    );
    expect(err.code).toBe("OAUTH_FAILED");
    expect(err.message).toMatch(/still waiting in the browser/);

    finishFirst();
    await expect(first).resolves.toEqual({ refreshToken: "rt" });
  });

  it("listens on loopback only — the LAN address does not answer", async () => {
    const lan = Object.values(os.networkInterfaces())
      .flat()
      .find((ni) => ni && ni.family === "IPv4" && !ni.internal)?.address;
    const { factory } = fakeOAuth("rt");
    let lanAnswered: boolean | null = null;
    const openBrowser = async (url: string) => {
      expect(await reachable("127.0.0.1", TEST_PORT)).toBe(true);
      // A host with no LAN interface (some CI sandboxes) has nothing to probe.
      if (lan) lanAnswered = await reachable(lan, TEST_PORT);
      void callback({ code: "c", state: stateOf(url) }).catch(() => {});
    };

    await runOAuthFlow({ ...base, openBrowser, oauthFactory: factory });

    if (lan) expect(lanAnswered).toBe(false);
  });
});
