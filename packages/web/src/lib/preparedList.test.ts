import { describe, expect, it } from "vitest";
import type { PreparedBroadcast } from "../api.js";
import { canCopyPrepared, canDeletePrepared, preparedStatus, readableStamps } from "./preparedList.js";
import { stamp } from "./broadcastList.js";

function record(over: Partial<PreparedBroadcast> = {}): PreparedBroadcast {
  return {
    id: "fake1",
    title: "خطبة الجمعة",
    privacyStatus: "public",
    scheduledStartTime: null,
    streamId: "s1",
    watchUrl: "https://www.youtube.com/watch?v=fake1",
    createdAt: "2026-12-07T10:00:00.000Z",
    presetId: null,
    airedAt: null,
    retiredAt: null,
    retiredReason: null,
    intendedStreamId: null,
    ...over,
  };
}

const now = Date.parse("2026-12-07T12:00:00.000Z");

describe("preparedStatus", () => {
  it("gives a removed broadcast's reason, or says it was removed", () => {
    expect(preparedStatus(record({ retiredAt: "2026-12-07T11:00:00.000Z" }), now)).toBe("Removed from YouTube.");
    expect(
      preparedStatus(record({ retiredAt: "2026-12-07T11:00:00.000Z", retiredReason: "Deleted by hand from the dashboard." }), now),
    ).toBe("Deleted by hand from the dashboard.");
  });

  it("says when an aired one aired", () => {
    const airedAt = "2026-12-06T17:00:00.000Z";
    expect(preparedStatus(record({ airedAt }), now)).toBe(`Aired ${stamp(airedAt)}`);
  });

  it("gives the scheduled start, or says there is none", () => {
    const start = "2026-12-07T17:00:00.000Z";
    expect(preparedStatus(record({ scheduledStartTime: start }), now)).toBe(`In 5 h · ${stamp(start)}`);
    expect(preparedStatus(record(), now)).toBe("No start time");
  });
});

describe("readableStamps", () => {
  it("turns a raw timestamp inside a reason into the day and time an operator reads", () => {
    const iso = "2026-12-05T17:00:00.000Z";
    expect(readableStamps(`Created here, never went to air, and its start time has passed. It was scheduled for ${iso}.`)).toBe(
      `Created here, never went to air, and its start time has passed. It was scheduled for ${stamp(iso)}.`,
    );
    expect(readableStamps("Removed from YouTube.")).toBe("Removed from YouTube.");
  });
});

describe("what each entry offers", () => {
  it("copies every link that still works, and deletes only what has not aired or gone", () => {
    expect(canCopyPrepared(record())).toBe(true);
    expect(canDeletePrepared(record())).toBe(true);
    const removed = record({ retiredAt: "2026-12-07T11:00:00.000Z" });
    expect(canCopyPrepared(removed)).toBe(false);
    expect(canDeletePrepared(removed)).toBe(false);
    const aired = record({ airedAt: "2026-12-06T17:00:00.000Z" });
    expect(canCopyPrepared(aired)).toBe(true);
    expect(canDeletePrepared(aired)).toBe(false);
  });
});
