import { createHash } from "node:crypto";
import type { JsonStore } from "../storage/jsonStore.js";
import { latchArmed, replayablePayload, type StateCache } from "./stateCache.js";
import type { ActionRunner } from "./actionRunner.js";
import type { QuotaTracker } from "./quota.js";
import type { FillRequests } from "./fillRequests.js";
import { renderTextPng } from "./titleImage.js";
import { pinGoneFor } from "./pinGone.js";
// DashboardState is the shared API contract for the dashboard state / SSE / webhook payloads.
export type { DashboardState } from "@app/shared";
import { describeIngestion, describeTargetState, type DashboardState, type IngestionReadout } from "@app/shared";
import { sharedKeyPolicyOf, summarizePrepared, tieWindowMs, type IngestionSnapshot } from "@app/shared";
import { describeAir, type AirReadout, type AirSnapshot, type CacheState } from "@app/shared";
import { describePress, pressSpecOf, type PressReadout, type PressSpec } from "@app/shared";

/** Assembles the current state from its sources — the single source of truth for the state
 *  route, the SSE stream, and webhook payloads. */
export function buildDashboardState(
  store: JsonStore,
  cache: StateCache,
  runner: ActionRunner,
  quota: QuotaTracker,
  fills: FillRequests,
): DashboardState {
  const c = cache.snapshot();
  const activePresetId = cache.activePresetId();
  const displayLabel = resolveDisplayLabel(store, activePresetId);
  const air = airReadout(c.air, store.get().service.apiEnabled, cache.failurePersists(), c.lastRefreshedAt);
  const press = pressReadouts(store, cache);
  return {
    status: c.status,
    activePresetId,
    displayLabel,
    slugPng: renderTextPng(displayLabel, "slug"),
    titlePng: c.status.title ? renderTextPng(c.status.title, "title") : null,
    // The title the next press updates, Arabic-safe for a Companion key (fifteenth review, item 4).
    pressTitlePng: press.nextPress.action === "update" && press.nextPress.title ? renderTextPng(press.nextPress.title, "title") : null,
    health: c.health,
    healthMessage: c.healthMessage,
    lastRefreshedAt: c.lastRefreshedAt,
    busy: runner.isBusy(),
    quota: quota.snapshot(),
    undo: undoReadout(c),
    apiEnabled: store.get().service.apiEnabled,
    fillRequest: fills.pending(),
    targetConflict: c.targetConflict,
    targetPin: store.get().targetPin,
    // Derived from the cache and the pin the app already holds — no YouTube call, so a Companion
    // key can read where a press will land on every push without spending quota (issue 076).
    target: describeTargetState(c.status, store.get().targetPin),
    ingestion: toIngestionReadout(c.ingestion),
    signalKey: cache.signalKey(),
    liveEligibility: store.get().liveEligibility,
    // Read from the ownership record, not from YouTube: it is free, so the answer to "is tonight
    // ready?" can ride every push instead of being a button somebody has to remember to press.
    // Checked in order against the key the press asked for (a bind that landed elsewhere is
    // `otherKey`), the default stream key, the operator's statement of the key OBS pushes to (a
    // broadcast on another key is `notEncoderKey`, not green), and the air readout below: when it
    // names another broadcast as the one the encoder airs first, the readout says so: yellow
    // `airsFirst` when ours is off the key, set aside or behind an earlier leftover; still green
    // `prepared`, with the other named, for the soonest-first evening on one key.
    prepared: summarizePrepared(
      store.get().preparedBroadcasts,
      Date.now(),
      store.get().defaults?.defaultStreamBoundId ?? null,
      tieWindowMs(store.get().defaults),
      sharedKeyPolicyOf(store.get().defaults),
      // Ranked with the auto-start facts the target was ranked with (the last upcoming list).
      c.autoStartOff,
      air,
    ),
    air,
    // The latch, read with the replay's own lifetime, so "a title is waiting to land" means
    // exactly what would land it: applied while idle, still fresh enough to replay (six hours),
    // with the switch on and nothing yet on air (spec 5.6, trigger 3). Not the 30-minute fast-probe
    // window: past it the latch still replays, only the server looks less often (review item 14).
    armed: latchArmed({
      cache: c,
      apiEnabled: store.get().service.apiEnabled,
      now: Date.now(),
    }),
    latch: latchReadout(c, store.get().service.apiEnabled, store.get().preparedBroadcasts),
    presetsVersion: presetsVersion(store.get().presets),
    pinGone: pinGoneFor(store).read({ targetId: c.status.broadcastId, pinnedId: store.get().targetPin?.id ?? null }),
    // From the lists the last refresh read, by the rule the press itself decides with — so a
    // Companion key can say "Updates “X”" or "Creates new" before the press, at no quota.
    ...press,
    // Undo cannot take a create back: the dashboard points to Delete instead (QA of #121, UX 7).
    lastPressCreated: lastPressCreated(cache),
  };
}

/**
 * What the armed latch will apply, for the dashboard's "Waiting to apply" line and its Disarm
 * (tester report 4, item 2). Null exactly when `armed` is false: the same lifetime, the same
 * switch, nothing on air.
 */
export function latchReadout(
  c: CacheState,
  apiEnabled: boolean,
  prepared: ReadonlyArray<{ id: string; title: string }>,
): DashboardState["latch"] {
  const pending = c.pendingMetadata;
  if (!pending || !latchArmed({ cache: c, apiEnabled, now: Date.now() })) return null;
  const targetTitle =
    c.status.broadcastId === pending.targetId && c.status.title
      ? c.status.title
      : (prepared.find((p) => p.id === pending.targetId)?.title ?? null);
  const replay = replayablePayload(pending.payload);
  return {
    title: pending.payload.title ?? null,
    // What the replay will send: it never makes a broadcast public, so a public privacy is dropped,
    // and said dropped so the dashboard can tell the operator before it happens.
    privacyStatus: replay.payload.privacyStatus ?? null,
    publicLeft: replay.publicDropped,
    targetId: pending.targetId,
    targetTitle,
    streamId: pending.boundStreamId ?? null,
    capturedAt: pending.capturedAt,
  };
}

/**
 * A short fingerprint of the preset list, so a client holding its own copy (Companion's preset
 * dropdowns) knows from the push alone when to read the list again. Any change to any preset moves
 * it — added, removed, renamed, reordered — and nothing else does.
 */
export function presetsVersion(presets: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(presets)).digest("base64url").slice(0, 16);
}

/**
 * The air readout as the surfaces show it (PRD-18). Cached by the refresh, worded here.
 *
 * Not shown while the switch is off: the app has stopped reading the channel, so the last answer
 * would be presented as if current. It reads "Not known" once refreshes have kept failing
 * (`failurePersists`: offline, sign-in broken, or a run of failures past the threshold): "Will
 * air" from before an outage is not a fact about now. Through a single failed refresh it keeps
 * the last answer, as health does with the buttons, so one YouTube 5xx does not clear a red
 * "Nothing will air". Either way it carries when the channel was last read, for its age.
 */
export function airReadout(
  air: AirSnapshot | null,
  apiEnabled: boolean,
  failurePersisted: boolean,
  refreshedAt: string | null,
): AirReadout | null {
  if (!apiEnabled || !air) return null;
  if (failurePersisted) return describeAir({ state: "unknown", id: null, title: null, leftovers: null }, refreshedAt);
  return describeAir(air, refreshedAt);
}

/**
 * The Undo affordance, or null whenever pressing it would be refused: nothing saved, a point
 * saved before points named their broadcast, or a point for a broadcast that is no longer the
 * target. Hidden rather than offered and refused, so neither the dashboard's button nor a
 * Companion key's `undo_label` promises an undo that would do nothing.
 *
 * Judged against the target the cache last resolved; the runner checks again against a fresh
 * resolve when Undo is pressed, so a readout one refresh behind can never write to the wrong one.
 *
 * `privacy` is the privacy the point will write: undo restores privacy with the rest of the owned
 * fields (core/actionRunner.ts snapshotOf), so on a broadcast that is private now it can make it
 * public, and the dashboard says so before the press (review item 4). It is the point's captured
 * privacy, null only when the point captured none (an out-of-enum value is dropped at capture).
 * It is not compared with the cached current privacy: that can be stale, and a null meaning both
 * "the same as now" and "none captured" left the dashboard unable to tell an undo that writes
 * public from one that writes nothing (second review of #85).
 *
 * No entry in changeSignature: it is a pure function of the undo point, which `capturedAt`
 * identifies, and of the target id, which the signature already carries.
 */
export function undoReadout(
  c: Pick<CacheState, "undoSnapshot" | "status"> & Partial<Pick<CacheState, "lastPressElsewhere">>,
): DashboardState["undo"] {
  const point = c.undoSnapshot;
  // A spent point (Undo already used it) offers nothing to undo.
  if (!point?.targetId || point.spent || point.targetId !== c.status.broadcastId) return null;
  // A press elsewhere after this point was saved: Undo reverts the point, not that press, and says
  // so (caveat rules, 2026-12-15). A later change on the target saves a newer point and ends it.
  const off = c.lastPressElsewhere ?? null;
  const elsewhere =
    off && off.id !== point.targetId && Date.parse(off.at) >= Date.parse(point.capturedAt) ? { id: off.id, title: off.title } : null;
  return {
    label: point.label,
    capturedAt: point.capturedAt,
    privacy: point.payload.privacyStatus ?? null,
    targetTitle: point.targetTitle ?? null,
    elsewhere,
  };
}

/**
 * Attaches the glossary's copy to a raw reading, so every surface says the same words about it
 * (issue 021's rule, applied to issue 059's states). Done here rather than in each consumer
 * because one consumer — the Companion module — is bundled standalone and cannot import the
 * glossary at runtime; a second copy of this mapping is exactly what would drift.
 */
export function toIngestionReadout(snapshot: IngestionSnapshot | null): IngestionReadout | null {
  if (!snapshot) return null;
  const { state, label, meaning, remedy } = describeIngestion(snapshot);
  return { ...snapshot, state, label, meaning, remedy };
}

/**
 * The label shown on a button: the active preset's slug, its title when the slug is unset (a
 * generated id means nothing on a key — tester report 4), its id only when both are blank, or
 * "Custom" when no preset is active (PRD §5.4). Kept out of the cache so editing a preset's
 * slug takes effect immediately without a re-apply.
 */
export function resolveDisplayLabel(store: JsonStore, activePresetId: string | null): string {
  if (!activePresetId) return "Custom";
  const preset = store.get().presets.find((p) => p.id === activePresetId);
  if (!preset) return "Custom";
  if (preset.slug.trim()) return preset.slug;
  return preset.title.trim() ? preset.title : preset.id;
}

/**
 * A signature of the fields worth pushing. Excludes `lastRefreshedAt` (a 60s heartbeat that
 * doesn't change anything visible) and buckets quota to ~1% steps so a stream of cheap reads
 * doesn't spam subscribers while still surfacing meaningful budget movement. The base64 PNGs
 * are omitted — they are pure functions of `displayLabel` and `status.title`, both included, so
 * the signature still moves exactly when an image changes without hashing kilobytes of it.
 */
export function changeSignature(s: DashboardState): string {
  const quotaBucket = s.quota.limit > 0 ? Math.floor((s.quota.used / s.quota.limit) * 100) : 0;
  return JSON.stringify([
    // The broadcast, not just its title: two broadcasts can carry the same one, and the player
    // (issue 065) links to whichever this names.
    s.status.broadcastId,
    s.status.title,
    s.status.privacyStatus,
    s.status.isLive,
    s.status.noTarget,
    s.activePresetId,
    s.displayLabel,
    s.health,
    s.healthMessage,
    s.busy,
    s.undo?.capturedAt ?? null,
    // A press off the target keeps the point but changes what Undo's readout says (caveat rules).
    s.undo?.elsewhere?.id ?? null,
    s.apiEnabled,
    quotaBucket,
    s.fillRequest?.id ?? null,
    // The whole conflict, not just its code: the banner names the stray broadcast ids, so a
    // conflict that keeps its code while the ids or count change still has to push.
    s.targetConflict
      ? [s.targetConflict.code, s.targetConflict.message, s.targetConflict.ids]
      : null,
    // Pinning or clearing changes where the next action lands, so it has to reach the dashboard
    // immediately rather than waiting for the next refresh to move something else. `target` needs
    // no entry of its own: it is a pure function of this, the broadcast id, the title and the two
    // status flags, all of which are already above.
    s.targetPin?.id ?? null,
    // The state, the key it is about, and `checkedAt` bucketed to the minute. The state alone
    // would never push an unchanged answer — and the whole readout turns on its age: the panel
    // prints "read 4 minutes ago" and the Companion feedback exposes `ingestion_checked_at`, so a
    // stamp that freezes at "just now" while the server re-reads every minute is precisely the
    // "the encoder is fine, look, it says receiving" mistake this readout exists to prevent.
    // Bucketing keeps it to the poll cadence rather than a push per millisecond of jitter.
    s.ingestion
      ? [s.ingestion.streamId, s.ingestion.state, Math.floor(Date.parse(s.ingestion.checkedAt) / 60_000)]
      : null,
    // The mode, so riding mode reaches the dashboard the moment it is detected. Without it the
    // notice — and the disabled creation controls it explains — would wait for an unrelated
    // field to move, which on an idle channel can be a long time.
    s.liveEligibility.mode,
    // The state and the broadcast it is about. Both, because preparing a second broadcast while
    // one already stands leaves the state unchanged while the link on the key — and the thing the
    // operator is about to send the audience — is a different one.
    // The meaning too: with no default key set, "prepared" says the key could not be checked, and
    // setting the default changes those words without moving the state.
    // And the broadcast it airs after, which can change under an unchanged state.
    [s.prepared.state, s.prepared.id, s.prepared.meaning, s.prepared.airsFirst?.id ?? null],
    // Which key "Signal in" names. The target moving to a broadcast on another key changes the key
    // the panel and Check now are about before any reading of it arrives.
    s.signalKey ? [s.signalKey.streamId, s.signalKey.source] : null,
    // The state, the broadcast and its title, and which leftovers sit on the key with theirs. A
    // leftover appearing under an unchanged state (still "contested") is exactly what the deck must
    // hear about, and so is a retitle: the key shows the title.
    s.air
      ? [s.air.state, s.air.id, s.air.title, s.air.leftovers?.map((l) => [l.id, l.title, l.privacyStatus]) ?? null]
      : null,
    // Arming and disarming change whether "Nothing will air" is urgent on the dashboard, so they
    // push on their own rather than waiting for something else to move.
    s.armed,
    // What is waiting, so a second apply while armed (a new title) reaches the Disarm line.
    s.latch ? [s.latch.capturedAt, s.latch.title, s.latch.privacyStatus] : null,
    // A preset saved, renamed or deleted has to reach Companion's dropdowns without a keypress.
    s.presetsVersion,
    // Every tab says the pinned broadcast was deleted, and stops saying it, together.
    s.pinGone?.id ?? null,
    // What the next preset press does: a deck key shows it, so a change pushes on its own.
    [s.nextPress.action, s.nextPress.id, s.nextPress.title, s.nextPress.reason, s.nextPress.short ?? null],
    s.lastPressCreated?.id ?? null,
    JSON.stringify(s.presetPress),
  ]);
}

/**
 * What a preset press would do: for a preset on the default key (`nextPress`, Companion's readout),
 * and for each preset with its own keys (`presetPress`), so the dashboard and the fill page expect
 * what the server decides for that preset (second review of #121). Decided once per distinct set of
 * keys, from the lists the last refresh read: no quota.
 */
function pressReadouts(
  store: JsonStore,
  cache: Pick<StateCache, "pressDecision" | "failurePersists">,
): { nextPress: PressReadout; presetPress: Record<string, PressReadout> } {
  const s = store.get();
  const defaultKey = s.defaults?.defaultStreamBoundId ?? null;
  const now = Date.now();
  const bySpec = new Map<string, PressReadout>();
  const read = (spec: PressSpec): PressReadout => {
    const key = `${spec.anyKey ? "any" : "own"}:${spec.pressKey ?? ""}`;
    let readout = bySpec.get(key);
    if (!readout) {
      readout = describePress({
        decision: cache.pressDecision(now, spec),
        apiEnabled: s.service.apiEnabled,
        known: !cache.failurePersists(),
        riding: s.liveEligibility.mode === "riding",
        createKey: spec.pressKey,
      });
      bySpec.set(key, readout);
    }
    return readout;
  };
  const presetPress: Record<string, PressReadout> = {};
  for (const p of s.presets) presetPress[p.id] = read(pressSpecOf(p, defaultKey));
  return { nextPress: read(pressSpecOf(null, defaultKey)), presetPress };
}

/** The newest broadcast a preset press created that may still be reused, named for the Undo hint. */
function lastPressCreated(cache: Partial<Pick<StateCache, "madeByPresses">>): { id: string; title: string | null } | null {
  // Optional: a cache stand-in that knows no presses has none.
  const made = cache.madeByPresses?.()[0];
  return made ? { id: made.id, title: made.broadcast.title } : null;
}
