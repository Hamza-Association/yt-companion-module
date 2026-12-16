import { describe, expect, it } from "vitest";
import { airReadout, buildDashboardState, changeSignature, resolveDisplayLabel, undoReadout, type DashboardState } from "./snapshot.js";
import type { JsonStore } from "../storage/jsonStore.js";
import {
  cacheSchema,
  type CacheState,
  type Preset,
  type PreparedBroadcast,
  type Store,
} from "../storage/schema.js";
import type { StateCache } from "./stateCache.js";
import type { ActionRunner } from "./actionRunner.js";
import type { QuotaTracker } from "./quota.js";
import type { FillRequests } from "./fillRequests.js";
import { renderTextPng } from "./titleImage.js";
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
    keepStream: false,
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
    pressTitlePng: null,
    health: "ok",
    healthMessage: null,
    lastRefreshedAt: "2026-07-03T00:00:00.000Z",
    targetPin: null,
    target: describeTargetState(
      { isLive: false, noTarget: false, title: "T", broadcastId: "bc1" },
      null,
    ),
    ingestion: null,
    signalKey: null,
    liveEligibility: { mode: "unknown", reason: null, message: null, checkedAt: null },
    prepared: summarizePrepared([], Date.parse("2026-07-03T00:00:00.000Z")),
    busy: false,
    quota: { date: "2026-07-03", used: 0, limit: 10000, remaining: 10000 },
    undo: null,
    apiEnabled: true,
    fillRequest: null,
    targetConflict: null,
    air: null,
    armed: false,
    latch: null,
    presetsVersion: "v1",
    pinGone: null,
    nextPress: { action: "update", id: "bc1", title: "T", why: "waiting", reason: null },
    presetPress: {},
    ...over,
  };
}

describe("changeSignature", () => {
  it("changes when the pinned broadcast is deleted, so every tab says so at once (LIV-10)", () => {
    expect(changeSignature(state())).not.toBe(
      changeSignature(state({ pinGone: { id: "bc1", title: "T", at: "2026-07-03T00:00:00.000Z" } })),
    );
  });

  it("changes when what the next preset press does changes, so a deck key follows it", () => {
    expect(changeSignature(state())).not.toBe(
      changeSignature(state({ nextPress: { action: "create", id: null, title: null, why: null, reason: null } })),
    );
  });

  it("changes when what one preset's press does changes, so the dashboard expects what the server decides", () => {
    expect(changeSignature(state())).not.toBe(
      changeSignature(state({ presetPress: { p1: { action: "create", id: null, title: null, why: null, reason: null } } })),
    );
  });

  it("changes when a press lands off the target, so Undo's readout says so at once (caveat rules)", () => {
    const undo = { label: "x", capturedAt: "2026-12-15T10:00:00.000Z", privacy: null, targetTitle: "A", elsewhere: null };
    expect(changeSignature(state({ undo }))).not.toBe(
      changeSignature(state({ undo: { ...undo, elsewhere: { id: "y", title: "B" } } })),
    );
  });

  it("changes when the preset list changes, so Companion's dropdowns follow without a keypress", () => {
    expect(changeSignature(state())).not.toBe(changeSignature(state({ presetsVersion: "v2" })));
  });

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

  // A generated id ("V1StGXR8_Z") on a key means nothing to anyone (tester report 4): the title is
  // what the operator named the preset.
  it("falls back to the preset title when the slug is unset", () => {
    expect(resolveDisplayLabel(storeWith([preset({ slug: "", title: "Jumu'ah" })]), "p1")).toBe("Jumu'ah");
  });

  it("treats a whitespace-only slug as unset", () => {
    expect(resolveDisplayLabel(storeWith([preset({ slug: "   ", title: "Jumu'ah" })]), "p1")).toBe("Jumu'ah");
  });

  it("falls back to the id only when the title is blank too", () => {
    expect(resolveDisplayLabel(storeWith([preset({ slug: "", title: "  " })]), "p1")).toBe("p1");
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
    intendedStreamId: null,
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

  // Caveat rules, 2026-12-15: a press off the target after the point is named; one from before it
  // (a later change on the target saved a newer point) is not.
  it("names a press off the target made after the point, and only one made after it", () => {
    const off = (at: string) => ({ id: "other", title: "Women", at });
    expect(undoReadout({ undoSnapshot: point("bc1"), status: on("bc1"), lastPressElsewhere: off("2026-12-05T12:31:00.000Z") })?.elsewhere).toEqual({
      id: "other",
      title: "Women",
    });
    expect(undoReadout({ undoSnapshot: point("bc1"), status: on("bc1"), lastPressElsewhere: off("2026-12-05T12:29:00.000Z") })?.elsewhere).toBeNull();
  });

  it("offers Undo while the point belongs to the current target", () => {
    expect(undoReadout({ undoSnapshot: point("bc1"), status: on("bc1") })).toEqual({
      label: "Jumu'ah Khutbah",
      capturedAt: "2026-12-05T12:30:00.000Z",
      // The dashboard's addition: the privacy this Undo would write, for its confirmation.
      privacy: "public",
      targetTitle: null,
      elsewhere: null,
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

// Spec 5.6, trigger 3: "Nothing will air" turns urgent when a title is waiting to land. The latch
// lived only inside the server, so it is pushed, and read with the poll loop's own predicate, so
// the dashboard's "armed" and the server's fast probing can never disagree.
describe("buildDashboardState and the armed latch (spec 5.6)", () => {
  const cacheWith = (over: Partial<CacheState> = {}): CacheState =>
    cacheSchema.parse({ status: { title: null, privacyStatus: null, isLive: false }, ...over });
  const build = (cache: CacheState, apiEnabled = true) =>
    buildDashboardState(
      {
        get: () =>
          ({
            presets: [],
            service: { apiEnabled },
            targetPin: null,
            liveEligibility: { mode: "unknown", reason: null, message: null, checkedAt: null },
            preparedBroadcasts: [],
          }) as unknown as Store,
      } as JsonStore,
      { snapshot: () => cache, activePresetId: () => cache.activePresetId, failurePersists: () => false, pressDecision: () => null, signalKey: () => null } as unknown as StateCache,
      { isBusy: () => false } as unknown as ActionRunner,
      {
        snapshot: () => ({ date: "2026-12-07", used: 0, limit: 10000, remaining: 10000 }),
      } as unknown as QuotaTracker,
      { pending: () => null } as unknown as FillRequests,
    );
  const latch = (capturedAt: string) => ({
    payload: { title: "Tonight" },
    targetId: "bc1",
    capturedAt,
  });
  const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

  // Fifteenth review of #121, item 4: Companion's press_text carries no title; the title an update
  // lands on is pushed as an Arabic-safe PNG instead, as the live title is.
  it("pushes the title a press updates as a PNG, and none for a create", () => {
    const withDecision = (decision: unknown) =>
      buildDashboardState(
        {
          get: () =>
            ({
              presets: [],
              service: { apiEnabled: true },
              targetPin: null,
              liveEligibility: { mode: "unknown", reason: null, message: null, checkedAt: null },
              preparedBroadcasts: [],
            }) as unknown as Store,
        } as JsonStore,
        { snapshot: () => cacheWith(), activePresetId: () => null, failurePersists: () => false, pressDecision: () => decision, signalKey: () => null } as unknown as StateCache,
        { isBusy: () => false } as unknown as ActionRunner,
        { snapshot: () => ({ date: "2026-12-07", used: 0, limit: 10000, remaining: 10000 }) } as unknown as QuotaTracker,
        { pending: () => null } as unknown as FillRequests,
      );
    const update = withDecision({ action: "update", id: "b1", title: "صلاة التراويح", why: "waiting", moveStart: false });
    expect(update.pressTitlePng).toBe(renderTextPng("صلاة التراويح", "title"));
    expect(update.pressTitlePng).toMatch(/^iVBOR/);
    expect(withDecision({ action: "create" }).pressTitlePng).toBeNull();
  });

  it("is not armed with no latch", () => {
    expect(build(cacheWith()).armed).toBe(false);
  });

  it("is armed while a title applied in the last 30 minutes is waiting to land", () => {
    expect(build(cacheWith({ pendingMetadata: latch(minutesAgo(5)) })).armed).toBe(true);
  });

  it("stays armed past the fast-probe window, while the latch can still replay (review item 14)", () => {
    // The fast probing stops at 30 minutes, but the latch does not: it replays onto the broadcast
    // that airs for six hours. "A title is waiting to land" is true for all of that.
    expect(build(cacheWith({ pendingMetadata: latch(minutesAgo(31)) })).armed).toBe(true);
    expect(build(cacheWith({ pendingMetadata: latch(minutesAgo(5 * 60)) })).armed).toBe(true);
  });

  it("is not armed once the latch is too old to replay", () => {
    expect(build(cacheWith({ pendingMetadata: latch(minutesAgo(6 * 60 + 1)) })).armed).toBe(false);
  });

  it("is not armed while the API switch is off", () => {
    expect(build(cacheWith({ pendingMetadata: latch(minutesAgo(1)) }), false).armed).toBe(false);
  });

  it("is not armed once something is on air", () => {
    const onAir = cacheWith({
      pendingMetadata: latch(minutesAgo(1)),
      status: { broadcastId: "bc1", title: "T", privacyStatus: "public", isLive: true, noTarget: false },
    });
    expect(build(onAir).armed).toBe(false);
  });

  // Caveats audit, 2026-12-15: a public press waiting for go-live moves its title to the broadcast
  // YouTube starts, but never its public. The readout says so, so the dashboard can say it before.
  it("says when the waiting change was public, which the replay leaves out", () => {
    const publicLatch = { payload: { title: "Tonight", privacyStatus: "public" as const }, targetId: "bc1", capturedAt: minutesAgo(1), boundStreamId: "s1" };
    const readout = build(cacheWith({ pendingMetadata: publicLatch })).latch;
    expect(readout?.privacyStatus).toBeNull();
    expect(readout?.publicLeft).toBe(true);
    const unlisted = { ...publicLatch, payload: { title: "Tonight", privacyStatus: "unlisted" as const } };
    expect(build(cacheWith({ pendingMetadata: unlisted })).latch?.publicLeft).toBe(false);
  });

  it("pushes when the latch arms or disarms", () => {
    expect(changeSignature(state({ armed: true }))).not.toBe(changeSignature(state({ armed: false })));
  });
});

/**
 * Review item 4. Undo puts privacy back with everything else, so on a broadcast that is private
 * now, undoing can make it public. The dashboard has to be able to say so before the press — the
 * undo readout carries the privacy the undo point will write, whatever the current one is, and
 * null only when the point never captured one. It does not compare with the cached privacy: the
 * cache can be stale, and a readout that is null for "the same as now" and for "none captured"
 * cannot tell the dashboard which (second review of #85).
 */
describe("buildDashboardState and what undo would restore", () => {
  const build = (cache: CacheState) =>
    buildDashboardState(
      {
        get: () =>
          ({
            presets: [],
            service: { apiEnabled: true },
            targetPin: null,
            liveEligibility: { mode: "unknown", reason: null, message: null, checkedAt: null },
            preparedBroadcasts: [],
          }) as unknown as Store,
      } as JsonStore,
      { snapshot: () => cache, activePresetId: () => cache.activePresetId, failurePersists: () => false, pressDecision: () => null, signalKey: () => null } as unknown as StateCache,
      { isBusy: () => false } as unknown as ActionRunner,
      {
        snapshot: () => ({ date: "2026-12-07", used: 0, limit: 10000, remaining: 10000 }),
      } as unknown as QuotaTracker,
      { pending: () => null } as unknown as FillRequests,
    );
  const withUndo = (
    current: "public" | "unlisted" | "private" | null,
    payload: Record<string, string>,
  ): CacheState =>
    cacheSchema.parse({
      status: { broadcastId: "bc1", title: "Now", privacyStatus: current, isLive: true },
      undoSnapshot: {
        payload: { title: "Before", ...payload },
        label: "Before",
        capturedAt: "2026-12-07T10:00:00.000Z",
        targetId: "bc1",
      },
    });

  it("names the privacy the undo point will write when it differs from the current one", () => {
    expect(build(withUndo("private", { privacyStatus: "public" })).undo).toEqual({
      label: "Before",
      capturedAt: "2026-12-07T10:00:00.000Z",
      privacy: "public",
      targetTitle: null,
      elsewhere: null,
    });
  });

  it("names it too when it equals the cached current privacy, which may be stale", () => {
    expect(build(withUndo("public", { privacyStatus: "public" })).undo?.privacy).toBe("public");
    expect(build(withUndo("private", { privacyStatus: "private" })).undo?.privacy).toBe("private");
  });

  it("is null only when the undo point captured no privacy", () => {
    expect(build(withUndo("private", {})).undo?.privacy).toBeNull();
    expect(build(withUndo(null, {})).undo?.privacy).toBeNull();
  });

  it("follows the category-carrying undo point (#79) without being thrown by it", () => {
    const cache = withUndo("unlisted", { privacyStatus: "private", category: "27" });
    expect(build(cache).undo?.privacy).toBe("private");
  });

  it("names the privacy when the current one is not known", () => {
    expect(build(withUndo(null, { privacyStatus: "public" })).undo?.privacy).toBe("public");
  });

  it("no longer carries the old restoresPrivacy field", () => {
    expect(build(withUndo("private", { privacyStatus: "public" })).undo).not.toHaveProperty(
      "restoresPrivacy",
    );
  });

  it("stays null as a whole when there is nothing to undo", () => {
    const cache = cacheSchema.parse({ status: { title: null, privacyStatus: null, isLive: false } });
    expect(build(cache).undo).toBeNull();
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
      privacy: "public",
      targetTitle: null,
      elsewhere: null,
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

// A tester made a broadcast days ahead on the Vertical key, and the Prepared panel went green with
// "on the key the encoder uses". The readout now checks the record's key against the key the press
// asked for (not the default key: a Vertical broadcast made on purpose is prepared), and the state
// names the key "Signal in" reads.
describe("buildDashboardState: the prepared key and the signal key", () => {
  const record = (streamId: string | null, intendedStreamId: string | null = streamId): PreparedBroadcast => ({
    id: "made-here",
    title: "Friday vertical",
    privacyStatus: "unlisted",
    scheduledStartTime: new Date(Date.now() + 72 * 3_600_000).toISOString(),
    streamId,
    watchUrl: "https://www.youtube.com/watch?v=made-here",
    createdAt: new Date().toISOString(),
    presetId: null,
    airedAt: null,
    retiredAt: null,
    retiredReason: null,
    intendedStreamId,
  });
  const build = (opts: {
    defaultKey: string | null;
    record: PreparedBroadcast;
    signal?: unknown;
    air?: unknown;
    status?: { broadcastId: string; title: string };
    apiEnabled?: boolean;
  }) => {
    const cache = cacheSchema.parse({
      status: { title: null, privacyStatus: null, isLive: false, ...opts.status },
      air: opts.air ?? null,
    });
    return buildDashboardState(
      {
        get: () =>
          ({
            presets: [],
            service: { apiEnabled: opts.apiEnabled ?? true },
            targetPin: null,
            defaults: { defaultStreamBoundId: opts.defaultKey },
            liveEligibility: { mode: "unknown", reason: null, message: null, checkedAt: null },
            preparedBroadcasts: [opts.record],
          }) as unknown as Store,
      } as JsonStore,
      {
        snapshot: () => cache,
        activePresetId: () => null,
        failurePersists: () => false,
        pressDecision: () => null,
        signalKey: () => opts.signal ?? null,
      } as unknown as StateCache,
      { isBusy: () => false } as unknown as ActionRunner,
      { snapshot: () => ({ date: "2026-12-07", used: 0, limit: 10000, remaining: 10000 }) } as unknown as QuotaTracker,
      { pending: () => null } as unknown as FillRequests,
    );
  };

  // Tester report 4, item 3: green said "start the encoder" over a broadcast the encoder does not
  // reach. A Vertical broadcast made on purpose now reads yellow, with a remedy that allows for it.
  it("calls a broadcast on a key other than the default not on the encoder's key", () => {
    const s = build({ defaultKey: "stream-main", record: record("stream-vertical") });
    expect(s.prepared.state).toBe("notEncoderKey");
    expect(s.prepared.keyColor).toBe("Yellow");
  });

  it("names the broadcast the air readout says airs first", () => {
    const s = build({
      defaultKey: "stream-main",
      record: record("stream-backup"),
      air: { state: "will-air", id: "pub", title: "Public show", leftovers: [] },
    });
    expect(s.prepared.state).toBe("airsFirst");
    expect(s.prepared.airsFirst).toEqual({ id: "pub", title: "Public show", onAir: false });
  });

  it("reads the pushed air readout, and not the cached one while the API is paused", () => {
    const air = { state: "will-air", id: "pub", title: "Public show", leftovers: [] };
    const on = build({ defaultKey: "stream-main", record: record("stream-main"), air });
    expect(on.air?.id).toBe("pub");
    // Same key, and YouTube's list names another to air and not ours: our record is stale
    // (review 2 of #118, item 3), so yellow, with the other named.
    expect(on.prepared.state).toBe("airsFirst");
    expect(on.prepared.airsFirst?.id).toBe("pub");
    const paused = build({ defaultKey: "stream-main", record: record("stream-main"), air, apiEnabled: false });
    expect(paused.air).toBeNull();
    expect(paused.prepared.state).toBe("prepared");
    expect(paused.prepared.airsFirst).toBeNull();
  });


  it("calls it another key when the bind landed somewhere other than the key asked for", () => {
    const s = build({ defaultKey: "stream-main", record: record("stream-vertical", "stream-main") });
    expect(s.prepared.state).toBe("otherKey");
    expect(s.prepared.keyColor).toBe("Yellow");
  });

  it("is prepared and bound when the broadcast is on the default key", () => {
    expect(build({ defaultKey: "stream-main", record: record("stream-main") }).prepared.state).toBe("prepared");
  });

  it("carries the key Signal in reads, as the cache names it", () => {
    const signal = { streamId: "stream-vertical", source: "target" };
    expect(build({ defaultKey: "stream-main", record: record("stream-main"), signal }).signalKey).toEqual(signal);
  });

  it("pushes when the signal key moves", () => {
    expect(changeSignature(state({ signalKey: { streamId: "a", source: "target" } }))).not.toBe(
      changeSignature(state({ signalKey: { streamId: "a", source: "default" } })),
    );
  });
});

// Tester report 4, item 2: the go-live latch was invisible and could only be cleared by editing
// store.json. The state now names what is waiting, so the dashboard can show it with a Disarm.
describe("buildDashboardState: the waiting latch", () => {
  const build = (pending: unknown, opts: { isLive?: boolean; apiEnabled?: boolean } = {}) => {
    const cache = cacheSchema.parse({
      status: { broadcastId: "bc-9", title: "Friday khutbah", privacyStatus: "unlisted", isLive: opts.isLive ?? false },
      pendingMetadata: pending,
    });
    return buildDashboardState(
      {
        get: () =>
          ({
            presets: [],
            service: { apiEnabled: opts.apiEnabled ?? true },
            targetPin: null,
            defaults: { defaultStreamBoundId: null },
            liveEligibility: { mode: "unknown", reason: null, message: null, checkedAt: null },
            preparedBroadcasts: [],
          }) as unknown as Store,
      } as JsonStore,
      {
        snapshot: () => cache,
        activePresetId: () => null,
        failurePersists: () => false,
        pressDecision: () => null,
        signalKey: () => null,
      } as unknown as StateCache,
      { isBusy: () => false } as unknown as ActionRunner,
      { snapshot: () => ({ date: "2026-12-10", used: 0, limit: 10000, remaining: 10000 }) } as unknown as QuotaTracker,
      { pending: () => null } as unknown as FillRequests,
    );
  };
  const pending = (over: Record<string, unknown> = {}) => ({
    payload: { title: "Tonight's lesson", privacyStatus: "unlisted" },
    targetId: "bc-9",
    capturedAt: new Date().toISOString(),
    boundStreamId: "s1",
    ...over,
  });

  it("names the title, the privacy and the broadcast it waits for", () => {
    const s = build(pending());
    expect(s.armed).toBe(true);
    expect(s.latch).toEqual({
      title: "Tonight's lesson",
      privacyStatus: "unlisted",
      publicLeft: false,
      targetId: "bc-9",
      targetTitle: "Friday khutbah",
      streamId: "s1",
      capturedAt: expect.any(String),
    });
  });

  it("is null when nothing waits, when it is stale, on air, or paused", () => {
    expect(build(null).latch).toBeNull();
    expect(build(pending({ capturedAt: new Date(Date.now() - 7 * 3_600_000).toISOString() })).latch).toBeNull();
    expect(build(pending(), { isLive: true }).latch).toBeNull();
    expect(build(pending(), { apiEnabled: false }).latch).toBeNull();
  });

  // A replay never makes a broadcast public (replayablePayload), so "(Public)" would promise
  // something that does not happen.
  it("leaves out a public privacy, which the replay drops", () => {
    expect(build(pending({ payload: { title: "T", privacyStatus: "public" } })).latch?.privacyStatus).toBeNull();
  });

  it("leaves the title of a broadcast it cannot name out", () => {
    expect(build(pending({ targetId: "other" })).latch?.targetTitle).toBeNull();
  });

  it("pushes when the latch is disarmed or replaced", () => {
    expect(changeSignature(build(pending()))).not.toBe(changeSignature(build(pending({ payload: { title: "Other" } }))));
  });
});
