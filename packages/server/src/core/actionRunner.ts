import type { youtube_v3 } from "googleapis";
import type { JsonStore } from "../storage/jsonStore.js";
import type {
  PendingMetadata,
  PreparedBroadcast,
  Preset,
  PrivacyStatus,
  TargetConflict,
  UndoSnapshot,
} from "../storage/schema.js";
import { AppError } from "./errors.js";
import { applyPlan, autoStartOffIn, bindStream, chooseTarget, getBroadcast, resolveTarget, toStatus } from "../youtube/broadcasts.js";
import { resolve, presetToPayload, type BroadcastResource, type MetadataPayload } from "./resolve.js";
import { resolvePresetText, type ResolvedVar } from "./template.js";
import { hasReplayableField, ReplayRefused, replayablePayload, type StateCache } from "./stateCache.js";
import type { StateEvents } from "./events.js";
import { categoryForCode, isRefusal, levelForCode, noteLogged, wasLogged, type Logger } from "./logger.js";
import { mapYouTubeError } from "../youtube/client.js";
import { categoryOf, type CategoryWriteHooks } from "../youtube/category.js";
import { isolate, pressCreatedUndoHint, pressSpecOf, reuseWindowMs, sharedKeyPolicyOf, tieWindowMs, type PressDecision, type PressOutcome, type PressSpec } from "@app/shared";
import { readPress, type PressRead } from "../youtube/presetPress.js";
import { watchUrlFor } from "../youtube/prepare.js";
import { privacyStatusSchema } from "../storage/schema.js";
import { makesPublic, namedBy, publicNeedsNamedTarget } from "./publicNeedsNamed.js";

/**
 * A payload, or a function that builds one from the freshly-GET'd broadcast. The function
 * form lets actions like "toggle privacy" derive their target value from live state
 * without spending a second GET (PRD §6 read-modify-write already fetches once).
 */
type PayloadInput = MetadataPayload | ((current: BroadcastResource) => MetadataPayload);

/**
 * The privacy toggle. Public becomes private and private becomes public. Unlisted becomes what the
 * caller asks for: `unlistedTo: "public"`, as the dashboard's Toggle privacy decides it
 * (OnAirActions), so "start unlisted, go public once live" works from a Companion toggle key
 * (caveat rules, 2026-12-15); else private, as before. The new mapping is asked for by the module
 * that describes it (2.16.0): a key from an older module, whose description says unlisted goes
 * private, still gets private from a newer app (QA of #124, note 1). A privacy the read did not
 * report becomes private: the dashboard can ask before public on an unknown, a key cannot. Going
 * public still passes the off-air guard (publicNeedsNamed.ts) like any other public press.
 */
export function togglePrivacy(current: PrivacyStatus | string | null | undefined, unlistedTo?: "public"): PrivacyStatus {
  if (current === "private") return "public";
  if (current === "unlisted" && unlistedTo === "public") return "public";
  return "private";
}

const PRIVACY_VALUES: readonly string[] = ["public", "unlisted", "private"];

/**
 * Extracts the owned metadata fields from a live broadcast into an undo payload: title,
 * description, privacy and stream binding, as the GET returned them.
 *
 * `replacedCategory` is the category the change is about to overwrite, when it overwrites one
 * (see {@link replacedBy}). Undo puts it back through the same guarded broadcast write as the
 * rest, with `videos.update` as the fallback (PRD-18). Absent when the change leaves the category
 * as it is, so undoing that change never writes a category — which on a channel where the
 * fallback is needed would be 51 units for nothing.
 *
 * `targetId` is the broadcast these were read from. applyPayload GETs exactly the target it
 * resolved and writes back to it, so this is also the broadcast the change lands on — and the
 * only one undo will ever write this point to.
 */
export function snapshotOf(current: BroadcastResource, replacedCategory?: string): UndoSnapshot {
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
      ...(replacedCategory !== undefined ? { category: replacedCategory } : {}),
    },
    label: (current.snippet?.title as string | undefined) ?? null,
    capturedAt: new Date().toISOString(),
    ...(typeof current.id === "string" ? { targetId: current.id } : {}),
  };
}

/** The category undo must put back when `before` is overwritten by `categoryId`, if any. */
export function replacedBy(before: string, categoryId: string): string | undefined {
  return before !== categoryId ? before : undefined;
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

/** What a preset is called on the activity feed and in its refusals: its key label, else its title. */
function presetName(preset: Preset): string {
  return `“${isolate(preset.slug.trim() || preset.title)}”`;
}

/** "lessonNum" / "lessonNum and room" / "a, b and c" */
function listNames(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * The refusal for a preset whose title needs values nobody sent and that has no fallback title.
 * Said so an operator reading it off a key, mid-show, knows both what happened and the two ways
 * out — the code alone (MISSING_TEMPLATE_VARS) is a developer's word.
 */
export function missingTitleVars(preset: Preset, missing: readonly string[]): AppError {
  const values = missing.length === 1 ? "a value" : "values";
  return new AppError(
    "MISSING_TEMPLATE_VARS",
    `${presetName(preset)} was not applied, so nothing changed: its title needs ${values} for ${listNames(missing)} ` +
      `and the preset has no fallback title. Send ${missing.length === 1 ? "it" : "them"} with the press, or give the preset a fallback title.`,
  );
}

/** What the activity feed says when a preset landed but its description could not be built. */
export function descriptionLeftAlone(preset: Preset, missing: readonly string[]): string {
  const values = missing.length === 1 ? "a value" : "values";
  return (
    `${presetName(preset)} applied, but its description needs ${values} for ${listNames(missing)} and the preset has ` +
    "no fallback description, so the broadcast kept the description it had."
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

/**
 * What a caller can ask of an operator action beyond its payload.
 *
 * `expectTargetId` is the broadcast the caller believes the press will land on — the dashboard
 * sends the one it is showing. The runner compares it with the target it resolves fresh before
 * writing and refuses with TARGET_CHANGED, writing nothing, when they differ (review item 2).
 * `null` means the caller showed no broadcast at all: any target that resolves is one it did not
 * mean, so the press refuses the same way (and with none, there is nothing to write to anyway).
 * Absent, the action runs as it always has (Companion never sends it), with one exception: off
 * air, a press that would make the target public is refused with PUBLIC_NEEDS_NAMED_TARGET,
 * writing nothing, unless the target is pinned or the one prepared here (see publicNeedsNamed).
 */
export interface ActionOptions {
  expectTargetId?: string | null;
}

/**
 * What a caller can ask of Undo beyond the target check.
 *
 * `expectUndoAt` is the `capturedAt` of the undo point the caller showed — the change it means to
 * undo. A press that lands while the Undo waits its turn replaces the point, and undoing that
 * press instead can put a live show back to public with nobody asked (recheck of #85). Given, and
 * the point is another or gone, Undo refuses with UNDO_CHANGED before it looks anything up.
 * Absent, Undo undoes whatever point is current, as it always has: Companion never sends it.
 */
export interface UndoOptions extends ActionOptions {
  expectUndoAt?: string;
}

/**
 * A broadcast a write may land on, and the refusal when the target resolves to another. A null
 * `id` is "no broadcast": every resolved target is another.
 *
 * Both target checks are guards: the caller's `expectTargetId` (TARGET_CHANGED) and an undo
 * point's own broadcast (UNDO_TARGET_CHANGED). applyPayload compares the freshly resolved target
 * with each in order, in one place, and throws the first mismatch's refusal before the GET, the
 * undo point and the write, so a refusal costs only the target lookup and changes nothing.
 */
interface TargetGuard {
  id: string | null;
  refusal: () => AppError;
}

/** An undo point that names its broadcast, so it can be undone. */
type UndoablePoint = UndoSnapshot & { targetId: string };

/**
 * An Undo running or queued: `point` is the one it undoes, null if it ended without one. `asked`
 * is what its caller expected, so a press that joins it knows whether that Undo's refusal of those
 * expectations is its own answer too (see joinUndo). `pointWhenRefused` is the saved point's
 * `capturedAt` as it ended refused, read while it still held the queue (null when none was saved),
 * so a press that runs on its own is for that point and not one a later change saved.
 */
interface UndoInFlight {
  started: boolean;
  asked: UndoOptions;
  point: Promise<UndoablePoint | null>;
  result: Promise<ActionResult>;
  pointWhenRefused?: string | null;
}

/**
 * The refusals that are about the caller, not the state: its own expectations were stale
 * (UNDO_CHANGED, TARGET_CHANGED), or it named no broadcast for a public restore off air
 * (PUBLIC_NEEDS_NAMED_TARGET). A press that asked differently may get another answer (joinUndo).
 */
const EXPECTATION_REFUSALS: ReadonlySet<string> = new Set([
  "UNDO_CHANGED",
  "TARGET_CHANGED",
  "PUBLIC_NEEDS_NAMED_TARGET",
]);

/** The caller named no broadcast: Companion's press, which sends no `expectTargetId`. */
function unnamed(opts: ActionOptions): boolean {
  return opts.expectTargetId === undefined;
}

/** Whether two Undo presses expected the same: the same point, on the same broadcast. */
function sameAsk(a: UndoOptions, b: UndoOptions): boolean {
  return a.expectUndoAt === b.expectUndoAt && a.expectTargetId === b.expectTargetId;
}

export interface ActionResult {
  status: { title: string | null; privacyStatus: string | null; isLive: boolean };
  target: { id: string; isLive: boolean };
  /** Present on preset actions: how each template variable resolved (PRD §4). */
  resolvedVars?: ResolvedVar[];
  /**
   * Present when the press landed but not all of it: a preset whose description could not be
   * built, so the broadcast kept the one it had. One plain-English line, as the activity feed says it.
   */
  warning?: string;
  /** Present on preset actions: whether the press updated a broadcast or created one, and which. */
  press?: PressOutcome;
}

/** A broadcast as a write left it on YouTube (see applyPayload's `onLanded`). */
interface LandedWrite {
  title: string | null;
  boundStreamId: string | null;
  privacyStatus: string | null;
}

/** What a preset press that creates hands to the creator: the preset, and the values sent with it. */
export interface PresetCreateRequest {
  preset: Preset;
  vars: Record<string, string>;
  /**
   * Called the moment YouTube's insert answers, before any later step (the record write, the
   * bind) can fail: from then on the broadcast exists, and the next press must update it rather
   * than make a second one (fourth review of #121, item 2). `streamId` is the key bound so far.
   */
  onInserted?: (record: PreparedBroadcast) => void;
}

/** A broadcast a preset press created (the prepare flow's answer, trimmed to what the press says). */
export interface PresetCreated {
  id: string;
  title: string;
  privacyStatus: PrivacyStatus | null;
  watchUrl: string;
  scheduledStartTime: string | null;
  /** The key it is bound to, or null when the bind did not land. */
  streamId: string | null;
  /** What did not land after the broadcast existed (the bind, the category), or null. */
  warning: string | null;
}

/**
 * Creates the broadcast for a preset press with nothing to update — the prepare route's own code
 * (routes/broadcasts.ts `presetCreator`), run inside this queue. Throws the refusal when it cannot.
 */
export type PresetCreator = (request: PresetCreateRequest) => Promise<PresetCreated>;

/**
 * The owned fields a Broadcasts-page edit (PATCH /api/dashboard/broadcasts/:id) changes — the ones
 * an undo point restores. The edit's other fields (times, the setup flags) are not this app's
 * metadata, and Undo never put them back.
 */
export interface ManualEdit {
  title?: string;
  description?: string;
  privacyStatus?: PrivacyStatus;
  category?: string;
  streamId?: string;
}

/**
 * Called by a Broadcasts-page edit once it has read the broadcast, before it writes: `before` is
 * that read. Returns the hooks its broadcast write must carry, so the undo point is built as the
 * write lands (see undoPointHooks). A rebind-only edit, which writes no broadcast, calls
 * `onBroadcastWritten(false)` itself once its bind has landed.
 */
export type EditRecorder = (before: BroadcastResource, edit: ManualEdit) => CategoryWriteHooks;

/** One task waiting for the queue: `go` starts it. `capped` is false for a Broadcasts-page edit. */
interface Waiter {
  go: () => void;
  capped: boolean;
}

/**
 * Serializes actions with a single global busy flag and a queue, first come first served (PRD
 * §5.5). At most one task runs at a time. At most one action may wait: a third concurrent action
 * is rejected with BUSY_TRY_AGAIN. A Broadcasts-page edit or delete is not capped: a person typed
 * it, so it waits its turn however many wait, and never meets BUSY_TRY_AGAIN. Nor is a go-live
 * replay counted, so it never takes the place of the operator's next press.
 */
export class ActionRunner {
  private busy = false;
  private waiters: Waiter[] = [];
  /** The action waiting for the queue, if one is: the one the cap counts. Edits are not counted. */
  private get queued(): (() => void) | null {
    return this.waiters.find((w) => w.capped)?.go ?? null;
  }
  /**
   * When an operator action last landed metadata on YouTube. Read only by replayPending, to tell
   * "my latched payload is still the newest thing the operator asked for" from "they have edited
   * since". Replays do not update it — a replay is the resolution of an older intent, never a
   * newer one. Nor does a bare re-bind: it leaves the latch standing (mergePending), and stamping
   * it would silently stop that latch from ever replaying.
   */
  private lastAppliedAt: number | null = null;
  /**
   * The forced refresh a TARGET_CHANGED refusal started, while it runs. A forced refresh chains a
   * fresh run behind any in flight, so without this each refusal in a quick run of presses would
   * queue one more full channel read. A refusal while it runs joins it: it was started after the
   * target moved, so it already reads what the next push needs.
   */
  private refusalRefresh: Promise<void> | null = null;
  /** The Undo running or queued, which a second press joins (see joinUndo). */
  private undo: UndoInFlight | null = null;
  /**
   * Broadcasts deleted from YouTube while this process runs (noteDeleted). A go-live latch or undo
   * point naming one is never applied, even when the store write that should have cleared it
   * failed — a full or read-only disk leaves both on disk, and memory with them.
   */
  private deleted = new Set<string>();

  /** Makes the broadcast a preset press creates (see setPresetCreator). */
  private creator: PresetCreator | null = null;

  constructor(
    private readonly yt: youtube_v3.Youtube,
    private readonly store: JsonStore,
    private readonly cache: StateCache,
    private readonly events?: StateEvents,
    private readonly logger?: Logger,
  ) {}

  /**
   * Wires in the prepare flow, which a preset press with nothing to update creates through. Set
   * where the routes are mounted (it needs the route context); until then such a press refuses with
   * NO_TARGET_FOUND, as every press did before presses created.
   */
  setPresetCreator(creator: PresetCreator | null): void {
    this.creator = creator;
  }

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
   * template variables in the preset title/description (PRD §1-2).
   *
   * One press updates the broadcast that will air, or creates one when none will
   * (shared/presetPress.ts): the live broadcast, else the pinned one, else one waiting on the OBS
   * key with auto-start on and starting within the reuse window (its start moved to now when more
   * than 5 minutes past, shared startIsOverdue), else a new broadcast made by the prepare flow, starting now. The decision is made in
   * the queue, from lists read at the press's turn, so a double press, or presets A then B before
   * OBS starts, never makes two broadcasts: the second press finds the first one's broadcast (and
   * looks it up by id if YouTube's list does not show it yet).
   *
   * `expectTargetId` is compared with the decision: the broadcast the press updates, or null for a
   * press that creates. A dashboard or fill page that showed something else is refused with
   * TARGET_CHANGED, writing nothing.
   *
   * Each field resolves on its own, falling back to its whole-sentence fallback when a value is
   * missing (PRD §2). A title that still cannot be built is the press failing: it rejects with
   * MISSING_TEMPLATE_VARS before any YouTube call, in words an operator can act on, and says so on
   * the activity feed — a Companion press has no other screen, and the only trace used to be
   * `last_error`. A description that cannot be built does not take the title down with it: the
   * press lands, the broadcast keeps the description it had, and the feed says so. Refusing the
   * whole press for the description is what kept a preset's fallback title from ever landing.
   */
  async runPreset(
    presetId: string,
    vars: Record<string, string> = {},
    opts: ActionOptions & { onAirOnly?: boolean } = {},
  ): Promise<ActionResult> {
    this.assertEnabled();
    const preset = this.store.get().presets.find((p) => p.id === presetId);
    if (!preset) throw new AppError("INVALID_PRESET", `Preset '${presetId}' not found`);
    const resolved = resolvePresetText(preset, vars);
    if (resolved.titleMissing.length > 0) throw this.refused(missingTitleVars(preset, resolved.titleMissing));
    return this.enqueue(async () => {
      const press = await this.readPressNow(preset);
      const decision = press.decision;
      const missed = this.expected(opts).find((guard) => guard.id !== (decision.action === "update" ? decision.id : null));
      if (missed) throw this.refused(missed.refusal());
      // "Only when on air" (Companion): the module checks that a show is live before it sends, but
      // only here is it known where the press lands. Anything but the broadcast on air is refused
      // before a write (eighth review of #121).
      if (opts.onAirOnly && !(decision.action === "update" && decision.why === "live")) {
        throw this.refused(new AppError("NOT_ON_AIR", notOnAir(decision)));
      }
      if (decision.action === "create") {
        // Deliberately no `unnamed(opts)` check here: a public preset whose press creates makes a
        // public broadcast, because the broadcast it creates counts as named. That is the owner's
        // decision (2026-12-14), not an oversight. The fallback, if it ever causes trouble (create
        // unlisted and leave going public to the operator once live), is recorded in the
        // dashboard functional spec, section 4.12 ("A public preset that creates makes a public
        // broadcast").
        const made = await this.createForPreset(preset, vars, press);
        // A description that cannot be built leaves the new broadcast's empty, as prepare does.
        return { ...made, resolvedVars: resolved.resolvedVars };
      }
      const payload = presetToPayload(preset);
      payload.title = resolved.title;
      // Left out, the write keeps the description the broadcast has (resolve.ts).
      payload.description = resolved.descriptionMissing.length > 0 ? undefined : resolved.description;
      const moveStartTo = decision.moveStart ? new Date().toISOString() : undefined;
      // Off the target: Undo acts on the target and keeps the point from before, so it cannot take
      // this press back. Said in the answer (caveat rules), but not for a broadcast the press makes
      // the target, such as one whose start it moved to now (review of #124, item 1). The undo
      // readout's note is for any broadcast that is not the target as the press lands: that one can
      // stop being the target again, and the point from before is then what Undo reverts (fifth
      // review of #124, item 2).
      // As the write left it: its start moved to now, the key it is on (a rebind, the default key
      // bound in) and its privacy, as the create path builds it from `made` (second review of #124,
      // item 3). Noted as the broadcast lands, not once the press succeeds: a category or bind step
      // failing after it leaves the title on that broadcast all the same (fourth review, item 4).
      let offTarget = false;
      const result = await this.applyPayload(payload, {
        onLanded: async (wrote) => {
          const read = press.upcoming?.find((b) => b.id === decision.id) ?? press.active.find((b) => b.id === decision.id) ?? { id: decision.id };
          offTarget = this.staysOffTarget(press, {
            ...read,
            snippet: { ...read.snippet, ...(moveStartTo ? { scheduledStartTime: moveStartTo } : {}) },
            status: { ...read.status, ...(wrote.privacyStatus ? { privacyStatus: wrote.privacyStatus } : {}) },
            contentDetails: { ...read.contentDetails, boundStreamId: wrote.boundStreamId ?? undefined },
          });
          if (press.target?.id !== decision.id) await this.notePressElsewhere(decision.id, wrote.title ?? resolved.title);
        },
        // "Keep the broadcast's key": the default key is not bound in, as runUpdate's keepStream.
        skipDefaults: preset.keepStream ? "stream" : false,
        unnamed: unnamed(opts),
        pressed: {
          target: { id: decision.id, isLive: decision.why === "live" },
          // The target every other edit lands on, from the same lists: when the press lands on
          // another broadcast, the cache's status is left for the refresh to name.
          isTarget: press.target?.id === decision.id,
          conflict: press.target?.conflict ?? null,
          upcoming: press.upcoming,
        },
        // Overdue: moved to now in the same write, so YouTube starts it when OBS does.
        moveStartTo,
        // A broadcast a press made whose bind failed: bound again, and a second refusal is said
        // beside the update rather than failing it (review of #121, item 2).
        rebindTo: decision.rebindTo,
      });
      this.cache.notePressed(
        result.target.id,
        result.status.title ?? resolved.title,
        moveStartTo ? Date.parse(moveStartTo) : undefined,
      );
      // The title this action actually put on the broadcast, templates resolved — taken from the
      // merged plan (what we sent), since the PUT response is not read back. A refresh compares
      // against it to notice the metadata being changed outside this app; the comparison trims,
      // so YouTube normalizing the stored value is not mistaken for such an edit.
      // The target id goes on record too: it scopes the reconcile to the broadcast this preset
      // actually wrote to, so a target switch (an auto-start mint, a transient empty list) is not
      // mistaken for the metadata being changed outside the app.
      // Off the target (another key, a Keep preset, an overdue one), the lit preset stays the one
      // on the target: the show there did not change (seventh review of #121, item 4).
      if (press.target === null || press.target.id === decision.id) {
        await this.cache.setActivePreset(
          presetId,
          result.status.title ?? resolved.title,
          result.target.id,
        );
      }
      const outcome: PressOutcome = {
        action: "updated",
        id: result.target.id,
        title: result.status.title,
        url: watchUrlFor(result.target.id),
        // What it was called, and that its start moved to now: the operator is told which broadcast
        // was retitled (QA of #121, UX 6).
        was: decision.title,
        movedStart: moveStartTo !== undefined,
        offTarget,
      };
      const warnings = [
        ...(result.warning ? [result.warning] : []),
        ...(resolved.descriptionMissing.length > 0 ? [this.descriptionWarning(preset, resolved.descriptionMissing)] : []),
      ];
      return {
        ...result,
        resolvedVars: resolved.resolvedVars,
        ...(warnings.length > 0 ? { warning: warnings.join(" ") } : {}),
        press: outcome,
      };
    });
  }

  /**
   * Whether a press that landed on `landed` left the target elsewhere: the target the refresh will
   * name, chosen as it chooses, from the lists the press read with `landed` as the write left it (a
   * start moved to now, a broadcast just made). The same chooseTarget the refresh runs, so the
   * answer and the readout say what the next push will show (review of #124, item 1). Not known
   * (no target can be chosen): not said.
   */
  private staysOffTarget(press: PressRead, landed: youtube_v3.Schema$LiveBroadcast): boolean {
    if (press.target === null || press.target.id === landed.id) return false;
    const upcoming = [...(press.upcoming ?? []).filter((b) => b.id !== landed.id), landed];
    const defaults = this.store.get().defaults;
    try {
      const next = chooseTarget(
        press.active,
        press.active.some((b) => b.id === landed.id) ? press.upcoming ?? [] : upcoming,
        Date.now(),
        this.store.get().targetPin?.id ?? null,
        defaults?.defaultStreamBoundId ?? null,
        tieWindowMs(defaults),
        sharedKeyPolicyOf(defaults),
      );
      return next.id !== landed.id;
    } catch {
      return false;
    }
  }

  /**
   * Records a press that landed on a broadcast other than the target, for the undo readout, which
   * shows it only while the saved point is for the target and that broadcast is not it. A failed
   * store write is only logged: the press landed, and the note is a courtesy, not part of the write.
   */
  private async notePressElsewhere(id: string, title: string | null): Promise<void> {
    await this.cache
      .writeCache({ lastPressElsewhere: { id, title, at: new Date().toISOString() } })
      .catch((e: unknown) => this.unkept(title, e));
  }

  /** Says on the feed that a preset's description could not be built, and returns the line. */
  private descriptionWarning(preset: Preset, missing: readonly string[]): string {
    const warning = descriptionLeftAlone(preset, missing);
    this.logger?.push({ level: "warn", category: "action", code: null, message: warning });
    return warning;
  }

  /**
   * The keys a press of `preset` reads with (shared `pressSpecOf`): the key it creates on (its
   * own, else the default key in Settings) and, for a Keep preset, reuse on any key. The state
   * push reads each preset through the same function, so the dashboard expects what this decides.
   */
  private pressSpecFor(preset: Preset): PressSpec {
    return pressSpecOf(preset, this.store.get().defaults?.defaultStreamBoundId ?? null);
  }

  /** Reads the channel for one preset press, saying a failure on the feed as applyPayload does. */
  private async readPressNow(preset: Preset): Promise<PressRead> {
    const defaults = this.store.get().defaults;
    try {
      return await readPress(this.yt, {
        now: Date.now(),
        pinnedId: this.store.get().targetPin?.id ?? null,
        defaultKey: defaults?.defaultStreamBoundId ?? null,
        tieWindow: tieWindowMs(defaults),
        policy: sharedKeyPolicyOf(defaults),
        reuseWindowMs: reuseWindowMs(defaults),
        // The key this press would create on, so a preset with its own key reuses the broadcast
        // it made there rather than making another each press (review of #121, item 1); a Keep
        // preset reuses one waiting on any key (second review, item C).
        ...this.pressSpecFor(preset),
        // The broadcasts presses made, from their persisted records (see StateCache.madeByPresses).
        made: this.cache.madeByPresses().map(({ id, key, createdMs }) => ({ id, key, createdMs })),
        // Aired or gone: recorded, so neither the press nor the readout reuses it again.
        forget: (id) => this.cache.forgetMade(id),
      });
    } catch (err) {
      throw this.failed(err);
    }
  }

  /**
   * The create half of a preset press: nothing is live, nothing is pinned, nothing waits to air, so
   * the prepare flow makes the broadcast, starting now (see PresetCreator). Its record says a press
   * made it (`pressMade`), from the moment the insert answers, so the next press updates it even
   * before YouTube's list shows it, after a restart, and whatever its bind did.
   */
  private async createForPreset(preset: Preset, vars: Record<string, string>, press: PressRead): Promise<ActionResult> {
    if (!this.creator) throw this.refused(new AppError("NO_TARGET_FOUND"));
    let made: PresetCreated;
    const key = this.pressSpecFor(preset).pressKey;
    try {
      made = await this.creator({
        preset,
        vars,
        // Before the record write that may fail (fourth review of #121, item 2).
        onInserted: (record) => this.cache.noteInserted(record),
      });
    } catch (err) {
      // Said once: a refusal the prepare flow already put on the feed (public by Settings only, no
      // key) as it is; anything else (YouTube refusing the insert, a quota or limit error) here.
      throw wasLogged(err) ? err : this.failed(err);
    }
    // The newest thing the operator asked for, when it arms the latch below: an older latch must not
    // be replayed over it. A latch for another key that it leaves standing is not superseded by it
    // (seventh review of #121, item 1).
    // Nor after a restart, when lastAppliedAt is gone: a latch for this key is replaced by this
    // press's own, for the new broadcast, as an update arms one (third review of #121, item 1).
    // Left standing, a latch from a press on another broadcast on this key replayed its title over
    // this one's when OBS started it. With no key bound it never replays: cleared. A latch for
    // another key stays: this broadcast is not where that key's show goes (fifth review, item 3).
    const existing = this.store.get().cache.pendingMetadata ?? null;
    if (!existing || existing.boundStreamId === key || existing.targetId === made.id) {
      this.lastAppliedAt = Date.now();
      const resolved = resolvePresetText(preset, vars);
      const latched = presetToPayload(preset);
      latched.title = made.title;
      latched.description = resolved.descriptionMissing.length > 0 ? undefined : resolved.description;
      if (made.privacyStatus) latched.privacyStatus = made.privacyStatus;
      await this.cache.setPendingMetadata(pendingFrom(latched, made.id, made.streamId)).catch((e: unknown) => this.unkept(made.title, e));
    }
    // The lit preset follows the press only where the new broadcast is the show: no target, or a
    // target on its key that is not live (it airs before one later on that key). Beside another
    // key's target the lit preset stays (seventh review of #121, item 4).
    const targetKey = press.target ? press.upcoming?.find((b) => b.id === press.target!.id)?.contentDetails?.boundStreamId ?? null : null;
    if (press.target === null || (!press.target.isLive && targetKey === made.streamId)) {
      await this.cache.setActivePreset(preset.id, made.title, made.id).catch((e: unknown) => this.unkept(made.title, e));
    }
    const status = { broadcastId: made.id, title: made.title, privacyStatus: made.privacyStatus, isLive: false };
    // The channel had no target: the new broadcast is it now, said at once rather than after the
    // refresh the prepare flow started (which still names it, or whatever else it finds).
    if (press.target === null) {
      await this.cache
        .writeCache({
          status: { ...status, noTarget: false },
          lastTargetId: made.id,
          targetConflict: this.keptDrift(),
        })
        .catch((e: unknown) => this.unkept(made.title, e));
    }
    // Made beside a target that stays the target (another key's live show, a pin): Undo still acts
    // on that target (caveat rules, 2026-12-15). One starting now beside a show days out becomes the
    // target once the refresh reads it, so it is not called off the target (review of #124, item 1).
    const nowIso = new Date().toISOString();
    const offTarget = this.staysOffTarget(press, {
      id: made.id,
      snippet: { title: made.title, scheduledStartTime: made.scheduledStartTime ?? nowIso, publishedAt: nowIso },
      status: { privacyStatus: made.privacyStatus ?? undefined, lifeCycleStatus: made.streamId ? "ready" : "created" },
      contentDetails: { boundStreamId: made.streamId ?? undefined, enableAutoStart: true },
    });
    // Noted either way: the new broadcast was not the target at the press, and may stop being it
    // later, when Undo reverts the target's change from before again (fifth review, item 2).
    await this.notePressElsewhere(made.id, made.title);
    return {
      status: { title: made.title, privacyStatus: made.privacyStatus, isLive: false },
      target: { id: made.id, isLive: false },
      press: { action: "created", id: made.id, title: made.title, url: made.watchUrl, offTarget },
      // Its bind did not land: said plainly, since OBS starting would air nothing (tenth review of
      // #121). Anything else that did not land (the category) is said as the prepare flow says it.
      ...(made.streamId === null
        ? { warning: notOnKeyYet(made.title, "created") }
        : made.warning
          ? { warning: made.warning }
          : {}),
    };
  }

  /**
   * Applies an ad-hoc payload (PRD §5.3 /action/update). Clears active preset.
   *
   * `keepStream` leaves the bound stream alone: the app's default key is not bound in, the way
   * runPrivacy skips it. Only the key — the default category still applies. A broadcast with no
   * key has none to keep, so it gets the default key (applyPayload). Absent, a payload with
   * no `streamBoundId` binds the default key, as it always has.
   */
  async runUpdate(
    payload: MetadataPayload,
    opts: ActionOptions & { keepStream?: boolean } = {},
  ): Promise<ActionResult> {
    this.assertEnabled();
    return this.enqueue(async () => {
      const result = await this.applyPayload(payload, {
        skipDefaults: opts.keepStream === true ? "stream" : false,
        onlyOnto: this.expected(opts),
        unnamed: unnamed(opts),
      });
      await this.cache.setActivePreset(null);
      return result;
    });
  }

  /**
   * Sets or toggles only the privacy status, leaving every other owned field on the
   * current target untouched. `status` sets an explicit value; when omitted, the current
   * privacy is toggled (togglePrivacy).
   *
   * The lit preset stays lit. What it says is on air is its title (the refresh's reconcile clears
   * it when the title changes, stateCache), and a privacy press leaves the title as it is: the
   * operators' flow is an unlisted preset, then the public key once live, with the preset still
   * the show (caveat rules, 2026-12-15).
   */
  async runPrivacy(arg: { status?: PrivacyStatus; unlistedTo?: "public" } & ActionOptions): Promise<ActionResult> {
    this.assertEnabled();
    return this.enqueue(async () => {
      const result = await this.applyPayload(
        (current) => ({
          privacyStatus: arg.status ?? togglePrivacy(current.status?.privacyStatus, arg.unlistedTo),
        }),
        // A privacy flip must not silently re-apply the default category or re-bind the
        // default stream mid-broadcast — touch privacy only.
        { skipDefaults: true, onlyOnto: this.expected(arg), unnamed: unnamed(arg) },
      );
      return result;
    });
  }

  /**
   * Restores the metadata captured before the most recent change (PRD feature: undo): title,
   * description, privacy, stream binding, and the category when that change replaced it.
   * Recovers a misfired ad-hoc update or preset on a live stream. Throws NO_UNDO_AVAILABLE
   * if nothing has been changed yet, or since the last Undo: Undo is one-shot, and a landed Undo
   * spends its point rather than saving the misfire it took back (see applyPayload). Puts back the active preset the point recorded, so the
   * preset key that was lit before the undone change lights again; none recorded, none is lit.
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
   * The category goes through the same write as any other category change — on the broadcast,
   * `videos.update` as the fallback — so it costs what it costs there: nothing extra where the
   * broadcast takes it, 51 units (`videos.list` + `videos.update`) where it does not. An undo
   * whose change left the category alone writes none. One whose change replaced a category
   * nobody could read restores the rest and says on the activity feed that the category stayed.
   *
   * Nor does it reach another broadcast through the latch: it latches nothing it restores, and
   * it drops the latch standing for its broadcast (see latchAfterUndo).
   *
   * Also takes the same target precondition as the other actions (`expectTargetId`): undo can
   * put a broadcast back to public, so one the dashboard asked about must not land on the
   * broadcast that replaced it. Refused, it writes nothing and the undo point stays.
   *
   * When both checks fail, the caller's TARGET_CHANGED is the answer, not UNDO_TARGET_CHANGED:
   * the dashboard re-reads, sees the new target, and its Undo readout goes null on its own, which
   * says the rest. The point's refusal would name a broadcast the dashboard was not showing.
   *
   * Pressed again while an Undo is running or queued, it joins that one and returns its result,
   * so a double press on a Companion key undoes once and answers as one. Not when a
   * newer action already waits behind the running Undo: that press is for the newer action, so it
   * is told the queue is full like any other. A press naming its point is exempt: it says which
   * change it is for.
   *
   * A press that names its point or its broadcast joins only an Undo of that point on that
   * broadcast (see joinUndo); for any other it is refused and writes nothing. And a press that
   * joined an Undo refused for that Undo's own expectations, having asked for something else
   * (Companion's, asking for nothing), runs as its own Undo instead: that refusal said only that
   * the other caller's picture was stale.
   */
  async runUndo(opts: UndoOptions = {}): Promise<ActionResult> {
    this.assertEnabled();
    if (this.undo) {
      if (opts.expectUndoAt === undefined && this.undo.started && this.queued) throw new AppError("BUSY_TRY_AGAIN");
      return this.joinUndo(this.undo, opts);
    }
    // Refused before queueing when idle: nothing to undo is no reason to flash busy. Not while
    // busy, though — the running action may be about to save the very point this Undo is for.
    // Unless it could not wait anyway (the queue is full), or the caller named its point: one that
    // is not the saved point now never will be.
    if (!this.busy || this.queued || opts.expectUndoAt !== undefined) this.undoablePoint(opts.expectUndoAt);
    let found!: (point: UndoablePoint | null) => void;
    const undo: Omit<UndoInFlight, "result"> = {
      started: false,
      asked: { expectTargetId: opts.expectTargetId, expectUndoAt: opts.expectUndoAt },
      point: new Promise<UndoablePoint | null>((resolve) => (found = resolve)),
    };
    const result = this.enqueue(async () => {
      try {
        return await this.undoNow(opts, found, undo);
      } catch (err) {
        // Still inside the queue slot, so no later change has saved a point yet.
        const saved = this.store.get().cache.undoSnapshot;
        undo.pointWhenRefused = saved && !saved.spent ? saved.capturedAt : null;
        throw err;
      }
    });
    this.undo = Object.assign(undo, { result });
    try {
      return await result;
    } finally {
      found(null);
      // Only if it is still this one: a press that joined it may already have started its own.
      if (this.undo === undo) this.undo = null;
    }
  }

  /** The body of one Undo, run when its turn in the queue comes (see runUndo). */
  private async undoNow(
    opts: UndoOptions,
    found: (point: UndoablePoint | null) => void,
    undo: { started: boolean },
  ): Promise<ActionResult> {
    undo.started = true;
    // Read when its turn comes: an undo queued behind an action must undo that action — and
    // a point is only saved once a write lands, so one YouTube refused has not replaced it.
    // Unless the caller named the point it saw: then a press that landed meanwhile refuses it
    // here, before the target is resolved, so it costs no YouTube call and writes nothing.
    const point = this.undoablePoint(opts.expectUndoAt);
    found(point);
    // skipDefaults so undo restores exactly the captured values and doesn't re-inject
    // the app-default category/stream.
    const result = await this.applyPayload(point.payload, {
      skipDefaults: true,
      // The caller's guard is checked before the point's own, so its TARGET_CHANGED wins.
      onlyOnto: this.expected(opts),
      undoing: point,
      unnamed: unnamed(opts),
    });
    // The preset that was lit before the undone change lights again — unless it has been deleted
    // since, when there is nothing for a key to name.
    const lit = point.activePreset;
    if (lit && this.store.get().presets.some((p) => p.id === lit.id)) {
      await this.cache.setActivePreset(lit.id, lit.title, point.targetId);
    } else {
      await this.cache.setActivePreset(null);
    }
    if (point.categoryUnknown) {
      this.logger?.push({
        level: "warn",
        category: "action",
        code: null,
        message:
          "Undo restored the title, description and privacy, but not the category: the category before the last change could not be read. Set it again if it is wrong.",
      });
    }
    return result;
  }

  /**
   * The answer to an Undo pressed while `undo` runs or waits: that one's result, if it is the Undo
   * this press is for. Which point it undoes is only known once its turn comes, since the action
   * ahead of it may replace the point, so this waits for that before comparing. One that never got
   * as far as a point wrote nothing, and its refusal answers both.
   *
   * Except a refusal of that Undo's own expectations (UNDO_CHANGED, TARGET_CHANGED) when this
   * press expected something else. That refusal is about the other caller's stale picture: a
   * plain Companion press handed it would write nothing, and a public misfire would stay public.
   * So this press runs as its own Undo, through runUndo and every check there — for the point that
   * was current when that Undo was refused. A change queued behind it may save a newer point
   * before this one's turn, and undoing that would put back what the operator just took away:
   * this press then refuses with UNDO_CHANGED instead. With no point then, there was nothing to
   * undo.
   */
  private async joinUndo(undo: UndoInFlight, opts: UndoOptions): Promise<ActionResult> {
    const point = await undo.point;
    if (point) {
      if (opts.expectUndoAt !== undefined && opts.expectUndoAt !== point.capturedAt) {
        throw this.refused(new AppError("UNDO_CHANGED"));
      }
      const missed = this.expected(opts).find((guard) => guard.id !== point.targetId);
      if (missed) throw this.refused(missed.refusal());
    }
    try {
      return await undo.result;
    } catch (err) {
      const theirs = err instanceof AppError && EXPECTATION_REFUSALS.has(err.code) && !sameAsk(undo.asked, opts);
      if (!theirs) throw err;
      // That Undo is over; let this one queue rather than join it again.
      if (this.undo === undo) this.undo = null;
      const at = opts.expectUndoAt ?? undo.pointWhenRefused;
      if (!at) throw new AppError("NO_UNDO_AVAILABLE");
      return this.runUndo({ ...opts, expectUndoAt: at });
    }
  }

  /**
   * The saved undo point, if it can be undone at all — else NO_UNDO_AVAILABLE. With `expectUndoAt`
   * it must also be the point the caller saw, else UNDO_CHANGED (see {@link UndoOptions}).
   */
  private undoablePoint(expectUndoAt?: string): UndoablePoint {
    const saved = this.store.get().cache.undoSnapshot;
    // A spent point is no point: Undo has already used it (see spendUndoPoint).
    const point = saved?.spent ? null : saved;
    if (expectUndoAt !== undefined && point?.capturedAt !== expectUndoAt) {
      throw this.refused(
        point
          ? new AppError("UNDO_CHANGED")
          : new AppError("UNDO_CHANGED", "The change you saw is no longer there to undo — nothing changed."),
      );
    }
    if (!point) {
      // A create is not undone: the broadcast is deleted. Said when one is the last thing a press did.
      const made = this.cache.madeByPresses()[0];
      throw new AppError("NO_UNDO_AVAILABLE", made ? pressCreatedUndoHint(made.broadcast.title) : undefined);
    }
    if (!point.targetId) {
      throw new AppError(
        "NO_UNDO_AVAILABLE",
        "Nothing to undo — the last change was saved by an earlier version that did not record which broadcast it was made to, so it cannot be undone safely.",
      );
    }
    if (this.deleted.has(point.targetId)) {
      throw new AppError(
        "NO_UNDO_AVAILABLE",
        "Nothing to undo — the broadcast the last change was made to has been deleted.",
      );
    }
    return { ...point, targetId: point.targetId };
  }

  /**
   * Marks the saved undo point used, keeping which broadcast it names (see recordEdit). Undo is
   * one-shot: the next Undo answers NO_UNDO_AVAILABLE until something new is changed.
   */
  private async spendUndoPoint(): Promise<void> {
    const point = this.store.get().cache.undoSnapshot;
    await this.cache.setUndoSnapshot(point ? { ...point, spent: true } : null);
  }

  /**
   * Runs a Broadcasts-page edit of broadcast `id` in the action queue, and records it as the newest
   * change this app made to that broadcast (spec 4.14: "Undo reverts the last change this app
   * made").
   *
   * Without this, an ad-hoc update, then an edit, then Undo put back the title from before the
   * update: the edit was lost, privacy included, because the undo point still held the state the
   * update had replaced. So once the edit's write lands, on the broadcast the undo point names:
   * - **The undo point is replaced** by the broadcast as the edit read it, just before it wrote:
   *   Undo then reverts the edit. Only for an edit of an owned field (title, description, privacy,
   *   category, key) — a retime leaves the point, and with it the undo of the change before.
   * - **The edit is the newest write** (`lastAppliedAt`), so a replay queued behind it does not
   *   put an older latched title over it.
   * - **The go-live latch for it goes** — whether or not the point names it: it holds intent the
   *   edit has just overtaken, and replayed onto the broadcast YouTube starts, it would undo the
   *   edit there.
   * - **Never back to public**: an edit that hides a public broadcast saves a point without its
   *   privacy, so Undo leaves it hidden.
   * An edit of any other broadcast changes none of these: the point, and the latch, are another
   * broadcast's, so it records nothing.
   *
   * Every edit runs in the queue, from the read to the write, whatever it records. An action on
   * the same broadcast PUTs the whole resource from its own earlier read, so an edit landing
   * between that read and that write is overwritten, and the other way round the edit puts back
   * what the action just wrote: someone hiding a public broadcast mid-press got it put back to
   * public. In the queue, the point it saves is also what the broadcast was just before the edit,
   * and an Undo pressed meanwhile waits for it. An edit is never refused for a full queue: it waits
   * its turn behind whatever is there (enqueue's `capped`).
   */
  async runBroadcastEdit<T>(id: string, task: (record: EditRecorder) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      let point: { landed: () => boolean; save: () => Promise<void> } | null = null;
      let editsMetadata = false;
      const record: EditRecorder = (before, edit) => {
        const owned = (["title", "description", "privacyStatus", "category", "streamId"] as const).some(
          (k) => edit[k] !== undefined,
        );
        if (!owned) return {};
        editsMetadata = edit.title !== undefined || edit.description !== undefined ||
          edit.privacyStatus !== undefined || edit.category !== undefined;
        // An edit that hides a public broadcast must never be undone back to public: someone just
        // took it off the air for a reason, and Undo on a Companion key asks nobody. So the point
        // keeps everything else and leaves privacy as the edit set it.
        const hidesPublic =
          before.status?.privacyStatus === "public" &&
          edit.privacyStatus !== undefined &&
          edit.privacyStatus !== "public";
        const built = this.undoPointHooks(
          before,
          edit.category ?? null,
          edit.category !== undefined ? { category: edit.category } : {},
          edit.title ?? (before.snippet?.title as string | null | undefined) ?? null,
          { keepPrivacy: hidesPublic },
        );
        point = built;
        return built.hooks;
      };
      try {
        return await task(record);
      } finally {
        // Whatever landed is on YouTube, even when a later step (the rebind) failed.
        const landed = point as { landed: () => boolean; save: () => Promise<void> } | null;
        if (landed?.landed()) {
          await this.recordEdit(id, landed.save, editsMetadata).catch((e: unknown) => this.unrecorded(e));
        }
      }
    }, { capped: false });
  }

  /**
   * Runs a Broadcasts-page delete of a broadcast in the queue, as an edit is (runBroadcastEdit):
   * never refused for a full queue, and never between an action's read and its write. So a press
   * on the broadcast lands before the delete reads it, and a go-live latch or undo point that press
   * saves is there for the delete to forget, rather than armed just after it looked.
   */
  async runBroadcastDelete<T>(task: () => Promise<T>): Promise<T> {
    return this.enqueue(task, { capped: false });
  }

  /**
   * Records that YouTube has deleted broadcast `id`, the moment it has: from then on a go-live
   * latch or an undo point naming it is refused (replayPending, undoablePoint). The delete route
   * also clears both from the store, but that write can fail, and the broadcast is gone either way.
   */
  noteDeleted(id: string): void {
    this.deleted.add(id);
    // A broadcast a press made, deleted: the next press and the readout stop naming it at once
    // (third review of #121, item 6). Both the delete route and the sweep's onDeleted come here.
    this.cache.forgetCreated(id);
  }

  /**
   * The bookkeeping of an edit of broadcast `id` that landed (see runBroadcastEdit). The point is
   * replaced only when it names `id`; the latch for `id` goes whether or not it does, since it
   * holds intent for that broadcast the edit has overtaken.
   */
  private async recordEdit(id: string, save: () => Promise<void>, editsMetadata: boolean): Promise<void> {
    const onPoint = this.store.get().cache.undoSnapshot?.targetId === id;
    if (onPoint) await save();
    if (!editsMetadata) return;
    const existing = this.store.get().cache.pendingMetadata ?? null;
    const next = latchAfterUndo(existing, id);
    if (onPoint || next !== existing) this.lastAppliedAt = Date.now();
    if (next !== existing) await this.cache.setPendingMetadata(next);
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
    // A latch for a deleted broadcast is never applied, wherever it was meant to land.
    const forDeleted = () => this.deleted.has(pending.targetId) || this.deleted.has(targetId);
    if (forDeleted()) return null;
    // Not counted toward the one waiting action: it is the app's own catch-up, and the operator's
    // press once live (going public) must still be let wait behind it, not refused.
    return this.enqueue(async () => {
      if (forDeleted()) return null;
      // The replay queues behind operator actions, so by the time it runs an action that started
      // moments earlier may already have written newer metadata to the broadcast that aired.
      // Writing the older latched payload on top would silently revert that edit — precisely when
      // the operator is fixing what is on screen. Their newer intent wins; the latch is already
      // cleared by the caller either way.
      if (this.lastAppliedAt !== null && this.lastAppliedAt > Date.parse(pending.capturedAt)) {
        return null;
      }
      const replay = { targetId, boundStreamId: pending.boundStreamId ?? null };
      return this.applyPayload(payload, { skipDefaults: true, replay });
    }, { capped: false });
  }

  /**
   * Builds the undo point of one press as its writes land, and saves it on request.
   *
   * It starts from the GET: the owned fields, and the category when the GET reports one this
   * press replaces. The write then finishes it:
   * - **The broadcast write lands.** From here there is something to undo, so `save` writes it.
   *   If the category landed with it on a broadcast whose GET reported none, nothing ever said
   *   what the category was: the point records `categoryUnknown`.
   * - **The video fallback lands.** Its read of the video is what the category was, and it
   *   overrides the GET's: the fallback is the proof that the broadcast's value, if it gave one,
   *   is not where the category lives. Kept, that read costs nothing of its own.
   *
   * "Undo will not put the category back" is said only when the press itself asked for a
   * category. A press that only carried the app default would otherwise warn every time.
   *
   * `targetTitle` is the title the write gives the broadcast, kept so a refused undo can name it
   * (#87). `landed` says whether the broadcast write did: if not, there is nothing to record.
   */
  private undoPointHooks(
    current: BroadcastResource,
    categoryId: string | null,
    payload: MetadataPayload,
    targetTitle: string | null,
    opts: { keepPrivacy?: boolean } = {},
  ): { hooks: CategoryWriteHooks; landed: () => boolean; save: () => Promise<void> } {
    const reported = categoryOf(current);
    const asked = typeof payload.category === "string";
    const base: UndoSnapshot = {
      ...snapshotOf(
        current,
        categoryId === null || reported === null ? undefined : replacedBy(reported, categoryId),
      ),
      targetTitle,
      activePreset: this.activePresetOn(current.id ?? null),
    };
    // `keepPrivacy`: the point restores everything but privacy (see runBroadcastEdit).
    if (opts.keepPrivacy) delete base.payload.privacyStatus;
    const { category: _fromGet, ...withoutCategory } = base.payload;
    const landed: { point: UndoSnapshot | null; unknown: boolean } = { point: null, unknown: false };
    const unknown = (): UndoSnapshot => {
      landed.unknown = true;
      return { ...base, payload: withoutCategory, categoryUnknown: true };
    };
    const hooks: CategoryWriteHooks = {
      onBroadcastWritten: (categoryOnBroadcast) => {
        if (categoryId !== null && !categoryOnBroadcast) {
          // The video fallback is next, which proves the GET's value is not the real one. Until
          // that fallback lands the category has not changed, so there is none to put back.
          landed.point = { ...base, payload: withoutCategory };
          return;
        }
        landed.point = categoryOnBroadcast && reported === null && asked ? unknown() : base;
      },
      onVideoCategoryReplaced: (before) => {
        if (before === null) {
          landed.point = asked ? unknown() : { ...base, payload: withoutCategory };
          return;
        }
        const replaced = categoryId === null ? undefined : replacedBy(before, categoryId);
        landed.point = {
          ...base,
          payload: { ...withoutCategory, ...(replaced !== undefined ? { category: replaced } : {}) },
        };
      },
    };
    const save = async () => {
      if (landed.point === null) return;
      await this.cache.setUndoSnapshot(landed.point);
      if (landed.unknown) {
        this.logger?.push({
          level: "warn",
          category: "action",
          code: null,
          message:
            "Category set, but YouTube did not say which one it replaced — Undo will not put the category back.",
        });
      }
    };
    return { hooks, landed: () => landed.point !== null, save };
  }

  /**
   * The preset active on broadcast `id` right now, as an undo point keeps it (see
   * UndoSnapshot.activePreset). Null when none is, or the one recorded was written to another
   * broadcast: lighting it again after an undo here would claim a preset this broadcast never had.
   */
  private activePresetOn(id: string | null): UndoSnapshot["activePreset"] {
    const c = this.store.get().cache;
    if (!c.activePresetId) return null;
    if (c.activePresetTargetId !== null && c.activePresetTargetId !== id) return null;
    return { id: c.activePresetId, title: c.activePresetTitle };
  }

  /**
   * The caller's `expectTargetId` as a guard, or none when it sent none (Companion never does).
   *
   * Its refusal is TARGET_CHANGED, and it starts a forced refresh: the caller's picture is stale,
   * and until a refresh lands it would send the same id and be refused again. Not awaited, since
   * a refresh can queue a replay behind this very action, which holds the queue until it returns;
   * and one at a time (see refusalRefresh).
   */
  private expected(opts: ActionOptions): TargetGuard[] {
    if (opts.expectTargetId === undefined) return [];
    return [
      {
        id: opts.expectTargetId,
        refusal: () => {
          this.refusalRefresh ??= this.cache
            .refresh({ force: true })
            .catch(() => {})
            .finally(() => {
              this.refusalRefresh = null;
            });
          return new AppError("TARGET_CHANGED");
        },
      },
    ];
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
      /**
       * Suppresses the app-default fallback: `true` for both category and stream binding, `"stream"`
       * for the binding only, and only on a broadcast that has a key (a Keep preset, runUpdate's
       * keepStream). An explicit payload value still wins.
       */
      skipDefaults?: boolean | "stream";
      /** The broadcast and key a replay was checked against; it writes only if both still hold. */
      replay?: { targetId: string; boundStreamId: string | null };
      /**
       * The caller's own target checks (see {@link TargetGuard}): the dashboard's
       * `expectTargetId`. Checked in order, and before `undoing`'s, so when both differ the
       * caller's TARGET_CHANGED is the answer.
       */
      onlyOnto?: readonly TargetGuard[];
      /**
       * The undo point this press restores, when it is Undo. It writes only if the target
       * resolves to that point's broadcast — otherwise it refuses with UNDO_TARGET_CHANGED,
       * through the same comparison as `onlyOnto` and after it, before the GET, the undo point
       * and the write, so a refusal costs only the target lookup and changes nothing. And it
       * latches nothing, dropping the latch for its broadcast (see latchAfterUndo).
       */
      undoing?: UndoablePoint;
      /**
       * The caller named no broadcast (Companion's press). Off air, the write may then make the
       * target public only if the operator named it another way — pinned, or prepared here — else
       * it refuses with PUBLIC_NEEDS_NAMED_TARGET before any write. After the target checks above,
       * so those keep their answers, and after the GET: "makes public" means the broadcast is not
       * public now, which only the fresh read says. A refusal costs that one read.
       */
      unnamed?: boolean;
      /**
       * A preset press that already read the channel and decided (readPress): the broadcast it
       * updates, whether that is the target every other edit uses (`isTarget`; when not, the
       * cache's status is left for a refresh to name), the conflict among those lists, and the
       * upcoming list for the public-press check. No second read of the lists.
       */
      pressed?: {
        target: { id: string; isLive: boolean };
        isTarget: boolean;
        conflict: TargetConflict | null;
        upcoming: youtube_v3.Schema$LiveBroadcast[] | null;
      };
      /** A new scheduled start for the same write (an overdue broadcast a preset press reuses). */
      moveStartTo?: string;
      /**
       * The key a broadcast a preset press made should be on, when its bind failed. Bound after the
       * write, on its own: a refusal leaves the update standing and comes back as `warning`.
       */
      rebindTo?: string;
      /**
       * Told the broadcast as the write left it, once it landed: its title, the key it is on (a
       * rebind, or the default key bound in) and its privacy. A preset press works out from it
       * whether it stays off the target (second review of #124, item 3). Called as well when a later
       * step then fails, before the failure is thrown. Must not throw: the write is on YouTube.
       */
      onLanded?: (landed: LandedWrite) => Promise<void>;
    } = {},
  ): Promise<ActionResult> {
    try {
      // autoStartMint is a refresh-time signal (see stateCache.driftConflict); dropped here so
      // the action result stays the {id, isLive} pair the API contract promises.
      // The default key ranks as the refresh ranks it, so a press lands where the dashboard said.
      // The upcoming list this resolution reads, for the auto-start facts namedBy ranks with below.
      let upcoming: youtube_v3.Schema$LiveBroadcast[] | null = opts.pressed?.upcoming ?? null;
      const { conflict, autoStartMint: _mint, ...target } = opts.pressed
        ? { ...opts.pressed.target, conflict: opts.pressed.conflict, autoStartMint: false }
        : await resolveTarget(
            this.yt,
            Date.now(),
            this.store.get().targetPin?.id ?? null,
            (status, items) => {
              if (status === "upcoming") upcoming = items;
            },
            this.store.get().defaults?.defaultStreamBoundId ?? null,
            tieWindowMs(this.store.get().defaults),
            sharedKeyPolicyOf(this.store.get().defaults),
          );
      // The one place a press is compared with the broadcast it was meant for: the caller's
      // (review item 2), then an undo point's own (#87). This fresh resolution naming another — an
      // auto-start mint, a stray event, a pin removed elsewhere — refuses before the GET and the
      // write, so nothing lands on a broadcast the operator was not looking at.
      const undoing = opts.undoing;
      const guards: TargetGuard[] = [
        ...(opts.onlyOnto ?? []),
        ...(undoing
          ? [{ id: undoing.targetId, refusal: () => undoTargetChanged(undoing.targetTitle) }]
          : []),
      ];
      const missed = guards.find((guard) => guard.id !== target.id);
      if (missed) throw missed.refusal();
      if (opts.replay && target.id !== opts.replay.targetId) throw new ReplayRefused();
      const current = await getBroadcast(this.yt, target.id);
      const wasTitle = current.snippet?.title ?? null;
      // After the GET: whether a prepared broadcast is past its start is read off YouTube's start
      // now, not the one recorded at prepare time (Studio can move it).
      const guessed =
        opts.unnamed === true &&
        namedBy(
          { ...target, scheduledStartTime: current.snippet?.scheduledStartTime ?? null },
          {
            ...this.store.get(),
            // The facts this press's own target was ranked with; the last refresh's when the
            // upcoming list was not read (something is live, and then the target is that).
            autoStartOff: upcoming ? autoStartOffIn(upcoming) : this.store.get().cache.autoStartOff,
          },
          Date.now(),
        ) === "inferred";
      const currentKey = current.contentDetails?.boundStreamId ?? null;
      if (opts.replay && !(toStatus(current).isLive && currentKey && currentKey === opts.replay.boundStreamId)) {
        throw new ReplayRefused();
      }
      const payload = typeof input === "function" ? input(current as BroadcastResource) : input;
      // Read from this GET, at the press's turn in the queue: a broadcast already public is not
      // made public by writing public again, so only a change to public is refused.
      if (guessed && makesPublic(payload, current as BroadcastResource)) throw publicNeedsNamedTarget();
      // skipDefaults suppresses the app-default fallback for category/stream binding (an
      // explicit payload value still wins) — so a targeted action like privacy-toggle or
      // undo doesn't drag in the default category/stream it never meant to touch.
      // `"stream"` (keep the broadcast's key: a Keep preset, Update's keepStream) keeps the key the
      // broadcast has. One with no key has nothing to keep, so it gets the default key, as a new
      // broadcast does (presetKeyForNew); left unbound, its latch could never replay (review of #119).
      const defaults =
        opts.skipDefaults === true
          ? { defaultCategory: null, defaultStreamBoundId: null }
          : opts.skipDefaults === "stream" && currentKey !== null
            ? { ...this.store.get().defaults, defaultStreamBoundId: null }
            : this.store.get().defaults;
      const plan = resolve(current as BroadcastResource, payload, defaults);
      // Bound below, apart from the write, so a bind YouTube refuses again does not fail the press.
      const rebind = opts.rebindTo !== undefined && opts.rebindTo !== currentKey ? opts.rebindTo : null;
      if (rebind !== null) plan.streamBoundId = null;
      if (opts.moveStartTo !== undefined) {
        plan.broadcast.snippet = { ...(plan.broadcast.snippet ?? {}), scheduledStartTime: opts.moveStartTo };
      }
      // The undo point (PRD feature: undo): the owned fields as the GET returned them, and the
      // title the write gives the broadcast, finished by the write as it lands — see
      // undoPointHooks. Saved only once the broadcast write has landed: a press YouTube refused
      // changed nothing, and must not replace the point of the press before it — the one an Undo
      // queued behind it is waiting to read. Saved even when a later step (the bind) then fails,
      // since what landed is on YouTube and Undo must be able to take it back.
      const hooks = this.undoPointHooks(
        current as BroadcastResource,
        plan.categoryId,
        payload,
        (plan.broadcast.snippet?.title as string | null | undefined) ?? null,
      );
      // A preset press that lands on a broadcast that is not the target (third review of #121,
      // item 5): Undo acts on the target, so a point for this one would be hidden and refused, and
      // would have replaced the target's, leaving neither change undoable. The point of the change
      // before stays, as a Broadcasts-page edit of another broadcast leaves it (recordEdit); only a
      // point that already names this broadcast is replaced. With no point saved none is saved
      // either: one for a broadcast that is not the target is refused by Undo now, and could undo
      // the wrong change later (twelfth review of #121, item 2).
      const point = this.store.get().cache.undoSnapshot;
      const keepsPoint = opts.pressed !== undefined && !opts.pressed.isTarget && point?.targetId !== target.id;
      const undo = keepsPoint ? { ...hooks, save: async () => {} } : hooks;
      // The key the broadcast is on once the plan lands, and whether this press says anything a
      // latch could carry. A bare re-bind does not, so it does not overtake one (see lastAppliedAt).
      let boundStreamId = rebind ?? plan.streamBoundId ?? currentKey;
      const editsMetadata = pendingFrom(payload, target.id, boundStreamId) !== null;
      // A preset press off the target (its own key, a Keep preset) leaves a latch for another
      // broadcast on another key where it is (fifth review of #121, item 3), and is then not the
      // newest thing for that latch either: stamping lastAppliedAt made replayPending drop the
      // main hall's kept latch, and the main show aired without its title (seventh review, item 1).
      const keepsOthersLatch = (key: string | null): boolean => {
        const latch = this.store.get().cache.pendingMetadata ?? null;
        return (
          opts.pressed !== undefined &&
          !opts.pressed.isTarget &&
          latch !== null &&
          latch.targetId !== target.id &&
          latch.boundStreamId !== key
        );
      };
      const landedOn = (key: string | null): LandedWrite => ({
        title: (plan.broadcast.snippet?.title as string | null | undefined) ?? null,
        boundStreamId: key,
        privacyStatus: toStatus(plan.broadcast).privacyStatus,
      });
      try {
        await applyPlan(this.yt, plan, undo.hooks);
      } catch (err) {
        // The press's own failure is what the caller must hear; failing to record the part that
        // landed is only said.
        if (undo.landed()) {
          await this.recordPartial(undo.save, target, editsMetadata && !keepsOthersLatch(boundStreamId), opts).catch((e: unknown) => this.unrecorded(e));
          // The broadcast write is on YouTube, so the "Made here" record says what it says now.
          await this.syncPrepared(target.id, plan.broadcast).catch((e: unknown) => this.unsynced(e));
          // On the key it had: the bind is applyPlan's last step, so it failed or was never reached.
          await opts.onLanded?.(landedOn(currentKey));
        }
        throw err;
      }
      let bindWarning: string | null = null;
      if (rebind !== null) {
        try {
          await bindStream(this.yt, target.id, rebind);
        } catch (err) {
          boundStreamId = currentKey;
          const title = (plan.broadcast.snippet?.title as string | null | undefined) ?? "The broadcast";
          bindWarning = notOnKeyYet(title, "updated");
          this.logger?.push({
            level: "warn",
            category: "action",
            code: null,
            message: `${bindWarning} (YouTube: ${mapYouTubeError(err).message})`,
          });
        }
      }
      await opts.onLanded?.(landedOn(boundStreamId));
      // Stamped before the latch is armed below, so the latch this very action creates always
      // carries the later timestamp and is never mistaken for superseded by its own action.
      const keepsLatch = keepsOthersLatch(boundStreamId);
      if (!opts.replay && editsMetadata && !keepsLatch) this.lastAppliedAt = Date.now();
      // Saved before the latch step, so a store failure there cannot cost the point of a write
      // that is already on YouTube. Undo is one-shot: a landed Undo spends its point instead of
      // saving the state it just took back. Saved, that state was the misfire, and the next Undo
      // put it back on, public included, without a question (QA 2026-12-10, LIV-03). Spent, not
      // cleared: it still names the broadcast, so a Broadcasts-page edit of it records a new point.
      if (opts.undoing) await this.spendUndoPoint();
      else await undo.save();
      // Before the cache write below, so the state push it sends names the broadcast by the title
      // it has now (`prepared`), not the one it was prepared with. The whole plan landed, so a
      // re-bind did too: the record's key follows it (only here, not after a partial failure,
      // where the bind is the step that may not have landed).
      await this.syncPrepared(
        target.id,
        plan.broadcast,
        rebind !== null && bindWarning === null ? rebind : plan.streamBoundId,
      ).catch((e: unknown) => this.unsynced(e));

      // Applying while idle writes to a broadcast that may not be the one YouTube ends up
      // airing, so remember the intent — but only once the write actually landed. Arming ahead
      // of applyPlan meant a YouTube-rejected edit still got replayed onto the next broadcast
      // to go live. A replay is itself the resolution of an earlier latch and must not re-arm
      // it, or a channel that keeps minting broadcasts would loop. Undo latches nothing and
      // drops the latch for its broadcast (latchAfterUndo). The latch records the key the
      // broadcast is bound to now — the plan's re-bind if there was one — since a replay only
      // lands on a broadcast bound to the same key.
      if (!target.isLive && !opts.replay) {
        const existing = this.store.get().cache.pendingMetadata ?? null;
        // A preset press off the target (its own key, a Keep preset) arms its latch only where it
        // takes nothing from the target's: none is armed, or it is for this key or this broadcast.
        // There is one latch, and replacing the OBS key's with another key's left the main show
        // to air without its title (fifth review of #121, item 3).
        const next = opts.undoing
          ? latchAfterUndo(existing, target.id)
          : keepsLatch
            ? existing
            : mergePending(existing, payload, target.id, boundStreamId);
        if (next !== existing) await this.cache.setPendingMetadata(next);
      }

      const status = {
        ...toStatus(plan.broadcast),
        noTarget: false,
      };
      // Every write names its broadcast anew on the preset-press readout at once, before the state
      // is announced: an Undo or an edit, not only a press (QA of #121, bug 1).
      this.cache.notePressed(target.id, status.title ?? null, opts.moveStartTo ? Date.parse(opts.moveStartTo) : undefined);
      if (opts.pressed && !opts.pressed.isTarget) {
        // A preset press landed on a broadcast that is not the target every other edit uses
        // (the reuse rule ranks fewer broadcasts): the status stays the target's, and a refresh
        // brings in what the write changed.
        void this.cache.refresh({ force: true }).catch(() => {});
      } else {
        await this.cache.writeCache({
          status,
          lastRefreshedAt: new Date().toISOString(),
          // resolveTarget only ever reports ambiguity among the broadcasts it can see; it never
          // reports drift, which is the cache comparing refreshes over time. Writing its answer
          // straight through would clear a live TARGET_DRIFT banner just because the operator
          // pressed a preset key — the stray broadcasts would still be there.
          targetConflict: conflict ?? this.keptDrift(),
          lastTargetId: target.id,
          // Landing on the live broadcast is the end of the road for any latched intent.
          ...(target.isLive ? { pendingMetadata: null } : {}),
        });
      }
      this.logger?.push({
        level: "info",
        category: "action",
        code: null,
        // Which broadcast it changed, as it was named before, and a start moved to now (QA of #121, UX 6).
        message:
          `Updated broadcast${status.title ? ` — “${isolate(status.title)}”` : ""}` +
          (wasTitle && wasTitle !== status.title ? ` (was “${isolate(wasTitle)}”)` : "") +
          (opts.moveStartTo ? `; its start moved to now` : ""),
      });
      return { status, target, ...(bindWarning ? { warning: bindWarning } : {}) };
    } catch (err) {
      // Nothing went wrong and nothing was written: the cache decides whether to look again.
      if (err instanceof ReplayRefused) throw err;
      throw this.failed(err);
    }
  }

  /**
   * Says a failed press on the activity feed under the category that caused it (an auth/network/
   * quota write failure lands in that lane; anything else is a generic action error), and returns
   * it to throw. A refusal is no failure: it is said in its own words, with the actions.
   */
  private failed(err: unknown): unknown {
    const mapped = mapYouTubeError(err);
    this.logger?.push({
      level: levelForCode(mapped.code),
      category: mapped.code === "YOUTUBE_ERROR" ? "action" : categoryForCode(mapped.code),
      code: mapped.code,
      message: isRefusal(mapped.code) ? mapped.message : `Action failed: ${mapped.message}`,
    });
    return noteLogged(err);
  }

  /**
   * Says a refusal raised outside applyPayload on the activity feed, as applyPayload says its own:
   * a warning in the action lane, in its own words (see logger.isRefusal). Returns it to throw.
   */
  private refused(err: AppError): AppError {
    this.logger?.push({
      level: levelForCode(err.code),
      category: categoryForCode(err.code),
      code: err.code,
      message: err.message,
    });
    return noteLogged(err);
  }

  /**
   * Records a press whose broadcast write landed before a later step (the bind, the category
   * fallback) failed. What landed is on YouTube, so it counts as a write: it is the newest
   * operator write a queued replay must not overtake, and it gets its undo point. It arms no latch
   * — only a press that fully landed does — but it outdates the one standing, so that goes, and
   * the operator is told nothing will be re-applied.
   *
   * Undo keeps the point it was restoring instead: the state before it is the misfire being taken
   * back, and saved as the new point, pressing Undo again would put that back. The latch for its
   * broadcast goes, as on success.
   */
  private async recordPartial(
    save: () => Promise<void>,
    target: { id: string },
    editsMetadata: boolean,
    opts: { replay?: object; undoing?: UndoSnapshot },
  ): Promise<void> {
    if (!opts.replay && editsMetadata) this.lastAppliedAt = Date.now();
    if (!opts.undoing) await save();
    const existing = this.store.get().cache.pendingMetadata;
    if (opts.replay || !editsMetadata || !existing) return;
    if (opts.undoing && latchAfterUndo(existing, target.id)) return;
    await this.cache.setPendingMetadata(null);
    if (opts.undoing) return;
    this.logger?.push({
      level: "warn",
      category: "action",
      code: null,
      message:
        "Only part of the last change landed, so nothing will be re-applied if YouTube starts a new broadcast — make the change again.",
    });
  }

  /**
   * Keeps the "Made here" record of broadcast `id`, when this app made it, in step with a write that
   * landed: its title and privacy, as the Broadcasts-page edit does (routes/broadcasts.ts,
   * syncPreparedAfterEdit). The record names the broadcast in the Made-here list, in the delete
   * question and in the state push's `prepared`, and without this they kept the title the broadcast
   * was prepared with after a preset, an ad-hoc update, a privacy change or an Undo renamed it.
   * A broadcast this app did not make has no record, and none is created.
   */
  private async syncPrepared(
    id: string,
    written: BroadcastResource,
    /**
     * The key a landed re-bind put it on, or null when the press bound nothing. Only `streamId`
     * follows it: `intendedStreamId` is the key it was prepared for, so a press that moved it off
     * that key reads "Prepared, on another key". An Edit sets both (syncPreparedAfterEdit). So does
     * a write that moves one a preset press made: that key is which presses reuse it, and a
     * deliberate move must not be bound back on the next press (ninth review of #121, item 2).
     */
    boundKey: string | null = null,
  ): Promise<void> {
    const record = this.store.get().preparedBroadcasts.find((p) => p.id === id);
    if (!record) return;
    const title = written.snippet?.title ?? record.title;
    const privacy = privacyStatusSchema.safeParse(written.status?.privacyStatus);
    const privacyStatus = privacy.success ? privacy.data : record.privacyStatus;
    const streamId = boundKey ?? record.streamId;
    const intendedStreamId = record.pressMade === true && boundKey !== null ? boundKey : record.intendedStreamId;
    // The start too: a preset press moves an overdue broadcast's to now, and the prepared readout
    // ranks the record by it.
    const start = written.snippet?.scheduledStartTime;
    const scheduledStartTime = typeof start === "string" && start !== "" ? start : record.scheduledStartTime;
    if (
      title === record.title &&
      privacyStatus === record.privacyStatus &&
      streamId === record.streamId &&
      intendedStreamId === record.intendedStreamId &&
      scheduledStartTime === record.scheduledStartTime
    ) {
      return;
    }
    await this.store.update((s) => {
      s.preparedBroadcasts = s.preparedBroadcasts.map((p) =>
        p.id === id ? { ...p, title, privacyStatus, streamId, intendedStreamId, scheduledStartTime } : p,
      );
    });
  }

  /** The write landed; only the "Made here" record could not be brought up to date. */
  private unsynced(err: unknown): void {
    this.logger?.push({
      level: "warn",
      category: "action",
      code: null,
      message: `The change landed, but the "Made here" list could not be updated: ${(err as Error).message}`,
    });
  }

  /**
   * Says that a press's broadcast was created but the app's own note of it (the go-live latch, the
   * lit preset, the status) could not be written. The broadcast exists on YouTube, so the press
   * still answers created, with its link (fifteenth review of #121, item 5).
   */
  private unkept(title: string | null, err: unknown): void {
    this.logger?.push({
      level: "warn",
      category: "action",
      code: null,
      message: `Created \u201c${isolate(title ?? "the broadcast")}\u201d on YouTube, but the app could not record all of it: ${(err as Error).message}`,
    });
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
   * Runs `task` under the busy flag. If busy, waits its turn: waiters run in the order they came.
   * An action (`capped`, the default) is rejected immediately when another action already waits;
   * an edit or delete is not (see the class note).
   *
   * The busy flag is *held across the handoff* to the next waiter — it is only
   * cleared when there is no waiter. This prevents a fresh request from slipping into
   * the gap while the waiter's continuation is still a pending microtask.
   */
  private async enqueue<T>(task: () => Promise<T>, opts: { capped?: boolean } = {}): Promise<T> {
    const capped = opts.capped ?? true;
    if (this.busy) {
      if (capped && this.queued) throw new AppError("BUSY_TRY_AGAIN");
      // Wait for the tasks ahead to signal us. busy remains true throughout.
      await new Promise<void>((resolve) => {
        this.waiters.push({ go: resolve, capped });
      });
    } else {
      this.setBusy(true);
    }
    try {
      return await task();
    } finally {
      const next = this.waiters.shift();
      if (next) {
        // Hand the (still-held) busy flag to the waiter.
        next.go();
      } else {
        this.setBusy(false);
      }
    }
  }
}

/**
 * The refusal of a press sent "Only when on air" that would not update the broadcast on air, naming
 * what it would have done instead, so a Companion key says why in words an operator can act on.
 */
function notOnAir(decision: PressDecision): string {
  const lead = "Not on air: this key only updates the broadcast on air, and this press";
  const clear = 'clear "Only when on air" on this key';
  if (decision.action === "create") {
    return `${lead} would have created a new broadcast, starting now. Nothing was sent. To let it create, ${clear}.`;
  }
  const named = decision.title ? `“${isolate(decision.title)}”` : "a broadcast";
  return `${lead} would have updated ${named}, which is not on air. Nothing was sent. Press again once it is live, or ${clear}.`;
}

/**
 * A preset press that landed on a broadcast that is not on any key: OBS starting airs nothing, so
 * the operator is told so, plainly, and what to do (tenth review of #121). Shown as a warning by the
 * dashboard, `/fill` and Companion (`last_press`, `last_error`).
 */
function notOnKeyYet(title: string, verb: "created" | "updated"): string {
  return `“${isolate(title)}” was ${verb}, but it isn't on the OBS key yet, so it won't air when OBS starts. Press the preset again to retry the bind.`;
}
