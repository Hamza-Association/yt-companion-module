import { describe, expect, it } from "vitest";
import { STREAM_TAB_WARNING } from "@app/shared";
import { listWhatWillAir } from "./willAir.js";

describe("listWhatWillAir", () => {
  it("marks the broadcast already on air — nothing else can win", () => {
    const listing = listWhatWillAir({
      active: [
        {
          id: "on-air",
          snippet: { title: "tonight's show" },
          status: { lifeCycleStatus: "live" },
        },
      ],
      upcoming: [],
      streams: [],
      defaultStreamBoundId: null,
    });

    const marked = listing.entries.filter((e) => e.willAir);
    expect(marked.map((e) => e.id)).toEqual(["on-air"]);
    expect(marked[0].reason).toBe("On air now. Viewers are watching this.");
  });

  // Issue 071: the row carries whether this app made it, because the delete confirmation's words
  // turn on it — and nothing on the API resource says so.
  it("marks the rows this app created, and leaves the rest unmarked", () => {
    const listing = listWhatWillAir({
      active: [],
      upcoming: [
        { id: "ours", snippet: { title: "Made here" }, status: { lifeCycleStatus: "ready" } },
        { id: "theirs", snippet: { title: "Made in Studio" }, status: { lifeCycleStatus: "ready" } },
      ],
      streams: [],
      defaultStreamBoundId: null,
      appCreatedIds: new Set(["ours"]),
    });

    expect(listing.entries.find((e) => e.id === "ours")?.appCreated).toBe(true);
    expect(listing.entries.find((e) => e.id === "theirs")?.appCreated).toBe(false);
  });

  it("calls nothing app-created when no ownership records are passed", () => {
    const listing = listWhatWillAir({
      active: [],
      upcoming: [{ id: "ours", snippet: { title: "Made here" }, status: {} }],
      streams: [],
      defaultStreamBoundId: null,
    });

    expect(listing.entries[0].appCreated).toBe(false);
  });

  it("marks the upcoming broadcast bound to the encoder's key with auto-start on", () => {
    const listing = listWhatWillAir({
      active: [],
      upcoming: [
        {
          id: "tonight",
          snippet: { title: "tonight's show", scheduledStartTime: "2026-08-05T22:00:00Z" },
          status: { lifeCycleStatus: "ready", privacyStatus: "public" },
          contentDetails: { boundStreamId: "stream-A", enableAutoStart: true },
        },
      ],
      streams: [{ id: "stream-A", title: "OBS key", keyHint: "…efgh" }],
      defaultStreamBoundId: "stream-A",
    });

    const marked = listing.entries.filter((e) => e.willAir);
    expect(marked.map((e) => e.id)).toEqual(["tonight"]);
    expect(marked[0].reason).toBe(
      "On “\u2068OBS key\u2069”, the encoder's key, with auto-start on. It starts when the encoder does.",
    );
  });

  it("marks nothing, and says why each one is out, when none qualifies", () => {
    const listing = listWhatWillAir({
      active: [],
      upcoming: [
        {
          id: "no-autostart",
          snippet: { title: "auto-start off" },
          contentDetails: { boundStreamId: "stream-A", enableAutoStart: false },
        },
        {
          id: "other-key",
          snippet: { title: "wrong key" },
          contentDetails: { boundStreamId: "stream-B", enableAutoStart: true },
        },
        { id: "unbound", snippet: { title: "not attached" }, contentDetails: {} },
      ],
      streams: [
        { id: "stream-A", title: "OBS key", keyHint: "…abcd" },
        { id: "stream-B", title: "Spare key", keyHint: "…efgh" },
      ],
      defaultStreamBoundId: "stream-A",
    });

    expect(listing.entries.some((e) => e.willAir)).toBe(false);
    expect(listing.verdict).toBe(
      "Nothing will air. No upcoming broadcast is on “\u2068OBS key\u2069” with auto-start on, so starting the encoder airs nothing. Prepare one first.",
    );
    expect(byId(listing, "no-autostart").reason).toBe(
      "On the encoder's key, but auto-start is off. It waits for someone to press Go live.",
    );
    expect(byId(listing, "other-key").reason).toBe(
      "On “\u2068Spare key\u2069”, not the encoder's key.",
    );
    expect(byId(listing, "unbound").reason).toBe(
      "No stream key, so no encoder can feed it.",
    );
  });

  it("flags both when two broadcasts compete for the same key, rather than letting one win", () => {
    const listing = listWhatWillAir({
      active: [],
      upcoming: [
        {
          id: "tonight",
          snippet: { title: "tonight's show", scheduledStartTime: "2026-08-05T22:00:00Z" },
          contentDetails: { boundStreamId: "stream-A", enableAutoStart: true },
        },
        {
          id: "stray",
          snippet: { title: "leftover from Tuesday", scheduledStartTime: "2026-08-05T23:00:00Z" },
          contentDetails: { boundStreamId: "stream-A", enableAutoStart: true },
        },
      ],
      streams: [{ id: "stream-A", title: "OBS key", keyHint: "…abcd" }],
      defaultStreamBoundId: "stream-A",
    });

    expect(listing.entries.filter((e) => e.willAir).map((e) => e.id).sort()).toEqual([
      "stray",
      "tonight",
    ]);
    expect(listing.contested).toBe(true);
    expect(listing.verdict).toBe(
      "2 broadcasts are on “\u2068OBS key\u2069” with auto-start on. The encoder can feed only one, and YouTube picks which. Delete the ones you are not using.",
    );
    expect(byId(listing, "tonight").reason).toBe(
      "Competing for “\u2068OBS key\u2069” with 1 other auto-start broadcast. Only one airs.",
    );
  });

  it("infers the encoder's key when the channel has exactly one, with no default set", () => {
    const listing = listWhatWillAir({
      active: [],
      upcoming: [
        {
          id: "tonight",
          snippet: { title: "tonight's show" },
          contentDetails: { boundStreamId: "stream-A", enableAutoStart: true },
        },
      ],
      streams: [{ id: "stream-A", title: "OBS key", keyHint: "…abcd" }],
      defaultStreamBoundId: null,
    });

    expect(listing.encoderStreamId).toBe("stream-A");
    expect(listing.encoderSource).toBe("only-key");
    expect(listing.entries.filter((e) => e.willAir).map((e) => e.id)).toEqual(["tonight"]);
  });

  it("marks nothing when several keys exist and none is chosen — an unattached broadcast is not a match", () => {
    const listing = listWhatWillAir({
      active: [],
      upcoming: [
        {
          id: "unbound",
          snippet: { title: "not attached" },
          contentDetails: { enableAutoStart: true },
        },
      ],
      streams: [
        { id: "stream-A", title: "OBS key", keyHint: "…abcd" },
        { id: "stream-B", title: "Spare key", keyHint: "…efgh" },
      ],
      defaultStreamBoundId: null,
    });

    expect(listing.encoderSource).toBe("unknown");
    expect(listing.entries.some((e) => e.willAir)).toBe(false);
    expect(listing.verdict).toBe(
      "This channel has 2 stream keys and no default, so the app can't say what will air. In Settings, set the key OBS uses.",
    );
  });
});

/**
 * The recorded shapes from the real sessions. The 2026-08-05 failure has a mundane cause,
 * confirmed by the operator: the scheduled broadcast was never attached to the key OBS was
 * pushing to, so YouTube minted `3u1qu4bOxxM` to receive the video. This list is the readout
 * that would have said so before the show rather than after it.
 */
describe("listWhatWillAir against the recorded sessions", () => {
  const streams = [{ id: "stream-A", title: "OBS key", keyHint: "…efgh" }];

  it("2026-08-05: says nothing will air, because the scheduled event is on no key", () => {
    const listing = listWhatWillAir({
      active: [],
      upcoming: [
        {
          id: "X8tfFO-lL7w",
          snippet: {
            title: "stale leftover",
            scheduledStartTime: "2026-05-25T22:16:19Z",
          },
          status: { lifeCycleStatus: "ready", privacyStatus: "public" },
          contentDetails: {},
        },
      ],
      streams,
      defaultStreamBoundId: "stream-A",
    });

    expect(listing.entries.some((e) => e.willAir)).toBe(false);
    expect(listing.verdict).toContain("Nothing will air.");
    expect(byId(listing, "X8tfFO-lL7w").reason).toBe(
      "No stream key, so no encoder can feed it.",
    );
  });

  it("August re-test: the correctly attached event is the one that will air", () => {
    const listing = listWhatWillAir({
      active: [],
      upcoming: [
        {
          id: "X8tfFO-lL7w",
          snippet: {
            title: "stale leftover",
            scheduledStartTime: "2026-05-25T22:16:19Z",
          },
          status: { lifeCycleStatus: "ready", privacyStatus: "public" },
          contentDetails: {},
        },
        {
          id: "kn_lwgeVyNY",
          snippet: {
            title: "tonight's show",
            scheduledStartTime: "2026-08-05T21:49:00Z",
          },
          status: { lifeCycleStatus: "ready", privacyStatus: "public" },
          contentDetails: { boundStreamId: "stream-A", enableAutoStart: true },
        },
      ],
      streams,
      defaultStreamBoundId: "stream-A",
    });

    expect(listing.entries.filter((e) => e.willAir).map((e) => e.id)).toEqual([
      "kn_lwgeVyNY",
    ]);
    expect(listing.contested).toBe(false);
    expect(listing.verdict).toContain("“\u2068tonight's show\u2069” will air");
  });

  it("once it is on air, the live broadcast is the answer and no upcoming row competes", () => {
    const listing = listWhatWillAir({
      active: [
        {
          id: "3u1qu4bOxxM",
          snippet: { title: "YouTube's own mint" },
          status: { lifeCycleStatus: "live", privacyStatus: "public" },
          contentDetails: { boundStreamId: "stream-A", enableAutoStart: true },
        },
      ],
      upcoming: [
        {
          id: "kn_lwgeVyNY",
          snippet: { title: "tonight's show" },
          contentDetails: { boundStreamId: "stream-A", enableAutoStart: true },
        },
      ],
      streams,
      defaultStreamBoundId: "stream-A",
    });

    expect(listing.entries.filter((e) => e.willAir).map((e) => e.id)).toEqual([
      "3u1qu4bOxxM",
    ]);
    expect(listing.contested).toBe(false);
    // Present tense, and not the row's reason again: the row already says what airing means.
    expect(listing.verdict).toBe("On air now: “⁨YouTube's own mint⁩”.");
  });

  it("orders the list live first, then the one that will air, then by how soon it starts", () => {
    const at = (iso: string, id: string) => ({
      id,
      snippet: { title: id, scheduledStartTime: iso },
      contentDetails: { boundStreamId: id === "airs" ? "stream-A" : "stream-B", enableAutoStart: true },
    });
    const listing = listWhatWillAir({
      active: [],
      upcoming: [
        at("2026-08-06T20:00:00Z", "later"),
        at("2026-08-05T22:00:00Z", "airs"),
        at("2026-08-05T21:55:00Z", "sooner"),
        { id: "no-time", snippet: { title: "no-time" }, contentDetails: {} },
      ],
      streams,
      defaultStreamBoundId: "stream-A",
    });

    expect(listing.entries.map((e) => e.id)).toEqual([
      "airs",
      "sooner",
      "later",
      "no-time",
    ]);
  });

  it("does not blame the wrong key when it does not know which key is the encoder's", () => {
    const listing = listWhatWillAir({
      active: [],
      upcoming: [
        {
          id: "bound",
          snippet: { title: "bound somewhere" },
          contentDetails: { boundStreamId: "stream-B", enableAutoStart: true },
        },
      ],
      streams: [
        { id: "stream-A", title: "OBS key", keyHint: "…abcd" },
        { id: "stream-B", title: "Spare key", keyHint: "…efgh" },
      ],
      defaultStreamBoundId: null,
    });

    expect(byId(listing, "bound").reason).toBe(
      "On “\u2068Spare key\u2069”, auto-start on. The app doesn't know if that is the encoder's key.",
    );
  });

  it("names the live broadcast even when the encoder's key is unknown — it is already airing", () => {
    const listing = listWhatWillAir({
      active: [{ id: "on-air", snippet: { title: "tonight's show" } }],
      upcoming: [],
      streams: [
        { id: "stream-A", title: "OBS key", keyHint: "…abcd" },
        { id: "stream-B", title: "Spare key", keyHint: "…efgh" },
      ],
      defaultStreamBoundId: null,
    });

    expect(listing.encoderSource).toBe("unknown");
    expect(listing.verdict).toBe("On air now: “\u2068tonight's show\u2069”.");
  });
});

describe("listWhatWillAir where the encoder's key is the pivot", () => {
  const twoKeys = [
    { id: "stream-A", title: "OBS key", keyHint: "…abcd" },
    { id: "stream-B", title: "Spare key", keyHint: "…efgh" },
  ];

  it("does not let a broadcast live on another key suppress the one the encoder will start", () => {
    // A second encoder is feeding key B. Starting OBS — which pushes to key A — airs the
    // upcoming event, so "waiting, something is already on air" would be a lie that hides it.
    const listing = listWhatWillAir({
      active: [
        {
          id: "other-encoder",
          snippet: { title: "the other room" },
          status: { lifeCycleStatus: "live" },
          contentDetails: { boundStreamId: "stream-B" },
        },
      ],
      upcoming: [
        {
          id: "tonight",
          snippet: { title: "tonight's show" },
          contentDetails: { boundStreamId: "stream-A", enableAutoStart: true },
        },
      ],
      streams: twoKeys,
      defaultStreamBoundId: "stream-A",
    });

    expect(byId(listing, "tonight").willAir).toBe(true);
    expect(listing.verdict).toBe(
      "“\u2068the other room\u2069” is on air on another stream key. Starting the encoder also airs “\u2068tonight's show\u2069”, which is on “\u2068OBS key\u2069” with auto-start on.",
    );
  });

  it("still suppresses the upcoming rows when the live broadcast is on the encoder's own key", () => {
    const listing = listWhatWillAir({
      active: [
        {
          id: "on-air",
          snippet: { title: "tonight's show" },
          contentDetails: { boundStreamId: "stream-A" },
        },
      ],
      upcoming: [
        {
          id: "waiting",
          snippet: { title: "the next one" },
          contentDetails: { boundStreamId: "stream-A", enableAutoStart: true },
        },
      ],
      streams: twoKeys,
      defaultStreamBoundId: "stream-A",
    });

    expect(listing.entries.filter((e) => e.willAir).map((e) => e.id)).toEqual(["on-air"]);
    expect(byId(listing, "waiting").reason).toBe(
      "Waiting. The encoder is feeding the broadcast on air.",
    );
  });

  it("calls two simultaneously-live broadcasts contested rather than marking both as the answer", () => {
    const listing = listWhatWillAir({
      active: [
        { id: "one", snippet: { title: "first" }, contentDetails: { boundStreamId: "stream-A" } },
        { id: "two", snippet: { title: "second" }, contentDetails: { boundStreamId: "stream-B" } },
      ],
      upcoming: [],
      streams: twoKeys,
      defaultStreamBoundId: "stream-A",
    });

    expect(listing.contested).toBe(true);
    expect(listing.verdict).toBe(
      "2 broadcasts are on air at once: “\u2068first\u2069” (one), “\u2068second\u2069” (two). Only one is your show, and the app can't tell which. This app can't end them: in YouTube Studio's Live Control Room, find each one that isn't your show by title and id, and press End stream. Don't stop your encoder: with auto-stop on, that ends your show too. Go live opens Live Control Room on its Stream tab. " + STREAM_TAB_WARNING,
    );
  });

  it("reports a default stream setting that names a key the channel no longer has", () => {
    const listing = listWhatWillAir({
      active: [],
      upcoming: [
        {
          id: "tonight",
          snippet: { title: "tonight's show" },
          contentDetails: { boundStreamId: "stream-A", enableAutoStart: true },
        },
      ],
      streams: twoKeys,
      defaultStreamBoundId: "dead-key",
    });

    expect(listing.encoderSource).toBe("dangling");
    expect(listing.encoderStreamId).toBe(null);
    expect(listing.entries.some((e) => e.willAir)).toBe(false);
    expect(listing.verdict).toBe(
      "The default stream key in Settings (“\u2068dead-key\u2069”) is not one of this channel's 2 keys, so the app can't say what will air. In Settings, pick the key OBS uses.",
    );
  });

  it("does not tell a channel with no ingestion keys to pick one as the default", () => {
    const listing = listWhatWillAir({
      active: [],
      upcoming: [{ id: "tonight", snippet: { title: "tonight's show" }, contentDetails: {} }],
      streams: [],
      defaultStreamBoundId: null,
    });

    expect(listing.verdict).toBe(
      "This channel has no stream keys, so an encoder has nowhere to stream. This app can't create one: in YouTube Studio, Create, then Go live, opens Live Control Room, and keys are made in its Stream tab. " + STREAM_TAB_WARNING + " Then set the key as the default in Settings.",
    );
  });
});

function byId(listing: { entries: { id: string }[] }, id: string) {
  const found = listing.entries.find((e) => e.id === id);
  if (!found) throw new Error(`no entry ${id}`);
  return found as { id: string; reason: string; willAir: boolean };
}

/**
 * PRD-18: "will anything air?" as a readout a Companion key can hold, and the broadcasts Studio
 * leaves on the key. The shapes are Test 4's (`scripts/test4-findings.json`, 2026-12-06), trimmed
 * to the fields the answer turns on.
 */
describe("listWhatWillAir — the air readout and Studio leftovers (Test 4 shapes)", () => {
  const KEY = "xKDnpZFu9fwK2pvWqfuWNQ1782235149591438";
  const streams = [{ id: KEY, title: "OBS Laptop" }] as never[];
  // Round 0: a months-old Studio stub on no key — the channel's only upcoming broadcast.
  const stub = {
    id: "H6KDxdNQEl8",
    snippet: { title: "Hz. Hamza Cami | جامع حمزة is live" },
    status: { lifeCycleStatus: "created", privacyStatus: "unlisted" },
    contentDetails: { boundStreamId: null, enableAutoStart: false },
  };
  const appPrepared = (id: string, title: string) => ({
    id,
    snippet: { title },
    status: { lifeCycleStatus: "ready", privacyStatus: "unlisted" },
    contentDetails: { boundStreamId: KEY, enableAutoStart: true },
  });
  const r1 = appPrepared("_VVxNWtm910", "TEST 4 r1 — app-prepared 2026-12-06T19:05");
  const r2 = appPrepared("K_qftPq8yZ0", "TEST 4 r2 — app-prepared 2026-12-06T19:08");
  // Round 2: opening Studio's Stream tab made this one — public, auto-start, on our key.
  const studio = {
    id: "aEFaAs2qXvM",
    snippet: { title: "صلاة العشاء - الشيخ سعد الشهوبي" },
    status: { lifeCycleStatus: "ready", privacyStatus: "public" },
    contentDetails: { boundStreamId: KEY, enableAutoStart: true },
  };

  it("round 0: says nothing will air when no auto-start broadcast is on the key", () => {
    const listing = listWhatWillAir({ active: [], upcoming: [stub], streams, defaultStreamBoundId: KEY });
    expect(listing.air).toEqual({ state: "nothing", id: null, title: null, leftovers: [] });
  });

  it("round 1: names the app-prepared broadcast as the one that will air", () => {
    const listing = listWhatWillAir({
      active: [],
      upcoming: [stub, r1],
      streams,
      defaultStreamBoundId: KEY,
      appCreatedIds: new Set([r1.id]),
    });
    expect(listing.air).toEqual({
      state: "will-air",
      id: "_VVxNWtm910",
      title: "TEST 4 r1 — app-prepared 2026-12-06T19:05",
      leftovers: [],
    });
  });

  it("round 2: flags Studio's auto-start broadcast on the key as a leftover, and calls the key contested", () => {
    const listing = listWhatWillAir({
      active: [],
      upcoming: [studio, stub, r2],
      streams,
      defaultStreamBoundId: KEY,
      appCreatedIds: new Set([r2.id]),
    });
    expect(listing.air.state).toBe("contested");
    expect(listing.air.leftovers).toEqual([
      // Its start rides along (null here: the fixture has none), for the prepared readout's ranking.
      { id: "aEFaAs2qXvM", title: "صلاة العشاء - الشيخ سعد الشهوبي", privacyStatus: "public", autoStart: true, scheduledStartTime: null },
    ]);
    // The row says so too, so the list can mark it next to its delete button.
    expect(listing.entries.find((e) => e.id === "aEFaAs2qXvM")?.leftover).toBe(true);
    expect(listing.entries.find((e) => e.id === "K_qftPq8yZ0")?.leftover).toBe(false);
    // On no key at all: not competing for anything, so not a leftover on the key.
    expect(listing.entries.find((e) => e.id === "H6KDxdNQEl8")?.leftover).toBe(false);
  });

  it("calls a broadcast on air on the key on-air, whatever else waits", () => {
    const live = { ...r2, status: { lifeCycleStatus: "live", privacyStatus: "unlisted" } };
    const listing = listWhatWillAir({
      active: [live],
      upcoming: [studio],
      streams,
      defaultStreamBoundId: KEY,
      appCreatedIds: new Set([r2.id]),
    });
    expect(listing.air.state).toBe("on-air");
    expect(listing.air.id).toBe("K_qftPq8yZ0");
  });

  it("trusts the default key when the stream list was not read, rather than calling it unknown", () => {
    // The background refresh reads broadcasts, not keys — it must not spend a unit on the stream
    // list just to learn what the operator already set.
    const listing = listWhatWillAir({
      active: [],
      upcoming: [r1],
      streams: null,
      defaultStreamBoundId: KEY,
      appCreatedIds: new Set([r1.id]),
    });
    expect(listing.encoderSource).toBe("setting");
    expect(listing.air.state).toBe("will-air");
  });

  it("is unknown with no default key and no stream list — there is nothing to judge against", () => {
    const listing = listWhatWillAir({ active: [], upcoming: [r1], streams: null, defaultStreamBoundId: null });
    expect(listing.air.state).toBe("unknown");
    expect(listing.verdict).toBe(
      "No default stream key is set, so the app can't say what will air. In Settings, set the key OBS uses.",
    );
  });

  it("isolates the Arabic title and key name in the verdict, so its quotes stay on its own side", () => {
    const listing = listWhatWillAir({
      active: [],
      upcoming: [studio],
      streams: [{ id: KEY, title: "مفتاح البث" }] as never[],
      defaultStreamBoundId: KEY,
    });
    expect(listing.verdict).toContain(`“⁨صلاة العشاء - الشيخ سعد الشهوبي⁩” will air.`);
    expect(listing.verdict).toContain(`“⁨مفتاح البث⁩”`);
  });

  it("leaves leftovers unread, and the state unknown, when the upcoming list was not read", () => {
    const listing = listWhatWillAir({ active: [], upcoming: null, streams: null, defaultStreamBoundId: KEY });
    expect(listing.air).toEqual({ state: "unknown", id: null, title: null, leftovers: null });
  });
});

// QA of #121, UX 2: a press creates beside a later broadcast on the same key. The soonest airs
// first (Omar's channel, 2026-12-10), so when it is ours and strictly sooner, say so, not "two".
describe("listWhatWillAir: one of ours airs first, the others later", () => {
  const on = (id: string, title: string, at: string) => ({
    id,
    snippet: { title, scheduledStartTime: at },
    status: { lifeCycleStatus: "ready" },
    contentDetails: { boundStreamId: "stream-A", enableAutoStart: true },
  });
  const input = (appCreated: string[], later = "2026-08-08T22:00:00Z") => ({
    active: [],
    upcoming: [on("made", "Isha talk", "2026-08-05T22:00:00Z"), on("friday", "Friday khutbah", later)],
    streams: [{ id: "stream-A", title: "OBS key", keyHint: "…abcd" }],
    defaultStreamBoundId: "stream-A",
    appCreatedIds: new Set(appCreated),
  });

  it("names the one that airs first and the one that stays for later, without the alarm", () => {
    const listing = listWhatWillAir(input(["made", "friday"]));
    expect(listing.contested).toBe(false);
    expect(listing.air).toMatchObject({ state: "will-air", id: "made", title: "Isha talk", later: [{ id: "friday", title: "Friday khutbah" }] });
    expect(listing.verdict).toBe("“⁨Isha talk⁩” airs first when the encoder starts; “⁨Friday khutbah⁩” stays for later.");
    expect(listing.entries.filter((e) => e.willAir).map((e) => e.id)).toEqual(["made"]);
    expect(byId(listing, "friday").reason).toMatch(/starts sooner and airs first/);
  });

  it("keeps the alarm when the soonest is not ours, or two start together", () => {
    expect(listWhatWillAir(input(["friday"])).air.state).toBe("contested");
    expect(listWhatWillAir(input(["made", "friday"], "2026-08-05T22:00:00Z")).air.state).toBe("contested");
  });
});
