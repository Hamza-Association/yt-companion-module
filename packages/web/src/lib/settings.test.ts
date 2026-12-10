import { describe, expect, it } from "vitest";
import { isolate, type CrossSiteReadout, type DeviceTokenSummary, type GraceReadout, type InviteSummary } from "@app/shared";
import { ApiError } from "../api.js";
import {
  randomTopic,
  weakTopicWarning,
  CROSS_SITE_OVERRIDDEN,
  NO_REACHABLE_ADDRESS,
  noReachableAddress,
  landingFor,
  OWN_ADDRESS_REFUSAL,
  baseUrlSourceLine,
  companionAddressCommit,
  crossSiteEvidence,
  crossSiteFlipError,
  crossSiteStateLine,
  dayAt,
  deviceSessionLine,
  fieldCommit,
  graceHalves,
  graceLead,
  graceVerdict,
  inviteIsOpen,
  inviteLink,
  inviteStatus,
  keyStatus,
  lastKeylessLine,
  machineNameProblem,
  newerReading,
  onDay,
  presetApiBody,
  quietDays,
  requireKeyConsequence,
  settingsSections,
  settingsBlocks,
  anchorTarget,
  SETTING_HELP,
  SAVE_RULE,
} from "./settings.js";

// Local-time instants, so the day words do not depend on the zone the tests run in.
const NOW = new Date(2026, 11, 7, 21, 0).getTime();
const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m, d, h, min).toISOString();

describe("day words", () => {
  it("says today, yesterday and tomorrow, and a weekday date otherwise", () => {
    expect(onDay(at(2026, 11, 7, 9), NOW)).toBe("today");
    expect(onDay(at(2026, 11, 6, 23), NOW)).toBe("yesterday");
    expect(onDay(at(2026, 11, 8, 1), NOW)).toBe("tomorrow");
    expect(onDay(at(2026, 11, 1), NOW)).toBe("on Tue 1 Dec");
  });

  it("names the year only when it is not this one", () => {
    expect(onDay(at(2025, 7, 30), NOW)).toBe("on Sat 30 Aug 2025");
  });

  it("adds the time on request", () => {
    expect(dayAt(at(2026, 11, 7, 20, 4), NOW)).toBe("today at 20:04");
    expect(dayAt(at(2026, 11, 1, 9, 30), NOW)).toBe("on Tue 1 Dec at 09:30");
  });
});

const grace = (over: Partial<GraceReadout> = {}): GraceReadout => ({
  enforcing: false,
  daysSinceTokenless: 2,
  daysRequired: 14,
  goLivesSinceTokenless: 0,
  goLivesRequired: 1,
  met: false,
  lastTokenlessAt: at(2026, 11, 5, 19, 30),
  lastTokenlessClient: "Companion/3.4.0",
  lastTokenlessFrom: "192.168.1.40",
  lastTokenlessRoute: "/api/action",
  tokenlessCount: 37,
  ...over,
});

describe("the key requirement's evidence", () => {
  it("leads with what is happening, never a verdict", () => {
    expect(graceLead(grace({ enforcing: true }))).toBe("A key is required. Anything without one is refused.");
    expect(graceLead(grace())).toBe("Something is still connecting without a key.");
    expect(graceLead(grace({ daysSinceTokenless: null, lastTokenlessAt: null }))).toBe(
      "Nothing has connected without a key.",
    );
  });

  it("reads the two halves the way the server does: no keyless connection ever means the clock holds", () => {
    expect(graceHalves(grace())).toEqual({ daysHold: false, goLivesHold: false });
    expect(graceHalves(grace({ daysSinceTokenless: null }))).toEqual({ daysHold: true, goLivesHold: false });
    expect(graceHalves(grace({ daysSinceTokenless: 14, goLivesSinceTokenless: 1 }))).toEqual({
      daysHold: true,
      goLivesHold: true,
    });
  });

  it("shows quiet days against the threshold, or none seen", () => {
    expect(quietDays(grace())).toBe("2");
    expect(quietDays(grace({ daysSinceTokenless: null }))).toBe("none seen");
  });

  it("gives each verdict word for word", () => {
    expect(graceVerdict(grace({ enforcing: true }))).toBe("A key is required on every Companion connection.");
    expect(graceVerdict(grace({ daysSinceTokenless: 21, goLivesSinceTokenless: 2, met: true }))).toBe(
      "Both checks pass. It is safe to require a key. Do it on a night with no show, with the operator there.",
    );
    expect(graceVerdict(grace())).toBe(
      "Not yet. Give every machine a key, then wait. Anything that connects without one resets both counts.",
    );
    expect(graceVerdict(grace({ goLivesSinceTokenless: 1 }))).toBe(
      "Not yet: a show has run on a key, but something connected without one more recently.",
    );
    // The off-season case: the clock is satisfied and the answer is still no.
    expect(graceVerdict(grace({ daysSinceTokenless: 14 }))).toBe(
      "Not yet: quiet days prove nothing, since a keyless machine may just be switched off. Waiting for a go-live.",
    );
  });

  it("calls it safe only on the server's word that both halves hold", () => {
    expect(graceVerdict(grace({ daysSinceTokenless: 14, goLivesSinceTokenless: 1, met: false }))).not.toMatch(
      /safe/,
    );
  });

  it("names the last keyless connection, leaving out what the server does not know", () => {
    expect(lastKeylessLine(grace(), NOW)).toBe(
      `Last on Sat 5 Dec at 19:30 · ${isolate("Companion/3.4.0")} · 192.168.1.40 · /api/action · 37 in total`,
    );
    expect(
      lastKeylessLine(grace({ lastTokenlessClient: null, lastTokenlessFrom: null, lastTokenlessAt: at(2026, 11, 7, 20) }), NOW),
    ).toBe(`Last today at 20:00 · unnamed client · /api/action · 37 in total`);
    expect(lastKeylessLine(grace({ lastTokenlessAt: null }), NOW)).toBeNull();
    // An IPv4 caller as Node reports it on a dual-stack socket reads as the address people know.
    expect(lastKeylessLine(grace({ lastTokenlessFrom: "::ffff:192.168.1.40" }), NOW)).toContain(" · 192.168.1.40 · ");
    expect(lastKeylessLine(grace({ lastTokenlessFrom: "fe80::1" }), NOW)).toContain(" · fe80::1 · ");
  });

  it("puts the machine and the day in the question before requiring a key", () => {
    expect(requireKeyConsequence(grace(), NOW)).toBe(
      `${isolate("Companion/3.4.0")} last connected without one on Sat 5 Dec at 19:30. It stops working at once.`,
    );
    expect(requireKeyConsequence(grace({ lastTokenlessAt: null }), NOW)).toBe(
      "Anything still connecting without one stops working at once.",
    );
  });
});

const crossSite = (over: Partial<CrossSiteReadout> = {}): CrossSiteReadout => ({
  enforcing: true,
  disabledByOperator: false,
  refusedCount: 0,
  letThroughCount: 0,
  lastRefused: null,
  ...over,
});

describe("cross-site protection's readout", () => {
  it("says the state in words", () => {
    expect(crossSiteStateLine(crossSite())).toBe("On. Requests from other websites are refused.");
    expect(crossSiteStateLine(crossSite({ enforcing: false }))).toBe("Off. Requests from other websites are let through.");
    expect(crossSiteStateLine(crossSite({ enforcing: false, disabledByOperator: true }))).toBe(
      "Turned off on the server (CROSS_SITE_GUARD=off)",
    );
  });

  it("says nothing was refused rather than showing a zero", () => {
    expect(crossSiteEvidence(crossSite(), NOW)).toEqual({ summary: "Nothing refused since the app started.", last: null });
  });

  it("labels each count for what it is, never by the switch's current state", () => {
    expect(crossSiteEvidence(crossSite({ refusedCount: 1, letThroughCount: 3 }), NOW).summary).toBe(
      "1 refused and 3 let through while off since the app started.",
    );
    expect(crossSiteEvidence(crossSite({ enforcing: false, refusedCount: 2 }), NOW).summary).toBe(
      "2 refused since the app started.",
    );
    expect(crossSiteEvidence(crossSite({ enforcing: true, letThroughCount: 4 }), NOW).summary).toBe(
      "4 let through while off since the app started.",
    );
  });

  it("names the last one: refused or let through, from where to where, why and when", () => {
    const last = {
      at: at(2026, 11, 7, 20),
      origin: "https://evil.example",
      route: "/api/action/privacy",
      reason: "cross-site" as const,
      enforced: true,
    };
    expect(crossSiteEvidence(crossSite({ refusedCount: 1, lastRefused: last }), NOW).last).toBe(
      "Last refused: https://evil.example → /api/action/privacy · from another website · today at 20:00",
    );
    expect(
      crossSiteEvidence(
        crossSite({ letThroughCount: 1, lastRefused: { ...last, origin: null, route: "/api/action/undo", reason: "content-type", enforced: false } }),
        NOW,
      ).last,
    ).toBe("Last let through: no origin → /api/action/undo · body not sent as JSON · today at 20:00");
  });

  it("turns a bare 409 into the reason, and keeps the server's own words otherwise", () => {
    expect(crossSiteFlipError(new ApiError("Request failed (409)", null))).toBe(CROSS_SITE_OVERRIDDEN);
    expect(
      crossSiteFlipError(new ApiError("Cross-site protection is switched off by CROSS_SITE_GUARD=off in the server's environment.", "INVALID_REQUEST")),
    ).toBe(CROSS_SITE_OVERRIDDEN);
    expect(crossSiteFlipError(new ApiError("Could not reach the app.", "NETWORK_UNREACHABLE"))).toBe("Could not reach the app.");
    expect(CROSS_SITE_OVERRIDDEN).not.toMatch(/Request failed|409/);
  });
});

describe("the newest reading wins", () => {
  it("prefers whichever answer arrived last, and either one alone", () => {
    expect(newerReading({ value: "read", at: 1 }, { value: "answer", at: 2 })).toBe("answer");
    expect(newerReading({ value: "read", at: 3 }, { value: "answer", at: 2 })).toBe("read");
    expect(newerReading({ value: null, at: null }, { value: "answer", at: 2 })).toBe("answer");
    expect(newerReading({ value: "read", at: 1 }, null)).toBe("read");
    expect(newerReading({ value: null, at: null }, null)).toBeNull();
  });
});

const invite = (over: Partial<InviteSummary> = {}): InviteSummary => ({
  id: "i1",
  role: "user",
  createdAt: at(2026, 11, 7, 10),
  expiresAt: at(2026, 11, 8, 10),
  invitedBy: "omar",
  state: "open",
  redeemedBy: null,
  ...over,
});

describe("invites", () => {
  it("says who used it, that it expired, or when it expires", () => {
    expect(inviteStatus(invite({ state: "redeemed", redeemedBy: "بلال" }), NOW)).toBe(`used by ${isolate("بلال")}`);
    expect(inviteStatus(invite({ state: "redeemed", redeemedBy: null }), NOW)).toBe("used by someone since removed");
    expect(inviteStatus(invite({ state: "expired" }), NOW)).toBe("expired");
    expect(inviteStatus(invite(), NOW)).toBe("expires tomorrow at 10:00");
  });

  it("treats an open invite past its time as expired, and offers Withdraw only on a working one", () => {
    const lapsed = invite({ expiresAt: at(2026, 11, 7, 20) });
    expect(inviteStatus(lapsed, NOW)).toBe("expired");
    expect(inviteIsOpen(lapsed, NOW)).toBe(false);
    expect(inviteIsOpen(invite(), NOW)).toBe(true);
    expect(inviteIsOpen(invite({ state: "redeemed" }), NOW)).toBe(false);
  });

  it("builds the whole link from the reachable address, never a bare path", () => {
    expect(inviteLink({ url: "https://live.example.org", source: "public-origin", companion: { url: "https://live.example.org", source: "public-origin" } }, "/invite?token=t", "http://localhost:8080")).toBe(
      "https://live.example.org/invite?token=t",
    );
    expect(inviteLink({ url: "http://192.168.1.20:8080/", source: "lan-address", companion: { url: "http://192.168.1.20:8080/", source: "lan-address" } }, "/invite?token=t", "http://x")).toBe(
      "http://192.168.1.20:8080/invite?token=t",
    );
    expect(inviteLink(null, "/invite?token=t", "https://here.example")).toBe("https://here.example/invite?token=t");
  });
});

describe("devices and keys", () => {
  it("says when a device signed in and was last used", () => {
    expect(
      deviceSessionLine(
        { id: "s1", createdAt: at(2026, 7, 1), lastSeenAt: at(2026, 11, 7, 18), absoluteExpiresAt: at(2027, 1, 1) },
        NOW,
      ),
    ).toBe("Signed in on Sat 1 Aug · last used today");
  });

  const key = (over: Partial<DeviceTokenSummary> = {}): DeviceTokenSummary => ({
    id: "m1",
    name: "booth laptop",
    createdAt: at(2026, 7, 1),
    createdBy: "omar",
    lastUsedAt: null,
    revokedAt: null,
    ...over,
  });

  it("says a key was revoked, last used, or never used", () => {
    expect(keyStatus(key({ revokedAt: at(2026, 11, 6), lastUsedAt: at(2026, 11, 5) }), NOW)).toBe("revoked yesterday");
    expect(keyStatus(key({ lastUsedAt: at(2026, 11, 7, 20) }), NOW)).toBe("last used today");
    expect(keyStatus(key(), NOW)).toBe("never used");
  });

  it("will not mint a nameless key or an overlong name", () => {
    expect(machineNameProblem("   ")).toBe("Name the machine, so you can revoke its key later.");
    expect(machineNameProblem("x".repeat(121))).toBe("Keep the name to 120 characters or fewer.");
    expect(machineNameProblem("x".repeat(120))).toBeNull();
    expect(machineNameProblem("booth laptop")).toBeNull();
  });
});

describe("fields that save when left", () => {
  it("saves a trimmed change, clears on empty, and skips what did not change", () => {
    expect(fieldCommit("  https://hook.example/x  ", null)).toEqual({ changed: true, value: "https://hook.example/x" });
    expect(fieldCommit("   ", "https://hook.example/x")).toEqual({ changed: true, value: null });
    expect(fieldCommit(" https://hook.example/x ", "https://hook.example/x")).toEqual({ changed: false });
    expect(fieldCommit("", null)).toEqual({ changed: false });
  });

  it("checks a Companion address before sending it, and compares the normalised origin", () => {
    expect(companionAddressCommit("companion.local:8000", null)).toEqual({
      kind: "invalid",
      reason: "Start the address with http:// or https://, like http://companion.local:8000.",
    });
    expect(companionAddressCommit(" HTTP://Companion.Local:8000/ ", "http://companion.local:8000")).toEqual({ kind: "unchanged" });
    expect(companionAddressCommit("http://companion.hamzacami.org:8000", null)).toEqual({
      kind: "save",
      value: "http://companion.hamzacami.org:8000",
    });
    expect(companionAddressCommit("  ", "http://companion.local:8000")).toEqual({ kind: "save", value: null });
    expect(companionAddressCommit("", null)).toEqual({ kind: "unchanged" });
  });

  it("refuses this app's own address, compared as an origin", () => {
    const own = ["http://192.168.1.20:8080", "https://masjid.tail1234.ts.net/", null, undefined, "not a url"];
    const refused = { kind: "invalid", reason: OWN_ADDRESS_REFUSAL };
    expect(OWN_ADDRESS_REFUSAL).toBe("That's this app's address. Enter Companion's.");
    expect(companionAddressCommit("HTTP://192.168.1.20:8080/", null, own)).toEqual(refused);
    expect(companionAddressCommit("https://masjid.tail1234.ts.net", null, own)).toEqual(refused);
    // Same host, another port: Companion beside the app on the same machine.
    expect(companionAddressCommit("http://192.168.1.20:8000", null, own)).toEqual({ kind: "save", value: "http://192.168.1.20:8000" });
    // Clearing is never this app's address.
    expect(companionAddressCommit("", "http://companion.local:8000", own)).toEqual({ kind: "save", value: null });
  });
});

describe("this app's address", () => {
  it("says where the address came from", () => {
    expect(baseUrlSourceLine("public-base-url")).toMatch(/Public base URL/);
    expect(baseUrlSourceLine("lan-address")).toMatch(/local network/);
    expect(baseUrlSourceLine("request-host")).toMatch(/this page uses/);
    expect(baseUrlSourceLine("public-origin")).toMatch(/PUBLIC_ORIGIN/);
  });

  it("says plainly when no other machine can reach it", () => {
    expect(NO_REACHABLE_ADDRESS).toBe("Other machines can't reach this app. Set a Public base URL under Companion & phones.");
    // Only an admin changes the Public base URL, so anyone else is told who can.
    expect(noReachableAddress(true)).toBe(NO_REACHABLE_ADDRESS);
    expect(noReachableAddress(false)).toBe(
      "Other machines can't reach this app. Ask an admin to set a Public base URL under Companion & phones.",
    );
  });

  it("writes the API body a Companion key sends", () => {
    expect(presetApiBody("isha")).toBe('{ "presetId": "isha" }');
    expect(presetApiBody('a"b')).toBe('{ "presetId": "a\\"b" }');
  });
});

describe("which sections a session sees", () => {
  const ids = (o: Parameters<typeof settingsSections>[0]) => settingsSections(o).map((s) => s.id);

  it("gives an admin with accounts every section, in the order an operator needs them", () => {
    expect(ids({ admin: true, accounts: true, crossSite: true })).toEqual([
      "youtube-connection",
      "stream-key",
      "new-broadcasts",
      "targeting",
      "going-live",
      "companion",
      "notifications",
      "access",
      "records",
      "advanced",
    ]);
    expect(settingsBlocks({ admin: true, accounts: true, crossSite: true })).toEqual([
      "companion-address",
      "phone-push",
      "people",
      "machines",
      "cross-site",
      "audit-log",
      "state-webhook",
    ]);
  });

  it("leaves people, machines and the records out of an install without accounts", () => {
    const o = { admin: true, accounts: false, crossSite: true };
    expect(ids(o)).not.toContain("records");
    expect(ids(o)).toContain("access");
    expect(settingsBlocks(o)).toEqual(["companion-address", "phone-push", "cross-site", "state-webhook"]);
  });

  it("shows a user only what everyone may use", () => {
    const o = { admin: false, accounts: true, crossSite: true };
    expect(ids(o)).toEqual([
      "youtube-connection",
      "stream-key",
      "new-broadcasts",
      "targeting",
      "going-live",
      "companion",
      "notifications",
      "advanced",
    ]);
    expect(settingsBlocks(o)).toEqual(["phone-push", "state-webhook"]);
  });

  it("shows cross-site protection only once the server has answered the readout", () => {
    expect(settingsBlocks({ admin: true, accounts: false, crossSite: false })).not.toContain("cross-site");
    // With nothing else in it, People & access is left out rather than shown empty.
    expect(ids({ admin: true, accounts: false, crossSite: false })).not.toContain("access");
  });
});

describe("where an anchor lands for this session", () => {
  it("lands a part this session never sees on the section it lives in", () => {
    expect(landingFor("companion-address", { admin: false, accounts: true })).toBe("companion");
    expect(landingFor("companion-address", { admin: true, accounts: true })).toBe("companion-address");
  });

  it("still resolves the old names, and leaves sections and shown parts alone", () => {
    expect(landingFor("app-defaults", { admin: false, accounts: true })).toBe("new-broadcasts");
    expect(landingFor("phone-push", { admin: false, accounts: true })).toBe("phone-push");
    expect(landingFor("advanced", { admin: false, accounts: true })).toBe("advanced");
    expect(landingFor("nothing-here", { admin: false, accounts: true })).toBe("nothing-here");
  });
});

describe("old anchors", () => {
  it("land on the section their card became", () => {
    expect(anchorTarget("app-defaults")).toBe("new-broadcasts");
    expect(anchorTarget("companion-setup")).toBe("companion");
  });

  it("leave every other anchor as it is, the blocks that kept theirs included", () => {
    for (const id of ["companion-address", "cross-site", "machines", "people", "phone-push", "state-webhook", "audit-log", "youtube-connection"]) {
      expect(anchorTarget(id)).toBe(id);
    }
  });
});

describe("the (i) help", () => {
  it("gives every setting a title, one to three sentences, and its default", () => {
    for (const help of Object.values(SETTING_HELP)) {
      expect(help.title).not.toBe("");
      const sentences = help.body.split(/(?<=[.!?])\s+(?=[A-Z“])/);
      expect(sentences.length, help.title).toBeGreaterThanOrEqual(1);
      expect(sentences.length, help.title).toBeLessThanOrEqual(4);
      expect(help.byDefault).not.toBe("");
    }
  });

  it("states the defaults main ships with", () => {
    expect(SETTING_HELP.defaultPrivacy.byDefault).toBe("Public.");
    expect(SETTING_HELP.tieWindow.byDefault).toBe("30 minutes.");
    expect(SETTING_HELP.sharedKey.byDefault).toBe("Use the soonest.");
    expect(SETTING_HELP.latency.byDefault).toMatch(/YouTube's own/);
    expect(SETTING_HELP.fillPopups.byDefault).toBe("On.");
  });

  it("names latency's limits from YouTube's reference", () => {
    expect(SETTING_HELP.latency.body).toMatch(/no captions/);
    expect(SETTING_HELP.latency.body).toMatch(/1080p/);
  });

  it("says once, at the top, how changes save", () => {
    expect(SAVE_RULE).toBe("Changes save when you leave a field. The stream key asks first.");
  });
});

// Tester report 4: the topic "companion" on public ntfy.sh was accepted without a word. Anyone who
// guesses a public topic reads every fill link pushed to it. Warned, never refused: the owner may
// choose a topic on purpose.
describe("the ntfy topic", () => {
  it("warns on public ntfy.sh for a short or letters-only topic", () => {
    // Review of #118: words joined by hyphens are as guessable as one word.
    // Review 2: a word with digits joined on is a word and a number, guessed the same way.
    for (const topic of [
      "companion",
      "masjid",
      "abcdefghijklmnop",
      "fill-12",
      "my-mosque-fill",
      "masjid-fill-8k2j7q",
      "hamza-camii-2026",
      "companion12345",
      "hamzacamii2024",
      "masjidfill2025",
      "mosque123456789",
    ]) {
      expect(weakTopicWarning(topic, "https://ntfy.sh"), topic).toMatch(/guess/);
    }
  });

  it("says nothing for a long mixed topic, an empty one, or a server of the owner's own", () => {
    expect(weakTopicWarning("masjid-fill-8k2j7q4m", "https://ntfy.sh")).toBeNull();
    expect(weakTopicWarning("k3j9x2m7q8w4", "https://ntfy.sh")).toBeNull();
    expect(weakTopicWarning("", "https://ntfy.sh")).toBeNull();
    expect(weakTopicWarning("companion", "https://ntfy.example.org")).toBeNull();
  });

  it("counts an empty server as ntfy.sh, which is what it uses", () => {
    expect(weakTopicWarning("companion", "")).toMatch(/guess/);
  });

  it("generates topics that pass its own check and differ each time", () => {
    const a = randomTopic();
    expect(a).not.toBe(randomTopic());
    expect(a).toMatch(/^yt-fill-[a-z0-9]{16}$/);
    for (let i = 0; i < 500; i++) expect(weakTopicWarning(randomTopic(), "https://ntfy.sh")).toBeNull();
  });
});
