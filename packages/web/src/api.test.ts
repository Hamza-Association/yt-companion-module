import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, UNREACHABLE_MESSAGE, api, onNetworkFailure } from "./api.js";

/** A reply from something other than this API: the HTML a proxy or a stale dev server serves. */
function reply(body: string, init: { status?: number } = {}) {
  const status = init.status ?? 200;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: status >= 200 && status < 300, status, text: async () => body })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the API client on a reply that is not JSON", () => {
  it("says what happened instead of quoting the JSON parser", async () => {
    reply("<!doctype html><title>502 Bad Gateway</title>");
    const err = await api.broadcasts.list().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    // The operator used to be shown "JSON.parse: unexpected character at line 1 column 1 of the
    // JSON data", which describes the parser's day, not theirs.
    expect((err as Error).message).not.toMatch(/JSON/);
    expect((err as Error).message).toMatch(/unexpected reply/i);
  });

  it("keeps the status's own message when the failure came with one", async () => {
    reply("<html>gateway timeout</html>", { status: 504 });
    const err = await api.broadcasts.list().catch((e: unknown) => e);
    expect((err as Error).message).toBe("Request failed (504)");
  });

  it("still reports the server's error message when the refusal is JSON", async () => {
    reply(JSON.stringify({ error: { message: "Quota exhausted.", code: "quota" } }), { status: 429 });
    const err = await api.broadcasts.list().catch((e: unknown) => e);
    expect((err as ApiError).message).toBe("Quota exhausted.");
    expect((err as ApiError).code).toBe("quota");
  });

  it("passes a normal JSON reply through", async () => {
    reply(JSON.stringify({ entries: [], checkedAt: "2026-09-05T00:00:00.000Z" }));
    await expect(api.broadcasts.list()).resolves.toEqual({
      entries: [],
      checkedAt: "2026-09-05T00:00:00.000Z",
    });
  });
});

// Spec 2.3: a request that never reached the app is the dashboard losing contact with it, and the
// operator is told so in words, never "Failed to fetch".
describe("the API client when the app cannot be reached", () => {
  it("says the app could not be reached, and tells whoever is listening", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const told = vi.fn();
    const stop = onNetworkFailure(told);
    const err = await api.state().catch((e: unknown) => e);
    stop();
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).message).toBe(UNREACHABLE_MESSAGE);
    expect((err as ApiError).code).toBe("NETWORK_UNREACHABLE");
    expect(told).toHaveBeenCalledTimes(1);
  });

  it("does not count a refusal from the app as losing it", async () => {
    reply(JSON.stringify({ error: { message: "No.", code: "FORBIDDEN" } }), { status: 403 });
    const told = vi.fn();
    const stop = onNetworkFailure(told);
    await api.state().catch(() => {});
    stop();
    expect(told).not.toHaveBeenCalled();
  });
});

describe("the partial-update calls", () => {
  /** Answers every request with `body` and keeps what was sent, so the request can be read back. */
  function capture(body: unknown) {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(body),
    }));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("sends only the fields given to the settings, as a PATCH", async () => {
    const saved = { defaultCategory: "22", defaultStreamBoundId: "s1" };
    const fetchMock = capture(saved);

    await expect(api.settings.patch({ defaultCategory: "22" })).resolves.toEqual(saved);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/dashboard/settings");
    expect(init?.method).toBe("PATCH");
    expect(JSON.parse(String(init?.body))).toEqual({ defaultCategory: "22" });
  });

  it("sends only the fields given to the phone push, as a PATCH", async () => {
    const saved = { ntfyServer: "https://ntfy.sh", ntfyTopic: "masjid-fill", publicBaseUrl: "" };
    const fetchMock = capture(saved);

    await expect(api.notify.patch({ publicBaseUrl: "" })).resolves.toEqual(saved);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/dashboard/notify");
    expect(init?.method).toBe("PATCH");
    expect(JSON.parse(String(init?.body))).toEqual({ publicBaseUrl: "" });
  });

  it("sends Undo with the broadcast and the undo point it was decided for, and an empty body when there is none", async () => {
    const fetchMock = capture({ success: true });

    await api.action.undo("b-A", "2026-12-07T10:00:00.000Z");
    await api.action.undo(null);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/dashboard/action/undo");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ expectTargetId: "b-A", expectUndoAt: "2026-12-07T10:00:00.000Z" });
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({});
  });
});
