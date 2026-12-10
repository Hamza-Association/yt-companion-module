import { beforeEach, describe, expect, it } from "vitest";
import type { FillRequest, Preset } from "../api.js";
import {
  FillRequestTracker,
  closeFill,
  getFillSession,
  isBusyFill,
  markFillDirty,
  openFill,
  resetFill,
  shouldAutoClose,
  stillPending,
} from "./presetFill.js";

const preset = (id = "jumuah"): Preset => ({
  id,
  title: "خطبة الجمعة: {topic}",
  slug: "",
  description: "",
  privacyStatus: "public",
  category: null,
  streamBoundId: null,
  keepStream: false,
  titleFallback: null,
  descriptionFallback: null,
});
const req = (id: string, presetId = "jumuah"): FillRequest => ({ id, presetId, requestedAt: "2026-12-07T10:00:00Z" });

beforeEach(() => resetFill());

describe("FillRequestTracker", () => {
  it("takes each request once, however many pushes carry it", () => {
    const t = new FillRequestTracker();
    expect(t.claim(req("r1"))).toEqual(req("r1"));
    expect(t.claim(req("r1"))).toBeNull();
    expect(t.claim(null)).toBeNull();
    expect(t.claim(req("r1"))).toBeNull();
    expect(t.claim(req("r2"))).toEqual(req("r2"));
  });
});

describe("stillPending", () => {
  it("is true only while the server still holds this very request", () => {
    expect(stillPending(req("r1"), req("r1"))).toBe(true);
    expect(stillPending(req("r1"), req("r2"))).toBe(false);
    expect(stillPending(req("r1"), null)).toBe(false);
  });
});

describe("the fill session", () => {
  it("opens, records edits, and closes", () => {
    openFill(preset());
    expect(getFillSession()).toMatchObject({ preset: preset(), origin: { kind: "operator" }, dirty: false });
    markFillDirty(true);
    expect(getFillSession()?.dirty).toBe(true);
    closeFill();
    expect(getFillSession()).toBeNull();
  });

  it("starts every opening untouched, even over an open one", () => {
    openFill(preset("a"), { kind: "request", requestId: "r1" });
    markFillDirty(true);
    const first = getFillSession()!.key;
    openFill(preset("b"), { kind: "request", requestId: "r2" });
    expect(getFillSession()).toMatchObject({ dirty: false, origin: { requestId: "r2" } });
    expect(getFillSession()!.key).not.toBe(first);
  });

  it("counts as busy when the operator opened it or someone has typed in it", () => {
    expect(isBusyFill(null)).toBe(false);
    openFill(preset(), { kind: "request", requestId: "r1" });
    expect(isBusyFill(getFillSession())).toBe(false);
    markFillDirty(true);
    expect(isBusyFill(getFillSession())).toBe(true);
    openFill(preset());
    expect(isBusyFill(getFillSession())).toBe(true);
  });
});

describe("shouldAutoClose", () => {
  it("closes an untouched request-opened step when its request expires or is replaced", () => {
    openFill(preset(), { kind: "request", requestId: "r1" });
    expect(shouldAutoClose(getFillSession(), req("r1"))).toBe(false);
    expect(shouldAutoClose(getFillSession(), null)).toBe(true);
    expect(shouldAutoClose(getFillSession(), req("r2"))).toBe(true);
  });

  it("never closes one somebody has typed in", () => {
    openFill(preset(), { kind: "request", requestId: "r1" });
    markFillDirty(true);
    expect(shouldAutoClose(getFillSession(), null)).toBe(false);
    expect(shouldAutoClose(getFillSession(), req("r2"))).toBe(false);
  });

  it("never closes one the operator opened", () => {
    openFill(preset());
    expect(shouldAutoClose(getFillSession(), null)).toBe(false);
    expect(shouldAutoClose(getFillSession(), req("r2"))).toBe(false);
    expect(shouldAutoClose(null, null)).toBe(false);
  });
});
