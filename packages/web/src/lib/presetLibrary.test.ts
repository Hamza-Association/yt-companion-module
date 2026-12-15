import { describe, expect, it } from "vitest";
import { PRESS_NO_KEY, isolate, type PressReadout } from "@app/shared";
import type { Category, DashboardState, DefaultSettings, Preset, StreamInfo } from "../api.js";
import {
  INHERIT,
  KEEP,
  NO_PRESETS_ARRAY,
  applyBlockedReason,
  nextPressLine,
  buttonLabel,
  categoryLine,
  countOf,
  duplicateOf,
  editorFormOf,
  exportFileName,
  exportedMessage,
  importedMessage,
  makesPublic,
  parsePresetImport,
  presetApiBody,
  presetFillUrl,
  presetInputOf,
  presetPressNote,
  streamLine,
} from "./presetLibrary.js";
import { decidedPress } from "./decidedTarget.js";

const preset = (over: Partial<Preset> = {}): Preset => ({
  id: "jumuah",
  title: "خطبة الجمعة: {topic}",
  slug: "Friday khutbah",
  description: "",
  privacyStatus: "public",
  category: null,
  streamBoundId: null,
  keepStream: false,
  titleFallback: null,
  descriptionFallback: null,
  ...over,
});

const categories: Category[] = [
  { id: "27", title: "Education" },
  { id: "29", title: "Nonprofits & Activism" },
];
const streams: StreamInfo[] = [
  { id: "stream-main", title: "Main hall", keyHint: "…efgh" },
  { id: "stream-women", title: "مصلى النساء", keyHint: null },
];
const settings = (over: Partial<DefaultSettings> = {}): DefaultSettings => ({
  defaultCategory: null,
  defaultStreamBoundId: null,
  defaultPrivacy: "public",
  tieWindowMinutes: 30,
  sharedKeyPolicy: "soonest",
  latencyPreference: null,
  reuseWindowMinutes: 120,
  ...over,
});

describe("parsePresetImport", () => {
  it("takes the presets out of an exported backup", () => {
    const text = JSON.stringify({ version: 2, exportedAt: "x", presets: [{ title: "a" }, { title: "b" }] });
    expect(parsePresetImport(text)).toEqual([{ title: "a" }, { title: "b" }]);
  });

  it("takes a bare array as it is", () => {
    expect(parsePresetImport(JSON.stringify([{ title: "a" }]))).toEqual([{ title: "a" }]);
  });

  it("refuses anything else, including text that is not JSON", () => {
    expect(parsePresetImport(JSON.stringify({ presets: "no" }))).toBeNull();
    expect(parsePresetImport(JSON.stringify({ items: [] }))).toBeNull();
    expect(parsePresetImport("42")).toBeNull();
    expect(parsePresetImport("null")).toBeNull();
    expect(parsePresetImport("<html>")).toBeNull();
    expect(NO_PRESETS_ARRAY).toBe("File has no presets array");
  });
});

describe("export and import wording", () => {
  it("names the file for the local day", () => {
    expect(exportFileName(new Date(2026, 0, 5, 23, 59))).toBe("presets-2026-01-05.json");
    expect(exportFileName(new Date(2026, 11, 31, 0, 1))).toBe("presets-2026-12-31.json");
  });

  it("counts presets in words", () => {
    expect(countOf(1)).toBe("1 preset");
    expect(countOf(0)).toBe("0 presets");
    expect(exportedMessage(1)).toBe("Exported 1 preset");
    expect(exportedMessage(4)).toBe("Exported 4 presets");
  });

  it("says how the import went, and which way", () => {
    expect(importedMessage(3, "replace")).toBe("Imported 3 presets (replaced the library)");
    expect(importedMessage(1, "merge")).toBe("Imported 1 preset (added as copies)");
  });
});

describe("duplicateOf", () => {
  it("copies every field under “(copy)”, without the id", () => {
    const copy = duplicateOf(preset({ category: "27", streamBoundId: "stream-main", titleFallback: "خطبة" }));
    expect(copy).toEqual({
      title: "خطبة الجمعة: {topic} (copy)",
      slug: "Friday khutbah",
      description: "",
      privacyStatus: "public",
      category: "27",
      streamBoundId: "stream-main",
      keepStream: false,
      titleFallback: "خطبة",
      descriptionFallback: null,
    });
    expect("id" in copy).toBe(false);
  });
});

describe("what Companion is given", () => {
  it("builds the fill link from the server's reachable address, never from the page", () => {
    expect(presetFillUrl({ url: "http://192.168.1.37:8080", source: "lan-address", companion: { url: "http://192.168.1.37:8080", source: "lan-address" } }, "jumuah")).toBe(
      "http://192.168.1.37:8080/fill?preset=jumuah",
    );
    expect(presetFillUrl({ url: "https://live.example.org/", source: "public-base-url", companion: { url: null, source: null } }, "a b")).toBe(
      "https://live.example.org/fill?preset=a+b",
    );
  });

  it("offers no fill link when no other machine can reach the app, or the address is not known", () => {
    expect(presetFillUrl({ url: null, source: null, companion: { url: null, source: null } }, "jumuah")).toBeNull();
    expect(presetFillUrl(null, "jumuah")).toBeNull();
  });

  it("keeps plain HTTP as it is", () => {
    expect(presetFillUrl({ url: "http://10.0.0.5:8080", source: "request-host", companion: { url: "http://10.0.0.5:8080", source: "request-host" } }, "x")).toMatch(/^http:\/\//);
  });

  it("gives the API body as JSON naming the preset", () => {
    expect(presetApiBody("jumuah")).toBe('{ "presetId": "jumuah" }');
    expect(JSON.parse(presetApiBody('we"ird'))).toEqual({ presetId: 'we"ird' });
  });

  it("names the Companion button: the label, or the id when it has none", () => {
    expect(buttonLabel(preset())).toEqual({ text: "Friday khutbah", fromId: false });
    expect(buttonLabel(preset({ slug: "  " }))).toEqual({ text: "jumuah", fromId: true });
  });
});

describe("categoryLine", () => {
  it("names the preset's own category", () => {
    expect(categoryLine(preset({ category: "27" }), settings(), categories)).toEqual({
      value: "Education",
      own: true,
      note: "this preset's",
    });
  });

  it("falls back to the id when the category is not in the list", () => {
    expect(categoryLine(preset({ category: "99" }), settings(), categories).value).toBe("Category 99");
  });

  it("says when it follows the default, and what the default is", () => {
    expect(categoryLine(preset(), settings({ defaultCategory: "29" }), categories)).toEqual({
      value: "Nonprofits & Activism",
      own: false,
      note: "from Settings",
    });
    expect(categoryLine(preset(), settings(), categories)).toEqual({
      value: "Not changed",
      own: false,
      note: "no default set",
    });
    expect(categoryLine(preset(), null, categories).own).toBe(false);
  });
});

describe("streamLine", () => {
  it("names the preset's own key", () => {
    expect(streamLine(preset({ streamBoundId: "stream-main" }), settings(), streams)).toEqual({
      value: "Main hall — …efgh",
      own: true,
      note: "this preset's",
      stale: false,
    });
  });

  it("flags a key no live stream on the channel carries", () => {
    const line = streamLine(preset({ streamBoundId: "gone" }), settings(), streams);
    expect(line.stale).toBe(true);
    expect(line.value).toBe("id gone (not a live stream)");
  });

  it("does not call a key stale before the keys are known", () => {
    expect(streamLine(preset({ streamBoundId: "gone" }), settings(), []).stale).toBe(false);
  });

  it("says when it keeps the broadcast's key, whatever the default", () => {
    expect(streamLine(preset({ keepStream: true }), settings({ defaultStreamBoundId: "stream-women" }), streams)).toEqual({
      value: "Keep the broadcast's key",
      own: true,
      note: "this preset's",
      stale: false,
    });
  });

  it("says when it follows the default", () => {
    expect(streamLine(preset(), settings({ defaultStreamBoundId: "stream-women" }), streams)).toEqual({
      value: "مصلى النساء",
      own: false,
      note: "from Settings",
      stale: false,
    });
    expect(streamLine(preset(), settings(), streams)).toEqual({
      value: "Not changed",
      own: false,
      note: "no default set",
      stale: false,
    });
  });
});

describe("the editor form", () => {
  // The operator starts a stream private and presses the public key once live, so a new preset
  // never puts a broadcast out public unless someone chose that.
  // Owner's decision, 2026-12-11: applied to a broadcast on another key (Vertical), a new preset
  // must not move it onto the encoder's key.
  it("opens a new preset on private, inheriting the category and keeping the broadcast's key", () => {
    const form = editorFormOf(null);
    expect(form).toMatchObject({ title: "", privacyStatus: "private", category: INHERIT, streamBoundId: KEEP });
    expect(presetInputOf({ ...form, title: "T" })).toMatchObject({ keepStream: true, streamBoundId: null });
  });

  it("opens a preset saved before the choice on Default, as it was", () => {
    expect(editorFormOf(preset()).streamBoundId).toBe(INHERIT);
    expect(presetInputOf(editorFormOf(preset()))).toMatchObject({ keepStream: false, streamBoundId: null });
  });

  it("opens a preset that keeps the key on Keep, and sends it back as it was", () => {
    const form = editorFormOf(preset({ keepStream: true }));
    expect(form.streamBoundId).toBe(KEEP);
    expect(presetInputOf(form)).toMatchObject({ keepStream: true, streamBoundId: null });
  });

  it("round-trips an existing preset", () => {
    const p = preset({ category: "27", streamBoundId: "stream-main", titleFallback: "خطبة", descriptionFallback: "" });
    expect(presetInputOf(editorFormOf(p))).toEqual({
      title: p.title,
      slug: p.slug,
      description: p.description,
      privacyStatus: "public",
      category: "27",
      streamBoundId: "stream-main",
      keepStream: false,
      titleFallback: "خطبة",
      descriptionFallback: null,
    });
  });

  it("sends a blank fallback as none, so the variable stays required rather than blanking the field", () => {
    const input = presetInputOf({ ...editorFormOf(null), streamBoundId: INHERIT, title: "  T {x}  ", titleFallback: "   ", slug: " S " });
    expect(input.title).toBe("T {x}");
    expect(input.titleFallback).toBeNull();
    expect(input.slug).toBe("S");
    expect(input.category).toBeNull();
    expect(input.streamBoundId).toBeNull();
  });
});

const state = (over: Partial<DashboardState["status"]> = {}, rest: Partial<DashboardState> = {}) =>
  ({
    status: { broadcastId: "b1", title: "t", privacyStatus: "unlisted", isLive: false, noTarget: false, ...over },
    target: { state: "guessed" },
    busy: false,
    ...rest,
  }) as DashboardState;

describe("makesPublic", () => {
  const live = { kind: "live", receivedAt: 1 } as const;
  const onAirPublic = (over: Partial<DashboardState["status"]> = {}, target = "live") =>
    state({ privacyStatus: "public", isLive: true, ...over }, { target: { state: target } as DashboardState["target"] });

  it("asks whenever the payload sets public and the cache cannot vouch for where it lands", () => {
    expect(makesPublic("public", state({ privacyStatus: "unlisted" }), live)).toBe(true);
    expect(makesPublic("public", state({ privacyStatus: "private" }), live)).toBe(true);
    // A cached "public" on an upcoming target is not enough: the server resolves the target at write time.
    expect(makesPublic("public", state({ privacyStatus: "public" }, { target: { state: "guessed" } as DashboardState["target"] }), live)).toBe(true);
    expect(makesPublic("unlisted", state({ privacyStatus: "private" }), live)).toBe(false);
  });

  it("skips the question only for the public broadcast on air, read over live contact", () => {
    expect(makesPublic("public", onAirPublic(), live)).toBe(false);
    expect(makesPublic("public", onAirPublic(), { kind: "stale", receivedAt: 1 })).toBe(true);
    expect(makesPublic("public", onAirPublic(), { kind: "lost", receivedAt: 1 })).toBe(true);
    expect(makesPublic("public", onAirPublic({ isLive: false }), live)).toBe(true);
    expect(makesPublic("public", onAirPublic({}, "pinned"), live)).toBe(true);
  });

  it("asks when the target's privacy is not known", () => {
    expect(makesPublic("public", state({ privacyStatus: null }), live)).toBe(true);
    expect(makesPublic("public", null, live)).toBe(true);
  });
});

describe("applyBlockedReason", () => {
  const on = { apiKnown: true, apiEnabled: true };
  it("waits for the connection before anything else", () => {
    expect(applyBlockedReason(null, { apiKnown: false, apiEnabled: true })).toBe("Waiting for the connection…");
  });
  it("is locked while paused or busy, and with nothing to edit from a server that sends no readout", () => {
    expect(applyBlockedReason(state(), { apiKnown: true, apiEnabled: false })).toBe("YouTube API is paused");
    expect(applyBlockedReason(state({}, { busy: true }), on)).toBe("Busy with a change. Wait a moment.");
    expect(applyBlockedReason(state({ noTarget: true }), on)).toBe(
      "No broadcast. Prepare one on Schedule, or go live.",
    );
  });
  it("follows what the next press does: free to update or create, held with the reason when it would do nothing", () => {
    const press = (nextPress: PressReadout) => state({ noTarget: true, broadcastId: null }, { nextPress });
    expect(applyBlockedReason(press({ action: "create", id: null, title: null, why: null, reason: null }), on)).toBeNull();
    expect(applyBlockedReason(press({ action: "update", id: "b1", title: "t", why: "waiting", reason: null }), on)).toBeNull();
    expect(applyBlockedReason(press({ action: "none", id: null, title: null, why: null, reason: PRESS_NO_KEY }), on)).toBe(PRESS_NO_KEY);
  });
  it("is free otherwise", () => {
    expect(applyBlockedReason(state(), on)).toBeNull();
  });
});

describe("nextPressLine", () => {
  it("says why it creates beside a broadcast waiting on its key (QA of #121, UX 1)", () => {
    expect(
      nextPressLine({ action: "create", id: null, title: null, why: null, reason: null, note: "“Friday” starts in 3 days, outside the 2 h reuse window (Settings)" }),
    ).toBe("Next preset press creates a new broadcast, starting now. “Friday” starts in 3 days, outside the 2 h reuse window (Settings).");
  });
  it("says what the next preset press does, and nothing when it would do nothing", () => {
    expect(nextPressLine({ action: "create", id: null, title: null, why: null, reason: null })).toBe(
      "Next preset press creates a new broadcast, starting now",
    );
    expect(nextPressLine({ action: "update", id: "b1", title: "Isha", why: "waiting", reason: null })).toBe(
      `Next preset press updates “${isolate("Isha")}”`,
    );
    expect(nextPressLine({ action: "update", id: "b1", title: "Isha", why: "live", reason: null })).toBe(
      `Next preset press updates “${isolate("Isha")}” (on air)`,
    );
    expect(nextPressLine({ action: "update", id: "b1", title: null, why: "pinned", reason: null })).toBe(
      "Next preset press updates the broadcast that will air (pinned)",
    );
    expect(nextPressLine({ action: "none", id: null, title: null, why: null, reason: PRESS_NO_KEY })).toBeNull();
    expect(nextPressLine(undefined)).toBeNull();
  });
});

// Second review of #121, item A: each preset reads with its own key, so the dashboard expects for a
// preset what the server decides for it.
describe("a preset's own readout (presetPress)", () => {
  const on = { apiKnown: true, apiEnabled: true };
  const X: PressReadout = { action: "update", id: "x", title: "X", why: "waiting", reason: null };
  const CREATE: PressReadout = { action: "create", id: null, title: null, why: null, reason: null };
  const NO_KEY: PressReadout = { action: "none", id: null, title: null, why: null, reason: PRESS_NO_KEY };
  const withReadouts = (nextPress: PressReadout, presetPress: Record<string, PressReadout>) =>
    state({ noTarget: true, broadcastId: null }, { nextPress, presetPress });

  it("decides the press for that preset, else the default key's", () => {
    const s = withReadouts(X, { own: CREATE, plain: X });
    expect(decidedPress(s, "own")).toMatchObject({ action: "create", id: null });
    expect(decidedPress(s, "plain")).toMatchObject({ action: "update", id: "x" });
    expect(decidedPress(s, "unknown")).toMatchObject({ action: "update", id: "x" });
    expect(decidedPress(s)).toMatchObject({ action: "update", id: "x" });
  });

  it("lets a preset with its own key be applied when the default key has none", () => {
    const s = withReadouts(NO_KEY, { own: CREATE, plain: NO_KEY });
    expect(applyBlockedReason(s, on, "own")).toBeNull();
    expect(applyBlockedReason(s, on, "plain")).toBe(PRESS_NO_KEY);
    expect(applyBlockedReason(s, on)).toBe(PRESS_NO_KEY);
  });

  it("notes a preset whose press differs from the line above the list, and only then", () => {
    const s = withReadouts(X, { own: CREATE, plain: X, keep: { ...X, id: "v", title: "Vertical" } });
    expect(presetPressNote(s, "plain")).toBeNull();
    expect(presetPressNote(s, "own")).toBe("This preset's press creates a new broadcast, starting now");
    expect(presetPressNote(s, "keep")).toBe(`This preset's press updates “${isolate("Vertical")}”`);
    expect(presetPressNote(withReadouts(CREATE, { plain: NO_KEY }), "plain")).toBe(`Can't apply: ${PRESS_NO_KEY}`);
    expect(presetPressNote(state(), "plain")).toBeNull();
  });
});
