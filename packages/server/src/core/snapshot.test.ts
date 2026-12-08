import { describe, expect, it } from "vitest";
import { airReadout, changeSignature, resolveDisplayLabel, undoReadout, type DashboardState } from "./snapshot.js";
import type { JsonStore } from "../storage/jsonStore.js";
import type { Preset, PreparedBroadcast, Store } from "../storage/schema.js";
import { describeAir, describeTargetState, summarizePrepared, type AirSnapshot } from "@app/shared";

/** Minimal JsonStore stand-in exposing just the presets `resolveDisplayLabel` reads. */
function storeWith(presets: Preset[]): JsonStore {
  return { get: () => ({ presets }) as Store } as JsonStore;
}
function preset(over: Partial<Preset> = {}): Preset {
  return {
    id: "p1",
    title: "عنوان",
    slug: "",
    description: "",
    privacyStatus: "public",
    category: null,
    streamBoundId: null,
    titleFallback: null,
    descriptionFallback: null,
    ...over,
  };
}

function state(over: Partial<DashboardState> = {}): DashboardState {
  return {
    status: { broadcastId: "bc1", title: "T", privacyStatus: "public", isLive: false, noTarget: false },
    activePresetId: null,
    displayLabel: "Custom",
    slugPng: null,
    titlePng: null,
    health: "ok",
    healthMessage: null,
    lastRefreshedAt: "2026-07-03T00:00:00.000Z",
    targetPin: null,
    target: describeTargetState(
      { isLive: false, noTarget: false, title: "T", broadcastId: "bc1" },
      null,
    ),
    ingestion: null,
    liveEligibility: { mode: "unknown", reason: null, message: null, checkedAt: null },
    prepared: summarizePrepared([], Date.parse("2026-07-03T00:00:00.000Z")),
    busy: false,
    quota: { date: "2026-07-03", used: 0, limit: 10000, remaining: 10000 },
    undo: null,
    apiEnabled: true,
    fillRequest: null,
    targetConflict: null,
    air: null,
    ...over,
  };
}

describe("changeSignature", () => {
  it("ignores lastRefreshedAt heartbeat churn", () => {
    expect(changeSignature(state())).toBe(
      changeSignature(state({ lastRefreshedAt: "2026-07-03T00:01:00.000Z" })),
    );
  });

  it("changes when a visible field moves (isLive)", () => {
    expect(changeSignature(state())).not.toBe(
      changeSignature(
        state({
          status: {
            broadcastId: "bc1",
            title: "T",
            privacyStatus: "public",
            isLive: true,
            noTarget: false,
          },
        }),
      ),
    );
  });

  // The handover a title-only signature cannot see: with an auto-start encoder YouTube mints a
  // fresh broadcast moments before air, and two broadcasts can carry the same title. A surface
  // that links to the video — the embedded player (issue 065) — would go on pointing at the
  // broadcast that never aired until something else happened to move the signature.
  it("changes when the broadcast itself changes under an identical title", () => {
    expect(changeSignature(state())).not.toBe(
      changeSignature(
        state({
          status: {
            broadcastId: "bc2",
            title: "T",
            privacyStatus: "public",
            isLive: false,
            noTarget: false,
          },
        }),
      ),
    );
  });

  it("pushes a re-read ingestion answer, so the age stamp does not freeze at 'just now'", () => {
    // The reading is unchanged; only when it was taken has moved. The panel prints that age and
    // Companion exposes it as `ingestion_checked_at`, so an unpushed re-read leaves every surface
    // claiming a minutes-old answer is current.
    const reading = (checkedAt: string) => ({
      streamId: "S1",
      streamTitle: "OBS key",
      streamStatus: "active",
      healthStatus: "good",
      issues: [],
      checkedAt,
      state: "receiving" as const,
      label: "Receiving video",
      meaning: "m",
      remedy: "r",
    });
    expect(changeSignature(state({ ingestion: reading("2026-07-03T00:00:00.000Z") }))).not.toBe(
      changeSignature(state({ ingestion: reading("2026-07-03T00:02:00.000Z") })),
    );
    // Bucketed to the poll cadence: jitter within the same minute is not a push.
    expect(changeSignature(state({ ingestion: reading("2026-07-03T00:00:00.000Z") }))).toBe(
      changeSignature(state({ ingestion: reading("2026-07-03T00:00:31.000Z") })),
    );
  });

  it("changes on busy transitions", () => {
    expect(changeSignature(state())).not.toBe(changeSignature(state({ busy: true })));
  });

  it("changes when the display label moves (slug edited while active)", () => {
    expect(changeSignature(state({ displayLabel: "News" }))).not.toBe(
      changeSignature(state({ displayLabel: "Sports" })),
    );
  });

  it("changes when the API master switch is flipped", () => {
    expect(changeSignature(state())).not.toBe(changeSignature(state({ apiEnabled: false })));
  });

  it("does not react to sub-1% quota drift", () => {
    expect(changeSignature(state({ quota: { date: "d", used: 5, limit: 10000, remaining: 9995 } }))).toBe(
      changeSignature(state({ quota: { date: "d", used: 50, limit: 10000, remaining: 9950 } })),
    );
  });

  it("reacts once quota crosses a 1% bucket", () => {
    expect(changeSignature(state({ quota: { date: "d", used: 50, limit: 10000, remaining: 9950 } }))).not.toBe(
      changeSignature(state({ quota: { date: "d", used: 150, limit: 10000, remaining: 9850 } })),
    );
  });

  it("changes when a fill request is raised and again when it clears", () => {
    const pending = state({
      fillRequest: { id: "f1", presetId: "p1", requestedAt: "2026-07-03T00:00:00.000Z" },
    });
    expect(changeSignature(state())).not.toBe(changeSignature(pending));
    expect(changeSignature(pending)).not.toBe(changeSignature(state({ fillRequest: null })));
  });
});

describe("resolveDisplayLabel", () => {
  it("returns 'Custom' when no preset is active", () => {
    expect(resolveDisplayLabel(storeWith([]), null)).toBe("Custom");
  });

  it("returns 'Custom' when the active preset no longer exists", () => {
    expect(resolveDisplayLabel(storeWith([]), "gone")).toBe("Custom");
  });

  it("uses the slug when the active preset has one", () => {
    expect(resolveDisplayLabel(storeWith([preset({ slug: "Anwar" })]), "p1")).toBe("Anwar");
  });

  it("falls back to the preset id when the slug is unset", () => {
    expect(resolveDisplayLabel(storeWith([preset({ slug: "" })]), "p1")).toBe("p1");
  });

  it("treats a whitespace-only slug as unset", () => {
    expect(resolveDisplayLabel(storeWith([preset({ slug: "   " })]), "p1")).toBe("p1");
  });
});

describe("changeSignature and riding mode (issue 061)", () => {
  // Riding mode disables the creation controls, so the dashboard has to learn about it on the
  // next push rather than whenever some unrelated field happens to move — on an idle channel
  // nothing else changes for hours.
  it("changes when the eligibility mode changes", () => {
    const before = changeSignature(state());
    const after = changeSignature(
      state({
        liveEligibility: {
          mode: "riding",
          reason: "livePermissionBlocked",
          message: "no",
          checkedAt: "2026-09-03T10:00:00.000Z",
        },
      }),
    );
    expect(after).not.toBe(before);
  });
});

describe("changeSignature and the prepared readout (issue 063)", () => {
  const NOW = Date.parse("2026-07-03T00:00:00.000Z");
  const record = (over: Partial<PreparedBroadcast> = {}): PreparedBroadcast => ({
    id: "b1",
    title: "Friday night",
    privacyStatus: "unlisted",
    scheduledStartTime: "2026-07-03T19:00:00.000Z",
    streamId: "stream-9",
    watchUrl: "https://www.youtube.com/watch?v=b1",
    createdAt: "2026-07-03T00:00:00.000Z",
    presetId: null,
    airedAt: null,
    retiredAt: null,
    retiredReason: null,
    ...over,
  });

  // The Companion feedback reads this off the push, so a preparation made on the dashboard has to
  // reach the deck without anyone pressing anything.
  it("changes when a broadcast becomes prepared", () => {
    const before = changeSignature(state());
    const after = changeSignature(state({ prepared: summarizePrepared([record()], NOW) }));
    expect(after).not.toBe(before);
  });

  it("changes when the prepared broadcast turns out not to be bound", () => {
    const bound = changeSignature(state({ prepared: summarizePrepared([record()], NOW) }));
    const unbound = changeSignature(
      state({ prepared: summarizePrepared([record({ streamId: null })], NOW) }),
    );
    expect(unbound).not.toBe(bound);
  });

  // Same state, different link: the key shows the watch URL, and the one the operator is about to
  // send the audience must not be last night's.
  it("changes when a different broadcast takes its place", () => {
    const first = changeSignature(state({ prepared: summarizePrepared([record()], NOW) }));
    const second = changeSignature(
      state({ prepared: summarizePrepared([record({ id: "b2" })], NOW) }),
    );
    expect(second).not.toBe(first);
  });
});

// PRD-18: a key showing "Nothing will air" has to turn the moment that stops being true, and a
// Studio leftover appearing on the key has to reach the deck without waiting for another field.
describe("changeSignature and the air readout (PRD-18)", () => {
  const air = (over: Partial<AirSnapshot> = {}) =>
    describeAir({ state: "nothing", id: null, title: null, leftovers: [], ...over });

  it("changes when the air state moves", () => {
    expect(changeSignature(state({ air: air() }))).not.toBe(
      changeSignature(state({ air: air({ state: "will-air", id: "b1", title: "Tonight" }) })),
    );
  });

  it("changes when a leftover appears on the key, with the state unchanged", () => {
    const leftover = { id: "studio", title: "Last week", privacyStatus: "public", autoStart: true };
    expect(changeSignature(state({ air: air({ state: "contested" }) }))).not.toBe(
      changeSignature(state({ air: air({ state: "contested", leftovers: [leftover] }) })),
    );
  });

  it("changes when the broadcast that will air is retitled, so the key shows the new title", () => {
    expect(changeSignature(state({ air: air({ state: "will-air", id: "b1", title: "Tonight" }) }))).not.toBe(
      changeSignature(state({ air: air({ state: "will-air", id: "b1", title: "Tonight — Sh. Saad" }) })),
    );
  });

  it("changes when a leftover is retitled", () => {
    const leftover = { id: "studio", title: "Last week", privacyStatus: "public", autoStart: true };
    expect(changeSignature(state({ air: air({ state: "contested", leftovers: [leftover] }) }))).not.toBe(
      changeSignature(state({ air: air({ state: "contested", leftovers: [{ ...leftover, title: "Tonight" }] }) })),
    );
  });
});

// PRD-18 review: the readout is the answer from the last refresh that reached YouTube. Through a
// blip it is still the best answer there is, so it stays, with its age. Once failures persist it
// is not a fact about now, and "Will air" must not be shown as if it were.
describe("airReadout", () => {
  const willAir: AirSnapshot = {
    state: "will-air",
    id: "b1",
    title: "Tonight",
    leftovers: [{ id: "studio", title: "Last week", privacyStatus: "private", autoStart: true }],
  };
  const AT = "2026-12-07T18:57:00.000Z";

  it("passes the cached answer through, with when it was read", () => {
    expect(airReadout(willAir, true, false, AT)).toMatchObject({
      state: "will-air",
      title: "Tonight",
      label: "Will air",
      refreshedAt: AT,
    });
  });

  it("keeps a red nothing-will-air through a single failed refresh", () => {
    const nothing: AirSnapshot = { state: "nothing", id: null, title: null, leftovers: [] };
    expect(airReadout(nothing, true, false, AT)).toMatchObject({ state: "nothing", refreshedAt: AT });
  });

  it("says not known, with no leftovers, once failures persist", () => {
    expect(airReadout(willAir, true, true, AT)).toMatchObject({
      state: "unknown",
      id: null,
      title: null,
      leftovers: null,
      refreshedAt: AT,
    });
  });

  it("shows nothing while the API switch is off, or before the first answer", () => {
    expect(airReadout(willAir, false, false, AT)).toBeNull();
    expect(airReadout(null, true, false, null)).toBeNull();
  });
});

describe("undoReadout", () => {
  const point = (targetId?: string) => ({
    payload: { title: "Jumu'ah Khutbah", privacyStatus: "public" as const },
    label: "Jumu'ah Khutbah",
    capturedAt: "2026-12-05T12:30:00.000Z",
    ...(targetId !== undefined ? { targetId } : {}),
  });
  const on = (broadcastId: string | null) => ({
    broadcastId,
    title: null,
    privacyStatus: null,
    isLive: false,
    noTarget: broadcastId === null,
  });

  it("offers Undo while the point belongs to the current target", () => {
    expect(undoReadout({ undoSnapshot: point("bc1"), status: on("bc1") })).toEqual({
      label: "Jumu'ah Khutbah",
      capturedAt: "2026-12-05T12:30:00.000Z",
    });
  });

  it("hides Undo once another broadcast is the target, so no key offers a refused undo", () => {
    expect(undoReadout({ undoSnapshot: point("bc1"), status: on("bc2") })).toBeNull();
  });

  it("hides Undo when nothing is the target", () => {
    expect(undoReadout({ undoSnapshot: point("bc1"), status: on(null) })).toBeNull();
  });

  it("hides Undo for a point saved before points named their broadcast", () => {
    expect(undoReadout({ undoSnapshot: point(), status: on("bc1") })).toBeNull();
  });

  it("hides Undo when there is no point at all", () => {
    expect(undoReadout({ undoSnapshot: null, status: on("bc1") })).toBeNull();
  });
});
