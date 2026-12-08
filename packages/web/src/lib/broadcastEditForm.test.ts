import { describe, expect, it } from "vitest";
import {
  RUN_SETTINGS,
  describeEditCost,
  editCostLine,
  editDiff,
  formFrom,
  makesPublic,
  saveBlocker,
  type EditFormValues,
} from "./broadcastEditForm.js";
import type { BroadcastEditView } from "../api.js";

const view: BroadcastEditView = {
  id: "b1",
  title: "Sunday service",
  description: "the usual",
  scheduledStartTime: "2026-09-06T18:00:00.000Z",
  scheduledEndTime: null,
  privacyStatus: "public",
  lifeCycleStatus: "ready",
  boundStreamId: "s1",
  category: "22",
  categoryNote: null,
  enableAutoStart: true,
  enableAutoStop: true,
  enableDvr: true,
  enableClosedCaptions: false,
  enableEmbed: true,
  recordFromStart: true,
  enableMonitorStream: true,
  quotaUnits: 2,
};

/**
 * The form as it opens: whatever YouTube has, in the operator's own clock. Built through
 * `formFrom` rather than typed out, because a hand-written local timestamp is only right in the
 * timezone it was written in — and the diff's whole job is to compare instants, not strings.
 */
function form(over: Partial<EditFormValues> = {}): EditFormValues {
  return { ...formFrom(view), ...over };
}

describe("editDiff", () => {
  it("carries only what the operator actually changed", () => {
    const diff = editDiff(view, form({ title: "Harvest service" }));
    expect(diff).toEqual({ title: "Harvest service" });
  });

  it("is empty when nothing moved, so the form can refuse a press that writes nothing", () => {
    expect(editDiff(view, form())).toEqual({});
  });

  it("does not read a broadcast scheduled on the half-minute as a retiming of itself", () => {
    // Auto-start mints and Studio's "Stream now" leave seconds on the scheduled time; the field
    // has no seconds, so the form opens on 18:00 and once compared unequal to its own 18:00:30 —
    // a retiming, a needless write and a reordered will-air ranking, with nothing touched.
    const odd = { ...view, scheduledStartTime: "2026-09-06T18:00:30.000Z" };
    expect(editDiff(odd, formFrom(odd))).toEqual({});
  });

  it("still sends a retiming the operator actually made", () => {
    const odd = { ...view, scheduledStartTime: "2026-09-06T18:00:30.000Z" };
    const opened = formFrom(odd);
    const moved = { ...opened, startsAt: opened.startsAt.replace(/\d\d$/, "45") };
    expect(editDiff(odd, moved).scheduledStartTime).toBeTruthy();
  });
});

describe("describeEditCost", () => {
  it("names the read the whole resource has to be re-sent from, and the write", () => {
    expect(describeEditCost({ title: "Harvest service" })).toBe(
      "Costs 2 of the day's 10,000 quota units — read the broadcast, write it back whole.",
    );
  });

  it("puts the category in the broadcast write, and names the 51 the video fallback would add", () => {
    const text = describeEditCost({ category: "29" });
    expect(text).toContain("Costs 2 of the day's 10,000 quota units");
    expect(text).toContain("51 more");
  });

  it("adds 1 for a rebind", () => {
    expect(describeEditCost({ streamId: "s2" })).toContain("Costs 2 of");
  });
});

describe("editCostLine", () => {
  it("says nothing has changed before anything has, and the cost after", () => {
    expect(editCostLine({})).toBe("Nothing has changed yet.");
    expect(editCostLine({ title: "x" })).toBe(describeEditCost({ title: "x" }));
  });
});

describe("RUN_SETTINGS", () => {
  it("names the seven yes/no settings in the operator's words, one per flag", () => {
    expect(RUN_SETTINGS.map((s) => s.label)).toEqual([
      "Start when the encoder starts",
      "Stop when the encoder stops",
      "Record from the start",
      "Let viewers rewind (DVR)",
      "Accept closed captions",
      "Allow embedding on other sites",
      "Preview in Studio before it airs",
    ]);
    expect(new Set(RUN_SETTINGS.map((s) => s.flag)).size).toBe(7);
  });
});

describe("makesPublic", () => {
  it("is true only for an edit that turns a broadcast public, which asks first", () => {
    expect(makesPublic({ privacyStatus: "public" })).toBe(true);
    expect(makesPublic({ privacyStatus: "unlisted" })).toBe(false);
    expect(makesPublic({ title: "x" })).toBe(false);
  });
});

describe("saveBlocker", () => {
  const ok = { saving: false, startStatus: "complete" as const, endStatus: "empty" as const };

  it("keeps Save unavailable until something changes", () => {
    expect(saveBlocker({ ...ok, diff: {}, form: form() })).toBe("Nothing has changed yet.");
    expect(saveBlocker({ ...ok, diff: { title: "x" }, form: form({ title: "x" }) })).toBeNull();
  });

  it("refuses an empty title, and half a time rather than reading it as cleared", () => {
    expect(saveBlocker({ ...ok, diff: { title: "" }, form: form({ title: "  " }) })).toBe("A broadcast needs a title.");
    expect(saveBlocker({ ...ok, startStatus: "partial", diff: { title: "x" }, form: form({ title: "x" }) })).toBe(
      "Finish the start: it needs a day and a time.",
    );
    expect(saveBlocker({ ...ok, endStatus: "partial", diff: { title: "x" }, form: form({ title: "x" }) })).toBe(
      "Finish the end time, or clear it.",
    );
  });

  it("waits while a save is in flight", () => {
    expect(saveBlocker({ ...ok, saving: true, diff: { title: "x" }, form: form({ title: "x" }) })).toBe("Saving…");
  });
});
