import { describe, expect, it } from "vitest";
import type { youtube_v3 } from "googleapis";
import { SHARED_KEY_POLICIES, summarizePrepared, TIE_WINDOW_MINUTES, tieWindowMs, type PreparedBroadcast } from "@app/shared";
import { decideGo } from "./goLive.js";
import { autoStartOffIn, pickUpcoming } from "./broadcasts.js";
import { namedBy } from "../core/publicNeedsNamed.js";

/**
 * Two or more broadcasts on one key: the target (pickUpcoming), the Prepared readout
 * (summarizePrepared), the public-press check (namedBy) and a prepare-and-go press (decideGo) must
 * name the same broadcast, or the press refuses. Before, under `soonest`, the press went with the
 * earliest start while the target went by closeness, so a Companion edit landed on one broadcast
 * and OBS aired the other. From the #110 review's probes (P2, P3, P5).
 */
const KEY = "main";
const VERT = "vert";
const MIN = 60_000;
const b = (id: string, start: string, privacy = "unlisted", key = KEY, autoStart = true): youtube_v3.Schema$LiveBroadcast => ({
  id,
  snippet: { title: id, scheduledStartTime: start, publishedAt: "2026-12-06T07:00:00Z" },
  status: { lifeCycleStatus: "ready", privacyStatus: privacy },
  contentDetails: { boundStreamId: key, enableAutoStart: autoStart },
});
const rec = (id: string, start: string, over: Partial<PreparedBroadcast> = {}): PreparedBroadcast => ({
  id,
  title: id,
  privacyStatus: "unlisted",
  scheduledStartTime: start,
  streamId: KEY,
  watchUrl: `https://www.youtube.com/watch?v=${id}`,
  createdAt: "2026-12-06T07:00:00Z",
  presetId: null,
  airedAt: null,
  retiredAt: null,
  retiredReason: null,
  intendedStreamId: null,
  ...over,
});
const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);

/**
 * What each of the four names at `nowMs`, read with Settings' window and policy, and with the
 * auto-start facts of the same list (the cache's `autoStartOff` after a refresh reads it).
 */
function names(
  upcoming: youtube_v3.Schema$LiveBroadcast[],
  records: PreparedBroadcast[],
  nowMs: number,
  tieWindowMinutes: number,
  sharedKeyPolicy: (typeof SHARED_KEY_POLICIES)[number],
  press: { presetId?: string | null } = {},
) {
  const defaults = { defaultStreamBoundId: KEY, tieWindowMinutes, sharedKeyPolicy };
  const tw = tieWindowMs(defaults);
  const autoStartOff = autoStartOffIn(upcoming);
  const target = pickUpcoming(upcoming, nowMs, KEY, tw, sharedKeyPolicy)!.chosen;
  const go = decideGo({ active: [], upcoming, streamId: KEY, records, askedPublic: false, nowMs, tieWindow: tw, sharedKeyPolicy, ...press });
  return {
    target: target.id!,
    readout: summarizePrepared(records, nowMs, KEY, tw, sharedKeyPolicy, autoStartOff).id,
    press: go.kind === "reuse" || go.kind === "wake" ? go.broadcast.id : go.kind === "refuse" ? `refuse:${go.reason}` : go.kind,
    named: namedBy(
      { id: target.id!, isLive: false, scheduledStartTime: target.snippet?.scheduledStartTime },
      { targetPin: null, preparedBroadcasts: records, defaults, autoStartOff },
      nowMs,
    ),
  };
}

describe("one key, two broadcasts: the target and a press agree", () => {
  it("lecture 9:00 and prayer 9:30 at 9:20: target, readout and press all name the lecture (P2)", () => {
    const lecture = b("lecture", "2026-12-06T09:00:00Z");
    const prayer = b("prayer", "2026-12-06T09:30:00Z");
    const records = [rec("lecture", "2026-12-06T09:00:00Z"), rec("prayer", "2026-12-06T09:30:00Z")];
    for (const w of TIE_WINDOW_MINUTES) {
      const at = names([lecture, prayer], records, Date.parse("2026-12-06T09:20:00Z"), w, "soonest");
      expect(at, `${w} min`).toMatchObject({ target: "lecture", readout: "lecture", press: "lecture" });
      // The lecture is past its start, so an off-air public press still needs it pinned: being
      // the readout's broadcast is not enough (namedBy). Before, the prayer was the readout's, not
      // yet started, and a stray public press could reach it while the lecture aired.
      expect(at.named, `${w} min`).toBe("inferred");
      expect(
        namedBy({ id: "prayer", isLive: false, scheduledStartTime: "2026-12-06T09:30:00Z" }, {
          targetPin: null,
          preparedBroadcasts: records,
          defaults: { defaultStreamBoundId: KEY, tieWindowMinutes: w, sharedKeyPolicy: "soonest" },
        }, Date.parse("2026-12-06T09:20:00Z")),
      ).toBe("inferred");
    }
  });

  // The owner's own day: a lecture at 9:00 and a prayer at 10:00 on one key. At every minute from
  // 9:00 to 12:00, under every window and policy, the press goes with the target or refuses.
  it("lecture 9:00 and prayer 10:00, every minute from 09:00 to 12:00: the press goes with the target, or refuses (P3)", () => {
    const lecture = b("lecture", "2026-12-06T09:00:00Z");
    const prayer = b("prayer", "2026-12-06T10:00:00Z");
    const records = [rec("lecture", "2026-12-06T09:00:00Z"), rec("prayer", "2026-12-06T10:00:00Z")];
    const from = Date.parse("2026-12-06T09:00:00Z");
    for (const policy of SHARED_KEY_POLICIES) {
      for (const w of TIE_WINDOW_MINUTES) {
        for (let now = from; now <= from + 180 * MIN; now += MIN) {
          const at = names([lecture, prayer], records, now, w, policy);
          const label = `${policy}, ${w} min, ${hhmm(now)}`;
          if (!at.press.startsWith("refuse")) expect(at.press, label).toBe(at.target);
          expect(at.readout, label).toBe(at.target);
          if (policy === "refuse") expect(at.press, label).toBe("refuse:contested");
        }
      }
    }
    // Under soonest: the lecture to 10:30, 90 minutes past its start; then the prayer is the
    // target and the press refuses while the stale lecture is still on the key.
    const soonest = (t: string) => names([lecture, prayer], records, Date.parse(`2026-12-06T${t}:00Z`), 30, "soonest");
    expect(soonest("09:45")).toMatchObject({ target: "lecture", press: "lecture" });
    expect(soonest("10:30")).toMatchObject({ target: "lecture", press: "lecture" });
    expect(soonest("10:31")).toMatchObject({ target: "prayer", press: "refuse:contested" });
  });

  it("under Refuse, the target keeps plain closeness, as before the policy reached it", () => {
    const lecture = b("lecture", "2026-12-06T09:00:00Z");
    const prayer = b("prayer", "2026-12-06T09:30:00Z");
    const records = [rec("lecture", "2026-12-06T09:00:00Z"), rec("prayer", "2026-12-06T09:30:00Z")];
    expect(names([lecture, prayer], records, Date.parse("2026-12-06T09:20:00Z"), 30, "refuse")).toEqual({
      target: "prayer",
      readout: "prayer",
      press: "refuse:contested",
      named: "prepared",
    });
  });
});

// The reviewer's P5: the window also decides which prepared broadcast an off-air public press may
// reach. A prepared test on the default key due 21:10 and an overdue show on another key: at 60
// minutes the test is the target and the readout's, so it counts as named; at 45 or less, the show
// is the target and needs a pin. The release notes say so.
describe("a wider tie window widens which prepared broadcast an off-air public press may reach (P5)", () => {
  it.each([
    [15, "vertShow", "inferred"],
    [30, "vertShow", "inferred"],
    [45, "vertShow", "inferred"],
    [60, "mainTest", "prepared"],
  ] as const)("at %i minutes: %s, %s", (w, target, named) => {
    const vert = b("vertShow", "2026-12-06T19:45:00Z", "unlisted", VERT);
    const test = b("mainTest", "2026-12-06T21:10:00Z");
    const records = [rec("vertShow", "2026-12-06T19:45:00Z", { streamId: VERT }), rec("mainTest", "2026-12-06T21:10:00Z")];
    const nowMs = Date.parse("2026-12-06T20:00:00Z");
    for (const policy of SHARED_KEY_POLICIES) {
      const defaults = { defaultStreamBoundId: KEY, tieWindowMinutes: w, sharedKeyPolicy: policy };
      const chosen = pickUpcoming([vert, test], nowMs, KEY, tieWindowMs(defaults), policy)!.chosen;
      expect(chosen.id).toBe(target);
      expect(
        namedBy({ id: chosen.id!, isLive: false, scheduledStartTime: chosen.snippet?.scheduledStartTime }, {
          targetPin: null,
          preparedBroadcasts: records,
          defaults,
        }, nowMs),
      ).toBe(named);
    }
  });
});

// The #110 second review. A broadcast set aside (auto-start off) does not start with OBS, so it
// goes behind its key's others in the target, the readout and namedBy alike (orderForAir), the
// readout and namedBy reading the same auto-start facts as the target (the cache's autoStartOff).
describe("a broadcast set aside on the key: the target, the readout and the press agree", () => {
  it("lecture 9:00 set aside and prayer 9:30, at 9:20: all name the prayer (probe4)", () => {
    const up = [b("lecture", "2026-12-06T09:00:00Z", "unlisted", KEY, false), b("prayer", "2026-12-06T09:30:00Z")];
    const records = [rec("lecture", "2026-12-06T09:00:00Z"), rec("prayer", "2026-12-06T09:30:00Z")];
    for (const policy of SHARED_KEY_POLICIES) {
      expect(names(up, records, Date.parse("2026-12-06T09:20:00Z"), 30, policy), policy).toEqual({
        target: "prayer",
        readout: "prayer",
        press: "prayer",
        named: "prepared",
      });
    }
  });

  // Probe1 A and probe2 A2: the lecture set aside as the refusal told the operator, a prayer
  // press. Every minute from 8:00 to 11:00, every window and policy: one broadcast.
  it("lecture 9:00 set aside and prayer 10:00, every minute 08:00 to 11:00: all name the prayer (probe1 A, probe2 A2)", () => {
    const up = [b("lecture", "2026-12-06T09:00:00Z", "unlisted", KEY, false), b("prayer", "2026-12-06T10:00:00Z")];
    const records = [
      rec("lecture", "2026-12-06T09:00:00Z", { presetId: "lecturePreset" }),
      rec("prayer", "2026-12-06T10:00:00Z", { presetId: "prayerPreset" }),
    ];
    const from = Date.parse("2026-12-06T08:00:00Z");
    for (const policy of SHARED_KEY_POLICIES) {
      for (const w of TIE_WINDOW_MINUTES) {
        for (let now = from; now <= from + 180 * MIN; now += MIN) {
          const label = `${policy}, ${w} min, ${hhmm(now)}`;
          const at = names(up, records, now, w, policy, { presetId: "prayerPreset" });
          expect([at.target, at.readout, at.press], label).toEqual(["prayer", "prayer", "prayer"]);
          // And never "prepared" for the lecture an off-air public press could reach.
          expect(
            namedBy({ id: "lecture", isLive: false, scheduledStartTime: "2026-12-06T09:00:00Z" }, {
              targetPin: null,
              preparedBroadcasts: records,
              defaults: { defaultStreamBoundId: KEY, tieWindowMinutes: w, sharedKeyPolicy: policy },
              autoStartOff: autoStartOffIn(up),
            }, now),
            label,
          ).toBe("inferred");
        }
      }
    }
  });

  // Probe5, step by step: TEST 18:30 and Tonight 19:00 on one key, at 18:20.
  it("after the operator unticks TEST as told, TEST is no longer the target or prepared, so an off-air public press cannot reach it (probe5)", () => {
    const now = Date.parse("2026-12-06T18:20:00Z");
    const records = [
      rec("TEST", "2026-12-06T18:30:00Z", { presetId: "test" }),
      rec("Tonight", "2026-12-06T19:00:00Z", { presetId: "tonight" }),
    ];
    // 1. Tonight's press is refused: TEST starts sooner on the key.
    const before = [b("TEST", "2026-12-06T18:30:00Z"), b("Tonight", "2026-12-06T19:00:00Z")];
    expect(names(before, records, now, 30, "soonest", { presetId: "tonight" })).toMatchObject({
      target: "TEST",
      readout: "TEST",
      press: "refuse:contested",
    });
    // 2. The operator unticks TEST's auto-start. Target, readout and press all move to Tonight.
    const after = [b("TEST", "2026-12-06T18:30:00Z", "unlisted", KEY, false), b("Tonight", "2026-12-06T19:00:00Z")];
    expect(names(after, records, now, 30, "soonest", { presetId: "tonight" })).toEqual({
      target: "Tonight",
      readout: "Tonight",
      press: "Tonight",
      named: "prepared",
    });
    // 3. An off-air public press, naming no broadcast, resolves to Tonight, the prepared show the
    // operator is about to air (allowed, as before). One that resolved to TEST would be refused:
    // TEST is not "prepared" any more. Before the fix, TEST was both the target and "prepared",
    // and the press made it public.
    expect(
      namedBy({ id: "TEST", isLive: false, scheduledStartTime: "2026-12-06T18:30:00Z" }, {
        targetPin: null,
        preparedBroadcasts: records,
        defaults: { defaultStreamBoundId: KEY },
        autoStartOff: autoStartOffIn(after),
      }, now),
    ).toBe("inferred");
  });
});

// Probe1 B: a broadcast this app did not make, auto-start on, on the key at 18:00, and ours at
// 19:00. Under soonest the target ranks it first (OBS airs it first); the readout only ever names
// ours; the press refuses, naming it, so it never goes ahead on another broadcast than the target.
describe("a broadcast this app did not make starts first on the key (probe1 B)", () => {
  const leftover = b("studioLeftover", "2026-12-06T18:00:00Z");
  const tonight = b("tonight", "2026-12-06T19:00:00Z");
  const records = [rec("tonight", "2026-12-06T19:00:00Z")];

  it("under soonest: the target is the leftover and the press refuses until it is 90 minutes overdue", () => {
    for (const t of ["17:50", "18:20", "18:40", "18:55", "19:10", "19:30"]) {
      expect(names([leftover, tonight], records, Date.parse(`2026-12-06T${t}:00Z`), 30, "soonest"), t).toEqual({
        target: "studioLeftover",
        readout: "tonight",
        press: "refuse:not-ours-first",
        // Not ours, so never "prepared": an off-air public press needs it pinned.
        named: "inferred",
      });
    }
    expect(names([leftover, tonight], records, Date.parse("2026-12-06T19:31:00Z"), 30, "soonest")).toMatchObject({
      target: "tonight",
      readout: "tonight",
      press: "tonight",
    });
    const go = decideGo({ active: [], upcoming: [leftover, tonight], streamId: KEY, records, askedPublic: false, nowMs: Date.parse("2026-12-06T18:40:00Z") });
    expect(go).toEqual({
      kind: "refuse",
      reason: "not-ours-first",
      message:
        "Not going live: “⁨studioLeftover⁩” (starts 2026-12-06 18:00 UTC), not made by this app, starts first on this key and would air when OBS starts. Delete it on the Broadcasts page, or edit it there and untick Start when the encoder starts, then press again.",
    });
  });

  it("under refuse: closeness, and the press goes ahead on ours naming the leftover, as before", () => {
    for (const t of ["18:40", "18:55"]) {
      expect(names([leftover, tonight], records, Date.parse(`2026-12-06T${t}:00Z`), 30, "refuse"), t).toEqual({
        target: "tonight",
        readout: "tonight",
        press: "tonight",
        named: "prepared",
      });
    }
  });

  it("set aside, it no longer counts", () => {
    const parked = b("studioLeftover", "2026-12-06T18:00:00Z", "unlisted", KEY, false);
    expect(names([parked, tonight], records, Date.parse("2026-12-06T18:40:00Z"), 30, "soonest")).toEqual({
      target: "tonight",
      readout: "tonight",
      press: "tonight",
      named: "prepared",
    });
  });
});
