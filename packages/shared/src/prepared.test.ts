import { describe, expect, it } from "vitest";
import type { PreparedBroadcast } from "./schema.js";
import { RETIRE_GRACE_MS, summarizePrepared } from "./prepared.js";

const NOW = Date.parse("2026-09-03T18:00:00.000Z");

function record(over: Partial<PreparedBroadcast> = {}): PreparedBroadcast {
  return {
    id: "b1",
    title: "Friday night",
    privacyStatus: "unlisted",
    scheduledStartTime: "2026-09-03T19:00:00.000Z",
    streamId: "stream-9",
    watchUrl: "https://www.youtube.com/watch?v=b1",
    createdAt: "2026-09-03T17:00:00.000Z",
    presetId: "friday",
    airedAt: null,
    retiredAt: null,
    retiredReason: null,
    intendedStreamId: null,
    ...over,
  };
}

describe("summarizePrepared (issue 063)", () => {
  it("says nothing is prepared when the app has created nothing", () => {
    const readout = summarizePrepared([], NOW);
    expect(readout.state).toBe("none");
    expect(readout.id).toBeNull();
    expect(readout.watchUrl).toBeNull();
    // The words come from the glossary, so the key and the dashboard say the same thing.
    expect(readout.label).toBe("Nothing prepared");
  });

  it("says prepared and bound when the record carries the key it is bound to", () => {
    const readout = summarizePrepared([record()], NOW);
    expect(readout.state).toBe("prepared");
    expect(readout.id).toBe("b1");
    expect(readout.title).toBe("Friday night");
    expect(readout.watchUrl).toBe("https://www.youtube.com/watch?v=b1");
    expect(readout.streamId).toBe("stream-9");
  });

  // The half-finished preparation issue 062 leaves behind on a failed bind: the broadcast exists
  // and its link works, but nothing the encoder pushes will ever reach it.
  it("distinguishes prepared but not bound from prepared and bound", () => {
    const readout = summarizePrepared([record({ streamId: null })], NOW);
    expect(readout.state).toBe("unbound");
    expect(readout.id).toBe("b1");
    expect(readout.streamId).toBeNull();
  });

  it("ignores records this app has already retired", () => {
    const retired = record({ retiredAt: "2026-09-03T17:30:00.000Z", retiredReason: "swept" });
    expect(summarizePrepared([retired], NOW).state).toBe("none");
  });

  // Once it has aired the question has moved on: the deck's on-air key answers it, and a
  // "prepared" lamp still lit through the show is one more thing reading yesterday's news.
  it("ignores records that have already been on air", () => {
    const aired = record({ airedAt: "2026-09-03T17:45:00.000Z" });
    expect(summarizePrepared([aired], NOW).state).toBe("none");
  });

  // The same window the sweep uses to call an unused broadcast a leftover (issue 064). Before it
  // passes the show is merely running late; after it, it was never going to happen.
  it("keeps a broadcast whose start has only just passed", () => {
    const late = record({ scheduledStartTime: new Date(NOW - RETIRE_GRACE_MS + 60_000).toISOString() });
    expect(summarizePrepared([late], NOW).state).toBe("prepared");
  });

  it("drops a broadcast whose start passed longer ago than the sweep's grace window", () => {
    const stale = record({
      scheduledStartTime: new Date(NOW - RETIRE_GRACE_MS - 60_000).toISOString(),
      createdAt: new Date(NOW - RETIRE_GRACE_MS - 60_000).toISOString(),
    });
    expect(summarizePrepared([stale], NOW).state).toBe("none");
  });

  // The prepare route accepts a start time in the past, and the sweep counts half a day of the
  // operator's own time before it calls such a record a leftover. If this readout aged it out on
  // the slot alone, the key would read "Nothing prepared" the instant the press succeeded — over a
  // public link standing on the channel, and inviting a second press that makes a second one.
  it("keeps a just-created broadcast whose slot was already past", () => {
    const backdated = record({
      scheduledStartTime: new Date(NOW - RETIRE_GRACE_MS - 60_000).toISOString(),
      createdAt: new Date(NOW - 1_000).toISOString(),
    });
    const readout = summarizePrepared([backdated], NOW);
    expect(readout.state).toBe("prepared");
    expect(readout.watchUrl).toBe("https://www.youtube.com/watch?v=b1");
  });

  // Mirrors planSweep, which never retires a record it cannot date: a broadcast with no usable
  // start time is one nothing says the time of, so nothing can call it a leftover either.
  it("keeps an undated record standing however old it is", () => {
    const old = record({
      scheduledStartTime: null,
      createdAt: new Date(NOW - RETIRE_GRACE_MS * 10).toISOString(),
    });
    expect(summarizePrepared([old], NOW).state).toBe("prepared");
  });

  it("reports the soonest standing broadcast when several are prepared", () => {
    const tonight = record({ id: "tonight", scheduledStartTime: "2026-09-03T19:00:00.000Z" });
    const nextWeek = record({ id: "next-week", scheduledStartTime: "2026-09-10T19:00:00.000Z" });
    expect(summarizePrepared([nextWeek, tonight], NOW).id).toBe("tonight");
  });

  // An unbound one still ahead of a bound one is the honest answer: it is the next thing to air,
  // and it is the one that will not receive the encoder.
  it("does not prefer a bound broadcast over a sooner unbound one", () => {
    const soonUnbound = record({ id: "soon", streamId: null, scheduledStartTime: "2026-09-03T19:00:00.000Z" });
    const laterBound = record({ id: "later", scheduledStartTime: "2026-09-03T21:00:00.000Z" });
    const readout = summarizePrepared([laterBound, soonUnbound], NOW);
    expect(readout.id).toBe("soon");
    expect(readout.state).toBe("unbound");
  });

  // Same ordering as the target (pickUpcoming): closest to now, so a show running late is still
  // the one reported, not tomorrow's.
  it("reports tonight's show running 20 minutes late over tomorrow's", () => {
    const late = record({ id: "late", scheduledStartTime: "2026-09-03T17:40:00.000Z" });
    const tomorrow = record({ id: "tomorrow", scheduledStartTime: "2026-09-04T04:00:00.000Z" });
    expect(summarizePrepared([tomorrow, late], NOW).id).toBe("late");
  });

  it("reports the show due in an hour over one three hours overdue", () => {
    const overdue = record({ id: "overdue", scheduledStartTime: "2026-09-03T15:00:00.000Z" });
    const soon = record({ id: "soon", scheduledStartTime: "2026-09-03T19:00:00.000Z" });
    expect(summarizePrepared([overdue, soon], NOW).id).toBe("soon");
  });

  // A tester made a broadcast days ahead on the Vertical key. The panel went green and said it was
  // "on the key the encoder uses": it only checked that the record had *a* key. Comparing with the
  // default key instead turned a broadcast made on purpose for the Vertical key yellow. The record
  // now keeps the key the press asked for, and only a bind that landed elsewhere is yellow.
  describe("checks the bound key against the key it was prepared for", () => {
    it("is prepared when the broadcast is bound to the key it was made for, and that is the encoder's", () => {
      for (const def of ["stream-main", null]) {
        const readout = summarizePrepared([record({ streamId: "stream-main", intendedStreamId: "stream-main" })], NOW, def);
        expect(readout.state).toBe("prepared");
        expect(readout.keyColor).toBe("Green");
      }
    });

    it("says another key when the bind landed on a key other than the one asked for", () => {
      const readout = summarizePrepared(
        [record({ streamId: "stream-vertical", intendedStreamId: "stream-main" })],
        NOW,
        "stream-main",
      );
      expect(readout.state).toBe("otherKey");
      expect(readout.keyColor).toBe("Yellow");
      expect(readout.label).toBe("Prepared, on another key");
      expect(readout.streamId).toBe("stream-vertical");
    });

    it("is unbound, not another key, when the bind landed on no key", () => {
      const readout = summarizePrepared([record({ streamId: null, intendedStreamId: "stream-main" })], NOW);
      expect(readout.state).toBe("unbound");
    });

    it("trusts a record from before the intended key was kept: prepared, with no default to check", () => {
      const readout = summarizePrepared([record({ streamId: "stream-vertical" })], NOW);
      expect(readout.state).toBe("prepared");
    });

    it("never calls a broadcast days away tonight's", () => {
      const nextWeek = record({ scheduledStartTime: "2026-09-10T19:00:00.000Z", streamId: "stream-main" });
      expect(summarizePrepared([nextWeek], NOW, "stream-main").meaning).not.toMatch(/tonight/i);
    });
  });

  // Tester report 4, item 3: a broadcast 200 h away on `stream-backup` read green "Nothing to do.
  // Start the encoder when it is time" while the air readout said a public broadcast on the
  // encoder's key would air. Green now means the encoder, started on its key, reaches this one.
  describe("checks the encoder's key and what airs first", () => {
    const backup = () =>
      record({
        id: "backup",
        title: "Backup test",
        streamId: "stream-backup",
        intendedStreamId: "stream-backup",
        scheduledStartTime: new Date(NOW + 200 * 3_600_000).toISOString(),
      });
    const willAir = (id: string, title: string) => ({ state: "will-air" as const, id, title });

    it("is not green when the broadcast is on a key other than the default", () => {
      const readout = summarizePrepared([backup()], NOW, "stream-main");
      expect(readout.state).toBe("notEncoderKey");
      expect(readout.keyColor).not.toBe("Green");
      expect(readout.label).toBe("Prepared, not on the encoder's key");
      expect(readout.remedy).not.toMatch(/Nothing to do/);
      expect(readout.airsFirst).toBeNull();
    });

    it("names the broadcast that airs first when the encoder starts, when it is not this one", () => {
      const readout = summarizePrepared([backup()], NOW, "stream-main", undefined, undefined, null, willAir("pub", "Sunday public"));
      expect(readout.state).toBe("airsFirst");
      expect(readout.keyColor).toBe("Yellow");
      expect(readout.airsFirst).toEqual({ id: "pub", title: "Sunday public", onAir: false });
      expect(readout.meaning).toContain("“\u2068Sunday public\u2069” airs first when the encoder starts");
      expect(readout.meaning).toMatch(/another key than the encoder's/);
    });

    it("says on air rather than airs first when the other one is already live", () => {
      const readout = summarizePrepared([backup()], NOW, "stream-main", undefined, undefined, null, {
        state: "on-air",
        id: "pub",
        title: "Sunday public",
      });
      expect(readout.state).toBe("airsFirst");
      expect(readout.airsFirst?.onAir).toBe(true);
      expect(readout.meaning).toContain("is on air on the encoder's key");
    });

    // The owner's normal evening: a lecture at 9 and a prayer at 10, both prepared on the default
    // key. YouTube airs the soonest (sharedKeyPolicy "soonest"), so 9:00 is green, and 10:00 is
    // not a fault merely because 9:00 airs first.
    describe("two shows on the default key (the owner's workflow)", () => {
      const at = (hh: number) => new Date(Date.parse("2026-09-03T00:00:00.000Z") + hh * 3_600_000).toISOString();
      const lecture = record({ id: "lecture", title: "Lecture", streamId: "stream-main", intendedStreamId: "stream-main", scheduledStartTime: at(21) });
      const prayer = record({ id: "prayer", title: "Prayer", streamId: "stream-main", intendedStreamId: "stream-main", scheduledStartTime: at(22) });

      it("reads the 9:00 green whether the air readout names it or calls the key contested", () => {
        for (const air of [willAir("lecture", "Lecture"), { state: "contested" as const, id: null, title: null }, null]) {
          const readout = summarizePrepared([lecture, prayer], NOW, "stream-main", undefined, undefined, null, air);
          expect(readout.id).toBe("lecture");
          expect(readout.state).toBe("prepared");
          expect(readout.keyColor).toBe("Green");
        }
      });

      // Review of #118: a separate green state greyed every Companion button keyed to "prepared"
      // (a preset placed before 2.14.0, an older module, a custom button) every evening during the
      // lecture. The state stays "prepared"; the other broadcast rides in `airsFirst`.
      it("keeps the 10:00 \"prepared\" and green during the 9:00 lecture, naming the lecture", () => {
        const onAir = { state: "on-air" as const, id: "lecture", title: "Lecture" };
        const readout = summarizePrepared([prayer], NOW, "stream-main", undefined, undefined, null, onAir);
        expect(readout.state).toBe("prepared");
        expect(readout.keyColor).toBe("Green");
        expect(readout.label).toBe("Prepared and bound");
        expect(readout.airsFirst).toEqual({ id: "lecture", title: "Lecture", onAir: true });
        expect(readout.meaning).toMatch(/is on air on the encoder's key/);
        expect(readout.meaning).toMatch(/airs after it/);
      });

      // Review 2 of #118, item 1: the lecture on air is not "the next broadcast prepared", stamped
      // or not: the refresh stamps it, but the readout must not wait for that write.
      it("skips the broadcast on air, even before its record is stamped", () => {
        const readout = summarizePrepared([lecture, prayer], NOW, "stream-main", undefined, undefined, null, {
          state: "on-air",
          id: "lecture",
          title: "Lecture",
        });
        expect(readout).toMatchObject({ id: "prayer", state: "prepared", keyColor: "Green" });
        expect(readout.airsFirst).toEqual({ id: "lecture", title: "Lecture", onAir: true });
      });

      // Review 2 of #118, item 3: ours on the default key with auto-start on would be a second
      // contender (contested). "Will air" naming another means our record is stale.
      it("is yellow, and says so plainly, when YouTube's list names another to air and not ours", () => {
        const readout = summarizePrepared([prayer], NOW, "stream-main", undefined, undefined, null, willAir("studio", "Studio stream"));
        expect(readout.state).toBe("airsFirst");
        expect(readout.keyColor).toBe("Yellow");
        expect(readout.airsFirst).toEqual({ id: "studio", title: "Studio stream", onAir: false });
        expect(readout.meaning).toMatch(/YouTube's list shows/);
        expect(readout.meaning).toMatch(/Refresh, or check it in YouTube Studio/);
        expect(readout.meaning).not.toMatch(/airs after/);
      });

      // Review of #118, item 3: set aside (auto-start off), the 10:00 does not start with the
      // encoder at all; the one air names does.
      it("is yellow when the prepared one is set aside and air names another", () => {
        const readout = summarizePrepared([prayer], NOW, "stream-main", undefined, undefined, ["prayer"], willAir("studio", "Studio stream"));
        expect(readout.state).toBe("airsFirst");
        expect(readout.keyColor).toBe("Yellow");
        expect(readout.airsFirst).toEqual({ id: "studio", title: "Studio stream", onAir: false });
        expect(readout.meaning).toMatch(/auto-start off/);
      });

      // Review of #118, item 11: a contested key, with a Studio leftover due before the prepared
      // show. Under "soonest" the leftover airs first (orderForAir's own rule), so not green.
      describe("on a contested key", () => {
        const leftover = (id: string, hh: number, autoStart = true) => ({
          id,
          title: `Studio ${id}`,
          privacyStatus: "public",
          autoStart,
          scheduledStartTime: at(hh) as string | null,
        });
        const contested = (...leftovers: ReturnType<typeof leftover>[]) => ({ state: "contested" as const, id: null, title: null, leftovers });

        it("is yellow when an earlier leftover with auto-start on airs first, naming it", () => {
          const readout = summarizePrepared([lecture], NOW, "stream-main", undefined, undefined, null, contested(leftover("early", 20)));
          expect(readout.state).toBe("airsFirst");
          expect(readout.keyColor).toBe("Yellow");
          expect(readout.airsFirst).toEqual({ id: "early", title: "Studio early", onAir: false });
          expect(readout.meaning).toMatch(/earlier on the same key/);
        });

        it("stays green when the prepared show is the soonest, or the earlier leftover does not auto-start", () => {
          for (const air of [contested(leftover("late", 23)), contested(leftover("early", 20, false)), contested()]) {
            const readout = summarizePrepared([lecture, prayer], NOW, "stream-main", undefined, undefined, null, air);
            expect(readout.state).toBe("prepared");
            expect(readout.airsFirst).toBeNull();
          }
        });

        // Review 2 of #118, item 2: a leftover read as YouTube's fresh mint (no creation time) jumped
        // the queue: ours at 21:00, a leftover at 21:03, and at 21:00 the panel read "due earlier".
        it("does not read a leftover starting a few minutes after ours as a fresh mint", () => {
          const soon = { ...leftover("soon", 21), scheduledStartTime: new Date(Date.parse(at(21)) + 3 * 60_000).toISOString() };
          const nine = Date.parse(at(21));
          const readout = summarizePrepared([lecture], nine, "stream-main", undefined, undefined, null, contested(soon));
          expect(readout).toMatchObject({ id: "lecture", state: "prepared", airsFirst: null });
        });

        // Review 2 of #118, item 4: YouTube airs the soonest on the key whatever the app's own
        // policy for presses, so the contested ranking goes by start time under `refuse` too.
        it("ranks by start time under refuse too: no false green, no false yellow", () => {
          const ours = Date.parse(at(21));
          const min = (m: number) => new Date(ours + m * 60_000).toISOString();
          const lo = (id: string, m: number) => ({ ...leftover(id, 21), scheduledStartTime: min(m) });
          // Now 20:55; a leftover due 20:20 (35 minutes late) is earlier than ours: yellow, though
          // ours is closer to now.
          const early = summarizePrepared([lecture], ours - 5 * 60_000, "stream-main", undefined, "refuse", null, contested(lo("early", -40)));
          expect(early).toMatchObject({ state: "airsFirst", airsFirst: { id: "early" } });
          // Now 21:20; a leftover due 21:30 is closer to now, but later than ours: green.
          const late = summarizePrepared([lecture], ours + 20 * 60_000, "stream-main", undefined, "refuse", null, contested(lo("late", 30)));
          expect(late).toMatchObject({ id: "lecture", state: "prepared", airsFirst: null });
        });

        it("judges an undated leftover as orderForAir does: behind the dated show", () => {
          const undated = { ...leftover("undated", 20), scheduledStartTime: null };
          expect(summarizePrepared([lecture], NOW, "stream-main", undefined, undefined, null, contested(undated)).state).toBe("prepared");
        });
      });
    });

    it("keeps the earlier faults first: unbound and a bind on the wrong key", () => {
      const air = willAir("pub", "Sunday public");
      expect(summarizePrepared([record({ streamId: null })], NOW, "stream-main", undefined, undefined, null, air).state).toBe("unbound");
      expect(
        summarizePrepared([record({ streamId: "stream-vertical", intendedStreamId: "stream-main" })], NOW, "stream-main", undefined, undefined, null, air).state,
      ).toBe("otherKey");
    });

    it("says nothing airs first when nothing is prepared", () => {
      expect(summarizePrepared([], NOW, "stream-main", undefined, undefined, null, willAir("pub", "P")).airsFirst).toBeNull();
    });
  });

  // The same rule as the target (airOrder.ts), so the readout and the next press name one
  // broadcast.
  describe("orders as the target does", () => {
    const at = (hh: number, mm = 0) => new Date(Date.parse("2026-09-03T00:00:00.000Z") + hh * 3_600_000 + mm * 60_000).toISOString();
    const now = (hh: number, mm = 0) => Date.parse(at(hh, mm));

    it("reports the bound show over a stub ten minutes before it", () => {
      const stub = record({ id: "stub", streamId: null, scheduledStartTime: at(19, 50) });
      const show = record({ id: "show", scheduledStartTime: at(20) });
      for (const t of [now(17), now(19, 45), now(19, 55), now(20)]) {
        expect(summarizePrepared([stub, show], t).id).toBe("show");
      }
    });

    // Both on one key: plain closeness under `refuse`; under `soonest` (the default) the earliest,
    // as OBS starting on the key airs it, until it is 90 minutes overdue.
    it("reports Tonight at 18:50 over a forgotten TEST due 18:00 under refuse, TEST under soonest", () => {
      const test = record({ id: "test", scheduledStartTime: at(18) });
      const tonight = record({ id: "tonight", scheduledStartTime: at(19) });
      expect(summarizePrepared([test, tonight], now(18, 50), null, undefined, "refuse").id).toBe("tonight");
      expect(summarizePrepared([test, tonight], now(18, 20), null, undefined, "refuse").id).toBe("test");
      expect(summarizePrepared([test, tonight], now(18, 50)).id).toBe("test");
      expect(summarizePrepared([test, tonight], now(18, 50), null, undefined, "soonest").id).toBe("test");
      expect(summarizePrepared([test, tonight], now(19, 31)).id).toBe("tonight");
    });

    // An unbound show a minute late lost to tomorrow's bound one, and the readout went green.
    it("reports tonight's unbound show running late, not tomorrow's bound one, until it is a leftover", () => {
      const tonight = record({ id: "tonight", streamId: null, scheduledStartTime: at(20), createdAt: at(12) });
      const tomorrow = record({ id: "tomorrow", scheduledStartTime: at(20 + 23), createdAt: at(12) });
      for (const t of [now(20, 1), now(20, 30), now(21, 29)]) {
        const readout = summarizePrepared([tonight, tomorrow], t);
        expect(readout.id).toBe("tonight");
        expect(readout.state).toBe("unbound");
        expect(readout.keyColor).toBe("Yellow");
      }
      expect(summarizePrepared([tonight, tomorrow], now(21, 31)).id).toBe("tomorrow");
    });

    it("reports the closer of a bound prepare-for-now from 6 h ago and tomorrow's", () => {
      const sixAgo = record({ id: "six-ago", scheduledStartTime: at(12), createdAt: at(11, 55) });
      expect(summarizePrepared([sixAgo, record({ id: "tomorrow", scheduledStartTime: at(18 + 18) })], now(18)).id).toBe(
        "six-ago",
      );
      expect(summarizePrepared([sixAgo, record({ id: "soon", scheduledStartTime: at(18 + 4) })], now(18)).id).toBe("soon");
    });

    it("prefers the default key between two shows about as close", () => {
      const main = record({ id: "main", streamId: "stream-main", scheduledStartTime: at(20) });
      const vertical = record({ id: "vertical", streamId: "stream-vertical", scheduledStartTime: at(21) });
      expect(summarizePrepared([main, vertical], now(20, 30), "stream-main").id).toBe("main");
      expect(summarizePrepared([main, vertical], now(20, 50), "stream-main").id).toBe("vertical");
    });

    // The mint is decided by the shared helper from the record's own creation time, as the target
    // decides it from YouTube's: a last-minute prepare is the mint on both for five minutes.
    it("reports a last-minute prepare as the mint, as the target does", () => {
      const main = record({ id: "main", streamId: "stream-main", scheduledStartTime: at(20), createdAt: at(15) });
      const vertical = record({ id: "vertical", streamId: "stream-vertical", scheduledStartTime: at(20), createdAt: at(19, 58) });
      for (let m = 58; m <= 63; m++) {
        expect(summarizePrepared([main, vertical], now(19, m), "stream-main").id).toBe("vertical");
      }
      expect(summarizePrepared([main, vertical], now(20, 4), "stream-main").id).toBe("main");
    });
  });
});
