import { describe, expect, it, vi } from "vitest";
import { applySavedCredentials, connectYouTube, SAVED_NOT_APPLIED } from "./connect.js";
import { AppError } from "../core/errors.js";
import type { CredentialsState } from "../storage/schema.js";

/** A minimal in-memory stand-in for JsonStore's credentials read/write surface. */
function fakeStore(credentials: CredentialsState) {
  const state = {
    credentials: { ...credentials },
    // Carried because connect clears it: what YouTube allowed the *previous* channel to do is not
    // a fact about the one being connected now (issue 061).
    liveEligibility: {
      mode: "riding" as const,
      reason: "livePermissionBlocked",
      message: "no",
      checkedAt: "2026-09-01T00:00:00.000Z",
    },
  };
  return {
    get: () => state,
    update: vi.fn(async (mutator: (s: typeof state) => void) => {
      mutator(state);
      return state;
    }),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

const EMPTY: CredentialsState = { clientId: "", clientSecret: "", refreshToken: "" };

describe("connectYouTube", () => {
  it("runs the flow with the bundled client and persists the refresh token", async () => {
    const store = fakeStore(EMPTY);
    const runFlow = vi.fn(async () => ({ refreshToken: "rt-bundled" }));
    const applyCredentials = vi.fn();

    await connectYouTube({
      store,
      bundledClient: { clientId: "bundled-id", clientSecret: "bundled-secret" },
      openBrowser: vi.fn(),
      applyCredentials,
      runFlow,
    });

    expect(runFlow).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: "bundled-id", clientSecret: "bundled-secret" }),
    );
    expect(store.get().credentials).toEqual({
      clientId: "bundled-id",
      clientSecret: "bundled-secret",
      refreshToken: "rt-bundled",
    });
    expect(applyCredentials).toHaveBeenCalledWith(store.get().credentials);
  });

  it("prefers an operator's own stored client over the bundled one", async () => {
    const store = fakeStore({ clientId: "own-id", clientSecret: "own-secret", refreshToken: "" });
    const runFlow = vi.fn(async () => ({ refreshToken: "rt-override" }));

    await connectYouTube({
      store,
      bundledClient: { clientId: "bundled-id", clientSecret: "bundled-secret" },
      openBrowser: vi.fn(),
      applyCredentials: vi.fn(),
      runFlow,
    });

    expect(runFlow).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: "own-id", clientSecret: "own-secret" }),
    );
  });

  it("prefers a freshly-supplied override client over stored and bundled", async () => {
    const store = fakeStore({ clientId: "old-id", clientSecret: "old-secret", refreshToken: "" });
    const runFlow = vi.fn(async () => ({ refreshToken: "rt-fresh" }));

    await connectYouTube({
      store,
      override: { clientId: "fresh-id", clientSecret: "fresh-secret" },
      bundledClient: { clientId: "bundled-id", clientSecret: "bundled-secret" },
      openBrowser: vi.fn(),
      applyCredentials: vi.fn(),
      runFlow,
    });

    expect(runFlow).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: "fresh-id", clientSecret: "fresh-secret" }),
    );
    expect(store.get().credentials).toEqual({
      clientId: "fresh-id",
      clientSecret: "fresh-secret",
      refreshToken: "rt-fresh",
    });
  });

  it("fails without running the flow when no client is available", async () => {
    const store = fakeStore(EMPTY);
    const runFlow = vi.fn();

    const err = await connectYouTube({
      store,
      bundledClient: undefined,
      openBrowser: vi.fn(),
      applyCredentials: vi.fn(),
      runFlow,
    }).catch((e) => e);

    expect(err).toBeInstanceOf(AppError);
    expect(err.code).toBe("OAUTH_FAILED");
    expect(runFlow).not.toHaveBeenCalled();
  });
});

describe("connectYouTube and channel eligibility (issue 061)", () => {
  it("forgets the previous channel's riding mode on a successful connect", async () => {
    const store = fakeStore(EMPTY);
    await connectYouTube({
      store,
      bundledClient: { clientId: "bundled-id", clientSecret: "bundled-secret" },
      openBrowser: vi.fn(),
      applyCredentials: vi.fn(),
      runFlow: vi.fn(async () => ({ refreshToken: "rt" })),
    });
    expect(store.get().liveEligibility).toEqual({
      mode: "unknown",
      reason: null,
      message: null,
      checkedAt: null,
    });
  });

  it("says the credentials are saved and a restart applies them when only the apply fails", async () => {
    // The consent worked and the token is on disk; "connect failed" would send the operator round
    // the consent screen again for nothing.
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const store = fakeStore(EMPTY);
    const err = await connectYouTube({
      store,
      bundledClient: { clientId: "bundled-id", clientSecret: "bundled-secret" },
      openBrowser: vi.fn(),
      applyCredentials: vi.fn(() => {
        throw new Error("client rebuild blew up");
      }),
      runFlow: vi.fn(async () => ({ refreshToken: "rt" })),
    }).catch((e) => e);

    expect(err).toBeInstanceOf(AppError);
    expect(err.code).toBe("SERVER_ERROR");
    expect(err.message).toMatch(/saved/);
    expect(err.message).toMatch(/restart/i);
    expect(store.get().credentials.refreshToken).toBe("rt");
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  it("keeps what an AppError from the apply says, beside the saved-and-restart line", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const err = await applySavedCredentials(
      () => {
        throw new AppError("SERVER_ERROR", "The YouTube client secret is missing from the saved credentials.");
      },
      EMPTY,
    ).catch((e) => e);

    expect(err).toBeInstanceOf(AppError);
    expect(err.code).toBe("SERVER_ERROR");
    expect(err.message).toContain(SAVED_NOT_APPLIED);
    expect(err.message).toContain("The YouTube client secret is missing from the saved credentials.");
    vi.restoreAllMocks();
  });

  it("says only the saved-and-restart line for a failure that is not an AppError", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const err = await applySavedCredentials(() => {
      throw new Error("ENOENT /srv/data/secret-path");
    }, EMPTY).catch((e) => e);

    expect(err.message).toBe(SAVED_NOT_APPLIED);
    vi.restoreAllMocks();
  });

  it("writes the new credentials and the forgotten eligibility as one store write", async () => {
    // Two writes could part halfway: the new channel's credentials on disk beside the old
    // channel's refusal, which disables broadcast creation on a channel that refused nothing.
    const store = fakeStore(EMPTY);
    await connectYouTube({
      store,
      bundledClient: { clientId: "bundled-id", clientSecret: "bundled-secret" },
      openBrowser: vi.fn(),
      applyCredentials: vi.fn(),
      runFlow: vi.fn(async () => ({ refreshToken: "rt" })),
    });
    expect(store.update).toHaveBeenCalledTimes(1);
    expect(store.get().credentials.refreshToken).toBe("rt");
    expect(store.get().liveEligibility.mode).toBe("unknown");
  });
});
