import { describe, expect, it } from "vitest";
import type { youtube_v3 } from "googleapis";
import type { PreparedBroadcast } from "@app/shared";
import { RETIRE_GRACE_MS } from "@app/shared";
import { decideGo, FRESH_RECORD_MS, WAKE_WINDOW_MS } from "./goLive.js";

/**
 * Prepare-and-go's decision (PRD-18), against Test 4's shapes (`scripts/test4-findings.json`,
 * 2026-12-06). Pure: no client, no clock but the one passed in.
 */
const KEY = "xKDnpZFu9fwK2pvWqfuWNQ1782235149591438";
const NOW = Date.parse("2026-12-06T19:10:00Z");

const broadcast = (
  id: string,
  title: string,
  over: { privacy?: string; key?: string | null; autoStart?: boolean; life?: string } = {},
): youtube_v3.Schema$LiveBroadcast => ({
  id,
  snippet: { title, scheduledStartTime: "2026-12-06T19:05:00Z" },
  status: { lifeCycleStatus: over.life ?? "ready", privacyStatus: over.privacy ?? "unlisted" },
  contentDetails: { boundStreamId: over.key === undefined ? KEY : over.key, enableAutoStart: over.autoStart ?? true },
});

const record = (id: string, over: Partial<PreparedBroadcast> = {}): PreparedBroadcast => ({
  id,
  title: "TEST 4 r1 — app-prepared",
  privacyStatus: "unlisted",
  scheduledStartTime: "2026-12-06T19:05:00Z",
  streamId: KEY,
  watchUrl: `https://www.youtube.com/watch?v=${id}`,
  createdAt: "2026-12-06T19:06:01Z",
  presetId: null,
  airedAt: null,
  retiredAt: null,
  retiredReason: null,
  intendedStreamId: null,
  ...over,
});

// The round-0 channel: a months-old Studio stub on no key, and nothing else.
const stub = broadcast("H6KDxdNQEl8", "Hz. Hamza Cami | جامع حمزة is live", { key: null, autoStart: false, life: "created" });
const r1 = broadcast("_VVxNWtm910", "TEST 4 r1 — app-prepared 2026-12-06T19:05");
// What opening Studio's Stream tab made in round 2: public, auto-start, on our key.
const studioPublic = broadcast("aEFaAs2qXvM", "صلاة العشاء - الشيخ سعد الشهوبي", { privacy: "public" });

const base = { active: [], streamId: KEY, askedPublic: false, nowMs: NOW };

describe("decideGo", () => {
  it("inserts when nothing of ours is bound to the key (round 0)", () => {
    expect(decideGo({ ...base, upcoming: [stub], records: [] })).toEqual({ kind: "insert", leftovers: [], park: [] });
  });

  it("reuses the app-prepared broadcast already bound with auto-start (round 1)", () => {
    const decision = decideGo({ ...base, upcoming: [stub, r1], records: [record(r1.id!)] });
    expect(decision).toMatchObject({
      kind: "reuse",
      broadcast: { id: "_VVxNWtm910", title: "TEST 4 r1 — app-prepared 2026-12-06T19:05", privacyStatus: "unlisted" },
    });
  });

  it("calls a broadcast already on air on the key done — there is nothing to prepare", () => {
    const live = broadcast("K_qftPq8yZ0", "TEST 4 r2", { life: "live" });
    expect(decideGo({ ...base, active: [live], upcoming: [], records: [] })).toMatchObject({
      kind: "on-air",
      broadcast: { id: "K_qftPq8yZ0" },
    });
  });

  it("refuses when Studio has left a public auto-start broadcast on the key and nothing asked for public", () => {
    // Round 2's exact hazard. YouTube, not this app, picks which of two auto-start broadcasts on
    // one key airs, so OBS starting could put this one on air, publicly, with last week's title.
    const decision = decideGo({ ...base, upcoming: [studioPublic, r1], records: [record(r1.id!)] });
    expect(decision).toMatchObject({ kind: "refuse", reason: "public-leftover" });
    if (decision.kind !== "refuse") throw new Error("unreachable");
    // Isolated, so the Arabic title does not drag the quotes and the sentence's punctuation across.
    expect(decision.message).toContain("“⁨صلاة العشاء - الشيخ سعد الشهوبي⁩”");
    // The app's own Edit and Delete are the remedy while YouTube lets this channel use them.
    expect(decision.message).toContain("Delete it on the Broadcasts page, or make it private there with Edit");
  });

  it("gives Studio's Content page as the remedy in riding mode, where this app's Edit is off", () => {
    // The dashboard disables Edit while riding, and YouTube lists two of the three riding reasons
    // on liveBroadcasts.update and .delete as well. Content is not the Stream tab.
    const decision = decideGo({ ...base, riding: true, upcoming: [studioPublic, r1], records: [record(r1.id!)] });
    if (decision.kind !== "refuse") throw new Error("expected a refusal");
    expect(decision.message).toContain("in YouTube Studio under Content");
    expect(decision.message).not.toContain("Broadcasts page");
    expect(decision.message).not.toContain("Edit");
  });

  it("goes ahead past a private Studio leftover, and says it is there", () => {
    const studioPrivate = broadcast("aEFaAs2qXvM", "صلاة العشاء", { privacy: "private" });
    const decision = decideGo({ ...base, upcoming: [studioPrivate, r1], records: [record(r1.id!)] });
    expect(decision).toMatchObject({
      kind: "reuse",
      leftovers: [{ id: "aEFaAs2qXvM", privacyStatus: "private", autoStart: true }],
    });
  });

  it("goes ahead past a public leftover when the press itself asked for public", () => {
    // Under Refuse. Under Use the soonest it starts before the new one, so it refuses for that.
    const decision = decideGo({ ...base, askedPublic: true, upcoming: [studioPublic], records: [], sharedKeyPolicy: "refuse" });
    expect(decision.kind).toBe("insert");
    expect(decideGo({ ...base, askedPublic: true, upcoming: [studioPublic], records: [] })).toMatchObject({
      kind: "refuse",
      reason: "not-ours-first",
    });
  });

  it("refuses to reuse ours when YouTube reports it public and nobody asked for that", () => {
    // Prepared unlisted, then made public somewhere else — Studio, the phone app, another operator.
    const flipped = broadcast(r1.id!, "TEST 4 r1", { privacy: "public" });
    const decision = decideGo({ ...base, upcoming: [flipped], records: [record(r1.id!, { privacyStatus: "unlisted" })] });
    expect(decision).toMatchObject({ kind: "refuse", reason: "public-unasked" });
  });

  it("reuses a public broadcast of ours when public is what it was prepared as", () => {
    const pub = broadcast(r1.id!, "Friday", { privacy: "public" });
    const decision = decideGo({ ...base, upcoming: [pub], records: [record(r1.id!, { privacyStatus: "public" })] });
    expect(decision.kind).toBe("reuse");
  });

  it("does not reuse ours when it is on another key, or not set to start on its own and not due soon", () => {
    // Auto-start off and near its start is woken instead; see the parked cases below.
    const elsewhere = broadcast("a", "A", { key: "other-key" });
    const manual = { ...broadcast("b", "B", { autoStart: false }), snippet: { title: "B", scheduledStartTime: "2026-12-13T19:05:00Z" } };
    const decision = decideGo({ ...base, upcoming: [elsewhere, manual], records: [record("a"), record("b")] });
    expect(decision.kind).toBe("insert");
  });

  // Retired long enough ago that a list still showing it is not lag.
  const LONG_RETIRED = new Date(NOW - FRESH_RECORD_MS - 60_000).toISOString();

  it("does not reuse a record this app already retired, or one that has aired", () => {
    const decision = decideGo({
      ...base,
      upcoming: [r1],
      records: [record(r1.id!, { retiredAt: LONG_RETIRED })],
      sharedKeyPolicy: "refuse",
    });
    // Still on the key and not on our books any more: it is a leftover, not ours to reuse. Under
    // Use the soonest it starts before the new one would, so the press refuses, naming it.
    expect(decision).toMatchObject({ kind: "insert", leftovers: [{ id: r1.id }] });
    expect(
      decideGo({ ...base, upcoming: [r1], records: [record(r1.id!, { retiredAt: LONG_RETIRED })] }),
    ).toMatchObject({ kind: "refuse", reason: "not-ours-first" });
  });

  it("refuses when a broadcast this app retired is still on the key, public, and nobody asked for public", () => {
    // Retired on our books, yet still listed well past the lag window. Left out of both "ours"
    // and "leftovers", a public one would slip past the check that keeps public off air.
    const stillThere = broadcast(r1.id!, "Last week", { privacy: "public" });
    const decision = decideGo({
      ...base,
      upcoming: [stillThere],
      records: [record(r1.id!, { retiredAt: LONG_RETIRED, privacyStatus: "public" })],
    });
    expect(decision).toMatchObject({ kind: "refuse", reason: "public-leftover" });
  });

  it("does not refuse over a public broadcast this app deleted moments ago that the list still shows", () => {
    // Retiring deletes the broadcast (or finds it already gone). A list that still shows it a
    // minute later is lagging, the mirror of a new broadcast not shown yet (FRESH_RECORD_MS).
    const lagging = broadcast(r1.id!, "Last week", { privacy: "public" });
    const decision = decideGo({
      ...base,
      upcoming: [lagging],
      records: [record(r1.id!, { retiredAt: new Date(NOW - 60_000).toISOString(), privacyStatus: "public" })],
    });
    expect(decision).toMatchObject({ kind: "insert", leftovers: [] });
  });

  it("checks every broadcast of ours on the key for public, not just the soonest", () => {
    const soonest = broadcast("ours-1", "Tonight");
    const later = { ...broadcast("ours-2", "Next week", { privacy: "public" }), snippet: { title: "Next week", scheduledStartTime: "2026-12-13T19:05:00Z" } };
    const decision = decideGo({
      ...base,
      upcoming: [soonest, later],
      records: [record("ours-1"), record("ours-2", { privacyStatus: "unlisted" })],
    });
    expect(decision).toMatchObject({ kind: "refuse", reason: "public-unasked" });
  });

  it("refuses when two broadcasts of ours, both inside the wake window, would compete for the key", () => {
    // Both start on their own when OBS does, and YouTube, not this app, picks which one airs.
    // Both are near enough to be tonight's, so neither can be set aside as another show's.
    const tonight = broadcast("ours-1", "Tonight");
    const late = { ...broadcast("ours-2", "Late show"), snippet: { title: "Late show", scheduledStartTime: "2026-12-06T21:30:00Z" } };
    const decision = decideGo({
      ...base,
      sharedKeyPolicy: "refuse",
      upcoming: [tonight, late],
      records: [record("ours-1"), record("ours-2")],
    });
    expect(decision).toMatchObject({ kind: "refuse", reason: "contested" });
    if (decision.kind !== "refuse") throw new Error("unreachable");
    // Both named, each with when it starts, so the operator can tell one from the other.
    expect(decision.message).toContain("⁨Tonight⁩");
    expect(decision.message).toContain("⁨Late show⁩");
    expect(decision.message).toContain("2026-12-06 19:05 UTC");
    expect(decision.message).toContain("2026-12-06 21:30 UTC");
    expect(decision.message).toMatch(/YouTube may air either/);
    // One of them may already have its link out; deleting it is not the advice.
    expect(decision.message).not.toMatch(/delete/i);
  });

  it("words a contest of three for three", () => {
    const at = (id: string, title: string, start: string) => ({ ...broadcast(id, title), snippet: { title, scheduledStartTime: start } });
    const decision = decideGo({
      ...base,
      sharedKeyPolicy: "refuse",
      upcoming: [
        at("ours-1", "Tonight", "2026-12-06T19:05:00Z"),
        at("ours-2", "Late show", "2026-12-06T20:30:00Z"),
        at("ours-3", "Night prayer", "2026-12-06T21:45:00Z"),
      ],
      records: [record("ours-1"), record("ours-2"), record("ours-3")],
    });
    if (decision.kind !== "refuse") throw new Error("expected a refusal");
    expect(decision.message).toMatch(/YouTube may air any of them/);
    expect(decision.message).toMatch(/edit the others/);
    expect(decision.message).toContain("2026-12-06 21:45 UTC");
  });

  // The setting "Two or more prepared broadcasts on one key". The owner prepares a lecture at 9:00
  // and a prayer at 10:00 on one key; starting OBS airs the 9:00 one (the owner's observation of YouTube).
  describe("two or more of ours on the key, under Use the soonest (the default)", () => {
    const at = (id: string, title: string, start: string, over: Parameters<typeof broadcast>[2] = {}) => ({
      ...broadcast(id, title, over),
      snippet: { title, scheduledStartTime: start },
    });
    const MORNING = Date.parse("2026-12-06T08:50:00Z");
    const lecture = at("lecture", "Morning lecture", "2026-12-06T09:00:00Z");
    const prayer = at("prayer", "Prayer", "2026-12-06T10:00:00Z");
    const morning = { ...base, nowMs: MORNING, upcoming: [prayer, lecture], records: [record("lecture"), record("prayer")] };

    it("goes with the soonest and names the other, with its start, in a warning", () => {
      for (const decision of [decideGo(morning), decideGo({ ...morning, sharedKeyPolicy: "soonest" })]) {
        expect(decision).toMatchObject({ kind: "reuse", broadcast: { id: "lecture" }, park: [] });
        if (decision.kind !== "reuse") throw new Error("unreachable");
        expect(decision.warning).toBe(
          "It is the soonest of 2 broadcasts this app prepared on this key (Sun 6 Dec 09:00 UTC). “⁨Prayer⁩” (Sun 6 Dec 10:00 UTC) also waits on this key and will start on its own when OBS starts after this one ends.",
        );
      }
    });

    it("names every other one, in order, when there are three", () => {
      const night = at("night", "Night prayer", "2026-12-06T11:30:00Z");
      const decision = decideGo({ ...morning, upcoming: [night, prayer, lecture], records: [...morning.records, record("night")] });
      if (decision.kind !== "reuse") throw new Error("expected a reuse");
      expect(decision.broadcast.id).toBe("lecture");
      expect(decision.warning).toContain("Also waiting on this key, in order: “⁨Prayer⁩” (Sun 6 Dec 10:00 UTC), “⁨Night prayer⁩” (Sun 6 Dec 11:30 UTC).");
    });

    it("refuses under Refuse, as before the setting", () => {
      expect(decideGo({ ...morning, sharedKeyPolicy: "refuse" })).toMatchObject({ kind: "refuse", reason: "contested" });
    });

    it("still refuses a public leftover on the key that nothing asked for", () => {
      const decision = decideGo({ ...morning, upcoming: [...morning.upcoming, studioPublic] });
      expect(decision).toMatchObject({ kind: "refuse", reason: "public-leftover" });
    });

    it("still refuses when one of ours turned public without being asked", () => {
      const flipped = at("prayer", "Prayer", "2026-12-06T10:00:00Z", { privacy: "public" });
      const decision = decideGo({ ...morning, upcoming: [flipped, lecture] });
      expect(decision).toMatchObject({ kind: "refuse", reason: "public-unasked" });
    });

    // Earliest start, whichever is closer: 40 minutes into a late lecture with the prayer 20 minutes
    // off, the lecture is still the soonest by start, and the target ranks it first too
    // (orderForAir under `soonest`; sharedKey.test.ts checks the two agree).
    it("goes with the earliest start, even when a later one is closer to now", () => {
      const decision = decideGo({ ...morning, nowMs: Date.parse("2026-12-06T09:40:00Z") });
      expect(decision).toMatchObject({ kind: "reuse", broadcast: { id: "lecture" } });
    });

    // A 9:00 show prepared public and a 9:30 unlisted test on the same key. Going with the soonest
    // would put the show's public broadcast on air for the test's press.
    describe("refuses rather than air the wrong broadcast", () => {
      const show = at("show", "Public show", "2026-12-06T09:00:00Z", { privacy: "public" });
      const test = at("test", "Unlisted test", "2026-12-06T09:30:00Z");
      const both = {
        ...base,
        nowMs: MORNING,
        upcoming: [test, show],
        records: [
          record("show", { privacyStatus: "public", presetId: "show-preset" }),
          record("test", { presetId: "test-preset" }),
        ],
      };

      it("when the soonest is public and the press did not ask for public, naming both", () => {
        const decision = decideGo(both);
        expect(decision).toMatchObject({ kind: "refuse", reason: "contested" });
        if (decision.kind !== "refuse") throw new Error("unreachable");
        expect(decision.message).toContain("⁨Public show⁩");
        expect(decision.message).toContain("⁨Unlisted test⁩");
        expect(decision.message).toContain("2026-12-06 09:00 UTC");
        expect(decision.message).toContain("2026-12-06 09:30 UTC");
        expect(decision.message).toMatch(/is public, and this press did not ask for public/);
        // Asked for public, the public show is what the press means to air.
        expect(decideGo({ ...both, askedPublic: true, presetId: "show-preset" })).toMatchObject({
          kind: "reuse",
          broadcast: { id: "show" },
        });
      });

      const unlistedShow = at("show", "Show", "2026-12-06T09:00:00Z");
      const named = { ...both, upcoming: [test, unlistedShow], records: [record("show", { presetId: "show-preset" }), both.records[1]] };

      it("when the press names a later one by its start, naming both", () => {
        const decision = decideGo({ ...named, requestedStart: "2026-12-06T09:30:00.000Z" });
        expect(decision).toMatchObject({ kind: "refuse", reason: "contested" });
        if (decision.kind !== "refuse") throw new Error("unreachable");
        expect(decision.message).toMatch(/^Not going live: this press is for “⁨Unlisted test⁩” \(starts 2026-12-06 09:30 UTC\), but “⁨Show⁩” \(starts 2026-12-06 09:00 UTC\)/);
      });

      it("when the press names a later one by its preset", () => {
        expect(decideGo({ ...named, presetId: "test-preset" })).toMatchObject({ kind: "refuse", reason: "contested" });
      });

      it("but goes ahead when the press names the soonest, or nothing of theirs", () => {
        expect(decideGo({ ...named, presetId: "show-preset" })).toMatchObject({ kind: "reuse", broadcast: { id: "show" } });
        expect(decideGo({ ...named, requestedStart: "2026-12-06T09:00:00Z" })).toMatchObject({ kind: "reuse", broadcast: { id: "show" } });
        expect(decideGo({ ...named, presetId: "another" })).toMatchObject({ kind: "reuse", broadcast: { id: "show" } });
      });
    });

    it("refuses when the soonest is more than 3 hours past its start: it may be another day's show", () => {
      const decision = decideGo({ ...morning, nowMs: Date.parse("2026-12-06T12:30:00Z") });
      expect(decision).toMatchObject({ kind: "refuse", reason: "contested" });
    });

    // The reviewer's P1: the soonest unlisted, a later one of ours prepared public, a press that
    // names nothing and did not ask for public. Going ahead airs the lecture only if YouTube goes by
    // the start; if it does not, the public prayer airs now. So any public one refuses, not only
    // the soonest.
    it("refuses when any of them is public and the press did not ask for public (P1)", () => {
      const publicPrayer = at("prayer", "Prayer", "2026-12-06T10:00:00Z", { privacy: "public" });
      const p1 = {
        ...morning,
        nowMs: Date.parse("2026-12-06T08:55:00Z"),
        upcoming: [lecture, publicPrayer],
        records: [record("lecture"), record("prayer", { privacyStatus: "public" })],
      };
      const decision = decideGo(p1);
      expect(decision).toMatchObject({ kind: "refuse", reason: "contested" });
      if (decision.kind !== "refuse") throw new Error("unreachable");
      expect(decision.message).toContain("“⁨Prayer⁩” (starts 2026-12-06 10:00 UTC) is public, and this press did not ask for public");
      expect(decision.message).toContain("“⁨Morning lecture⁩” (starts 2026-12-06 09:00 UTC)");
      expect(decideGo({ ...p1, sharedKeyPolicy: "refuse" })).toMatchObject({ kind: "refuse", reason: "contested" });
      // Asked for public, it goes ahead with the soonest, as the setting says.
      expect(decideGo({ ...p1, askedPublic: true })).toMatchObject({ kind: "reuse", broadcast: { id: "lecture" } });
    });

    // The reviewer's P7: an unlisted test at 19:35 named by its preset and the public show at 20:00.
    // The test is the soonest, but the public show waits on the same key.
    it("refuses a test press beside a public show on the key, even when the test is the soonest (P7)", () => {
      const test = at("test", "Test", "2026-12-06T19:35:00Z");
      const show = at("show", "Show", "2026-12-06T20:00:00Z", { privacy: "public" });
      const decision = decideGo({
        ...base,
        nowMs: Date.parse("2026-12-06T19:30:00Z"),
        upcoming: [test, show],
        records: [record("test", { presetId: "test" }), record("show", { privacyStatus: "public", presetId: "show" })],
        presetId: "test",
      });
      expect(decision).toMatchObject({ kind: "refuse", reason: "contested" });
      if (decision.kind !== "refuse") throw new Error("unreachable");
      expect(decision.message).toContain("“⁨Show⁩” (starts 2026-12-06 20:00 UTC) is public");
    });

    // The reviewer's P8: a 07:00 that never aired and the 10:00 prayer on one key, a press at 09:55.
    // The 07:00 is more than 90 minutes past its start, so the target has dropped it for the prayer
    // (orderForAir), yet it may still be what YouTube airs. Whatever the press names, it refuses,
    // naming the stale one.
    it("refuses while one more than 90 minutes past its start is still on the key, naming it (P8)", () => {
      const stale = at("morning0700", "Morning 07:00", "2026-12-06T07:00:00Z");
      const prayer1000 = at("prayer1000", "Prayer 10:00", "2026-12-06T10:00:00Z");
      const p8 = {
        ...base,
        nowMs: Date.parse("2026-12-06T09:55:00Z"),
        upcoming: [stale, prayer1000],
        records: [record("morning0700", { presetId: "morning" }), record("prayer1000", { presetId: "prayer" })],
      };
      for (const presetId of [null, "generic", "prayer"]) {
        const decision = decideGo({ ...p8, presetId });
        expect(decision, String(presetId)).toMatchObject({ kind: "refuse", reason: "contested" });
        if (decision.kind !== "refuse") throw new Error("unreachable");
        expect(decision.message).toBe(
          "Not going live: “⁨Morning 07:00⁩” (starts 2026-12-06 07:00 UTC) is more than 90 minutes past its start and never went live, but it is still attached to the same key and starts on its own when OBS does. It starts sooner than the rest, so starting OBS could air it instead. On the Broadcasts page, delete it, or edit it and untick Start when the encoder starts. Then press again.",
        );
      }
      // Exactly 90 minutes past is not yet stale: it is still the soonest, and the press goes with it.
      expect(decideGo({ ...p8, nowMs: Date.parse("2026-12-06T08:30:00Z") })).toMatchObject({
        kind: "reuse",
        broadcast: { id: "morning0700" },
      });
      // Under Refuse it refuses as it always did.
      expect(decideGo({ ...p8, sharedKeyPolicy: "refuse" })).toMatchObject({ kind: "refuse", reason: "contested" });
      // Alone on the key it is not contested: a show that late is reused, as before (farOff decides).
      expect(decideGo({ ...p8, upcoming: [stale], records: [p8.records[0]] })).toMatchObject({
        kind: "reuse",
        broadcast: { id: "morning0700" },
      });
    });

    // The #110 second review: going ahead on the soonest while it is late says so.
    it("says the soonest is past its start in the warning when it is", () => {
      const decision = decideGo({ ...morning, nowMs: Date.parse("2026-12-06T09:40:00Z") });
      if (decision.kind !== "reuse") throw new Error("expected a reuse");
      expect(decision.warning).toMatch(/^It is the soonest of 2 broadcasts this app prepared on this key \(Sun 6 Dec 09:00 UTC, 40 min past its start\)\. /);
    });

    // The reviewer's P4: riding mode keeps everything in play; two near their start go with the
    // soonest as outside it.
    it("goes with the soonest of two near their start in riding mode too (P4)", () => {
      const decision = decideGo({ ...morning, nowMs: Date.parse("2026-12-06T08:55:00Z"), riding: true });
      expect(decision).toMatchObject({ kind: "reuse", broadcast: { id: "lecture" }, park: [] });
    });
  });

  // The #110 second review's probe2 D: a press that sets its own Privacy to private or unlisted,
  // with no preset, reused or woke tonight's public show and would have aired the test publicly.
  describe("a press that asked for private or unlisted never reuses or wakes a public broadcast", () => {
    const EVENING = Date.parse("2026-12-06T19:40:00Z");
    const at = (autoStart: boolean) => ({
      ...broadcast("showPublic", "Tonight's show", { privacy: "public", autoStart }),
      snippet: { title: "Tonight's show", scheduledStartTime: "2026-12-06T20:00:00Z" },
    });
    const showRecord = record("showPublic", { privacyStatus: "public", presetId: "showPreset", scheduledStartTime: "2026-12-06T20:00:00Z" });
    const press = { ...base, nowMs: EVENING, records: [showRecord], presetId: null };

    it.each(["private", "unlisted"])("refuses to reuse it when the press asked for %s, naming it", (asked) => {
      const decision = decideGo({ ...press, upcoming: [at(true)], requestedPrivacy: asked });
      expect(decision).toEqual({
        kind: "refuse",
        reason: "public-asked-otherwise",
        message: `Not going live: “⁨Tonight's show⁩” is public and starts on its own when OBS starts on this key, but this press asked for ${asked}. Starting OBS would air it publicly. Choose public on the button if it is what should air. If this press is for another show, choose that show's preset on the button, and on the Broadcasts page edit “⁨Tonight's show⁩” and untick Start when the encoder starts (its link stays the same). Then press again.`,
      });
    });

    it("refuses to wake it when set aside", () => {
      const decision = decideGo({ ...press, upcoming: [at(false)], requestedPrivacy: "private" });
      expect(decision).toMatchObject({ kind: "refuse", reason: "public-asked-otherwise" });
      if (decision.kind !== "refuse") throw new Error("unreachable");
      expect(decision.message).toMatch(/^Not going live: “⁨Tonight's show⁩” is public and set aside on this key, and this press would turn its auto-start back on, but the press asked for private\./);
    });

    it("refuses a fresh record the list does not show yet", () => {
      const fresh = { ...showRecord, createdAt: "2026-12-06T19:38:00Z" };
      expect(decideGo({ ...press, upcoming: [], records: [fresh], requestedPrivacy: "unlisted" })).toMatchObject({
        kind: "refuse",
        reason: "public-asked-otherwise",
      });
    });

    it("refuses whatever the preset, its own included", () => {
      expect(decideGo({ ...press, upcoming: [at(true)], requestedPrivacy: "private", presetId: "showPreset" })).toMatchObject({
        kind: "refuse",
        reason: "public-asked-otherwise",
      });
    });

    it("goes ahead when the press asked for public, or left Privacy blank", () => {
      expect(decideGo({ ...press, upcoming: [at(true)], requestedPrivacy: "public", askedPublic: true })).toMatchObject({ kind: "reuse" });
      expect(decideGo({ ...press, upcoming: [at(true)], requestedPrivacy: null })).toMatchObject({ kind: "reuse" });
      expect(decideGo({ ...press, upcoming: [at(false)] })).toMatchObject({ kind: "wake" });
    });
  });

  // The reviewer's P6, from before the setting: a press for one preset finding only the public
  // broadcast another preset prepared on the key reused it, and a test would air publicly under
  // the show's link.
  describe("a public broadcast prepared from another preset is not reused for this press (P6)", () => {
    const EVENING = Date.parse("2026-12-06T19:30:00Z");
    const show = { ...broadcast("showPublic", "Tonight's show", { privacy: "public" }), snippet: { title: "Tonight's show", scheduledStartTime: "2026-12-06T20:00:00Z" } };
    const p6 = {
      ...base,
      nowMs: EVENING,
      upcoming: [show],
      records: [record("showPublic", { privacyStatus: "public", presetId: "show", scheduledStartTime: "2026-12-06T20:00:00Z" })],
      presets: [
        { id: "show", title: "Friday show" },
        { id: "test", title: "Encoder test" },
      ],
    };

    it("refuses, naming the broadcast and both presets", () => {
      const decision = decideGo({ ...p6, presetId: "test" });
      expect(decision).toEqual({
        kind: "refuse",
        reason: "public-other-preset",
        message:
          "Not going live: “⁨Tonight's show⁩” is public and is the broadcast on this key, but it was prepared from the preset “⁨Friday show⁩”, and this press is for the preset “⁨Encoder test⁩”, which did not ask for public. Starting OBS would air it publicly. Choose public on the button if that is what should air. If not, on the Broadcasts page edit it and untick Start when the encoder starts (its link stays the same), then press again.",
      });
    });

    it("says so when it was prepared without a preset, under either policy", () => {
      const unnamed = { ...p6, records: [{ ...p6.records[0], presetId: null }], presetId: "test" };
      for (const sharedKeyPolicy of ["soonest", "refuse"] as const) {
        const decision = decideGo({ ...unnamed, sharedKeyPolicy });
        expect(decision).toMatchObject({ kind: "refuse", reason: "public-other-preset" });
        if (decision.kind !== "refuse") throw new Error("unreachable");
        expect(decision.message).toContain("it was prepared without a preset");
      }
    });

    it("refuses a fresh record the list does not show yet the same way", () => {
      const fresh = { ...p6.records[0], createdAt: "2026-12-06T19:28:00Z" };
      expect(decideGo({ ...p6, upcoming: [], records: [fresh], presetId: "test" })).toMatchObject({
        kind: "refuse",
        reason: "public-other-preset",
      });
    });

    it("still reuses it for its own preset, for a press that names none, or one that asked for public", () => {
      for (const over of [{ presetId: "show" }, { presetId: null }, { presetId: "test", askedPublic: true }]) {
        expect(decideGo({ ...p6, ...over }), JSON.stringify(over)).toMatchObject({ kind: "reuse", broadcast: { id: "showPublic" } });
      }
    });

    it("still reuses an unlisted one for another preset, as before", () => {
      const unlisted = { ...show, status: { ...show.status, privacyStatus: "unlisted" } };
      expect(
        decideGo({ ...p6, upcoming: [unlisted], records: [{ ...p6.records[0], privacyStatus: "unlisted" }], presetId: "test" }),
      ).toMatchObject({ kind: "reuse", broadcast: { id: "showPublic" } });
    });
  });

  describe("a broadcast parked with auto-start off, as the contested refusal advises", () => {
    const at = (id: string, title: string, start: string, over: Parameters<typeof broadcast>[2] = {}) => ({
      ...broadcast(id, title, over),
      snippet: { title, scheduledStartTime: start },
    });
    const friday = at("fri", "Friday", "2026-12-06T19:05:00Z");
    const sundayParked = at("sun", "Sunday", "2026-12-08T19:00:00Z", { autoStart: false });
    const SUNDAY_PRESS = Date.parse("2026-12-08T18:55:00Z");

    it("leaves it parked on Friday's press, which reuses Friday's", () => {
      const decision = decideGo({ ...base, upcoming: [friday, sundayParked], records: [record("fri"), record("sun")] });
      expect(decision).toMatchObject({ kind: "reuse", broadcast: { id: "fri" } });
    });

    it("wakes it on Sunday's press: the same broadcast and the same link, not a new one", () => {
      const decision = decideGo({
        ...base,
        nowMs: SUNDAY_PRESS,
        upcoming: [sundayParked],
        records: [record("fri", { airedAt: "2026-12-06T19:06:00Z" }), record("sun", { title: "Sunday" })],
      });
      expect(decision).toMatchObject({
        kind: "wake",
        broadcast: { id: "sun", watchUrl: "https://www.youtube.com/watch?v=sun" },
      });
    });

    it("refuses rather than wake one that turned public when nothing asked for public", () => {
      const flipped = at("sun", "Sunday", "2026-12-08T19:00:00Z", { autoStart: false, privacy: "public" });
      const decision = decideGo({
        ...base,
        nowMs: SUNDAY_PRESS,
        upcoming: [flipped],
        records: [record("sun", { privacyStatus: "unlisted" })],
      });
      expect(decision).toMatchObject({ kind: "refuse", reason: "public-unasked" });
    });

    it("does not wake one whose start is hours away: it is another show's, parked for a reason", () => {
      // Waking it would air this press's show on that show's shared link.
      const decision = decideGo({ ...base, upcoming: [sundayParked], records: [record("sun")] });
      expect(decision).toMatchObject({ kind: "insert" });
      expect(Date.parse("2026-12-08T19:00:00Z") - NOW).toBeGreaterThan(WAKE_WINDOW_MS);
    });

    it("does not wake one while an auto-start broadcast of ours is on the key: that one is reused", () => {
      const tonight = at("tonight", "Tonight", "2026-12-08T19:30:00Z");
      const decision = decideGo({
        ...base,
        nowMs: SUNDAY_PRESS,
        upcoming: [sundayParked, tonight],
        records: [record("sun"), record("tonight")],
      });
      expect(decision).toMatchObject({ kind: "reuse", broadcast: { id: "tonight" } });
    });

    // With no preset named, the one going to air by the target's own rule (airOrder.ts), so the
    // broadcast a press wakes is the one Companion's next press edits: the closest to now, early or
    // late alike, so a show running late beats a later one.
    it("wakes the one made from the press's own preset; with no preset named, the target's pick", () => {
      const early = at("early", "Early", "2026-12-08T18:30:00Z", { autoStart: false });
      const late = at("late", "Running late", "2026-12-08T18:45:00Z", { autoStart: false });
      const later = at("later", "Later", "2026-12-08T20:30:00Z", { autoStart: false });
      const pick = (upcoming: ReturnType<typeof at>[]) =>
        decideGo({
          ...base,
          nowMs: SUNDAY_PRESS,
          presetId: null,
          upcoming,
          records: upcoming.map((b) => record(b.id!)),
        });
      // 25 minutes overdue against 5 minutes ahead: the closer, 5 minutes ahead (both on the one key
      // and bound, so neither key nor readiness decides, whatever the tie window).
      expect(pick([early, sundayParked])).toMatchObject({ kind: "wake", broadcast: { id: "sun" } });
      // 10 minutes late against 95 minutes ahead: the show running late.
      expect(pick([later, late])).toMatchObject({ kind: "wake", broadcast: { id: "late" } });
      const decision = (presetId: string | null) =>
        decideGo({
          ...base,
          nowMs: SUNDAY_PRESS,
          presetId,
          upcoming: [sundayParked, early],
          records: [record("sun", { presetId: "sunday" }), record("early", { presetId: "other" })],
        });
      expect(decision("sunday")).toMatchObject({ kind: "wake", broadcast: { id: "sun" } });
      expect(decision("other")).toMatchObject({ kind: "wake", broadcast: { id: "early" } });
    });

    it("never wakes another show's broadcast for a press that names its preset: it makes its own", () => {
      // The parked one is near, but made from another preset (or from none). Waking it would air
      // this press's show on that show's link.
      const decision = decideGo({
        ...base,
        nowMs: SUNDAY_PRESS,
        presetId: "friday",
        upcoming: [sundayParked],
        records: [record("sun", { presetId: "sunday" })],
      });
      expect(decision).toMatchObject({ kind: "insert" });
      const noPreset = decideGo({
        ...base,
        nowMs: SUNDAY_PRESS,
        presetId: "friday",
        upcoming: [sundayParked],
        records: [record("sun", { presetId: null })],
      });
      expect(noPreset).toMatchObject({ kind: "insert" });
    });
  });

  describe("a broadcast of ours on the key whose start is far off: parked, not reused (option a)", () => {
    // Sunday's broadcast, made days early so its link could be shared, auto-start on.
    const FRIDAY_PRESS = Date.parse("2026-12-11T18:55:00Z");
    const SUNDAY_START = "2026-12-13T17:00:00Z";
    const at = (id: string, title: string, start: string | null, over: Parameters<typeof broadcast>[2] = {}) => ({
      ...broadcast(id, title, over),
      snippet: start === null ? { title } : { title, scheduledStartTime: start },
    });
    const sunday = at("sun", "Sunday tafsir", SUNDAY_START);
    const friday = at("fri", "Friday night", "2026-12-11T19:00:00Z");
    const friBase = { ...base, nowMs: FRIDAY_PRESS };
    const parkSunday = [{ id: "sun", title: "Sunday tafsir", scheduledStartTime: SUNDAY_START }];

    it("is set aside on Friday's press, which makes Friday's own broadcast rather than air on Sunday's", () => {
      const decision = decideGo({ ...friBase, upcoming: [sunday], records: [record("sun")] });
      expect(decision).toEqual({ kind: "insert", leftovers: [], park: parkSunday });
      expect(Date.parse(SUNDAY_START) - FRIDAY_PRESS).toBeGreaterThan(WAKE_WINDOW_MS);
    });

    it("is set aside while Friday's own, inside the window, is reused: no contest", () => {
      const decision = decideGo({ ...friBase, upcoming: [sunday, friday], records: [record("sun"), record("fri")] });
      expect(decision).toMatchObject({ kind: "reuse", broadcast: { id: "fri" }, park: parkSunday });
    });

    it("is set aside before a parked broadcast near its start is woken", () => {
      const fridayParked = at("fri", "Friday night", "2026-12-11T19:00:00Z", { autoStart: false });
      const decision = decideGo({ ...friBase, upcoming: [sunday, fridayParked], records: [record("sun"), record("fri")] });
      expect(decision).toMatchObject({ kind: "wake", broadcast: { id: "fri" }, park: parkSunday });
    });

    it("still refuses two of ours inside the window under Refuse, and sets nothing aside", () => {
      const early = at("early", "Early", "2026-12-11T18:30:00Z");
      const decision = decideGo({
        ...friBase,
        sharedKeyPolicy: "refuse",
        upcoming: [sunday, friday, early],
        records: [record("sun"), record("fri"), record("early")],
      });
      expect(decision).toMatchObject({ kind: "refuse", reason: "contested" });
      if (decision.kind !== "refuse") throw new Error("unreachable");
      // Only the two that could air tonight are named; Sunday's is not part of the contest.
      expect(decision.message).toContain("⁨Friday night⁩");
      expect(decision.message).toContain("⁨Early⁩");
      expect(decision.message).not.toContain("Sunday");
    });

    it("under Use the soonest, still sets Sunday's aside and goes with the soonest of the two left", () => {
      const early = at("early", "Early", "2026-12-11T18:30:00Z");
      const decision = decideGo({
        ...friBase,
        sharedKeyPolicy: "soonest",
        upcoming: [sunday, friday, early],
        records: [record("sun"), record("fri"), record("early")],
      });
      expect(decision).toMatchObject({ kind: "reuse", broadcast: { id: "early" }, park: parkSunday });
      if (decision.kind !== "reuse") throw new Error("unreachable");
      // Friday's is named as waiting; Sunday's, set aside, is not.
      expect(decision.warning).toContain("⁨Friday night⁩");
      expect(decision.warning).not.toContain("Sunday");
    });

    it("leaves a Studio-made broadcast alone, however far off: it is a leftover, not ours", () => {
      const decision = decideGo({ ...friBase, upcoming: [sunday], records: [] });
      expect(decision).toMatchObject({ kind: "insert", park: [], leftovers: [{ id: "sun" }] });
    });

    it("leaves one of ours on another key alone", () => {
      const elsewhere = at("sun", "Sunday tafsir", SUNDAY_START, { key: "other-key" });
      expect(decideGo({ ...friBase, upcoming: [elsewhere], records: [record("sun")] })).toMatchObject({ kind: "insert", park: [] });
    });

    it("leaves one of ours whose auto-start is already off alone: it airs nothing as it is", () => {
      const off = at("sun", "Sunday tafsir", SUNDAY_START, { autoStart: false });
      expect(decideGo({ ...friBase, upcoming: [off], records: [record("sun")] })).toMatchObject({ kind: "insert", park: [] });
    });

    it("leaves one of ours with no start time alone: far off cannot be told, so it is reused as before", () => {
      const noStart = at("sun", "Sunday tafsir", null);
      expect(decideGo({ ...friBase, upcoming: [noStart], records: [record("sun")] })).toMatchObject({
        kind: "reuse",
        broadcast: { id: "sun" },
        park: [],
      });
    });

    it("still refuses over a far-off one of ours that turned public: the public check comes first", () => {
      const flipped = at("sun", "Sunday tafsir", SUNDAY_START, { privacy: "public" });
      const decision = decideGo({ ...friBase, upcoming: [flipped], records: [record("sun", { privacyStatus: "unlisted" })] });
      expect(decision).toMatchObject({ kind: "refuse", reason: "public-unasked" });
    });

    it("changes nothing in riding mode: Sunday's is reused as today, and one near plus one far is contested", () => {
      const riding = { ...friBase, riding: true };
      expect(decideGo({ ...riding, upcoming: [sunday], records: [record("sun")] })).toMatchObject({
        kind: "reuse",
        broadcast: { id: "sun" },
        park: [],
      });
      expect(
        decideGo({ ...riding, upcoming: [sunday, friday], records: [record("sun"), record("fri")] }),
      ).toMatchObject({ kind: "refuse", reason: "contested" });
      // Under Use the soonest too: Sunday's is days off and cannot be set aside here, so going ahead
      // would leave it to start on its own at the next OBS start, which may not be Sunday.
      expect(
        decideGo({ ...riding, sharedKeyPolicy: "soonest", upcoming: [sunday, friday], records: [record("sun"), record("fri")] }),
      ).toMatchObject({ kind: "refuse", reason: "contested" });
    });

    it("is woken by Sunday's own press within 3 h of its start, with its link, though Friday turned auto-start off", () => {
      const parkedByFriday = at("sun", "Sunday tafsir", SUNDAY_START, { autoStart: false });
      const decision = decideGo({
        ...base,
        nowMs: Date.parse("2026-12-13T15:30:00Z"),
        upcoming: [parkedByFriday],
        records: [record("sun"), record("fri", { airedAt: "2026-12-11T19:01:00Z" })],
      });
      expect(decision).toMatchObject({
        kind: "wake",
        broadcast: { id: "sun", watchUrl: "https://www.youtube.com/watch?v=sun" },
        park: [],
      });
    });

    it("is reused by Sunday's own press within 3 h when its auto-start was never turned off", () => {
      const decision = decideGo({ ...base, nowMs: Date.parse("2026-12-13T16:55:00Z"), upcoming: [sunday], records: [record("sun")] });
      expect(decision).toMatchObject({ kind: "reuse", broadcast: { id: "sun" }, park: [] });
    });

    it("sets aside its own show's broadcast on a press 3.5 h early, and makes a new one: the accepted cost", () => {
      // Option (a) as approved in #80: "If Sunday's press comes more than 3 h before its start, it
      // makes a new broadcast and Sunday's link goes dead." The preset does not change that.
      const EARLY_SUNDAY = Date.parse("2026-12-13T13:30:00Z");
      const decision = decideGo({
        ...base,
        nowMs: EARLY_SUNDAY,
        presetId: "sunday",
        upcoming: [sunday],
        records: [record("sun", { presetId: "sunday" })],
      });
      expect(decision).toMatchObject({ kind: "insert", park: parkSunday });
      expect(Date.parse(SUNDAY_START) - EARLY_SUNDAY).toBeGreaterThan(WAKE_WINDOW_MS);
    });

    it("reuses one of ours 4 h late, as before: a late show is still tonight's", () => {
      const late = at("late", "Late show", "2026-12-11T14:55:00Z");
      const decision = decideGo({ ...friBase, upcoming: [late], records: [record("late")] });
      expect(decision).toMatchObject({ kind: "reuse", broadcast: { id: "late" }, park: [] });
      expect(FRIDAY_PRESS - Date.parse("2026-12-11T14:55:00Z")).toBeGreaterThan(WAKE_WINDOW_MS);
    });

    it("sets aside last Sunday's never-aired broadcast on Friday: overdue past the 12 h grace is far off", () => {
      const lastSunday = at("last-sun", "Sunday tafsir", "2026-12-06T17:00:00Z");
      const decision = decideGo({ ...friBase, upcoming: [lastSunday], records: [record("last-sun")] });
      expect(decision).toMatchObject({ kind: "insert", park: [{ id: "last-sun" }] });
      expect(FRIDAY_PRESS - Date.parse("2026-12-06T17:00:00Z")).toBeGreaterThan(RETIRE_GRACE_MS);
    });

    describe("a press that names its start (Companion's Start time: 19:30, +45m, a date)", () => {
      // A key set to 19:30, pressed at 13:00, made A. Pressed again at 13:05, A is far off.
      const AT_1305 = Date.parse("2026-12-11T13:05:00Z");
      const a = at("a", "Friday night", "2026-12-11T19:30:00Z");

      it("reuses the broadcast with that start on a repeat press, rather than set it aside and make another", () => {
        // Compared to the minute: the press's own time can carry seconds the broadcast does not.
        const decision = decideGo({
          ...base,
          nowMs: AT_1305,
          requestedStart: "2026-12-11T19:30:20.000Z",
          upcoming: [a],
          records: [record("a")],
        });
        expect(decision).toMatchObject({ kind: "reuse", broadcast: { id: "a" }, park: [] });
      });

      it("still sets aside next week's broadcast at the same clock time: a different date is another show", () => {
        const nextWeek = at("a-next", "Friday night", "2026-12-18T19:30:00Z");
        const decision = decideGo({
          ...base,
          nowMs: AT_1305,
          requestedStart: "2026-12-11T19:30:00.000Z",
          upcoming: [nextWeek],
          records: [record("a-next")],
        });
        expect(decision).toMatchObject({ kind: "insert", park: [{ id: "a-next" }] });
      });

      it("changes nothing for a press with no start: A is set aside as before", () => {
        const decision = decideGo({ ...base, nowMs: AT_1305, requestedStart: null, upcoming: [a], records: [record("a")] });
        expect(decision).toMatchObject({ kind: "insert", park: [{ id: "a" }] });
      });
    });
  });

  it("reuses a just-made broadcast YouTube's list does not show yet, so a quick second press never makes two", () => {
    // The list can lag the insert by seconds. The ownership record is written the moment the
    // insert returns, so it is the faster witness that the broadcast exists.
    const fresh = record("new-1", { createdAt: new Date(NOW - 20_000).toISOString(), title: "Tonight" });
    const decision = decideGo({ ...base, upcoming: [], records: [fresh] });
    expect(decision).toMatchObject({ kind: "reuse", broadcast: { id: "new-1", title: "Tonight" } });
  });

  it("reuses a just-made broadcast the list shows before it shows the bind", () => {
    // Listed, but with no key yet: the insert reached the list, the bind did not. The record says
    // the bind landed. Inserting again here is the duplicate a quick second press must never make.
    const listedUnbound = broadcast("new-1", "Tonight", { key: null });
    const fresh = record("new-1", { createdAt: new Date(NOW - 20_000).toISOString(), title: "Tonight" });
    const decision = decideGo({ ...base, upcoming: [listedUnbound], records: [fresh] });
    expect(decision).toMatchObject({ kind: "reuse", broadcast: { id: "new-1" } });
  });

  it("does not reuse a just-made broadcast the list shows on another key", () => {
    // Someone moved it in Studio. It will not air from this key, whatever the record says.
    const moved = broadcast("new-1", "Tonight", { key: "other-key" });
    const fresh = record("new-1", { createdAt: new Date(NOW - 20_000).toISOString() });
    expect(decideGo({ ...base, upcoming: [moved], records: [fresh] }).kind).toBe("insert");
  });

  it("does not trust an old record the list no longer shows — it is gone, not lagging", () => {
    const stale = record("old-1", { createdAt: new Date(NOW - FRESH_RECORD_MS - 1000).toISOString() });
    expect(decideGo({ ...base, upcoming: [], records: [stale] }).kind).toBe("insert");
  });

  it("refuses rather than make a second broadcast while the last press's one is still unbound", () => {
    // The bind failed after the insert. Pressing again must not put a second link on the channel;
    // the one already made needs binding or deleting first.
    const unbound = record("new-1", { createdAt: new Date(NOW - 20_000).toISOString(), streamId: null, title: "Tonight" });
    const decision = decideGo({ ...base, upcoming: [], records: [unbound] });
    expect(decision).toMatchObject({ kind: "refuse", reason: "unbound-recent" });
    if (decision.kind !== "refuse") throw new Error("unreachable");
    expect(decision.message).toContain("Tonight");
  });

  it("does not let an old unbound record block a press", () => {
    const old = record("old-1", { createdAt: new Date(NOW - FRESH_RECORD_MS - 1000).toISOString(), streamId: null });
    expect(decideGo({ ...base, upcoming: [], records: [old] }).kind).toBe("insert");
  });

  // The #111 docs review's probe2: a lecture at 9:00 and a prayer at 10:00 on one key, both made
  // here. The operator unticked the lecture's auto-start, as an earlier refusal told them to, so
  // that they could air it. A 9:05 press that names the lecture went ahead on the prayer: with one
  // auto-start broadcast left there was no contest, and nothing checked what the press named.
  // The #112 review's probes (P1 to P8, probe3) are pinned here too. Each refusal's advice is
  // followed by the next press, which has to do what the advice said.
  describe("a press that names one of ours set aside, while another of ours on the key has auto-start on", () => {
    const at = (id: string, title: string, start: string, over: Parameters<typeof broadcast>[2] = {}) => ({
      ...broadcast(id, title, over),
      snippet: { title, scheduledStartTime: start },
    });
    /** The list after the operator unticks Start when the encoder starts on `ids`. */
    const untick = (upcoming: youtube_v3.Schema$LiveBroadcast[], ...ids: string[]) =>
      upcoming.map((b) => (ids.includes(b.id!) ? { ...b, contentDetails: { ...b.contentDetails, enableAutoStart: false } } : b));
    const LECTURE_START = "2026-12-13T09:00:00Z";
    const PRAYER_START = "2026-12-13T10:00:00Z";
    const AT_0905 = Date.parse("2026-12-13T09:05:00Z");
    const lectureAside = at("lec", "Lecture", LECTURE_START, { autoStart: false });
    const prayer = at("pra", "Prayer", PRAYER_START);
    const records = [
      record("lec", { title: "Lecture", scheduledStartTime: LECTURE_START, presetId: "p-lec" }),
      record("pra", { title: "Prayer", scheduledStartTime: PRAYER_START, presetId: "p-pra" }),
    ];
    const probe = { ...base, nowMs: AT_0905, upcoming: [lectureAside, prayer], records };
    const POLICIES = ["soonest", "refuse"] as const;
    const LECTURE = "“⁨Lecture⁩” (starts 2026-12-13 09:00 UTC)";
    const PRAYER = "“⁨Prayer⁩” (starts 2026-12-13 10:00 UTC)";

    it("refuses a press naming the lecture by its start, naming both with their starts, under either policy", () => {
      for (const sharedKeyPolicy of POLICIES) {
        // To the minute, as the set-aside matches it: the press's time can carry seconds.
        const decision = decideGo({ ...probe, sharedKeyPolicy, requestedStart: "2026-12-13T09:00:30.000Z" });
        expect(decision, sharedKeyPolicy).toMatchObject({ kind: "refuse", reason: "named-set-aside" });
        if (decision.kind !== "refuse") throw new Error("unreachable");
        expect(decision.message).toBe(
          `Not going live: this press is for ${LECTURE}, which is set aside on this key with its auto-start off, but ${PRAYER} is attached to the same key with its auto-start on, so starting OBS would air it instead. If this press is for ${LECTURE}: on the Broadcasts page, edit ${PRAYER} and untick Start when the encoder starts (its link stays the same, and a press within 3 hours of its start turns it back on), then press again. If ${PRAYER} is what should air, press for it instead: its start time or its preset.`,
        );
      }
    });

    it("refuses a press naming the lecture by its preset, under either policy", () => {
      for (const sharedKeyPolicy of POLICIES) {
        const decision = decideGo({ ...probe, sharedKeyPolicy, presetId: "p-lec" });
        expect(decision, sharedKeyPolicy).toMatchObject({ kind: "refuse", reason: "named-set-aside" });
        if (decision.kind !== "refuse") throw new Error("unreachable");
        expect(decision.message).toContain(`this press is for ${LECTURE}, which is set aside`);
      }
    });

    it("does what its advice says: untick the prayer and press again wakes the lecture; press for the prayer airs it", () => {
      for (const sharedKeyPolicy of POLICIES) {
        for (const press of [{ requestedStart: LECTURE_START }, { presetId: "p-lec" }]) {
          expect(decideGo({ ...probe, sharedKeyPolicy, ...press }).kind).toBe("refuse");
          expect(decideGo({ ...probe, sharedKeyPolicy, ...press, upcoming: untick(probe.upcoming, "pra") }), sharedKeyPolicy).toMatchObject({
            kind: "wake",
            broadcast: { id: "lec" },
          });
        }
        for (const press of [{ requestedStart: PRAYER_START }, { presetId: "p-pra" }]) {
          expect(decideGo({ ...probe, sharedKeyPolicy, ...press })).toMatchObject({ kind: "reuse", broadcast: { id: "pra" } });
        }
      }
    });

    it("wakes the lecture once nothing else of ours on the key has auto-start on, as before", () => {
      for (const sharedKeyPolicy of POLICIES) {
        for (const press of [{ requestedStart: LECTURE_START }, { presetId: "p-lec" }]) {
          // The prayer deleted rather than set aside: the same.
          expect(decideGo({ ...probe, sharedKeyPolicy, ...press, upcoming: [lectureAside] }), sharedKeyPolicy).toMatchObject({
            kind: "wake",
            broadcast: { id: "lec" },
          });
        }
      }
    });

    it("goes ahead on the prayer for a press that names nothing, as before", () => {
      for (const sharedKeyPolicy of POLICIES) {
        for (const press of [{}, { presetId: null, requestedStart: null }, { presetId: "another" }, { requestedStart: "2026-12-13T11:00:00Z" }]) {
          expect(decideGo({ ...probe, sharedKeyPolicy, ...press }), JSON.stringify(press)).toMatchObject({
            kind: "reuse",
            broadcast: { id: "pra" },
          });
        }
      }
    });

    it("goes by the start first when the start and the preset name different ones (P2)", () => {
      for (const sharedKeyPolicy of POLICIES) {
        expect(decideGo({ ...probe, sharedKeyPolicy, presetId: "p-lec", requestedStart: PRAYER_START })).toMatchObject({
          kind: "reuse",
          broadcast: { id: "pra" },
        });
        expect(decideGo({ ...probe, sharedKeyPolicy, presetId: "p-pra", requestedStart: LECTURE_START })).toMatchObject({
          kind: "refuse",
          reason: "named-set-aside",
        });
      }
    });

    it("still gives an existing refusal first: a public prayer nobody asked for", () => {
      const publicPrayer = at("pra", "Prayer", PRAYER_START, { privacy: "public" });
      expect(decideGo({ ...probe, presetId: "p-lec", upcoming: [lectureAside, publicPrayer] })).toMatchObject({
        kind: "refuse",
        reason: "public-unasked",
      });
    });

    it("gives first the refusal the named one would meet once woken, so the advice holds (P4)", () => {
      // The lecture is public, prepared public, and set aside; a test button set to private names
      // it by its start. Unticking the prayer would only lead to this refusal on the next press.
      const publicLecture = at("lec", "Lecture", LECTURE_START, { autoStart: false, privacy: "public" });
      const pub = {
        ...probe,
        upcoming: [publicLecture, prayer],
        records: [{ ...records[0], privacyStatus: "public" as const }, records[1]],
        requestedStart: LECTURE_START,
        presetId: "test",
      };
      expect(decideGo({ ...pub, requestedPrivacy: "private" })).toMatchObject({ kind: "refuse", reason: "public-asked-otherwise" });
      // Its advice: choose public on the button. Then the prayer is in the way, and once unticked,
      // the lecture is woken.
      const asPublic = { ...pub, requestedPrivacy: "public", askedPublic: true };
      expect(decideGo(asPublic)).toMatchObject({ kind: "refuse", reason: "named-set-aside" });
      expect(decideGo({ ...asPublic, upcoming: untick(pub.upcoming, "pra") })).toMatchObject({ kind: "wake", broadcast: { id: "lec" } });
    });

    it("refuses beside a single broadcast 3 h overdue, and its advice holds (P4)", () => {
      const AT_1200 = Date.parse("2026-12-13T12:00:00Z");
      const overdue = at("pra", "Prayer", LECTURE_START);
      const noon = at("noon", "Noon", "2026-12-13T12:00:00Z", { autoStart: false });
      const s = {
        ...base,
        nowMs: AT_1200,
        presetId: "p-noon",
        upcoming: [overdue, noon],
        records: [record("pra", { scheduledStartTime: LECTURE_START }), record("noon", { scheduledStartTime: "2026-12-13T12:00:00Z", presetId: "p-noon" })],
      };
      expect(decideGo(s)).toMatchObject({ kind: "refuse", reason: "named-set-aside" });
      expect(decideGo({ ...s, upcoming: untick(s.upcoming, "pra") })).toMatchObject({ kind: "wake", broadcast: { id: "noon" } });
      // Naming nothing, the overdue one is reused, as before.
      expect(decideGo({ ...s, presetId: null })).toMatchObject({ kind: "reuse", broadcast: { id: "pra" } });
    });

    it("refuses the same way when the prayer is a record the list does not show yet, and its advice holds", () => {
      const fresh = record("pra", {
        title: "Prayer",
        scheduledStartTime: PRAYER_START,
        presetId: "p-pra",
        createdAt: new Date(AT_0905 - 20_000).toISOString(),
      });
      const lagging = { ...probe, upcoming: [lectureAside], records: [records[0], fresh] };
      expect(decideGo({ ...lagging, requestedStart: LECTURE_START })).toMatchObject({ kind: "refuse", reason: "named-set-aside" });
      expect(decideGo({ ...lagging, presetId: "p-lec" })).toMatchObject({ kind: "refuse", reason: "named-set-aside" });
      // Unticked, the prayer shows on the list with auto-start off, and the lecture is woken.
      expect(decideGo({ ...lagging, presetId: "p-lec", upcoming: [lectureAside, untick([prayer], "pra")[0]] })).toMatchObject({
        kind: "wake",
        broadcast: { id: "lec" },
      });
      // Naming nothing, or the prayer, reuses it as before.
      expect(decideGo(lagging)).toMatchObject({ kind: "reuse", broadcast: { id: "pra" } });
      expect(decideGo({ ...lagging, presetId: "p-pra" })).toMatchObject({ kind: "reuse", broadcast: { id: "pra" } });
    });

    it("refuses a press naming a fresh record the list does not show yet, while a listed one has auto-start on (P6)", () => {
      // The 9:00 lecture is listed with auto-start on; the prayer was made seconds ago, unlisted.
      const lecture = at("lec", "Lecture", LECTURE_START);
      const fresh = record("pra", {
        title: "Prayer",
        scheduledStartTime: PRAYER_START,
        presetId: "p-pra",
        createdAt: new Date(AT_0905 - 30_000).toISOString(),
      });
      const s = { ...probe, upcoming: [lecture], records: [records[0], fresh] };
      for (const press of [{ presetId: "p-pra" }, { requestedStart: PRAYER_START }]) {
        const decision = decideGo({ ...s, ...press });
        expect(decision, JSON.stringify(press)).toMatchObject({ kind: "refuse", reason: "named-set-aside" });
        if (decision.kind !== "refuse") throw new Error("unreachable");
        expect(decision.message).toContain(`this press is for ${PRAYER}, which this app made moments ago`);
        expect(decision.message).toContain(`edit ${LECTURE} and untick`);
        // Its advice: untick the lecture, press again, and the prayer is used.
        expect(decideGo({ ...s, ...press, upcoming: untick(s.upcoming, "lec") })).toMatchObject({ kind: "reuse", broadcast: { id: "pra" } });
      }
      // Naming nothing, or the lecture, goes ahead on the lecture, as before.
      expect(decideGo(s)).toMatchObject({ kind: "reuse", broadcast: { id: "lec" } });
      expect(decideGo({ ...s, presetId: "p-lec" })).toMatchObject({ kind: "reuse", broadcast: { id: "lec" } });
    });

    it("refuses in riding mode too, with Studio's Content page as the remedy", () => {
      const decision = decideGo({ ...probe, riding: true, requestedStart: LECTURE_START });
      expect(decision).toMatchObject({ kind: "refuse", reason: "named-set-aside" });
      if (decision.kind !== "refuse") throw new Error("unreachable");
      expect(decision.message).toContain(`in YouTube Studio under Content (Live tab), untick auto-start on ${PRAYER}, then press again`);
      expect(decision.message).not.toContain("Broadcasts page");
      expect(decideGo({ ...probe, riding: true, requestedStart: LECTURE_START, upcoming: untick(probe.upcoming, "pra") })).toMatchObject({
        kind: "wake",
        broadcast: { id: "lec" },
      });
    });

    describe("with two others of ours on the key with auto-start on, under Use the soonest", () => {
      // The contest alone would go ahead with the 10:00 prayer, a broadcast the press did not name.
      const evening = at("eve", "Evening", "2026-12-13T11:00:00Z");
      const three = {
        ...probe,
        sharedKeyPolicy: "soonest" as const,
        upcoming: [lectureAside, prayer, evening],
        records: [...records, record("eve", { title: "Evening", scheduledStartTime: "2026-12-13T11:00:00Z", presetId: "p-eve" })],
      };
      const EVENING = "“⁨Evening⁩” (starts 2026-12-13 11:00 UTC)";

      it("refuses, naming every one to untick, and its advice holds", () => {
        const decision = decideGo({ ...three, presetId: "p-lec" });
        expect(decision).toMatchObject({ kind: "refuse", reason: "named-set-aside" });
        if (decision.kind !== "refuse") throw new Error("unreachable");
        expect(decision.message).toContain(`but ${PRAYER} and ${EVENING} are attached to the same key with their auto-start on, so starting OBS would air one of them instead.`);
        expect(decision.message).toContain(`edit each of ${PRAYER} and ${EVENING} and untick`);
        expect(decision.message).toContain(`If ${PRAYER} is what should air, press for it instead`);
        // Both unticked: the lecture is woken. One only: still refused, naming the other.
        expect(decideGo({ ...three, presetId: "p-lec", upcoming: untick(three.upcoming, "pra", "eve") })).toMatchObject({
          kind: "wake",
          broadcast: { id: "lec" },
        });
        const half = decideGo({ ...three, presetId: "p-lec", upcoming: untick(three.upcoming, "pra") });
        expect(half).toMatchObject({ kind: "refuse", reason: "named-set-aside" });
        // Pressing for the prayer instead goes ahead on it.
        expect(decideGo({ ...three, presetId: "p-pra" })).toMatchObject({ kind: "reuse", broadcast: { id: "pra" } });
        expect(decideGo(three)).toMatchObject({ kind: "reuse", broadcast: { id: "pra" } });
      });

      it("reads what the press names once: a set-aside one named by its start wins over a preset among the others (P5)", () => {
        const x = at("x", "X", "2026-12-13T09:30:00Z", { autoStart: false });
        const s = { ...three, upcoming: [x, prayer, evening], records: [...three.records, record("x", { scheduledStartTime: "2026-12-13T09:30:00Z" })] };
        for (const presetId of ["p-eve", "p-pra"]) {
          expect(decideGo({ ...s, requestedStart: "2026-12-13T09:30:00Z", presetId }), presetId).toMatchObject({
            kind: "refuse",
            reason: "named-set-aside",
          });
        }
        // Without the start, the preset names the evening, and the contest refuses as before.
        expect(decideGo({ ...s, presetId: "p-eve" })).toMatchObject({ kind: "refuse", reason: "contested" });
      });
    });

    describe("one weekly preset: a far-off broadcast is never what a press names by its preset", () => {
      // This Friday's at 12:00 and next Friday's, made early so its link could be shared. Pressed
      // at 11:50 on Friday.
      const FRI = "2026-12-11T12:00:00Z";
      const NEXT_FRI = "2026-12-18T12:00:00Z";
      const LAST_FRI = "2026-12-04T12:00:00Z";
      const AT_1150 = Date.parse("2026-12-11T11:50:00Z");
      const fri = { ...base, nowMs: AT_1150, presetId: "p" };

      it("goes ahead on this Friday's from the preset, setting next Friday's aside (P1)", () => {
        for (const sharedKeyPolicy of POLICIES) {
          const decision = decideGo({
            ...fri,
            sharedKeyPolicy,
            upcoming: [at("a", "Khutbah", FRI), at("b", "Khutbah", NEXT_FRI)],
            records: [record("a", { scheduledStartTime: FRI, presetId: "p" }), record("b", { scheduledStartTime: NEXT_FRI, presetId: "p" })],
          });
          expect(decision, sharedKeyPolicy).toMatchObject({ kind: "reuse", broadcast: { id: "a" }, park: [{ id: "b" }] });
        }
      });

      it("goes ahead on this Friday's made without the preset, not naming next Friday's made from it (P1c)", () => {
        for (const bOn of [true, false]) {
          for (const thisPreset of [null, "other"]) {
            const decision = decideGo({
              ...fri,
              upcoming: [at("a", "Khutbah", FRI), at("b", "Khutbah", NEXT_FRI, { autoStart: bOn })],
              records: [record("a", { scheduledStartTime: FRI, presetId: thisPreset }), record("b", { scheduledStartTime: NEXT_FRI, presetId: "p" })],
            });
            expect(decision, `${bOn} ${thisPreset}`).toMatchObject({ kind: "reuse", broadcast: { id: "a" }, park: bOn ? [{ id: "b" }] : [] });
          }
        }
      });

      it("does not name last week's never-aired broadcast from the preset (P1e)", () => {
        const decision = decideGo({
          ...fri,
          upcoming: [at("x", "Khutbah", LAST_FRI), at("a", "Khutbah", FRI)],
          records: [record("x", { scheduledStartTime: LAST_FRI, presetId: "p" }), record("a", { scheduledStartTime: FRI, presetId: null })],
        });
        expect(decision).toMatchObject({ kind: "reuse", broadcast: { id: "a" }, park: [{ id: "x" }] });
      });

      it("in riding mode, names this Friday's set aside rather than reuse next Friday's (P7), and its advice holds", () => {
        const s = {
          ...fri,
          riding: true,
          upcoming: [at("a", "Khutbah", FRI, { autoStart: false }), at("b", "Khutbah", NEXT_FRI)],
          records: [record("a", { scheduledStartTime: FRI, presetId: "p" }), record("b", { scheduledStartTime: NEXT_FRI, presetId: "p" })],
        };
        for (const press of [{}, { presetId: null, requestedStart: FRI }]) {
          const decision = decideGo({ ...s, ...press });
          expect(decision, JSON.stringify(press)).toMatchObject({ kind: "refuse", reason: "named-set-aside" });
          if (decision.kind !== "refuse") throw new Error("unreachable");
          // The same title, told apart by the start.
          expect(decision.message).toContain(
            "this press is for “⁨Khutbah⁩” (starts 2026-12-11 12:00 UTC), which is set aside on this key with its auto-start off, but “⁨Khutbah⁩” (starts 2026-12-18 12:00 UTC) is attached",
          );
          expect(decision.message).toContain("untick auto-start on “⁨Khutbah⁩” (starts 2026-12-18 12:00 UTC)");
          expect(decideGo({ ...s, ...press, upcoming: untick(s.upcoming, "b") })).toMatchObject({ kind: "wake", broadcast: { id: "a" } });
        }
        // Outside riding mode next Friday's is set aside by the press, and this Friday's woken.
        expect(decideGo({ ...s, riding: false })).toMatchObject({ kind: "wake", broadcast: { id: "a" }, park: [{ id: "b" }] });
      });
    });

    describe("on a wake, with nothing of ours on the key with auto-start on", () => {
      const prayerAside = at("pra", "Prayer", PRAYER_START, { autoStart: false });
      const AT_0930 = Date.parse("2026-12-13T09:30:00Z");

      it("wakes the one the press names by its start, not the target's pick", () => {
        // At 9:30 both are 30 minutes from their start, so the target's order picks one of them
        // for a press that names neither. A press for 9:00 is for the lecture, and one for 10:00
        // for the prayer, whichever that is.
        for (const sharedKeyPolicy of POLICIES) {
          const both = { ...probe, sharedKeyPolicy, nowMs: AT_0930, upcoming: [lectureAside, prayerAside] };
          expect(decideGo({ ...both, requestedStart: LECTURE_START }), sharedKeyPolicy).toMatchObject({ kind: "wake", broadcast: { id: "lec" } });
          expect(decideGo({ ...both, requestedStart: PRAYER_START })).toMatchObject({ kind: "wake", broadcast: { id: "pra" } });
        }
      });

      it("wakes the one it names by its start however far off, as one with auto-start on is reused (P8)", () => {
        // Set to 19:30 and pressed at 13:00, then set aside; pressed again for 19:30. Making a new
        // one would leave its link dead.
        const S = "2026-12-13T19:30:00Z";
        const decision = decideGo({
          ...base,
          nowMs: Date.parse("2026-12-13T13:00:00Z"),
          requestedStart: S,
          presetId: "p",
          upcoming: [at("x", "Evening", S, { autoStart: false })],
          records: [record("x", { scheduledStartTime: S, presetId: "p" })],
        });
        expect(decision).toMatchObject({ kind: "wake", broadcast: { id: "x" } });
      });

      it("wakes it rather than the near one when it is far off, and refuses first while another is on (probe3)", () => {
        const S = "2026-12-13T19:30:00Z";
        const x = at("x", "Evening", S, { autoStart: false });
        const s = {
          ...probe,
          requestedStart: S,
          upcoming: [x, prayer],
          records: [record("x", { title: "Evening", scheduledStartTime: S, presetId: "p" }), records[1]],
        };
        const decision = decideGo(s);
        expect(decision).toMatchObject({ kind: "refuse", reason: "named-set-aside" });
        if (decision.kind !== "refuse") throw new Error("unreachable");
        expect(decision.message).toContain(`edit ${PRAYER} and untick`);
        // Its advice: untick the prayer, press again, and the 19:30 one is woken, not a new one made.
        expect(decideGo({ ...s, upcoming: untick(s.upcoming, "pra") })).toMatchObject({ kind: "wake", broadcast: { id: "x" } });
        // With the lecture near and set aside too, the press for 19:30 still wakes the 19:30 one.
        expect(decideGo({ ...s, upcoming: [lectureAside, x] })).toMatchObject({ kind: "wake", broadcast: { id: "x" } });
      });

      it("treats a start that matches none of them as naming nothing: the target's pick, or the preset's (probe3)", () => {
        const s = { ...probe, upcoming: [lectureAside], requestedStart: "2026-12-13T11:00:00Z" };
        expect(decideGo(s)).toMatchObject({ kind: "wake", broadcast: { id: "lec" } });
        expect(decideGo({ ...s, presetId: "p-lec" })).toMatchObject({ kind: "wake", broadcast: { id: "lec" } });
        expect(decideGo({ ...s, presetId: "another" })).toMatchObject({ kind: "insert" });
      });
    });
  });
});
