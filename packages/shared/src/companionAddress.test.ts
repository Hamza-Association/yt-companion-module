import { describe, expect, it } from "vitest";
import {
  checkFillRedirect,
  COMPANION_ADDRESS_HELP,
  isCompanionShorthand,
  parseCompanionAddress,
} from "./companionAddress.js";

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

/**
 * Where the fill page may send the operator after applying. The rule from the owner's decision:
 * `redirect=companion`, the saved Companion address's origin, local addresses judged by their
 * text alone (no DNS), and same-origin paths. Everything else is refused, with a reason that
 * points at the setting.
 */
describe("checkFillRedirect", () => {
  const ORIGIN = "https://yt.example.org";
  const SAVED = { companionAddress: "http://companion.hamzacami.org:8000", origin: ORIGIN };
  const UNSET = { companionAddress: null, origin: ORIGIN };

  it("sends redirect=companion to the saved address", () => {
    expect(checkFillRedirect("companion", SAVED)).toEqual({
      ok: true,
      url: "http://companion.hamzacami.org:8000/",
      companion: true,
    });
  });

  it("reads the shorthand the same way however it is typed", () => {
    expect(isCompanionShorthand(" Companion ")).toBe(true);
    expect(isCompanionShorthand("COMPANION")).toBe(true);
    expect(isCompanionShorthand("companions")).toBe(false);
    expect(checkFillRedirect(" Companion ", SAVED)).toEqual(checkFillRedirect("companion", SAVED));
  });

  it("refuses redirect=companion when no address is saved, pointing at the setting", () => {
    const verdict = checkFillRedirect("companion", UNSET);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.reason).toMatch(/no Companion address is saved/i);
      expect(verdict.reason).toContain(COMPANION_ADDRESS_HELP);
    }
  });

  it.each([
    // On the saved origin: the reason the setting exists — this name resolves to 127.0.0.1.
    "http://companion.hamzacami.org:8000/tablet?page=2",
    "HTTP://Companion.HamzaCami.org:8000",
    // Local by their text alone.
    "http://localhost:8000/",
    "http://127.0.0.1:8000",
    "http://127.20.30.40",
    "http://10.1.2.3:8000",
    "http://172.16.0.1",
    "http://172.31.255.254:8000",
    "http://192.168.1.20:8000/emulator",
    "http://[::1]:8000/",
    "http://[fd12:3456::1]:8000",
    "http://[fc00::1]",
    "http://companion.local:8000",
    "https://stream-pc.local/",
    // Tailscale's addresses (CGNAT, 100.64.0.0/10) and link-local.
    "http://100.64.0.1:8000",
    "http://100.101.102.103:8000/tablet",
    "http://100.127.255.254",
    "http://169.254.10.20:8000",
    // One label, no dot: resolved only by local DNS, mDNS or a hosts file — never the internet.
    "http://stream-pc:8000/tablet",
    "http://STREAM-PC/",
    "http://companion:8000",
  ])("allows %s", (raw) => {
    const verdict = checkFillRedirect(raw, SAVED);
    expect(verdict).toMatchObject({ ok: true, url: new URL(raw).href });
  });

  it("says whether an allowed return is Companion's — the shorthand or the saved address — or just allowed", () => {
    expect(checkFillRedirect("http://companion.hamzacami.org:8000/tablet", SAVED)).toMatchObject({ companion: true });
    expect(checkFillRedirect("http://192.168.1.20:8000/tablet", SAVED)).toMatchObject({ companion: false });
    expect(checkFillRedirect("/presets", SAVED)).toMatchObject({ companion: false });
  });

  it.each([
    ["/", "https://yt.example.org/"],
    ["/presets?tab=fill#top", "https://yt.example.org/presets?tab=fill#top"],
    ["https://yt.example.org/presets", "https://yt.example.org/presets"],
  ])("allows %s on the fill page's own origin", (raw, url) => {
    expect(checkFillRedirect(raw, UNSET)).toEqual({ ok: true, url, companion: false });
  });

  it.each([
    "https://evil.example/",
    // A different port on the saved host is a different origin.
    "http://companion.hamzacami.org:9000/",
    "https://companion.hamzacami.org:8000/",
    // Look like relative paths, are other origins.
    "//evil.example/fill",
    "/\\evil.example",
    "/\t/evil.example",
    // Other schemes, local host or not.
    "javascript:alert(1)",
    "data:text/html,hello",
    "ftp://192.168.1.20/",
    // Near misses on the local ranges.
    "http://172.32.0.1",
    "http://172.15.0.1",
    "http://11.0.0.1",
    "http://192.169.0.1",
    "http://100.63.255.255",
    "http://100.128.0.1",
    "http://169.253.0.1",
    // A Tailscale MagicDNS name is a name: it needs the Companion address, like any domain.
    "http://stream-pc.tail1234.ts.net:8000",
    "http://[fe80::1]",
    "http://[::ffff:7f00:1]",
    "http://localhost.evil.example",
    "http://127.0.0.1.nip.io",
    "http://companion.local.evil.example",
    // Dotted names stay names, whatever they resolve to: these need the Companion address saved.
    "http://companion.example.org:8000/",
    "http://stream-pc.lan:8000",
    // A trailing dot makes a name fully qualified: `ai.` is the public top-level domain.
    "http://ai./",
    "http://stream-pc./",
  ])("refuses %s, naming it and pointing at the setting", (raw) => {
    const verdict = checkFillRedirect(raw, SAVED);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.target).toBe(raw);
      expect(verdict.reason).toContain(COMPANION_ADDRESS_HELP);
    }
  });

  it("sends an admin to the guide section that sets the address, not to a Settings card that has not shipped", () => {
    expect(COMPANION_ADDRESS_HELP).toContain("/guide/fill-flow.html#companion-address");
    expect(COMPANION_ADDRESS_HELP).not.toMatch(/Settings →/);
  });

  it("refuses the Companion host by name while no address is saved — DNS is never asked", () => {
    const verdict = checkFillRedirect("http://companion.hamzacami.org:8000", UNSET);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toMatch(/no Companion address is saved/i);
  });

  it("treats a saved address that no longer parses as none, rather than throwing", () => {
    const verdict = checkFillRedirect("companion", { companionAddress: "garbage", origin: ORIGIN });
    expect(verdict.ok).toBe(false);
  });
});
