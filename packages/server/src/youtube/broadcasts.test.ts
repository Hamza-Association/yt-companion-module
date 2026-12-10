import { describe, expect, it } from "vitest";
import type { youtube_v3 } from "googleapis";
import { DEFAULT_TIE_WINDOW_MS, TIE_WINDOW_MINUTES, summarizePrepared, tieWindowMs, type SharedKeyPolicy } from "@app/shared";
import { resolve } from "../core/resolve.js";
import {
  applyPlan,
  resolveTarget,
  getBroadcast,
  toStatus,
  pickUpcoming,
} from "./broadcasts.js";

const NOW = Date.parse("2026-08-05T21:49:00Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3600_000).toISOString();
const hoursAhead = (h: number) => new Date(NOW + h * 3600_000).toISOString();

/**
 * A minimal fake of the YouTube client's liveBroadcasts.list, keyed on the query the
 * production code sends: active status, upcoming status, or by id. `persistent` is what a
 * `broadcastType: "persistent"` query would return — offered so a test can prove the code no
 * longer asks (PRD-18); `queries` records every query made.
 */
function fakeYt(
  sets: {
    active?: youtube_v3.Schema$LiveBroadcast[];
    upcoming?: youtube_v3.Schema$LiveBroadcast[];
    persistent?: youtube_v3.Schema$LiveBroadcast[];
    byId?: youtube_v3.Schema$LiveBroadcast[];
  },
  queries: youtube_v3.Params$Resource$Livebroadcasts$List[] = [],
): youtube_v3.Youtube {
  return {
    liveBroadcasts: {
      list: async (params: youtube_v3.Params$Resource$Livebroadcasts$List) => {
        queries.push(params);
        let items: youtube_v3.Schema$LiveBroadcast[] = [];
        if (params.id) items = sets.byId ?? [];
        else if (params.broadcastStatus === "active") items = sets.active ?? [];
        else if (params.broadcastStatus === "upcoming")
          items = sets.upcoming ?? [];
        else if (params.broadcastType === "persistent")
          items = sets.persistent ?? [];
        return { data: { items } };
      },
    },
  } as unknown as youtube_v3.Youtube;
}

describe("resolveTarget (PRD §2/§6 target precedence)", () => {
  it("prefers an active broadcast and marks it live", async () => {
    const yt = fakeYt({
      active: [{ id: "live-1" }],
      upcoming: [{ id: "up-1" }],
    });
    expect(await resolveTarget(yt)).toEqual({
      id: "live-1",
      isLive: true,
      conflict: null,
      autoStartMint: false,
    });
  });

  it("falls back to upcoming when nothing is active (not live)", async () => {
    const yt = fakeYt({
      upcoming: [{ id: "up-1", status: { lifeCycleStatus: "ready" } }],
    });
    expect(await resolveTarget(yt)).toEqual({
      id: "up-1",
      isLive: false,
      conflict: null,
      autoStartMint: false,
    });
  });

  it("among upcoming, prefers the encoder-bound (testing) broadcast over a created stub", async () => {
    const yt = fakeYt({
      upcoming: [
        { id: "stub", status: { lifeCycleStatus: "created" } },
        { id: "bound", status: { lifeCycleStatus: "testing" } },
      ],
    });
    expect((await resolveTarget(yt)).id).toBe("bound");
  });

  it("never asks for a persistent broadcast — YouTube stopped making them, and the list is always empty", async () => {
    // `broadcastType=persistent` "returns empty results because the Stream Now workflow is
    // deprecated" (liveBroadcasts.list docs). Asking cost a unit on every idle refresh and could
    // never match, so an idle channel is simply NO_TARGET_FOUND (PRD-18).
    const queries: youtube_v3.Params$Resource$Livebroadcasts$List[] = [];
    const yt = fakeYt({ persistent: [{ id: "persist-1" }] }, queries);
    await expect(resolveTarget(yt)).rejects.toMatchObject({ code: "NO_TARGET_FOUND" });
    expect(queries.some((q) => q.broadcastType === "persistent")).toBe(false);
  });

  it("throws NO_TARGET_FOUND when nothing exists", async () => {
    await expect(resolveTarget(fakeYt({}))).rejects.toMatchObject({
      code: "NO_TARGET_FOUND",
    });
  });

  // PRD-18: the air readout is computed from the lists resolution already reads, so the
  // background refresh learns "will anything air?" without a single extra call.
  it("hands each list it read to the caller, and only those", async () => {
    const seen: Array<[string, string[]]> = [];
    const onList = (status: "active" | "upcoming", items: { id?: string | null }[]) =>
      seen.push([status, items.map((b) => b.id!)]);
    await resolveTarget(fakeYt({ upcoming: [{ id: "up-1" }] }), NOW, null, onList);
    expect(seen).toEqual([
      ["active", []],
      ["upcoming", ["up-1"]],
    ]);

    // Live stops at the active list, so the upcoming one is never read and never reported.
    seen.length = 0;
    await resolveTarget(fakeYt({ active: [{ id: "live-1" }], upcoming: [{ id: "up-1" }] }), NOW, null, onList);
    expect(seen).toEqual([["active", ["live-1"]]]);
  });

  it("reports the lists even when they end in NO_TARGET_FOUND", async () => {
    const seen: string[] = [];
    await expect(
      resolveTarget(fakeYt({}), NOW, null, (status) => seen.push(status)),
    ).rejects.toMatchObject({ code: "NO_TARGET_FOUND" });
    expect(seen).toEqual(["active", "upcoming"]);
  });

  it("marks a just-created broadcast starting about now as an auto-start mint", async () => {
    const yt = fakeYt({
      upcoming: [
        {
          id: "minted",
          snippet: {
            scheduledStartTime: hoursAgo(0.01),
            publishedAt: hoursAgo(0.01),
          },
          status: { lifeCycleStatus: "ready" },
        },
      ],
    });
    expect((await resolveTarget(yt, NOW)).autoStartMint).toBe(true);
  });

  it("does not call a broadcast scheduled for later tonight an auto-start mint", async () => {
    const yt = fakeYt({
      upcoming: [
        {
          id: "later",
          snippet: {
            scheduledStartTime: hoursAhead(2),
            publishedAt: hoursAgo(0.01),
          },
          status: { lifeCycleStatus: "ready" },
        },
      ],
    });
    expect((await resolveTarget(yt, NOW)).autoStartMint).toBe(false);
  });

  it("reports no conflict once live, even with a stray upcoming still around", async () => {
    const yt = fakeYt({
      active: [{ id: "live-1" }],
      upcoming: [
        { id: "ghost", snippet: { scheduledStartTime: hoursAgo(1700) } },
      ],
    });
    expect((await resolveTarget(yt, NOW)).conflict).toBeNull();
  });
});

/**
 * The go-live regression: a stale event from months ago beat the broadcast YouTube minted
 * seconds before air, because the old tiebreak was "earliest scheduled start" with no staleness
 * filter. Reproduced here with the real ids and times from the 2026-08-05 live test.
 */
describe("pickUpcoming", () => {
  const ghost = {
    id: "X8tfFO-lL7w",
    status: { lifeCycleStatus: "ready" },
    snippet: {
      title: "stale leftover",
      scheduledStartTime: "2026-05-25T22:16:19Z",
    },
    contentDetails: { boundStreamId: "stream-A" },
  };
  const real = {
    id: "kn_lwgeVyNY",
    status: { lifeCycleStatus: "ready" },
    snippet: { title: "tonight's show", scheduledStartTime: hoursAgo(0) },
    contentDetails: { boundStreamId: "stream-A" },
  };

  it("ignores a months-stale event and picks the one YouTube just minted", () => {
    expect(pickUpcoming([ghost, real], NOW)?.chosen.id).toBe("kn_lwgeVyNY");
  });

  it("flags the shared stream key when both are bound to the same encoder", () => {
    // Both fresh and both scheduled for later, so both survive the staleness filter, neither is
    // an auto-start mint, and the ambiguity is real.
    const alsoFresh = {
      ...ghost,
      snippet: { ...ghost.snippet, scheduledStartTime: hoursAhead(1) },
    };
    const tonight = {
      ...real,
      snippet: { ...real.snippet, scheduledStartTime: hoursAhead(3) },
    };
    const conflict = pickUpcoming([alsoFresh, tonight], NOW)?.conflict;
    expect(conflict?.code).toBe("SHARED_STREAM_KEY");
    // Companion's target_conflict_message shows this sentence alone, with no remedy line. Under
    // Use the soonest (the default) it names the one that airs first, then the remedy.
    expect(conflict?.message).toMatch(/airs first when OBS starts; edits go to it\. The others start on their own at later OBS starts: delete any you will not use\.$/);
    expect(pickUpcoming([alsoFresh, tonight], NOW, null, undefined, "refuse")?.conflict?.message).toMatch(/Delete the extra ones\.$/);
    expect(conflict?.ids).toEqual(
      expect.arrayContaining(["X8tfFO-lL7w", "kn_lwgeVyNY"]),
    );
  });

  it("flags plain ambiguity when several upcoming use different stream keys", () => {
    const tonight = {
      ...real,
      snippet: { ...real.snippet, scheduledStartTime: hoursAhead(1) },
    };
    const other = {
      id: "other",
      status: { lifeCycleStatus: "ready" },
      snippet: { scheduledStartTime: hoursAhead(2) },
      contentDetails: { boundStreamId: "stream-B" },
    };
    const conflict = pickUpcoming([tonight, other], NOW)?.conflict;
    expect(conflict?.code).toBe("MULTIPLE_UPCOMING");
    // Companion's target_conflict_message shows this sentence alone, with no remedy line.
    expect(conflict?.message).toMatch(/Delete the extra ones\.$/);
  });

  it("isolates an Arabic title in the conflict message, so the quotes stay on its own side", () => {
    // Without U+2068…U+2069 around it, an RTL title pulls the surrounding quotes and punctuation
    // onto the wrong side when the banner renders.
    const arabic = "صلاة العشاء - الشيخ سعد الشهوبي";
    const tonight = {
      ...real,
      snippet: { ...real.snippet, title: arabic, scheduledStartTime: hoursAhead(1) },
    };
    const other = {
      id: "other",
      status: { lifeCycleStatus: "ready" },
      snippet: { scheduledStartTime: hoursAhead(2) },
      contentDetails: { boundStreamId: "stream-B" },
    };
    expect(pickUpcoming([tonight, other], NOW)?.conflict?.message).toContain(`“⁨${arabic}⁩”`);
  });

  it("stays quiet when the pick is the auto-start mint — that is the show, not ambiguity", () => {
    // `real` is what YouTube mints as the session begins; the operator's own scheduled event is
    // the other id. Telling them to "delete the ones you are not using" seconds before air asks
    // them to delete the real show.
    const scheduled = {
      ...ghost,
      snippet: { ...ghost.snippet, scheduledStartTime: hoursAhead(1) },
    };
    const picked = pickUpcoming([scheduled, real], NOW);
    expect(picked?.chosen.id).toBe("kn_lwgeVyNY");
    expect(picked?.conflict).toBeNull();
  });

  it("picks the freshly minted broadcast over a stray left in testing earlier today", () => {
    // Readiness used to be the first sort key, so a stray already bound to an encoder beat the
    // mint outright — the same miss the past-due rank was added to prevent.
    const strayInTesting = {
      id: "stray",
      status: { lifeCycleStatus: "testing" },
      snippet: { title: "abandoned", scheduledStartTime: hoursAgo(4) },
      contentDetails: { boundStreamId: "stream-A" },
    };
    expect(pickUpcoming([strayInTesting, real], NOW)?.chosen.id).toBe(
      "kn_lwgeVyNY",
    );
  });

  it("reports no conflict for a single upcoming broadcast", () => {
    expect(pickUpcoming([real], NOW)?.conflict).toBeNull();
  });

  it("prefers readiness inside one slot — a bound encoder beats a stub at the same time", () => {
    const stub = {
      id: "stub",
      status: { lifeCycleStatus: "created" },
      snippet: { scheduledStartTime: hoursAhead(1) },
    };
    const bound = {
      id: "bound",
      status: { lifeCycleStatus: "ready" },
      snippet: { scheduledStartTime: hoursAhead(1) },
    };
    expect(pickUpcoming([stub, bound], NOW)?.chosen.id).toBe("bound");
    expect(pickUpcoming([bound, stub], NOW)?.chosen.id).toBe("bound");
    // A few minutes apart is still one slot: readiness decides inside the tie window.
    const boundLater = { ...bound, snippet: { scheduledStartTime: hoursAhead(1.1) } };
    expect(pickUpcoming([stub, boundLater], NOW)?.chosen.id).toBe("bound");
  });

  it("does not let readiness reach past its slot — a stub due in an hour beats a bound broadcast due in five", () => {
    const stub = {
      id: "stub",
      status: { lifeCycleStatus: "created" },
      snippet: { scheduledStartTime: hoursAhead(1) },
    };
    const bound = {
      id: "bound",
      status: { lifeCycleStatus: "testing" },
      snippet: { scheduledStartTime: hoursAhead(5) },
    };
    expect(pickUpcoming([stub, bound], NOW)?.chosen.id).toBe("stub");
  });

  // Shows often start 10-30 minutes late. Tonight's show 20 minutes past its slot is the one about
  // to air; tomorrow's, inside the day horizon, must not take the target, or a Companion press
  // edits tomorrow's broadcast just as tonight's goes live.
  it("keeps tonight's show running 20 minutes late over tomorrow's, due within the day", () => {
    const late = {
      id: "late",
      status: { lifeCycleStatus: "ready" },
      snippet: { scheduledStartTime: hoursAgo(20 / 60), publishedAt: hoursAgo(5) },
      contentDetails: { boundStreamId: "stream-main", enableAutoStart: true },
    };
    const tomorrow = {
      id: "tomorrow",
      status: { lifeCycleStatus: "ready" },
      snippet: { scheduledStartTime: hoursAhead(10), publishedAt: hoursAgo(1) },
      contentDetails: { boundStreamId: "stream-main", enableAutoStart: true },
    };
    expect(pickUpcoming([tomorrow, late], NOW)?.chosen.id).toBe("late");
    expect(pickUpcoming([late, tomorrow], NOW)?.chosen.id).toBe("late");
  });

  it("drops a stub three hours overdue for the show due in an hour, ready or not", () => {
    const overdue = {
      id: "overdue",
      status: { lifeCycleStatus: "ready" },
      snippet: { scheduledStartTime: hoursAgo(3) },
    };
    const soon = {
      id: "soon",
      status: { lifeCycleStatus: "created" },
      snippet: { scheduledStartTime: hoursAhead(1) },
    };
    expect(pickUpcoming([overdue, soon], NOW)?.chosen.id).toBe("soon");
  });

  it("falls back to stale candidates when every upcoming is stale", () => {
    expect(pickUpcoming([ghost], NOW)?.chosen.id).toBe("X8tfFO-lL7w");
  });

  it("returns null for an empty list", () => {
    expect(pickUpcoming([], NOW)).toBeNull();
  });

  it("does not let a stray scheduled earlier today beat the broadcast minted for air", () => {
    // Same-day strays survive the 12h staleness filter, so ordering has to demote them: with
    // the old "earliest scheduled start" tiebreak this reproduced the go-live regression.
    const earlierToday = {
      ...ghost,
      snippet: { ...ghost.snippet, scheduledStartTime: hoursAgo(3) },
    };
    expect(pickUpcoming([earlierToday, real], NOW)?.chosen.id).toBe(
      "kn_lwgeVyNY",
    );
  });

  it("prefers the mint over a stray scheduled for later tonight", () => {
    const laterTonight = {
      ...ghost,
      snippet: { ...ghost.snippet, scheduledStartTime: hoursAhead(3) },
    };
    expect(pickUpcoming([laterTonight, real], NOW)?.chosen.id).toBe(
      "kn_lwgeVyNY",
    );
  });

  // A tester made a broadcast days ahead on the Vertical key, and "Choose automatically" moved to
  // it from the one that was about to air. Nothing in the ranking looked at how far away a start
  // was: the show had slipped a few minutes past its slot (past-due rank), or was still `created`
  // (readiness rank), and either was enough for a broadcast three days out to win.
  it("keeps the show that slipped past its slot over a broadcast days away on another key", () => {
    const willAir = {
      id: "will-air",
      status: { lifeCycleStatus: "ready" },
      snippet: { title: "tonight", scheduledStartTime: hoursAgo(0.5), publishedAt: hoursAgo(6) },
      contentDetails: { boundStreamId: "stream-main", enableAutoStart: true },
    };
    const vertical = {
      id: "vertical",
      status: { lifeCycleStatus: "ready" },
      snippet: { title: "Friday vertical", scheduledStartTime: hoursAhead(72), publishedAt: hoursAgo(0.1) },
      contentDetails: { boundStreamId: "stream-vertical", enableAutoStart: true },
    };
    expect(pickUpcoming([willAir, vertical], NOW)?.chosen.id).toBe("will-air");
    expect(pickUpcoming([vertical, willAir], NOW)?.chosen.id).toBe("will-air");
  });

  it("does not let readiness reach past the horizon: tonight's stub beats a bound broadcast days away", () => {
    const tonight = {
      id: "tonight",
      status: { lifeCycleStatus: "created" },
      snippet: { scheduledStartTime: hoursAhead(2) },
    };
    const daysAway = {
      id: "days-away",
      status: { lifeCycleStatus: "ready" },
      snippet: { scheduledStartTime: hoursAhead(72) },
      contentDetails: { boundStreamId: "stream-vertical" },
    };
    expect(pickUpcoming([daysAway, tonight], NOW)?.chosen.id).toBe("tonight");
  });

  it("past the horizon, the soonest start wins whatever its readiness", () => {
    const tomorrowNight = {
      id: "in-30h",
      status: { lifeCycleStatus: "created" },
      snippet: { scheduledStartTime: hoursAhead(30) },
    };
    const nextWeek = {
      id: "in-7d",
      status: { lifeCycleStatus: "ready" },
      snippet: { scheduledStartTime: hoursAhead(7 * 24) },
    };
    expect(pickUpcoming([nextWeek, tomorrowNight], NOW)?.chosen.id).toBe("in-30h");
  });

  it("picks the most recent among past-due candidates — just-missed beats this morning", () => {
    const thisMorning = {
      ...ghost,
      id: "morning",
      snippet: { ...ghost.snippet, scheduledStartTime: hoursAgo(8) },
    };
    const justMissed = {
      ...ghost,
      id: "just-missed",
      snippet: { ...ghost.snippet, scheduledStartTime: hoursAgo(1) },
    };
    expect(pickUpcoming([thisMorning, justMissed], NOW)?.chosen.id).toBe(
      "just-missed",
    );
  });
});

/**
 * The #106 reviews' scenarios at the target, on one evening's clock. The rule itself is
 * airOrder.ts in @app/shared (tested there minute by minute); these pin it where a press lands.
 */
describe("pickUpcoming: which broadcast goes to air", () => {
  const MIN = 60_000;
  const at = (hh: number, mm = 0) => Date.parse("2026-12-10T00:00:00.000Z") + hh * 3_600_000 + mm * MIN;
  const iso = (ms: number) => new Date(ms).toISOString();
  const stub = (id: string, start: number): youtube_v3.Schema$LiveBroadcast => ({
    id,
    status: { lifeCycleStatus: "created" },
    snippet: { title: id, scheduledStartTime: iso(start), publishedAt: iso(at(12)) },
  });
  const bound = (id: string, start: number, key = "s1", created = at(12)): youtube_v3.Schema$LiveBroadcast => ({
    id,
    status: { lifeCycleStatus: "ready" },
    snippet: { title: id, scheduledStartTime: iso(start), publishedAt: iso(created) },
    contentDetails: { boundStreamId: key, enableAutoStart: true },
  });
  /** The pick with s1 the default key and the default 30-minute tie window, unless said otherwise. */
  const pick = (
    items: youtube_v3.Schema$LiveBroadcast[],
    now: number,
    defaultKey: string | null = "s1",
    windowMs: number = DEFAULT_TIE_WINDOW_MS,
    policy: SharedKeyPolicy = "soonest",
  ) => pickUpcoming(items, now, defaultKey, windowMs, policy)?.chosen.id;

  // On one key, closeness is the `refuse` policy's order. Under `soonest` (the default) OBS starting
  // on the key airs the earliest (judgeContest), so TEST is the target until it is 90 minutes
  // overdue: that is what would air.
  it("TEST 18:00 vs Tonight 19:00: Tonight at 18:50, TEST at 18:20, Tonight on s2 at 19:20", () => {
    const oneKey = [bound("test", at(18)), bound("tonight", at(19))];
    expect(pick(oneKey, at(18, 50), "s1", DEFAULT_TIE_WINDOW_MS, "refuse")).toBe("tonight");
    expect(pick(oneKey, at(18, 20), "s1", DEFAULT_TIE_WINDOW_MS, "refuse")).toBe("test");
    expect(pick(oneKey, at(18, 50))).toBe("test");
    expect(pick(oneKey, at(19, 30))).toBe("test");
    expect(pick(oneKey, at(19, 31))).toBe("tonight");
    for (const policy of ["soonest", "refuse"] as const) {
      expect(pick([bound("test", at(18), "s1"), bound("tonight", at(19), "s2")], at(19, 20), "s1", DEFAULT_TIE_WINDOW_MS, policy)).toBe("tonight");
    }
  });

  // The #110 second review (probe3): the shared-key banner named nothing. Under soonest it names
  // the one that airs first and says when it is late; a stale one stays named after the target
  // moves past it.
  describe("the shared-key banner under soonest", () => {
    const test = bound("test", at(18));
    const tonight = bound("tonight", at(19));
    test.snippet!.title = "TEST";
    tonight.snippet!.title = "Tonight";
    const banner = (now: number, policy: SharedKeyPolicy = "soonest") => pickUpcoming([test, tonight], now, "s1", DEFAULT_TIE_WINDOW_MS, policy)?.conflict;

    it("names TEST, late, as what airs first and where edits go", () => {
      expect(banner(at(18, 55))).toMatchObject({
        code: "SHARED_STREAM_KEY",
        message:
          "2 upcoming broadcasts share one stream key. “⁨TEST⁩” (18:00 UTC, 55 min past its start) airs first when OBS starts; edits go to it. Delete it or untick its auto-start if it is not tonight's.",
      });
      expect(banner(at(17, 30))?.message).toBe(
        "2 upcoming broadcasts share one stream key. “⁨TEST⁩” (18:00 UTC) airs first when OBS starts; edits go to it. The others start on their own at later OBS starts: delete any you will not use.",
      );
    });

    it("keeps naming TEST once it is more than 90 minutes late and the target is Tonight", () => {
      expect(banner(at(19, 31))?.message).toBe(
        "2 upcoming broadcasts share one stream key. “⁨TEST⁩” (18:00 UTC, 91 min past its start) never aired and still starts on its own on this key, so OBS may still air it before “⁨Tonight⁩”. Delete it or untick its auto-start. “⁨Tonight⁩” (19:00 UTC, 31 min past its start) is next after it; edits go to it.",
      );
    });

    // Tester report 4, item 3: the heading said "Two" whatever the count, the words said "airs
    // first when OBS starts" for a key OBS does not use, and a set-aside broadcast was counted
    // among those that start on their own.
    it("heads the banner with the real count, in words", () => {
      const third = bound("third", at(20));
      third.snippet!.title = "Third";
      const c = pickUpcoming([test, tonight, third], at(17, 30), "s1")?.conflict;
      expect(c?.heading).toBe("Three broadcasts share your stream key");
      expect(c?.message).toMatch(/^3 upcoming broadcasts share one stream key\./);
      expect(banner(at(17, 30))?.heading).toBe("Two broadcasts share your stream key");
    });

    // Tester report 4, item 6: on Presets and Schedule, with no list read, the banner named bare ids.
    it("carries the title of each broadcast it names", () => {
      expect(banner(at(17, 30))?.titles).toEqual({ test: "TEST", tonight: "Tonight" });
    });

    it("does not say OBS for a key that is not the encoder's", () => {
      const c = pickUpcoming([test, tonight], at(17, 30), "s-main")?.conflict;
      expect(c?.heading).toBe("Two broadcasts share a stream key other than the encoder's");
      expect(c?.message).not.toMatch(/OBS/);
      expect(c?.message).toContain("airs first when an encoder starts on that key");
    });

    it("does not count a set-aside broadcast among the ones that start on their own", () => {
      const parked = bound("parked", at(20));
      parked.snippet!.title = "Parked";
      parked.contentDetails!.enableAutoStart = false;
      const c = pickUpcoming([test, parked], at(17, 30), "s1")?.conflict;
      expect(c?.message).not.toMatch(/The others start on their own/);
      expect(c?.message).toContain("“⁨Parked⁩” has auto-start off: it does not air when OBS starts.");
    });

    it("keeps the plain words under refuse", () => {
      expect(banner(at(18, 55), "refuse")?.message).toBe(
        "2 upcoming broadcasts share one stream key. Only one will air, and edits may go to the other. Delete the extra ones.",
      );
    });
  });

  it("leaves a broadcast set aside (auto-start off) out of the soonest on its key", () => {
    const parked = { ...bound("lecture", at(9)), contentDetails: { boundStreamId: "s1", enableAutoStart: false } };
    expect(pick([parked, bound("prayer", at(9, 30))], at(9, 20))).toBe("prayer");
    expect(pick([bound("lecture", at(9)), bound("prayer", at(9, 30))], at(9, 20))).toBe("lecture");
  });

  it("unbound tonight 20:00 vs bound tomorrow 19:00: tonight to 21:29, tomorrow at 21:31", () => {
    const items = [stub("tonight", at(20)), bound("tomorrow", at(20 + 23))];
    for (const now of [at(20, 1), at(20, 30), at(21, 29)]) expect(pick(items, now), iso(now)).toBe("tonight");
    expect(pick(items, at(21, 31))).toBe("tomorrow");
  });

  it("keeps the bound 20:00 show over a 19:50 stub at every minute from 17:00 to 20:00", () => {
    const items = [stub("stub", at(19, 50)), bound("show", at(20))];
    for (let now = at(17); now <= at(20); now += MIN) {
      expect(pick(items, now), iso(now)).toBe("show");
      expect(pick([...items].reverse(), now), iso(now)).toBe("show");
    }
  });

  // 16 minutes apart is inside the default 30-minute window: the bound show wins from 17:00.
  it("stub 19:44 vs show 20:00: the show at every minute from 17:00 to 20:00 (30-minute window)", () => {
    const items = [stub("stub", at(19, 44)), bound("show", at(20))];
    for (let now = at(17); now <= at(20); now += MIN) expect(pick(items, now), iso(now)).toBe("show");
  });

  it("stub 19:44 vs show 20:00 at 15 minutes: the stub at 17:00 (16 minutes apart), the show at 19:46", () => {
    const items = [stub("stub", at(19, 44)), bound("show", at(20))];
    expect(pick(items, at(17), "s1", 15 * MIN)).toBe("stub");
    expect(pick(items, at(19, 46), "s1", 15 * MIN)).toBe("show");
  });

  it("ranks a stub three hours overdue below the bound show at +4 h", () => {
    expect(pick([stub("overdue", at(17)), bound("show", at(24))], at(20))).toBe("show");
  });

  // Main, on the default key, holds the slot until 20:30 + window/2: 20:45 at 30 minutes. At 20:50
  // only a 45- or 60-minute window still counts the two as one slot.
  it("main 20:00 on the default key vs vertical 21:00 on s2: main at 20:30 and 20:45, vertical at 20:46 and 20:50", () => {
    const items = [bound("main", at(20), "s1"), bound("vertical", at(21), "s2")];
    expect(pick(items, at(20, 30))).toBe("main");
    expect(pick(items, at(20, 45))).toBe("main");
    expect(pick(items, at(20, 46))).toBe("vertical");
    expect(pick(items, at(20, 50))).toBe("vertical");
    expect(pick(items, at(20, 50), "s1", 45 * MIN)).toBe("main");
    expect(pick(items, at(20, 50), "s1", 60 * MIN)).toBe("main");
  });

  it("the closer of a bound prepare-for-now from 6 h ago and tomorrow's", () => {
    expect(pick([bound("six-ago", at(14)), bound("tomorrow", at(20 + 18))], at(20))).toBe("six-ago");
    expect(pick([bound("six-ago", at(14)), bound("soon", at(24))], at(20))).toBe("soon");
  });

  // The tester's original case: "Choose automatically" moved from tonight's show, slipped past its
  // slot or still `created`, to a broadcast three days ahead on the Vertical key.
  it("keeps tonight's show, late or still created, over a ready broadcast three days ahead", () => {
    const far = bound("vertical", at(20 + 72), "s2");
    for (const tonight of [bound("tonight", at(19, 40)), stub("tonight", at(19, 40)), stub("tonight", at(21))]) {
      expect(pick([far, tonight], at(20))).toBe("tonight");
      expect(pick([tonight, far], at(20))).toBe("tonight");
    }
  });

  // Main on s1 prepared at 15:00 and Vertical on s2 prepared at 19:58, both for 20:00. The mint
  // was computed for the target and not for the readout, so for five minutes they disagreed.
  it("names the same broadcast as the prepared readout after a last-minute prepare, minute by minute", () => {
    const main = bound("main", at(20), "s1", at(15));
    const vertical = bound("vertical", at(20), "s2", at(19, 58));
    const record = (b: youtube_v3.Schema$LiveBroadcast) => ({
      id: b.id!,
      title: b.id!,
      privacyStatus: "unlisted" as const,
      scheduledStartTime: b.snippet!.scheduledStartTime!,
      streamId: b.contentDetails!.boundStreamId!,
      watchUrl: `https://youtu.be/${b.id}`,
      createdAt: b.snippet!.publishedAt!,
      presetId: null,
      airedAt: null,
      retiredAt: null,
      retiredReason: null,
      intendedStreamId: b.contentDetails!.boundStreamId!,
    });
    for (let now = at(19, 58); now <= at(20, 3); now += MIN) {
      const target = pick([main, vertical], now);
      expect(target, iso(now)).toBe("vertical");
      expect(summarizePrepared([record(main), record(vertical)], now, "s1").id, iso(now)).toBe(target);
    }
    expect(pick([main, vertical], at(20, 4))).toBe("main");
    expect(summarizePrepared([record(main), record(vertical)], at(20, 4), "s1").id).toBe("main");
  });

  it("reaches resolveTarget with the default key the caller passes", async () => {
    const items = [bound("main", at(20), "s1"), bound("vertical", at(21), "s2")];
    const yt = fakeYt({ upcoming: items });
    expect((await resolveTarget(yt, at(20, 30), null, undefined, "s1")).id).toBe("main");
    expect((await resolveTarget(yt, at(20, 30), null, undefined, "s2")).id).toBe("vertical");
  });

  it("reaches resolveTarget with the tie window the caller passes, and the pin's fallback too", async () => {
    const items = [bound("main", at(20), "s1"), bound("vertical", at(21), "s2")];
    expect((await resolveTarget(fakeYt({ upcoming: items }), at(20, 50), null, undefined, "s1", 15 * MIN)).id).toBe("vertical");
    expect((await resolveTarget(fakeYt({ upcoming: items }), at(20, 50), null, undefined, "s1", 45 * MIN)).id).toBe("main");
    // A pin whose broadcast is gone falls back to the same ranking, window included.
    expect((await resolveTarget(fakeYt({ upcoming: items }), at(20, 50), "gone", undefined, "s1", 45 * MIN)).id).toBe(
      "main",
    );
  });

  // The readout, the target and the public-press check (namedBy, through the readout) rank with one
  // window. For each window Settings offers, every minute of an evening with a stub, two bound
  // shows on different keys and a late one: the readout names what the target names.
  it.each(TIE_WINDOW_MINUTES.map((m) => [m]))(
    "names the same broadcast as the prepared readout at every minute with a %i-minute window",
    (minutesWide) => {
      const windowMs = tieWindowMs({ tieWindowMinutes: minutesWide });
      const evening = [
        bound("early", at(18, 40), "s2", at(9)),
        bound("main", at(20), "s1", at(10)),
        bound("vertical", at(20, 40), "s2", at(11)),
        bound("late", at(21, 25), "s2", at(12, 30)),
      ];
      const records = evening.map((b) => ({
        id: b.id!,
        title: b.id!,
        privacyStatus: "unlisted" as const,
        scheduledStartTime: b.snippet!.scheduledStartTime!,
        streamId: b.contentDetails!.boundStreamId!,
        watchUrl: `https://youtu.be/${b.id}`,
        createdAt: b.snippet!.publishedAt!,
        presetId: null,
        airedAt: null,
        retiredAt: null,
        retiredReason: null,
        intendedStreamId: b.contentDetails!.boundStreamId!,
      }));
      const winners = new Set<string>();
      for (let now = at(18); now <= at(22); now += MIN) {
        const target = pick(evening, now, "s1", windowMs);
        expect(summarizePrepared(records, now, "s1", windowMs).id, iso(now)).toBe(target);
        winners.add(target!);
      }
      // The target hands over during the evening, so the agreement is checked across handovers.
      expect(winners.size).toBeGreaterThanOrEqual(3);
    },
  );
});

/**
 * The wrong-container bug with Studio open: liveBroadcasts.list defaults to 5 results per page
 * and does not put the broadcast going to air first, so on a channel carrying a pile of strays
 * the real target never reached pickUpcoming at all.
 */
/**
 * The pin is the operator's answer to the question every ranking rule above is guessing at. It
 * beats the guess outright while it holds, and says so loudly when it stops holding.
 */
describe("resolveTarget with a pinned target", () => {
  const mine = {
    id: "mine",
    status: { lifeCycleStatus: "created" },
    snippet: {
      title: "tonight",
      scheduledStartTime: hoursAhead(4),
      publishedAt: hoursAgo(1),
    },
  };
  const strayThatWouldWin = {
    id: "stray",
    status: { lifeCycleStatus: "testing" },
    snippet: {
      title: "stray",
      scheduledStartTime: hoursAgo(0.01),
      publishedAt: hoursAgo(0.01),
    },
  };

  it("edits the pinned broadcast even when the picker would choose another", async () => {
    const yt = fakeYt({ upcoming: [strayThatWouldWin, mine] });
    // Sanity: unpinned, the mint-shaped stray wins.
    expect((await resolveTarget(yt, NOW)).id).toBe("stray");
    expect((await resolveTarget(yt, NOW, "mine")).id).toBe("mine");
  });

  it("reports no conflict for a pinned target — strays are only ambiguous when guessing", async () => {
    // Two plain scheduled events, neither mint-shaped, so the unpinned path genuinely cannot
    // tell them apart and says so. Pinning one removes the question rather than the strays.
    const other = {
      ...mine,
      id: "other",
      snippet: { ...mine.snippet, title: "other" },
    };
    const yt = fakeYt({ upcoming: [other, mine] });
    expect((await resolveTarget(yt, NOW)).conflict?.code).toBe(
      "MULTIPLE_UPCOMING",
    );
    expect((await resolveTarget(yt, NOW, "mine")).conflict).toBeNull();
  });

  it("still yields to a live broadcast — the encoder decides what is on air, not the pin", async () => {
    const yt = fakeYt({ active: [{ id: "airing" }], upcoming: [mine] });
    expect(await resolveTarget(yt, NOW, "mine")).toMatchObject({
      id: "airing",
      isLive: true,
    });
  });

  it("falls back to the picker and says the pin is gone when it no longer exists", async () => {
    const yt = fakeYt({ upcoming: [strayThatWouldWin] });
    const resolved = await resolveTarget(yt, NOW, "deleted");
    expect(resolved.id).toBe("stray");
    expect(resolved.conflict?.code).toBe("PINNED_TARGET_GONE");
    expect(resolved.conflict?.ids).toContain("deleted");
    expect(resolved.conflict?.message).toMatch(/Choose another on the Broadcasts page/);
  });

  it("does not go looking for a persistent broadcast when the pin is gone and nothing is upcoming", async () => {
    const queries: youtube_v3.Params$Resource$Livebroadcasts$List[] = [];
    const yt = fakeYt({ persistent: [{ id: "persist-1" }] }, queries);
    await expect(resolveTarget(yt, NOW, "deleted")).rejects.toMatchObject({
      code: "NO_TARGET_FOUND",
    });
    expect(queries.some((q) => q.broadcastType === "persistent")).toBe(false);
  });

  it("throws NO_TARGET_FOUND when the pin is gone and nothing else exists", async () => {
    await expect(
      resolveTarget(fakeYt({}), NOW, "deleted"),
    ).rejects.toMatchObject({
      code: "NO_TARGET_FOUND",
      // Companion shows this as last_error: it must name a way out that works while riding too.
      message: expect.stringMatching(/or go live/),
    });
  });

  it("still reports a shared stream key against a pinned target", async () => {
    // The one warning a pin cannot silence: the encoder feeds exactly one of two broadcasts
    // sharing a key, so pinning the wrong one sends every edit to a broadcast that never airs.
    const bound = { boundStreamId: "key-1" };
    const a = { ...mine, contentDetails: bound };
    const b = {
      ...mine,
      id: "twin",
      contentDetails: bound,
      snippet: { ...mine.snippet, title: "twin" },
    };
    const yt = fakeYt({ upcoming: [a, b] });
    const resolved = await resolveTarget(yt, NOW, "mine");
    expect(resolved.id).toBe("mine");
    expect(resolved.conflict?.code).toBe("SHARED_STREAM_KEY");
    expect(resolved.conflict?.ids).toEqual(
      expect.arrayContaining(["mine", "twin"]),
    );
  });

  it("marks a pinned broadcast that is itself the auto-start mint", async () => {
    const yt = fakeYt({ upcoming: [strayThatWouldWin] });
    expect((await resolveTarget(yt, NOW, "stray")).autoStartMint).toBe(true);
  });
});

describe("listBroadcasts paging", () => {
  /** Serves `pages` in order, recording the params of every call. */
  function pagedYt(pages: youtube_v3.Schema$LiveBroadcast[][]) {
    const calls: youtube_v3.Params$Resource$Livebroadcasts$List[] = [];
    const yt = {
      liveBroadcasts: {
        list: async (
          params: youtube_v3.Params$Resource$Livebroadcasts$List,
        ) => {
          calls.push(params);
          if (params.id) return { data: { items: [] } };
          if (params.broadcastStatus !== "upcoming")
            return { data: { items: [] } };
          const index = params.pageToken ? Number(params.pageToken) : 0;
          const last = index >= pages.length - 1;
          return {
            data: {
              items: pages[index] ?? [],
              nextPageToken: last ? null : String(index + 1),
            },
          };
        },
      },
    } as unknown as youtube_v3.Youtube;
    return { yt, calls };
  }

  const stray = (n: number) => ({
    id: `stray-${n}`,
    status: { lifeCycleStatus: "ready" },
    snippet: { scheduledStartTime: hoursAhead(6), publishedAt: hoursAgo(50) },
  });
  const minted = {
    id: "minted",
    status: { lifeCycleStatus: "ready" },
    snippet: {
      scheduledStartTime: hoursAgo(0.01),
      publishedAt: hoursAgo(0.01),
    },
  };

  it("asks for a full page instead of YouTube's default of 5", async () => {
    const { yt, calls } = pagedYt([[minted]]);
    await resolveTarget(yt, NOW);
    expect(calls.every((c) => c.maxResults === 50)).toBe(true);
  });

  it("follows nextPageToken, so a target beyond page 1 is still a candidate", async () => {
    const { yt } = pagedYt([
      [stray(1), stray(2)],
      [stray(3), minted],
    ]);
    expect((await resolveTarget(yt, NOW)).id).toBe("minted");
  });

  it("stops after 4 pages rather than walking a channel of strays forever", async () => {
    const { yt, calls } = pagedYt(
      Array.from({ length: 12 }, (_, n) => [stray(n)]),
    );
    await resolveTarget(yt, NOW);
    const upcomingCalls = calls.filter((c) => c.broadcastStatus === "upcoming");
    expect(upcomingCalls).toHaveLength(4);
  });
});

describe("getBroadcast", () => {
  it("returns the single item for the id", async () => {
    const yt = fakeYt({ byId: [{ id: "v1", snippet: { title: "Hi" } }] });
    expect((await getBroadcast(yt, "v1")).id).toBe("v1");
  });

  it("throws NO_TARGET_FOUND when the id is absent", async () => {
    await expect(
      getBroadcast(fakeYt({ byId: [] }), "gone"),
    ).rejects.toMatchObject({
      code: "NO_TARGET_FOUND",
    });
  });
});

describe("toStatus", () => {
  it("reads title and privacy, and treats a live lifecycle as live", () => {
    expect(
      toStatus({
        id: "b1",
        snippet: { title: "Show" },
        status: { privacyStatus: "public", lifeCycleStatus: "live" },
      }),
    ).toEqual({ broadcastId: "b1", title: "Show", privacyStatus: "public", isLive: true });
  });

  // The id is what a watch link is built from (issue 065): "public and live" says a player may
  // be embedded, and says nothing about which video to embed.
  it("carries the broadcast id, so a surface can link to the video it describes", () => {
    expect(toStatus({ id: "abc123" }).broadcastId).toBe("abc123");
  });

  it("treats liveStarting as live", () => {
    expect(
      toStatus({ status: { lifeCycleStatus: "liveStarting" } }).isLive,
    ).toBe(true);
  });

  it("treats a ready (not-yet-live) broadcast as not live, defaulting missing fields to null", () => {
    expect(toStatus({ status: { lifeCycleStatus: "ready" } })).toEqual({
      broadcastId: null,
      title: null,
      privacyStatus: null,
      isLive: false,
    });
  });
});

describe("applyPlan (issue 056 — one guarded write path)", () => {
  const current = {
    id: "b1",
    snippet: { title: "Old", description: "Keep me" },
    status: { privacyStatus: "unlisted" },
    contentDetails: {
      boundStreamId: "s1",
      monitorStream: { enableMonitorStream: true, broadcastStreamDelayMs: 0 },
      enableAutoStart: true,
    },
  };

  function updateRecordingYt() {
    const bodies: unknown[] = [];
    const yt = {
      liveBroadcasts: {
        update: async (p: { requestBody?: unknown }) => {
          bodies.push(p.requestBody);
          return { data: {} };
        },
      },
    } as unknown as youtube_v3.Youtube;
    return { yt, bodies };
  }

  it("sends the merged resource with every un-owned field intact", async () => {
    const plan = resolve(current, { title: "New" }, {
      defaultCategory: null,
      defaultStreamBoundId: null,
    });
    const { yt, bodies } = updateRecordingYt();
    await applyPlan(yt, plan);

    expect(bodies[0]).toEqual({
      ...current,
      snippet: { title: "New", description: "Keep me" },
    });
  });

  it("refuses a plan whose merged broadcast lost a field", async () => {
    const plan = resolve(current, { title: "New" }, {
      defaultCategory: null,
      defaultStreamBoundId: null,
    });
    delete (plan.broadcast.contentDetails as Record<string, unknown>).enableAutoStart;

    const { yt, bodies } = updateRecordingYt();
    await expect(applyPlan(yt, plan)).rejects.toThrow(/enableAutoStart/);
    expect(bodies).toHaveLength(0);
  });
});

/**
 * Category through the guarded broadcast write (PRD-18), with the 50-unit video write kept as the
 * fallback until an unlisted live check confirms YouTube takes the field.
 */
describe("applyPlan — category on the broadcast", () => {
  const current = {
    id: "b1",
    snippet: { title: "Old", description: "Keep me", scheduledStartTime: "2026-12-06T19:00:00Z" },
    status: { privacyStatus: "unlisted" },
    contentDetails: {
      boundStreamId: "s1",
      monitorStream: { enableMonitorStream: false, broadcastStreamDelayMs: 0 },
      enableAutoStart: true,
    },
  };

  /** `answer` decides what YouTube's update reply carries; `refuse` rejects a body naming categoryId. */
  function fakeYt(opts: { answer: "echo" | "empty"; refuseCategory?: boolean }) {
    const updates: any[] = [];
    const videoUpdates: any[] = [];
    const yt = {
      liveBroadcasts: {
        update: async (p: { requestBody?: any }) => {
          updates.push(p.requestBody);
          if (opts.refuseCategory && p.requestBody?.snippet?.categoryId !== undefined) {
            throw Object.assign(new Error('Unknown name "categoryId" at \'resource.snippet\''), {
              response: { status: 400, data: { error: { errors: [{ reason: "badRequest" }] } } },
            });
          }
          return { data: opts.answer === "echo" ? p.requestBody : {} };
        },
      },
      videos: {
        list: async () => ({ data: { items: [{ snippet: { title: "New", categoryId: "24" } }] } }),
        update: async (p: { requestBody?: any }) => {
          videoUpdates.push(p.requestBody);
          return { data: {} };
        },
      },
    } as unknown as youtube_v3.Youtube;
    return { yt, updates, videoUpdates };
  }

  const plan = () =>
    resolve(current, { title: "New", category: "27" }, { defaultCategory: null, defaultStreamBoundId: null });

  it("sends the category in the broadcast write and spends no video write when YouTube's answer carries it", async () => {
    const { yt, updates, videoUpdates } = fakeYt({ answer: "echo" });
    await applyPlan(yt, plan());
    expect(updates).toHaveLength(1);
    expect(updates[0].snippet).toMatchObject({ title: "New", description: "Keep me", categoryId: "27" });
    expect(videoUpdates).toHaveLength(0);
  });

  it("falls back to the video write when YouTube's answer does not carry the category", async () => {
    const { yt, videoUpdates } = fakeYt({ answer: "empty" });
    await applyPlan(yt, plan());
    expect(videoUpdates).toHaveLength(1);
    expect(videoUpdates[0]).toMatchObject({ id: "b1", snippet: { categoryId: "27" } });
  });

  it("retries the broadcast write without the category when YouTube refuses that field, then sets it on the video", async () => {
    const { yt, updates, videoUpdates } = fakeYt({ answer: "echo", refuseCategory: true });
    await applyPlan(yt, plan());
    // The refused write changed nothing; the retry is the write exactly as it was before PRD-18.
    expect(updates).toHaveLength(2);
    expect(updates[1].snippet).not.toHaveProperty("categoryId");
    expect(updates[1].snippet.title).toBe("New");
    expect(videoUpdates[0]).toMatchObject({ id: "b1", snippet: { categoryId: "27" } });
  });

  it("leaves the category alone when none was resolved", async () => {
    const { yt, updates, videoUpdates } = fakeYt({ answer: "empty" });
    await applyPlan(
      yt,
      resolve(current, { title: "New" }, { defaultCategory: null, defaultStreamBoundId: null }),
    );
    expect(updates[0].snippet).not.toHaveProperty("categoryId");
    expect(videoUpdates).toHaveLength(0);
  });
});
