import { describe, expect, it } from "vitest";
import { buildFillUrl, isHttpUrl, parseFillRoute } from "./fillRoute.js";

describe("parseFillRoute", () => {
  it("returns null for a non-/fill path", () => {
    expect(parseFillRoute({ pathname: "/", search: "?preset=p1" })).toBeNull();
  });

  it("returns null when preset is missing", () => {
    expect(parseFillRoute({ pathname: "/fill", search: "?redirect=http://x" })).toBeNull();
  });

  it("extracts preset and an http(s) redirect", () => {
    expect(
      parseFillRoute({ pathname: "/fill", search: "?preset=p1&redirect=http://192.168.1.9:8000/done" }),
    ).toEqual({ presetId: "p1", redirect: "http://192.168.1.9:8000/done" });
  });

  it("keeps a redirect it may not follow, so the fill page can say why it refused it", () => {
    // Checking is the fill page's job (checkFillRedirect, against the saved Companion address):
    // dropping it here would leave the operator wondering why nothing returned to Companion.
    expect(
      parseFillRoute({ pathname: "/fill", search: "?preset=p1&redirect=javascript:alert(1)" }),
    ).toEqual({ presetId: "p1", redirect: "javascript:alert(1)" });
  });

  it("keeps redirect=companion, the shorthand for the saved Companion address", () => {
    expect(parseFillRoute({ pathname: "/fill", search: "?preset=p1&redirect=companion" })).toEqual({
      presetId: "p1",
      redirect: "companion",
    });
  });

  it("nulls redirect when it is absent", () => {
    expect(parseFillRoute({ pathname: "/fill", search: "?preset=p1" })).toEqual({
      presetId: "p1",
      redirect: null,
    });
  });

  it("decodes an encoded redirect value", () => {
    const redirect = "https://companion.local/instance/x?feedback=ok";
    expect(
      parseFillRoute({ pathname: "/fill", search: `?preset=p1&redirect=${encodeURIComponent(redirect)}` }),
    ).toEqual({ presetId: "p1", redirect });
  });
});

describe("buildFillUrl", () => {
  it("builds an absolute fill URL from origin and preset id", () => {
    expect(buildFillUrl("http://192.168.1.9:8000", "p1")).toBe(
      "http://192.168.1.9:8000/fill?preset=p1",
    );
  });

  it("trims a trailing slash on the origin", () => {
    expect(buildFillUrl("http://host:8000/", "p1")).toBe(
      "http://host:8000/fill?preset=p1",
    );
  });

  it("url-encodes a preset id with special characters", () => {
    expect(buildFillUrl("http://host", "a b&c")).toBe(
      "http://host/fill?preset=a+b%26c",
    );
  });

  it("appends an http(s) redirect", () => {
    expect(
      buildFillUrl("http://host", "p1", "https://companion.local/done"),
    ).toBe("http://host/fill?preset=p1&redirect=https%3A%2F%2Fcompanion.local%2Fdone");
  });

  it("appends redirect=companion", () => {
    expect(buildFillUrl("http://host", "p1", "companion")).toBe(
      "http://host/fill?preset=p1&redirect=companion",
    );
  });

  it("reads the shorthand as the fill page does, trimmed and in any case, and writes it plainly", () => {
    expect(buildFillUrl("http://host", "p1", " Companion ")).toBe(
      "http://host/fill?preset=p1&redirect=companion",
    );
  });

  it("drops a non-http(s) redirect", () => {
    expect(buildFillUrl("http://host", "p1", "javascript:alert(1)")).toBe(
      "http://host/fill?preset=p1",
    );
  });

  it("round-trips through parseFillRoute", () => {
    const url = new URL(buildFillUrl("http://host", "p1"));
    expect(parseFillRoute({ pathname: url.pathname, search: url.search })).toEqual({
      presetId: "p1",
      redirect: null,
    });
  });
});

describe("isHttpUrl", () => {
  it("accepts http and https", () => {
    expect(isHttpUrl("http://a.b")).toBe(true);
    expect(isHttpUrl("https://a.b")).toBe(true);
  });

  it("rejects other schemes and garbage", () => {
    expect(isHttpUrl("ftp://a.b")).toBe(false);
    expect(isHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isHttpUrl("not a url")).toBe(false);
  });
});
