import { describe, expect, it } from "vitest";
import type { youtube_v3 } from "googleapis";
import { SHARED_KEY_POLICIES, summarizePrepared, TIE_WINDOW_MINUTES, tieWindowMs, type PreparedBroadcast } from "@app/shared";
import { decideGo } from "./goLive.js";
import { pickUpcoming } from "./broadcasts.js";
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
const b = (id: string, start: string, privacy = "unlisted", key = KEY): youtube_v3.Schema$LiveBroadcast => ({
  id,
  snippet: { title: id, scheduledStartTime: start, publishedAt: "2026-12-06T07:00:00Z" },
  status: { lifeCycleStatus: "ready", privacyStatus: privacy },
  contentDetails: { boundStreamId: key, enableAutoStart: true },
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

/** What each of the four names at `nowMs`, read with Settings' window and policy. */
function names(
  upcoming: youtube_v3.Schema$LiveBroadcast[],
  records: PreparedBroadcast[],
  nowMs: number,
  tieWindowMinutes: number,
  sharedKeyPolicy: (typeof SHARED_KEY_POLICIES)[number],
) {
  const defaults = { defaultStreamBoundId: KEY, tieWindowMinutes, sharedKeyPolicy };
  const tw = tieWindowMs(defaults);
  const target = pickUpcoming(upcoming, nowMs, KEY, tw, sharedKeyPolicy)!.chosen;
  const go = decideGo({ active: [], upcoming, streamId: KEY, records, askedPublic: false, nowMs, tieWindow: tw, sharedKeyPolicy });
  return {
    target: target.id!,
    readout: summarizePrepared(records, nowMs, KEY, tw, sharedKeyPolicy).id,
    press: go.kind === "reuse" ? go.broadcast.id : go.kind,
    named: namedBy(
      { id: target.id!, isLive: false, scheduledStartTime: target.snippet?.scheduledStartTime },
      { targetPin: null, preparedBroadcasts: records, defaults },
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
          if (at.press !== "refuse") expect(at.press, label).toBe(at.target);
          expect(at.readout, label).toBe(at.target);
          if (policy === "refuse") expect(at.press, label).toBe("refuse");
        }
      }
    }
    // Under soonest: the lecture to 10:30, 90 minutes past its start; then the prayer is the
    // target and the press refuses while the stale lecture is still on the key.
    const soonest = (t: string) => names([lecture, prayer], records, Date.parse(`2026-12-06T${t}:00Z`), 30, "soonest");
    expect(soonest("09:45")).toMatchObject({ target: "lecture", press: "lecture" });
    expect(soonest("10:30")).toMatchObject({ target: "lecture", press: "lecture" });
    expect(soonest("10:31")).toMatchObject({ target: "prayer", press: "refuse" });
  });

  it("under Refuse, the target keeps plain closeness, as before the policy reached it", () => {
    const lecture = b("lecture", "2026-12-06T09:00:00Z");
    const prayer = b("prayer", "2026-12-06T09:30:00Z");
    const records = [rec("lecture", "2026-12-06T09:00:00Z"), rec("prayer", "2026-12-06T09:30:00Z")];
    expect(names([lecture, prayer], records, Date.parse("2026-12-06T09:20:00Z"), 30, "refuse")).toEqual({
      target: "prayer",
      readout: "prayer",
      press: "refuse",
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
