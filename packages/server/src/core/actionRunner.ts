import type { youtube_v3 } from "googleapis";
import type { JsonStore } from "../storage/jsonStore.js";
import type {
  PendingMetadata,
  PrivacyStatus,
  TargetConflict,
  UndoSnapshot,
} from "../storage/schema.js";
import { AppError } from "./errors.js";
import { applyPlan, getBroadcast, resolveTarget, toStatus } from "../youtube/broadcasts.js";
import { resolve, presetToPayload, type BroadcastResource, type MetadataPayload } from "./resolve.js";
import { resolvePresetText, type ResolvedVar } from "./template.js";
import { hasReplayableField, ReplayRefused, replayablePayload, type StateCache } from "./stateCache.js";
import type { StateEvents } from "./events.js";
import { categoryForCode, isRefusal, levelForCode, type Logger } from "./logger.js";
import { mapYouTubeError } from "../youtube/client.js";
import { isolate } from "@app/shared";

/**
 * A payload, or a function that builds one from the freshly-GET'd broadcast. The function
 * form lets actions like "toggle privacy" derive their target value from live state
 * without spending a second GET (PRD §6 read-modify-write already fetches once).
 */
type PayloadInput = MetadataPayload | ((current: BroadcastResource) => MetadataPayload);

/** private <-> public toggle. unlisted counts as "visible", so it flips to private. */
export function togglePrivacy(current: PrivacyStatus | string | null | undefined): PrivacyStatus {
  return current === "private" ? "public" : "private";
}

const PRIVACY_VALUES: readonly string[] = ["public", "unlisted", "private"];

/**
 * Extracts the owned metadata fields from a live broadcast into an undo payload. Category
 * lives on the video resource (not fetched here), so undo restores title/description/
 * privacy/stream-binding and leaves category untouched.
 *
 * `targetId` is the broadcast these were read from. applyPayload GETs exactly the target it
 * resolved and writes back to it, so this is also the broadcast the change lands on — and the
 * only one undo will ever write this point to.
 */
export function snapshotOf(current: BroadcastResource): UndoSnapshot {
  const privacy = current.status?.privacyStatus;
  const boundStreamId = current.contentDetails?.boundStreamId;
  return {
    payload: {
      title: current.snippet?.title ?? undefined,
      description: current.snippet?.description ?? undefined,
      privacyStatus:
        typeof privacy === "string" && PRIVACY_VALUES.includes(privacy)
          ? (privacy as PrivacyStatus)
          : undefined,
      streamBoundId: typeof boundStreamId === "string" ? boundStreamId : undefined,
    },
    label: (current.snippet?.title as string | undefined) ?? null,
    capturedAt: new Date().toISOString(),
    ...(typeof current.id === "string" ? { targetId: current.id } : {}),
  };
}

/**
 * The refusal for an undo whose broadcast is no longer the target. Named by the title that
 * broadcast had once the change landed — what the operator last saw it called. Not by `label`,
 * the title from before the change, which it no longer has.
 */
function undoTargetChanged(targetTitle: string | null | undefined): AppError {
  const which = targetTitle ? `“${isolate(targetTitle)}”` : "the broadcast you changed";
  return new AppError(
    "UNDO_TARGET_CHANGED",
    `Undo was for ${which}, which is no longer the target — nothing changed.`,
  );
}

/**
 * The latch Undo leaves on `targetId`, the broadcast it restored.
 *
 * Undo latches nothing of its own: what it restores is a whole broadcast's state, privacy
 * included, and replayed onto a broadcast YouTube auto-started it would land where nobody set it.
 * And it drops a latch standing for that broadcast. That latch is the change being taken back, or
 * holds it merged in, so it is no intent to carry onto the next broadcast. Nothing is put back in
 * its place: an older latch, restored, could belong to another broadcast or have outlived its TTL.
 * A latch for another broadcast was standing before the undone change too, and stays.
 */
export function latchAfterUndo(existing: PendingMetadata | null, targetId: string): PendingMetadata | null {
  return existing?.targetId === targetId ? null : existing;
}

/**
 * Whether metadata written to this broadcast ends the latch: it was set there, or waits for a
 * broadcast on that key. A change to any other broadcast (a test on another key) is no reason to
 * drop the title set for the show.
 */
export function endsLatch(latch: PendingMetadata, targetId: string, boundStreamId: string | null): boolean {
  return latch.targetId === targetId || (!!latch.boundStreamId && latch.boundStreamId === boundStreamId);
}

/**
 * Narrows a payload to the fields worth replaying onto a broadcast YouTube minted after the
 * fact. Stream binding is excluded (the encoder is already feeding the live broadcast by then);
 * a payload carrying none of these latches nothing.
 *
 * `boundStreamId` is the key the written broadcast is bound to once the write lands: a replay
 * only ever lands on a live broadcast bound to that same key (StateCache.replayEligible).
 */
export function pendingFrom(
  payload: MetadataPayload,
  targetId: string,
  boundStreamId: string | null,
): PendingMetadata | null {
  const carried = {
    title: payload.title,
    description: payload.description,
    privacyStatus: payload.privacyStatus,
    category: payload.category,
  };
  const hasIntent = Object.values(carried).some((v) => v !== undefined);
  if (!hasIntent) return null;
  return { payload: carried, targetId, capturedAt: new Date().toISOString(), boundStreamId };
}

/**
 * Folds a new idle action into whatever intent is already latched for the same broadcast.
 *
 * The latch has to describe the ghost broadcast's *final* owned state, not the last action's
 * fields: set a title, then flip privacy, and a wholesale replace would drop the title — the
 * replay would then land privacy on the broadcast that airs and leave YouTube's default title
 * on screen. A narrower action only overwrites the fields it actually carries.
 *
 * A different target means a different broadcast holds those earlier fields, so nothing is
 * carried over — the new action starts the latch fresh. The key is always the newest action's.
 */
export function mergePending(
  existing: PendingMetadata | null | undefined,
  payload: MetadataPayload,
  targetId: string,
  boundStreamId: string | null,
): PendingMetadata | null {
  const next = pendingFrom(payload, targetId, boundStreamId);
  // An action carrying none of the replayable fields (a bare stream re-bind) says nothing about
  // the latched intent, so it leaves it standing rather than disarming it. This holds whichever
  // broadcast it ran against: a re-bind on some other target is still no reason to drop a title
  // the operator set for tonight.
  if (!next) return existing ?? null;
  if (!existing || existing.targetId !== targetId) return next;
  return {
    ...next,
    payload: {
      ...existing.payload,
      ...Object.fromEntries(Object.entries(next.payload).filter(([, v]) => v !== undefined)),
    },
  };
}

export interface ActionResult {
  status: { title: string | null; privacyStatus: string | null; isLive: boolean };
  target: { id: string; isLive: boolean };
  /** Present on preset actions: how each template variable resolved (PRD §4). */
  resolvedVars?: ResolvedVar[];
}

/**
 * Serializes actions with a single global busy flag and a depth-1 queue (PRD §5.5).
 * At most one action runs at a time; at most one may wait. A third concurrent request
 * is rejected with BUSY_TRY_AGAIN.
 */
export class ActionRunner {
  private busy = false;
  private queued: (() => void) | null = null;
  /**
   * When an operator action last landed metadata on a broadcast, by the stream key it is on. Read
   * only by replayPending, to tell "my latched payload is still the newest thing the operator
   * asked for" from "they have edited since". By key because the latch is: an edit to a test on
   * another key is not an edit to the show. Replays do not update it — a replay is the resolution
   * of an older intent, never a newer one.
   */
  private readonly lastAppliedAt = new Map<string, number>();

  constructor(
    private readonly yt: youtube_v3.Youtube,
    private readonly store: JsonStore,
    private readonly cache: StateCache,
    private readonly events?: StateEvents,
    private readonly logger?: Logger,
  ) {}

  isBusy(): boolean {
    return this.busy;
  }

  /**
   * Rejects — before any YouTube call — when the operator has switched the API off from the
   * dashboard, so an idle service never spends quota on a stray Companion button press.
   */
  private assertEnabled(): void {
    if (!this.store.get().service.apiEnabled) throw new AppError("SERVICE_DISABLED");
  }

  /** Set the busy flag and push a change so the "processing" indicator updates promptly. */
  private setBusy(value: boolean): void {
    if (this.busy === value) return;
    this.busy = value;
    this.events?.emitChange();
  }

  /**
   * Applies a preset by id (PRD §5.3 /action/preset). Optional `vars` fill in `{name}`
   * template variables in the preset title/description (PRD §1-2). Rejects with
   * MISSING_TEMPLATE_VARS — before any YouTube call — when a field has an unresolved
   * variable and no fallback text.
   */
  async runPreset(presetId: string, vars: Record<string, string> = {}): Promise<ActionResult> {
    this.assertEnabled();
    const preset = this.store.get().presets.find((p) => p.id === presetId);
    if (!preset) throw new AppError("INVALID_PRESET", `Preset '${presetId}' not found`);
    const resolved = resolvePresetText(preset, vars);
    if (resolved.missing.length > 0) {
      throw new AppError(
        "MISSING_TEMPLATE_VARS",
        `Unresolved template variables: ${resolved.missing.join(", ")}`,
      );
    }
    return this.enqueue(async () => {
      const payload = presetToPayload(preset);
      payload.title = resolved.title;
      payload.description = resolved.description;
      const result = await this.applyPayload(payload);
      // The title this action actually put on the broadcast, templates resolved — taken from the
      // merged plan (what we sent), since the PUT response is not read back. A refresh compares
      // against it to notice the metadata being changed outside this app; the comparison trims,
      // so YouTube normalizing the stored value is not mistaken for such an edit.
      // The target id goes on record too: it scopes the reconcile to the broadcast this preset
      // actually wrote to, so a target switch (an auto-start mint, a transient empty list) is not
      // mistaken for the metadata being changed outside the app.
      await this.cache.setActivePreset(
        presetId,
        result.status.title ?? resolved.title,
        result.target.id,
      );
      return { ...result, resolvedVars: resolved.resolvedVars };
    });
  }

  /** Applies an ad-hoc payload (PRD §5.3 /action/update). Clears active preset. */
  async runUpdate(payload: MetadataPayload): Promise<ActionResult> {
    this.assertEnabled();
    return this.enqueue(async () => {
      const result = await this.applyPayload(payload);
      await this.cache.setActivePreset(null);
      return result;
    });
  }

  /**
   * Sets or toggles only the privacy status, leaving every other owned field on the
   * current target untouched. `status` sets an explicit value; when omitted, the current
   * privacy is flipped private <-> public. Clears the active preset because the state now
   * diverges from whatever preset was applied.
   */
  async runPrivacy(arg: { status?: PrivacyStatus }): Promise<ActionResult> {
    this.assertEnabled();
    return this.enqueue(async () => {
      const result = await this.applyPayload(
        (current) => ({
          privacyStatus: arg.status ?? togglePrivacy(current.status?.privacyStatus),
        }),
        // A privacy flip must not silently re-apply the default category or re-bind the
        // default stream mid-broadcast — touch privacy only.
        { skipDefaults: true },
      );
      await this.cache.setActivePreset(null);
      return result;
    });
  }

  /**
   * Restores the metadata captured before the most recent change (PRD feature: undo).
   * Recovers a misfired ad-hoc update or preset on a live stream. Throws NO_UNDO_AVAILABLE
   * if nothing has been changed yet. Clears the active preset since state now diverges.
   *
   * Only ever onto the broadcast the point was saved on. When another broadcast is the target
   * now it refuses with UNDO_TARGET_CHANGED and writes nothing — the point holds that broadcast's
   * privacy, and written onto a private test broadcast it would make it public. A point saved
   * before points named their broadcast cannot be checked, so it counts as nothing to undo.
   *
   * A refused point is kept, not dropped: it can only ever land on its own broadcast, so keeping
   * it is safe, and it is still the right undo if that broadcast becomes the target again (a pin
   * put back, a target that flipped for one refresh). The next change replaces it anyway.
   *
   * Nor does it reach another broadcast through the latch: it latches nothing it restores, and
   * it drops the latch standing for its broadcast (see latchAfterUndo).
   */
  async runUndo(): Promise<ActionResult> {
    this.assertEnabled();
    // Refused before queueing when idle: nothing to undo is no reason to flash busy. Not while
    // busy, though — the running action may be about to save the very point this Undo is for.
    if (!this.busy) this.undoablePoint();
    return this.enqueue(async () => {
      // Read when its turn comes: an undo queued behind an action must undo that action — and
      // a point is only saved once a write lands, so one YouTube refused has not replaced it.
      const point = this.undoablePoint();
      // skipDefaults so undo restores exactly the captured values and doesn't re-inject
      // the app-default category/stream.
      const result = await this.applyPayload(point.payload, { skipDefaults: true, undoing: point });
      await this.cache.setActivePreset(null);
      return result;
    });
  }

  /** The saved undo point, if it can be undone at all — else NO_UNDO_AVAILABLE. */
  private undoablePoint(): UndoSnapshot & { targetId: string } {
    const point = this.store.get().cache.undoSnapshot;
    if (!point) throw new AppError("NO_UNDO_AVAILABLE");
    if (!point.targetId) {
      throw new AppError(
        "NO_UNDO_AVAILABLE",
        "Nothing to undo — the last change was saved by an earlier version that did not record which broadcast it was made to, so it cannot be undone safely.",
      );
    }
    return { ...point, targetId: point.targetId };
  }

  /**
   * Re-applies metadata that was set while idle onto the broadcast that actually went live
   * (PRD-12 §2). Called by the state cache the moment it sees a live broadcast whose id differs
   * from the one the operator wrote to — the "set the title, then go live" fix.
   *
   * `skipDefaults` because this replays a specific captured intent: the app default category and
   * stream binding were already resolved when the operator applied it, and re-binding a stream
   * that is mid-broadcast would cut the feed.
   *
   * Never makes the broadcast public (replayablePayload): the cache strips that already, and it is
   * stripped again here, at the write, so no other caller can bring it back.
   *
   * Only ever onto `targetId`, the broadcast the cache checked. This queues and resolves the target
   * afresh, so by then another broadcast may be the target, or this one may have ended or moved to
   * another key: it throws ReplayRefused, having written nothing.
   *
   * Returns null when the replay was superseded, or left nothing to write, and nothing was written.
   */
  async replayPending(pending: PendingMetadata, targetId: string): Promise<ActionResult | null> {
    this.assertEnabled();
    const { payload } = replayablePayload(pending.payload);
    if (!hasReplayableField(payload)) return null;
    return this.enqueue(async () => {
      // The replay queues behind operator actions, so by the time it runs an action that started
      // moments earlier may already have written newer metadata to the broadcast that aired.
      // Writing the older latched payload on top would silently revert that edit — precisely when
      // the operator is fixing what is on screen. Their newer intent wins; the latch is already
      // cleared by the caller either way.
      const boundStreamId = pending.boundStreamId ?? null;
      if (boundStreamId && (this.lastAppliedAt.get(boundStreamId) ?? 0) > Date.parse(pending.capturedAt)) {
        return null;
      }
      return this.applyPayload(payload, { skipDefaults: true, replay: { targetId, boundStreamId } });
    });
  }

  /** A drift conflict already on the cache, which only a later refresh can clear. */
  private keptDrift(): TargetConflict | null {
    const existing = this.store.get().cache.targetConflict;
    return existing?.code === "TARGET_DRIFT" ? existing : null;
  }

  /** The GET -> merge -> PUT pipeline (PRD §3.3, §6). */
  private async applyPayload(
    input: PayloadInput,
    opts: {
      skipDefaults?: boolean;
      /** The broadcast and key a replay was checked against; it writes only if both still hold. */
      replay?: { targetId: string; boundStreamId: string | null };
      /**
       * The undo point this press restores, when it is Undo. It writes only if the target
       * resolves to that point's broadcast — otherwise it refuses with UNDO_TARGET_CHANGED
       * before the GET, the undo point and the write, so a refusal costs only the target lookup
       * and changes nothing. And it latches nothing, dropping the latch for its broadcast
       * (see latchAfterUndo).
       */
      undoing?: UndoSnapshot & { targetId: string };
    } = {},
  ): Promise<ActionResult> {
    try {
      // autoStartMint is a refresh-time signal (see stateCache.driftConflict); dropped here so
      // the action result stays the {id, isLive} pair the API contract promises.
      const { conflict, autoStartMint: _mint, ...target } = await resolveTarget(
        this.yt,
        Date.now(),
        this.store.get().targetPin?.id ?? null,
      );
      if (opts.undoing && target.id !== opts.undoing.targetId) {
        throw undoTargetChanged(opts.undoing.targetTitle);
      }
      if (opts.replay && target.id !== opts.replay.targetId) throw new ReplayRefused();
      const current = await getBroadcast(this.yt, target.id);
      const currentKey = current.contentDetails?.boundStreamId ?? null;
      if (opts.replay && !(toStatus(current).isLive && currentKey && currentKey === opts.replay.boundStreamId)) {
        throw new ReplayRefused();
      }
      const payload = typeof input === "function" ? input(current as BroadcastResource) : input;
      // skipDefaults suppresses the app-default fallback for category/stream binding (an
      // explicit payload value still wins) — so a targeted action like privacy-toggle or
      // undo doesn't drag in the default category/stream it never meant to touch.
      const defaults = opts.skipDefaults
        ? { defaultCategory: null, defaultStreamBoundId: null }
        : this.store.get().defaults;
      const plan = resolve(current as BroadcastResource, payload, defaults);
      // The undo point (PRD feature: undo): the owned fields as the GET returned them, and the
      // title the write gives the broadcast. Saved only once the broadcast write has landed: a
      // press YouTube refused changed nothing, and must not replace the point of the press before
      // it — the one an Undo queued behind it is waiting to read. Saved even when a later step
      // (the bind) then fails, since what landed is on YouTube and Undo must be able to take it back.
      const point: UndoSnapshot = {
        ...snapshotOf(current as BroadcastResource),
        targetTitle: (plan.broadcast.snippet?.title as string | null | undefined) ?? null,
      };
      // The key the broadcast is on once the plan lands, and whether this press says anything a
      // latch could carry. A bare re-bind does not, so it neither overtakes nor ends one.
      const boundStreamId = plan.streamBoundId ?? currentKey;
      const editsMetadata = pendingFrom(payload, target.id, boundStreamId) !== null;
      let landed = false;
      try {
        await applyPlan(this.yt, plan, {
          onBroadcastWritten: () => {
            landed = true;
          },
        });
      } catch (err) {
        // The press's own failure is what the caller must hear; failing to record the part that
        // landed is only said.
        if (landed) {
          await this.recordPartial(point, { id: target.id, isLive: target.isLive, key: currentKey, editsMetadata }, opts)
            .catch((e: unknown) => this.unrecorded(e));
        }
        throw err;
      }
      // Stamped before the latch is armed below, so the latch this very action creates always
      // carries the later timestamp and is never mistaken for superseded by its own action.
      if (!opts.replay && editsMetadata) this.noteApplied(boundStreamId);
      // Saved before the latch step, so a store failure there cannot cost the point of a write
      // that is already on YouTube.
      await this.cache.setUndoSnapshot(point);

      // Applying while idle writes to a broadcast that may not be the one YouTube ends up
      // airing, so remember the intent — but only once the write actually landed. Arming ahead
      // of applyPlan meant a YouTube-rejected edit still got replayed onto the next broadcast
      // to go live. A replay is itself the resolution of an earlier latch and must not re-arm
      // it, or a channel that keeps minting broadcasts would loop. Undo latches nothing and
      // drops the latch for its broadcast (latchAfterUndo). The latch records the key the
      // broadcast is bound to now — the plan's re-bind if there was one — since a replay only
      // lands on a broadcast bound to the same key.
      const existing = this.store.get().cache.pendingMetadata ?? null;
      if (!target.isLive && !opts.replay) {
        const next = opts.undoing
          ? latchAfterUndo(existing, target.id)
          : mergePending(existing, payload, target.id, boundStreamId);
        if (next !== existing) await this.cache.setPendingMetadata(next);
      }

      const status = {
        ...toStatus(plan.broadcast),
        noTarget: false,
      };
      await this.cache.writeCache({
        status,
        lastRefreshedAt: new Date().toISOString(),
        // resolveTarget only ever reports ambiguity among the broadcasts it can see; it never
        // reports drift, which is the cache comparing refreshes over time. Writing its answer
        // straight through would clear a live TARGET_DRIFT banner just because the operator
        // pressed a preset key — the stray broadcasts would still be there.
        targetConflict: conflict ?? this.keptDrift(),
        lastTargetId: target.id,
        // Landing on the live broadcast it was for is the end of the road for a latched intent.
        ...(target.isLive && existing && editsMetadata && endsLatch(existing, target.id, boundStreamId)
          ? { pendingMetadata: null }
          : {}),
      });
      this.logger?.push({
        level: "info",
        category: "action",
        code: null,
        message: `Updated broadcast${status.title ? ` — “${isolate(status.title)}”` : ""}`,
      });
      return { status, target };
    } catch (err) {
      // Nothing went wrong and nothing was written: the cache keeps the latch and looks again.
      if (err instanceof ReplayRefused) throw err;
      // Surface the failure on the activity feed under the category that caused it (an auth/
      // network/quota write failure lands in that lane; anything else is a generic action error).
      // A refusal is no failure: it is said in its own words, with the actions.
      const mapped = mapYouTubeError(err);
      this.logger?.push({
        level: levelForCode(mapped.code),
        category: mapped.code === "YOUTUBE_ERROR" ? "action" : categoryForCode(mapped.code),
        code: mapped.code,
        message: isRefusal(mapped.code) ? mapped.message : `Action failed: ${mapped.message}`,
      });
      throw err;
    }
  }

  /**
   * Records a press whose broadcast write landed before a later step (the bind, the category
   * fallback) failed. What landed is on YouTube, so it counts as a write: it is the newest
   * operator write a queued replay must not overtake, and it gets its undo point. It arms no latch
   * — only a press that fully landed does — but it outdates the one standing for that broadcast or
   * its key, so that goes, and the operator is told nothing will be re-applied.
   *
   * Undo keeps the point it was restoring instead: the state before it is the misfire being taken
   * back, and saved as the new point, pressing Undo again would put that back. The latch for its
   * broadcast goes, as on success.
   */
  private async recordPartial(
    point: UndoSnapshot,
    target: { id: string; isLive: boolean; key: string | null; editsMetadata: boolean },
    opts: { replay?: object; undoing?: UndoSnapshot },
  ): Promise<void> {
    if (!opts.replay && target.editsMetadata) this.noteApplied(target.key);
    if (!opts.undoing) await this.cache.setUndoSnapshot(point);
    const existing = this.store.get().cache.pendingMetadata;
    if (opts.replay || !target.editsMetadata || !existing) return;
    if (opts.undoing) {
      if (!latchAfterUndo(existing, target.id)) await this.cache.setPendingMetadata(null);
      return;
    }
    if (!endsLatch(existing, target.id, target.key)) return;
    await this.cache.setPendingMetadata(null);
    this.logger?.push({
      level: "warn",
      category: "action",
      code: null,
      message:
        "Only part of the last change landed, so nothing will be re-applied if YouTube starts a new broadcast — make the change again.",
    });
  }

  /** Stamps an operator write on the key its broadcast is on (see lastAppliedAt). */
  private noteApplied(boundStreamId: string | null): void {
    if (boundStreamId) this.lastAppliedAt.set(boundStreamId, Date.now());
  }

  /** Says that part of a failed press landed but could not be recorded (see recordPartial). */
  private unrecorded(err: unknown): void {
    this.logger?.push({
      level: "warn",
      category: "action",
      code: null,
      message: `Part of the last change landed, but it could not be kept for Undo: ${(err as Error).message}`,
    });
  }

  /**
   * Runs `task` under the busy flag. If busy and the queue slot is free, waits for the
   * current task to finish then runs. If busy and already queued, rejects immediately.
   *
   * The busy flag is *held across the handoff* to the queued waiter — it is only
   * cleared when there is no waiter. This prevents a fresh request from slipping into
   * the gap while the queued continuation is still a pending microtask.
   */
  private async enqueue<T>(task: () => Promise<T>): Promise<T> {
    if (this.busy) {
      if (this.queued) throw new AppError("BUSY_TRY_AGAIN");
      // Wait for the in-flight task to signal us. busy remains true throughout.
      await new Promise<void>((resolve) => {
        this.queued = resolve;
      });
    } else {
      this.setBusy(true);
    }
    try {
      return await task();
    } finally {
      const next = this.queued;
      this.queued = null;
      if (next) {
        // Hand the (still-held) busy flag to the waiter.
        next();
      } else {
        this.setBusy(false);
      }
    }
  }
}
