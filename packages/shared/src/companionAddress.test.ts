import { describe, expect, it } from "vitest";
import { parseCompanionAddress } from "./companionAddress.js";

/**
 * The "Companion address" setting: where the fill page may send the operator back to. An origin
 * and nothing else — scheme, host, optional port — because the redirect rule compares origins.
 */
describe("parseCompanionAddress", () => {
  it("keeps the name an operator types, DNS and all — the setting exists for exactly that name", () => {
    expect(parseCompanionAddress("http://companion.hamzacami.org:8000")).toEqual({
      ok: true,
      value: "http://companion.hamzacami.org:8000",
    });
  });

  it("clears the setting on an empty value or null", () => {
    expect(parseCompanionAddress("   ")).toEqual({ ok: true, value: null });
    expect(parseCompanionAddress(null)).toEqual({ ok: true, value: null });
  });

  it("stores the origin as a browser writes it: trimmed, trailing slashes gone, host lowercased", () => {
    expect(parseCompanionAddress("  HTTP://Companion.Local:8000//  ")).toEqual({
      ok: true,
      value: "http://companion.local:8000",
    });
    expect(parseCompanionAddress("https://192.168.1.20/")).toEqual({
      ok: true,
      value: "https://192.168.1.20",
    });
  });

  // Each refusal says what to change, because the person reading it is typing into a form.
  it.each([
    ["companion.hamzacami.org:8000", /http:\/\/ or https:\/\//],
    ["ftp://companion.local", /http:\/\/ or https:\/\//],
    ["javascript:alert(1)", /http:\/\/ or https:\/\//],
    ["not an address", /not a web address/i],
    ["http://", /not a web address/i],
    ["http://companion.local:8000/tablet", /without a path/i],
    ["http://companion.local:8000/?page=1", /without a path, query or fragment/i],
    ["http://companion.local:8000#top", /without a path, query or fragment/i],
    ["http://admin:secret@companion.local:8000", /user name or password/i],
  ])("refuses %j with a reason", (raw, reason) => {
    const parsed = parseCompanionAddress(raw);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.reason).toMatch(reason);
  });
});
