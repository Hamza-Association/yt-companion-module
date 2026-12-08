import { describe, expect, it } from "vitest";
import type { youtube_v3 } from "googleapis";
import type { PreparedBroadcast } from "@app/shared";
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
    expect(decideGo({ ...base, upcoming: [stub], records: [] })).toEqual({ kind: "insert", leftovers: [] });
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
    const decision = decideGo({ ...base, askedPublic: true, upcoming: [studioPublic], records: [] });
    expect(decision.kind).toBe("insert");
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
    });
    // Still on the key and not on our books any more: it is a leftover, not ours to reuse.
    expect(decision).toMatchObject({ kind: "insert", leftovers: [{ id: r1.id }] });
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

  it("refuses when two broadcasts of ours would compete for the key", () => {
    // Both start on their own when OBS does, and YouTube, not this app, picks which one airs.
    const tonight = broadcast("ours-1", "Tonight");
    const nextWeek = { ...broadcast("ours-2", "Next week"), snippet: { title: "Next week", scheduledStartTime: "2026-12-13T19:05:00Z" } };
    const decision = decideGo({ ...base, upcoming: [tonight, nextWeek], records: [record("ours-1"), record("ours-2")] });
    expect(decision).toMatchObject({ kind: "refuse", reason: "contested" });
    if (decision.kind !== "refuse") throw new Error("unreachable");
    // Both named, each with when it starts, so the operator can tell tonight's from next week's.
    expect(decision.message).toContain("⁨Tonight⁩");
    expect(decision.message).toContain("⁨Next week⁩");
    expect(decision.message).toContain("2026-12-06 19:05 UTC");
    expect(decision.message).toContain("2026-12-13 19:05 UTC");
    expect(decision.message).toMatch(/YouTube may air either/);
    // One of them may already have its link out; deleting it is not the advice.
    expect(decision.message).not.toMatch(/delete/i);
  });

  it("words a contest of three for three", () => {
    const at = (id: string, title: string, start: string) => ({ ...broadcast(id, title), snippet: { title, scheduledStartTime: start } });
    const decision = decideGo({
      ...base,
      upcoming: [
        at("ours-1", "Tonight", "2026-12-06T19:05:00Z"),
        at("ours-2", "Next week", "2026-12-13T19:05:00Z"),
        at("ours-3", "Eid", "2026-12-20T07:00:00Z"),
      ],
      records: [record("ours-1"), record("ours-2"), record("ours-3")],
    });
    if (decision.kind !== "refuse") throw new Error("expected a refusal");
    expect(decision.message).toMatch(/YouTube may air any of them/);
    expect(decision.message).toMatch(/edit the others/);
    expect(decision.message).toContain("2026-12-20 07:00 UTC");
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

    it("wakes the one made from the press's own preset; with no preset named, the soonest", () => {
      const early = at("early", "Early", "2026-12-08T18:30:00Z", { autoStart: false });
      const decision = (presetId: string | null) =>
        decideGo({
          ...base,
          nowMs: SUNDAY_PRESS,
          presetId,
          upcoming: [sundayParked, early],
          records: [record("sun", { presetId: "sunday" }), record("early", { presetId: "other" })],
        });
      expect(decision("sunday")).toMatchObject({ kind: "wake", broadcast: { id: "sun" } });
      expect(decision(null)).toMatchObject({ kind: "wake", broadcast: { id: "early" } });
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
});
