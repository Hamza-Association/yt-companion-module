import { describe, expect, it } from "vitest";
import type { Preset } from "../api.js";
import {
  EMPTY_DRAFT,
  NOTHING_OLD_ENOUGH,
  OPENING,
  RIDING_REASON,
  createBlocker,
  createdTitle,
  describePrepareCost,
  describeRetire,
  draftForPreset,
  effectiveCategory,
  inherited,
  isoToLocalInput,
  localInputToIso,
  missingVars,
  openingText,
  prepareRequest,
  spentDraft,
  varPlaceholder,
  type PrepareDraft,
} from "./prepareForm.js";
import { extractVars } from "./template.js";

describe("localInputToIso", () => {
  it("reads a datetime-local value as the operator's own clock", () => {
    // The operator types the time the show starts *here*. A value parsed as UTC would schedule a
    // 19:00 service at 19:00Z — hours off, and wrong in a way nothing on the page shows.
    const iso = localInputToIso("2026-09-04T19:00");
    expect(iso).toBe(new Date(2026, 8, 4, 19, 0).toISOString());
  });

  it("returns null for an empty or unparseable value, so the form can refuse it", () => {
    expect(localInputToIso("")).toBeNull();
    expect(localInputToIso("tonight")).toBeNull();
  });
});

describe("isoToLocalInput", () => {
  it("round-trips through the input's own format", () => {
    const iso = localInputToIso("2026-09-04T19:00")!;
    expect(isoToLocalInput(iso)).toBe("2026-09-04T19:00");
  });
});

// The figures are YouTube's quota table (read 2026-12-06): insert 1, bind 1, videos.update 50.
describe("describePrepareCost", () => {
  it("names the two calls a preparation always costs, at 1 unit each", () => {
    expect(describePrepareCost(false)).toBe(
      "Costs 2 of the day's 10,000 quota units — create and bind.",
    );
  });

  it("sets the category at create, and names the 51 the video fallback would add", () => {
    const text = describePrepareCost(true);
    expect(text).toContain("Costs 2 of the day's 10,000 quota units");
    expect(text).toContain("51 more");
  });
});

function preset(over: Partial<Preset> = {}): Preset {
  return {
    id: "friday",
    title: "خطبة الجمعة: {topic}",
    slug: "Jumuah",
    description: "",
    privacyStatus: "unlisted",
    category: null,
    streamBoundId: null,
    titleFallback: null,
    descriptionFallback: null,
    ...over,
  };
}

const draft = (over: Partial<PrepareDraft> = {}): PrepareDraft => ({ ...EMPTY_DRAFT, ...over });

describe("a new draft", () => {
  it("opens on public, so an untouched control never puts a service out unlisted (issue 074)", () => {
    expect(EMPTY_DRAFT.privacyStatus).toBe("public");
    expect(EMPTY_DRAFT.presetId).toBeNull();
  });
});

describe("draftForPreset", () => {
  it("follows the preset's privacy and resets its variables", () => {
    const next = draftForPreset(draft({ vars: { topic: "old" }, privacyStatus: "public" }), preset());
    expect(next.presetId).toBe("friday");
    expect(next.privacyStatus).toBe("unlisted");
    expect(next.vars).toEqual({});
  });

  it("goes back to public when the preset is cleared", () => {
    const next = draftForPreset(draft({ presetId: "friday", privacyStatus: "private" }), null);
    expect(next.presetId).toBeNull();
    expect(next.privacyStatus).toBe("public");
  });
});

describe("createdTitle", () => {
  it("shows a preset's title as it will be created, variables resolved, never the raw placeholder", () => {
    const p = preset();
    expect(createdTitle(draft({ presetId: p.id, vars: { topic: "الصبر" } }), p)).toEqual({
      title: "خطبة الجمعة: الصبر",
      missing: [],
    });
  });

  it("is empty, naming what is missing, while a required variable is blank", () => {
    const p = preset();
    expect(createdTitle(draft({ presetId: p.id }), p)).toEqual({ title: "", missing: ["topic"] });
  });

  it("is the typed title for a one-off", () => {
    expect(createdTitle(draft({ title: "Friday service" }), null)).toEqual({ title: "Friday service", missing: [] });
  });
});

describe("varPlaceholder and missingVars", () => {
  it("shows the default, or says the variable is required, or that a blank uses the fallback", () => {
    const [withDefault] = extractVars(preset({ title: "Lesson {n|1}" }));
    const [required] = extractVars(preset({ title: "Lesson {n}" }));
    const [fallback] = extractVars(preset({ title: "Lesson {n}", titleFallback: "Lesson" }));
    expect(varPlaceholder(withDefault)).toBe("1");
    expect(varPlaceholder(required)).toBe("required");
    expect(varPlaceholder(fallback)).toBe("leave blank for fallback");
  });

  it("lists only the required variables left blank", () => {
    const fields = extractVars(preset({ title: "{a} {b|x}", description: "{c}", descriptionFallback: "d" }));
    expect(missingVars(fields, {})).toEqual(["a"]);
    expect(missingVars(fields, { a: "  " })).toEqual(["a"]);
    expect(missingVars(fields, { a: "1" })).toEqual([]);
  });
});

describe("effectiveCategory and inherited", () => {
  it("is the one chosen here, then the preset's, then the app default", () => {
    expect(effectiveCategory(draft({ category: "27" }), preset({ category: "22" }), { defaultCategory: "29", defaultStreamBoundId: null })).toBe("27");
    expect(effectiveCategory(draft(), preset({ category: "22" }), { defaultCategory: "29", defaultStreamBoundId: null })).toBe("22");
    expect(effectiveCategory(draft(), null, { defaultCategory: "29", defaultStreamBoundId: null })).toBe("29");
    expect(effectiveCategory(draft(), null, null)).toBeNull();
  });

  it("says where an inherited value comes from", () => {
    expect(inherited(null, "s1", "s2")).toEqual({ id: "s1", source: "preset" });
    expect(inherited(null, null, "s2")).toEqual({ id: "s2", source: "default" });
    expect(inherited(null, null, null)).toEqual({ id: null, source: "none" });
    expect(inherited("s3", "s1", "s2")).toEqual({ id: "s3", source: "chosen" });
  });
});

describe("openingText", () => {
  it("differs for riding, paused and ready", () => {
    expect(openingText({ apiKnown: true, apiEnabled: true, riding: true })).toBe(OPENING.riding);
    expect(openingText({ apiKnown: true, apiEnabled: false, riding: false })).toBe(OPENING.paused);
    expect(openingText({ apiKnown: true, apiEnabled: true, riding: false })).toBe(OPENING.ready);
    expect(OPENING.riding).toBe(
      "YouTube will not let this channel create broadcasts, so there is nothing to prepare here. Schedule it in YouTube Studio (Live Control Room, Manage tab, Schedule stream), with the privacy you want, and this app will follow it. Opening Studio's Stream tab creates a public broadcast on the encoder's key; if it is not the one you want, make it private or delete it in YouTube Studio under Content.",
    );
    expect(OPENING.paused).toBe("The YouTube API is paused. Resume it to create a broadcast.");
  });
});

describe("createBlocker: Create is available only when every condition holds", () => {
  const ready = {
    apiKnown: true,
    apiEnabled: true,
    riding: false,
    creating: false,
    startStatus: "complete" as const,
  };
  const oneOff = draft({ title: "Friday service", startsAt: "2026-09-04T19:00" });

  it("is free when the API is on, not riding, idle, the start valid, the title present and nothing missing", () => {
    expect(createBlocker({ ...ready, draft: oneOff, preset: null })).toBeNull();
  });

  it("names the first thing in the way", () => {
    expect(createBlocker({ ...ready, apiKnown: false, draft: oneOff, preset: null })).toBe("Waiting for the connection…");
    expect(createBlocker({ ...ready, apiEnabled: false, draft: oneOff, preset: null })).toBe(OPENING.paused);
    expect(createBlocker({ ...ready, riding: true, draft: oneOff, preset: null })).toBe(RIDING_REASON);
    expect(createBlocker({ ...ready, creating: true, draft: oneOff, preset: null })).toBe("Creating the broadcast…");
    expect(createBlocker({ ...ready, draft: { ...oneOff, title: "  " }, preset: null })).toBe(
      "Add a title, or choose a preset.",
    );
    expect(createBlocker({ ...ready, startStatus: "empty", draft: { ...oneOff, startsAt: "" }, preset: null })).toBe(
      "Add the day and time it starts.",
    );
  });

  it("names the required variables still blank", () => {
    const p = preset({ title: "{topic} — {speaker}" });
    expect(createBlocker({ ...ready, draft: draft({ presetId: p.id, startsAt: "2026-09-04T19:00" }), preset: p })).toBe(
      "Fill in topic and speaker — the preset needs them.",
    );
    const one = preset();
    expect(createBlocker({ ...ready, draft: draft({ presetId: one.id, startsAt: "2026-09-04T19:00" }), preset: one })).toBe(
      "Fill in topic — the preset needs it.",
    );
  });

  it("refuses half a start time rather than reading it as none", () => {
    expect(createBlocker({ ...ready, startStatus: "partial", draft: { ...oneOff, startsAt: "" }, preset: null })).toBe(
      "Finish the start: it needs a day and a time.",
    );
  });
});

describe("prepareRequest", () => {
  it("sends the preset, the non-blank variables, privacy, key, category and the start as an instant", () => {
    const p = preset();
    const body = prepareRequest(
      draft({
        presetId: p.id,
        title: "ignored for a preset",
        vars: { topic: "الصبر", speaker: "  " },
        privacyStatus: "unlisted",
        streamId: "stream-main",
        category: "27",
        startsAt: "2026-09-04T19:00",
      }),
      p,
    );
    expect(body).toEqual({
      presetId: "friday",
      vars: { topic: "الصبر" },
      privacyStatus: "unlisted",
      streamId: "stream-main",
      category: "27",
      scheduledStartTime: new Date(2026, 8, 4, 19, 0).toISOString(),
    });
  });

  it("sends the typed title for a one-off, and leaves key and category to inherit when not chosen", () => {
    expect(prepareRequest(draft({ title: " Friday service ", startsAt: "2026-09-04T19:00" }), null)).toEqual({
      title: "Friday service",
      privacyStatus: "public",
      scheduledStartTime: new Date(2026, 8, 4, 19, 0).toISOString(),
    });
  });
});

describe("spentDraft", () => {
  it("clears title, start and variables, so a second press cannot make a second broadcast; keeps the rest", () => {
    const before = draft({
      presetId: "friday",
      title: "x",
      vars: { topic: "y" },
      startsAt: "2026-09-04T19:00",
      privacyStatus: "private",
      category: "27",
      streamId: "s1",
    });
    expect(spentDraft(before)).toEqual({
      presetId: "friday",
      title: "",
      vars: {},
      startsAt: "",
      privacyStatus: "private",
      category: "27",
      streamId: "s1",
    });
  });
});

describe("describeRetire", () => {
  const record = (title: string) => ({ id: title, title }) as never;

  it("says the broadcasts filling the channel were not made here when nothing qualified", () => {
    expect(describeRetire({ retired: [], aired: [], gone: [], failed: [], quotaUnits: 1 })).toBe(NOTHING_OLD_ENOUGH);
    expect(NOTHING_OLD_ENOUGH).toContain("Nothing here was old enough to remove.");
    expect(NOTHING_OLD_ENOUGH).toContain("were not made by this app");
  });

  it("counts what it removed and invites the press again", () => {
    expect(describeRetire({ retired: [record("a")], aired: [], gone: [], failed: [], quotaUnits: 2 })).toBe(
      "Removed 1 old broadcast this app made and nobody used. Try creating again.",
    );
    expect(
      describeRetire({
        retired: [record("a"), record("b")],
        aired: [],
        gone: [],
        failed: [{ id: "c", title: "درس", message: "Forbidden" }],
        quotaUnits: 4,
      }),
    ).toBe(
      "Removed 2 old broadcasts this app made and nobody used. Could not remove “⁨درس⁩”: Forbidden. Try creating again.",
    );
  });
});
