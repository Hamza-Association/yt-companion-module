import { Router } from "express";
import type { youtube_v3 } from "googleapis";
import { z } from "zod";
import type { AppContext } from "./context.js";
import { AppError, toErrorBody } from "../core/errors.js";
import { QUOTA_COST, type QuotaMethod } from "../core/quota.js";
import { mapYouTubeError } from "../youtube/client.js";
import { getBroadcast, listBroadcasts } from "../youtube/broadcasts.js";
import { categoryOf, writeBroadcastWithCategory } from "../youtube/category.js";
import { presetKeyForNew, type BroadcastResource } from "../core/resolve.js";
import {
  applyBroadcastEdit,
  lockOf,
  setupFieldsIn,
  type BroadcastEdit,
} from "../youtube/broadcastEdit.js";
import { listWhatWillAir } from "../youtube/willAir.js";
import { listStreams } from "./streams.js";
import { prepareBroadcast, watchUrlFor, type PrepareInput } from "../youtube/prepare.js";
import { airedAtOf, retireOne, sweepBroadcasts, type SweepResult } from "../youtube/retire.js";
import {
  deleteConfirmation,
  subjectOf,
  type BroadcastEditView,
  type DeleteSubject,
} from "@app/shared";
import { isEligibilityError, noteDriving, noteRidingMode } from "../youtube/eligibility.js";
import { resolvePresetText } from "../core/template.js";
import { missingTitleVars, type EditRecorder, type PresetCreator } from "../core/actionRunner.js";
import { noteLogged } from "../core/logger.js";
import { privacyStatusSchema, type PreparedBroadcast } from "../storage/schema.js";
import { isolate, type BroadcastListing } from "@app/shared";
import { pinGoneFor } from "../core/pinGone.js";
import { nonEmptyText, privacy, requiredText, templateVars, text } from "./fields.js";

// BroadcastListing is part of the shared API contract (the dashboard's broadcast list).
export type { BroadcastEditView, BroadcastListing } from "@app/shared";

/**
 * "Which broadcast will actually air?" — the read-only answer that ends a Studio trip (PRD-16 §1,
 * issue 057).
 *
 * Read-only and on demand: nothing here polls. A list refreshed on an interval costs more quota
 * than the single target the background loop already tracks, so the operator asks for it.
 */
export function broadcastsRouter(ctx: AppContext): Router {
  const router = Router();

  router.get("/", async (_req, res) => {
    // The API master switch means "this install spends no quota", and three live reads on a
    // paused install would break that promise. The dashboard already hides the panel while
    // paused; this is the half that holds for a stale tab or a direct call.
    if (!ctx.store.get().service.apiEnabled) {
      res.status(409).json(toErrorBody(new AppError("SERVICE_DISABLED")));
      return;
    }
    // Counted from this request's own calls rather than from a delta of the process-wide quota
    // counter: the background poll runs concurrently, so a delta charges its calls to this
    // listing (and reads negative across the Pacific-midnight reset). Typically 3 — one page of
    // active, one page of upcoming, one stream read — rising by one per extra page.
    let units = 0;
    const count = (method: QuotaMethod) => () => {
      units += QUOTA_COST[method];
    };
    try {
      const [active, upcoming, streams] = await Promise.all([
        listBroadcasts(ctx.yt, { broadcastStatus: "active" }, count("liveBroadcasts.list")),
        // The same page walk resolution does, deliberately: a list that reads fewer broadcasts
        // than resolution does can omit the very broadcast about to air — which is the bug this
        // whole feature exists to make visible.
        listBroadcasts(ctx.yt, { broadcastStatus: "upcoming" }, count("liveBroadcasts.list")),
        // Walked too: a truncated key list would print a wrong key count as fact in the verdict
        // and leave the keys past page 1 named by raw id.
        listStreams(ctx.yt, count("liveStreams.list")),
      ]);
      // Stamped once the reads are back, as the cache stamps `lastRefreshedAt`, so the dashboard
      // can order this listing against the pushed state on the server's clock alone.
      const readAt = new Date().toISOString();

      const listing = listWhatWillAir({
        active,
        upcoming,
        streams,
        defaultStreamBoundId: ctx.store.get().defaults.defaultStreamBoundId,
        // Free — the ownership record is already in the store. It changes no verdict; it is what
        // lets the row's delete confirmation know whether it may say anything about the link's
        // reach (issue 071).
        appCreatedIds: new Set(ctx.store.get().preparedBroadcasts.map((p) => p.id)),
      });
      res.json({ ...listing, quotaUnits: units, readAt } satisfies BroadcastListing);
    } catch (err) {
      res.status(502).json(toErrorBody(mapYouTubeError(err)));
    }
  });

  /**
   * What this app created, newest first (issue 062).
   *
   * Served from the store, not from YouTube: it is an ownership record, and the one question it
   * answers — "did we make this one?" — has no answer on the API resource. Free, so the panel can
   * show the share link on load without the operator deciding whether it is worth a read.
   */
  router.get("/prepared", (_req, res) => {
    const prepared = [...ctx.store.get().preparedBroadcasts].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
    res.json(prepared);
  });

  /**
   * Prepare tonight's broadcast ahead of time (PRD-16 §2, issue 062).
   *
   * Deliberately its own route and never a side effect of applying a preset: applying a preset
   * writes metadata onto a broadcast that already exists, and creating a public broadcast is a
   * different kind of act — one that puts a link into the world. It is a press, always.
   *
   * Everything that can be refused is refused before the insert: a missing template variable, a
   * scheduled start that is not a timestamp, no existing key to bind. Cleaning up a broadcast
   * created by a request that was going to fail anyway costs a write and a confirmation nobody
   * asked for.
   */
  router.post("/prepare", async (req, res) => {
    if (!ctx.store.get().service.apiEnabled) {
      res.status(409).json(toErrorBody(new AppError("SERVICE_DISABLED")));
      return;
    }

    let body: z.infer<typeof prepareBody>;
    try {
      body = prepareBody.parse(req.body);
    } catch (err) {
      res.status(400).json(toErrorBody(asAppError(err)));
      return;
    }
    const done = await prepareNow(ctx, body);
    if (!done.ok) {
      res.status(done.status).json(toErrorBody(done.error));
      return;
    }
    // 200 even for a half-finished preparation: the broadcast is on the channel with a public
    // link, and an error body would hide the id the operator needs to fix or delete it — and
    // would have them press create again, putting a second public broadcast out there.
    // `warning`: the preparation only half landed. `notice`: it landed whole, with something
    // worth knowing (the latency YouTube would not take) — information, never a failure.
    const { prepared, quotaUnits, warning, notice } = done;
    res.json({ prepared, quotaUnits, warning, notice });
  });

  /**
   * Retire the broadcasts this app created and nobody used (PRD-16 §5, issue 064).
   *
   * The same sweep the prepare route runs, on the operator's press — for the moment they meet a
   * full channel and want it cleared now rather than on the next preparation.
   */
  router.post("/retire", async (_req, res) => {
    if (!ctx.store.get().service.apiEnabled) {
      res.status(409).json(toErrorBody(new AppError("SERVICE_DISABLED")));
      return;
    }
    try {
      res.json(await runSweep(ctx));
    } catch (err) {
      res.status(502).json(toErrorBody(mapYouTubeError(err)));
    }
  });

  /**
   * Delete one broadcast from the channel, on the operator's press (PRD-16 §9, issue 071).
   *
   * **The line is not who created the broadcast — it is whether a human is deciding.** Until
   * issue 071 this route refused anything without an ownership record, which left a stale show
   * scheduled in Studio with no way out of the app. That guard is still exactly right for the
   * *automatic* sweep, which runs unattended and must never eat something a person scheduled
   * (`planSweep` only ever looks at ids it already owns, and that is unchanged). An operator
   * pressing Delete on a row they chose, and answering a question about it, is not the sweep.
   *
   * What survives, for every broadcast alike:
   *
   *   - **`confirm` must be sent.** The dashboard asks the question in a dialog; this is the same
   *     question for a stale tab or a direct call, and the refusal carries the text so they ask it
   *     the same way. The sibling of the stream-binding confirmation in issue 051.
   *   - **A broadcast that has aired is never deletable.** That guard is about the artifact, not
   *     about ownership: it is a recording people may still be watching, and deleting it takes the
   *     recording with it.
   *
   * **The channel is asked about every broadcast, owned or not.** The ownership record cannot
   * answer the one question the aired guard turns on: `airedAt` is stamped by the sweep, and a
   * record whose broadcast is live, testing or complete right now still carries `null` there
   * until a sweep happens to run. Refusing on the record alone would have deleted a broadcast
   * mid-show — the recording included — which is precisely what the guard exists to prevent. So
   * a single read buys the lifecycle state, for one read's quota, and the record's job narrows
   * to the two things only it knows: that this app made the broadcast, and where to write the
   * retirement stamp afterwards.
   *
   * The read is also what keeps "gone" from becoming a dead end. `retiredAt` is the sweep's
   * one-way stamp, and a record wrongly stamped by a read-after-write gap would otherwise leave
   * a broadcast the channel still lists — and still offers a Delete button for — permanently
   * undeletable from the app, the exact dead end this issue set out to remove. The stamp only
   * refuses when YouTube agrees the broadcast is not there.
   */
  router.delete("/:id", async (req, res) => {
    if (!ctx.store.get().service.apiEnabled) {
      res.status(409).json(toErrorBody(new AppError("SERVICE_DISABLED")));
      return;
    }
    const id = req.params.id;
    const confirmed = (req.body as { confirm?: unknown } | undefined)?.confirm === true;
    // Only the confirmed press writes, so only it waits for the queue: asking for the
    // confirmation is a read, and flashing busy for it would say something was being changed.
    let answer: RouteReply;
    try {
      answer = confirmed
        ? await ctx.runner.runBroadcastDelete(() => deleteBroadcast(ctx, id, true))
        : await deleteBroadcast(ctx, id, false);
    } catch (err) {
      res.status(500).json(toErrorBody(err));
      return;
    }
    res.status(answer.status).json(answer.body);
  });


  /**
   * Change a broadcast after it exists, without opening Studio (PRD-16 §9, issue 070).
   *
   * **The editable set is YouTube's, and it narrows with the lifecycle.** Title, description,
   * scheduled times, privacy and category are taken in every state — including mid-show, which is
   * the edit an operator most often needs at 22:58. The `contentDetails` flags and the ingestion
   * key are taken only while the broadcast is `created` or `ready`; after that YouTube refuses
   * them, and this route refuses them first so the operator gets a sentence about the broadcast's
   * state rather than a generic 403 they cannot act on.
   *
   * The state is read from the resource this request just fetched, never from the will-air
   * marker: that marker is this app's own ranking, and YouTube's refusal turns on its own record.
   *
   * **Rides on the existing write path.** `writeBroadcast` is the one guarded route to
   * `liveBroadcasts.update` (issue 056) — a PUT that deletes whatever the body omits — and the
   * merge here is the same read-modify-write the apply path does. Category rides in that same
   * write as `snippet.categoryId` (PRD-18), with `videos.update` as the fallback when YouTube's
   * answer shows it did not land; a rebind goes to `liveBroadcasts.bind`, because it is not a
   * broadcast field.
   *
   * An edit costs a read plus a write (1 unit each), because the whole resource is re-sent —
   * plus 51 when the category falls back to the video write, plus 1 for a rebind. Stated in the
   * reply so the form can show what the press actually spent.
   */
  router.patch("/:id", async (req, res) => {
    if (!ctx.store.get().service.apiEnabled) {
      res.status(409).json(toErrorBody(new AppError("SERVICE_DISABLED")));
      return;
    }

    let edit: BroadcastEdit;
    try {
      edit = editBody.parse(req.body ?? {});
    } catch (err) {
      res.status(400).json(toErrorBody(asAppError(err)));
      return;
    }
    if (Object.keys(edit).length === 0) {
      res.status(400).json(
        toErrorBody(
          new AppError("INVALID_REQUEST", "That edit changes nothing, so there is nothing to write."),
        ),
      );
      return;
    }

    const id = req.params.id;
    // Every edit runs in the action queue, read to write, so no action on the broadcast lands
    // between them and overwrites it, or is overwritten by it (runBroadcastEdit). It waits its
    // turn rather than being refused for a full queue. An edit of the broadcast the undo point or
    // the go-live latch names is also recorded there, so Undo reverts this edit, not the change
    // before it.
    let reply: EditReply;
    try {
      reply = await ctx.runner.runBroadcastEdit(id, (record) => editBroadcast(ctx, id, edit, record));
    } catch (err) {
      // editBroadcast answers every YouTube failure itself, and an edit is never refused for a full
      // queue, so what reaches here is a fault of this app.
      res.status(500).json(toErrorBody(err));
      return;
    }
    if (reply.refresh) {
      // Retiming reorders the will-air ranking, so the rail's answer may have just changed.
      void ctx.cache.refresh({ force: true });
    }
    res.status(reply.status).json(reply.body);
  });


  /**
   * Everything the edit form needs about one broadcast (issue 070).
   *
   * Its own route rather than a wider listing, because most of what the form edits the list has
   * never carried: the description, the scheduled end, every `contentDetails` flag, and the
   * category. A form opened without them would be offering to blank fields the operator cannot
   * see, on a PUT that deletes what it omits.
   *
   * Two reads: the broadcast, and the video for its category. The broadcast's own
   * `snippet.categoryId` (PRD-18) is not trusted on its own yet: a broadcast made before PRD-18
   * had its category set on the video, and may report YouTube's default instead, which a save
   * would then write back. The write path trusts the field only once YouTube's answer confirms
   * it; until the operator-run live check confirms it on this channel, the read goes to the
   * video, and uses the broadcast's value only when the video reports none. Cheap enough to
   * spend when a row is opened, and never spent on a row that is not.
   */
  router.get("/:id/edit", async (req, res) => {
    if (!ctx.store.get().service.apiEnabled) {
      res.status(409).json(toErrorBody(new AppError("SERVICE_DISABLED")));
      return;
    }
    try {
      const current = await getBroadcast(ctx.yt, req.params.id);
      // The category is one field of a dozen, so a failed video read does not keep the form shut.
      // The broadcast's own field stands in, said to be possibly YouTube's default. The form only
      // sends fields the operator changed, so saving without touching it writes no category.
      let category: string | null;
      let categoryNote: string | null = null;
      try {
        category = (await readCategory(ctx.yt, req.params.id)) ?? categoryOf(current);
      } catch {
        category = categoryOf(current);
        categoryNote =
          "YouTube did not answer for this video's category, so this is the broadcast's own, which may be YouTube's default rather than the one set in Studio. Saving without changing it leaves the category as it is.";
      }
      const quotaUnits = QUOTA_COST["liveBroadcasts.list"] + QUOTA_COST["videos.list"];
      res.json({ ...editViewOf(current), category, categoryNote, quotaUnits });
    } catch (err) {
      const mapped = mapYouTubeError(err);
      res.status(mapped.code === "NO_TARGET_FOUND" ? 404 : 502).json(toErrorBody(mapped));
    }
  });

  return router;
}

/**
 * The one refusal that is about the artifact rather than about ownership: a broadcast that has
 * been on air is a recording, and deleting it takes the recording with it. Written once so the
 * owned and unowned paths refuse it in the same words (issue 071).
 */
function airedRefusal(title: string): AppError {
  return new AppError(
    "INVALID_REQUEST",
    `“${isolate(title)}” has been on air, so it is a recording now. ` +
      `If that is really what you want, delete it in YouTube Studio under Content (Options, then Delete forever).`,
  );
}

/**
 * Deletes a broadcast this app has no record of. No stamp to write afterwards — the record is
 * what carries the history, and there is none — so the channel listing is the only place it
 * disappears from, which is where the operator was looking when they pressed.
 */
async function deleteUnowned(yt: youtube_v3.Youtube, id: string): Promise<void> {
  try {
    await yt.liveBroadcasts.delete({ id });
  } catch (err) {
    // Already gone is the outcome asked for, exactly as it is in `retireOne`.
    const status = Number(
      (err as { response?: { status?: number }; status?: number; code?: number })?.response?.status ??
        (err as { status?: number }).status ??
        (err as { code?: number }).code,
    );
    if (status !== 404) throw err;
  }
}

/** The subset of an edit whose fields actually reached YouTube. */
function pick(edit: BroadcastEdit, keys: string[]): BroadcastEdit {
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    if (k in edit) out[k] = (edit as Record<string, unknown>)[k];
  }
  return out as BroadcastEdit;
}

/**
 * Brings this app's ownership record back in line with what was just written (issue 070).
 *
 * The record is not a cache of YouTube — it is what the sweep, the "Made here" list and the
 * delete confirmation all read instead of spending a request. A retiming that moves a broadcast
 * out of the past has to move the record too, or `planSweep` still sees a start time long gone
 * and retires the broadcast the operator just rescheduled.
 *
 * A broadcast this app never made has no record, and nothing here creates one: the edit route
 * reaches every broadcast on the channel (issue 071), and ownership is not something an edit
 * confers.
 */
async function syncPreparedAfterEdit(ctx: AppContext, id: string, edit: BroadcastEdit): Promise<void> {
  const touches =
    edit.title !== undefined ||
    edit.privacyStatus !== undefined ||
    edit.scheduledStartTime !== undefined ||
    edit.streamId !== undefined;
  if (!touches) return;
  const record = ctx.store.get().preparedBroadcasts.find((p) => p.id === id);
  if (!record) return;
  await upsertPrepared(ctx, {
    ...record,
    title: edit.title ?? record.title,
    privacyStatus: edit.privacyStatus ?? record.privacyStatus,
    scheduledStartTime: edit.scheduledStartTime ?? record.scheduledStartTime,
    streamId: edit.streamId ?? record.streamId,
    // A key chosen in Edit is a deliberate choice, so it becomes the key this broadcast is meant
    // for; otherwise the Prepared readout would call the operator's own move "on another key".
    intendedStreamId: edit.streamId ?? record.intendedStreamId,
  });
}

/** Upserts one ownership record by id, leaving the rest of the list alone. */
async function upsertPrepared(ctx: AppContext, record: PreparedBroadcast): Promise<void> {
  await ctx.store.update((s) => {
    s.preparedBroadcasts = [...s.preparedBroadcasts.filter((p) => p.id !== record.id), record];
  });
}

/**
 * The sweep, with its results written to the store and said out loud in the activity feed —
 * "recorded where the operator can see what was removed and why".
 */
async function runSweep(ctx: AppContext, opts: { inQueue?: boolean } = {}): Promise<SweepResult> {
  // In the action queue, as a Delete press is (runBroadcastDelete): a press on one of these
  // broadcasts lands before the sweep reads it, so a latch or undo point that press saves is there
  // for the sweep to forget below, rather than armed just after it looked. A caller that already
  // holds the queue (a preset press that creates) runs it there: queued, it would wait for itself.
  const inQueue = <T>(task: () => Promise<T>) => (opts.inQueue ? task() : ctx.runner.runBroadcastDelete(task));
  const result = await inQueue(async () => {
    // Deleted now, or found already gone from YouTube: either way nothing can be written to it
    // again, and what was waiting for it must not be applied to anything else. The runner hears
    // each one as YouTube confirms it, before the record write, so a write that fails (a full
    // disk) cannot leave a latch for a deleted broadcast armed while this process runs.
    const deleted: string[] = [];
    try {
      return await sweepBroadcasts(ctx.yt, ctx.store.get().preparedBroadcasts, {
        now: Date.now(),
        onDeleted: (id) => {
          deleted.push(id);
          ctx.runner.noteDeleted(id);
        },
        onUpdate: (record) => upsertPrepared(ctx, record),
      });
    } catch (err) {
      // The sweep stopped part way. Say what it did before it stopped: those broadcasts are gone
      // from YouTube whatever the error was, and the operator should not go looking for them.
      if (deleted.length > 0) {
        ctx.logger.push({
          level: "error",
          category: "action",
          code: null,
          message: `Deleted ${deleted.length} broadcast${deleted.length === 1 ? "" : "s"} from YouTube, then stopped: ${(err as Error).message}. ${deleted.length === 1 ? "Its" : "Their"} waiting title and Undo will not be applied.`,
        });
      }
      throw err;
    } finally {
      // Its own failure is only said: a throw from a `finally` would replace the sweep's error,
      // which is the one the operator has to act on.
      await forgetWaitingFor(ctx, deleted).catch((err: unknown) => {
        console.error(`[sweep] could not clear what waited for the deleted broadcasts: ${(err as Error).message}`);
      });
    }
  });
  for (const r of result.retired) {
    ctx.logger.push({
      level: "info",
      category: "action",
      code: null,
      message: `Retired “${isolate(r.title)}” — ${r.retiredReason}`,
    });
  }
  for (const g of result.gone) {
    ctx.logger.push({
      level: "info",
      category: "action",
      code: null,
      message: `“${isolate(g.title)}” is no longer on YouTube — ${g.retiredReason}`,
    });
  }
  for (const f of result.failed) {
    ctx.logger.push({
      level: "warn",
      category: "action",
      code: null,
      message: `Could not retire “${isolate(f.title)}” — ${f.message}`,
    });
  }
  return result;
}

/**
 * Forgets what was waiting for broadcasts the sweep removed (or found gone), as a Delete press does
 * for its one: a go-live latch naming one would put its title on the next broadcast YouTube starts
 * on its key — a deleted "TEST … delete me" renaming the real show — and an undo point naming one
 * can only ever be refused. The runner has already been told (noteDeleted, as each one went), so a
 * store write that fails here still cannot leave either to be applied while this process runs.
 * `lastTargetId` goes too, so the
 * next refresh does not report the sweep's own work as drift. The pin is left: a pin whose
 * broadcast is gone raises PINNED_TARGET_GONE, which only the operator clears.
 */
async function forgetWaitingFor(ctx: AppContext, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const gone = new Set(ids);
  const c = ctx.store.get().cache;
  const touches =
    gone.has(c.pendingMetadata?.targetId ?? "") ||
    gone.has(c.undoSnapshot?.targetId ?? "") ||
    gone.has(c.lastTargetId ?? "");
  if (!touches) return;
  try {
    await ctx.store.update((s) => {
      if (gone.has(s.cache.pendingMetadata?.targetId ?? "")) s.cache.pendingMetadata = null;
      if (gone.has(s.cache.undoSnapshot?.targetId ?? "")) s.cache.undoSnapshot = null;
      if (gone.has(s.cache.lastTargetId ?? "")) s.cache.lastTargetId = null;
    });
  } catch (err) {
    // The runner already refuses both for these ids; the feed says the rest.
    ctx.logger.push({
      level: "error",
      category: "action",
      code: null,
      message: `Cleared old broadcasts, but could not clear what was waiting for them from disk (${(err as Error).message}). Their waiting title and Undo will not be applied. Free up disk space before restarting the app.`,
    });
  }
}

/**
 * The sweep as a courtesy before a preparation: it must never be the reason tonight's broadcast
 * does not get made. A cleanup that cannot run is a note in the feed, not a failed press.
 */
export async function sweepQuietly(ctx: AppContext, opts: { inQueue?: boolean } = {}): Promise<number> {
  try {
    return (await runSweep(ctx, opts)).quotaUnits;
  } catch (err) {
    ctx.logger.push({
      level: "warn",
      category: "action",
      code: null,
      message: `Could not clear old broadcasts before creating this one — ${mapYouTubeError(err).message}`,
    });
    // The read that failed still cost its unit in most refusals, but the tracker is the authority
    // on what was actually spent; a sweep that got nowhere adds nothing to this press's total.
    return 0;
  }
}

/** What one preparation came to: the broadcast made, or the refusal with the HTTP status it has. */
export type PrepareOutcome =
  | {
      ok: true;
      prepared: PreparedBroadcast;
      quotaUnits: number;
      warning: string | null;
      notice: string | null;
    }
  | { ok: false; status: 400 | 409 | 502; error: AppError };

/**
 * Prepare one broadcast ahead of time (PRD-16 §2, issue 062): the prepare route, and a preset press
 * with nothing to update (`presetCreator`), go through exactly this.
 *
 * Everything that can be refused is refused before the insert: a missing template variable, a
 * scheduled start that is not a timestamp, no existing key to bind, a public broadcast only
 * Settings asked for. Cleaning up a broadcast created by a request that was going to fail anyway
 * costs a write and a confirmation nobody asked for.
 *
 * `inQueue`: the caller already holds the action queue (a preset press), so the sweep before the
 * insert runs in it rather than queueing behind it. `verb` is what the feed says it did.
 */
export async function prepareNow(
  ctx: AppContext,
  body: z.infer<typeof prepareBody>,
  opts: {
    inQueue?: boolean;
    verb?: string;
    /**
     * A preset press is creating it: the record is marked `pressMade`, which the next press reuses
     * it by (shared/presetPress.ts, rule 3), and `onInserted` hears it as soon as the insert
     * answers, before the record write (PresetCreateRequest.onInserted).
     */
    pressMade?: boolean;
    onInserted?: (record: PreparedBroadcast) => void;
  } = {},
): Promise<PrepareOutcome> {
  let input: PrepareInput;
  try {
    input = resolvePrepareInput(ctx, body);
  } catch (err) {
    return { ok: false, status: 400, error: asAppError(err) };
  }

  // Test streams are never public (owner's rule). Public in Settings is where the dashboard's
  // Schedule form starts, and that form always names its privacy, after asking about public. A
  // press that names none (a Companion Prepare button with Privacy blank) would otherwise make
  // a public broadcast on the strength of the setting alone: refused, before anything is spent,
  // as prepare-and-go refuses it.
  if (input.privacyStatus === "public" && !askedPublic(body, ctx.store.get().presets)) {
    const refusal = new AppError("INVALID_REQUEST", PUBLIC_ONLY_BY_DEFAULT);
    ctx.logger.push({ level: "warn", category: "action", code: refusal.code, message: refusal.message });
    return { ok: false, status: 409, error: noteLogged(refusal) };
  }

  // Clear our own ghosts *before* the insert, not after it. YouTube refuses `insert` once the
  // channel holds too many live and scheduled broadcasts, and the whole point of retiring them
  // is that the refusal never happens on the night it matters (issue 064). One read, plus a
  // write per ghost actually found — charged to this press, because the quota tracker counts
  // those calls and a reported cost that leaves them out disagrees with it.
  const sweepUnits = await sweepQuietly(ctx, { inQueue: opts.inQueue });

  try {
    const { broadcast: prepared, warning, notice, quotaUnits } = await prepareBroadcast(ctx.yt, input, {
      now: new Date().toISOString(),
      // Persisted between the insert and the bind, on purpose: from the moment the broadcast
      // exists it is ours to clean up (issue 064), and a bind that fails afterwards must not
      // leave a broadcast on the channel that nothing may ever delete. Upserted by id, because
      // the same record is written again — with the key it is actually bound to — once the
      // bind lands.
      onRecord: async (inserted) => {
        const record = opts.pressMade ? { ...inserted, pressMade: true } : inserted;
        opts.onInserted?.(record);
        await ctx.store.update((s) => {
          const rest = s.preparedBroadcasts.filter((p) => p.id !== record.id);
          s.preparedBroadcasts = [...rest, record];
        });
      },
    });
    // The only proof the channel may create broadcasts is having just created one — which is
    // also what clears a riding-mode finding from before the channel crossed the threshold.
    await noteDriving(ctx.store, prepared.createdAt);
    ctx.logger.push({
      level: warning ? "warn" : "info",
      category: "action",
      code: null,
      message:
        `${opts.verb ?? "Prepared"} “${isolate(prepared.title)}” — ${prepared.watchUrl}` +
        (warning ? ` — ${warning}` : "") +
        (notice ? ` (${notice})` : ""),
    });
    // A prepared broadcast is usually the next thing to air, so the rail should not wait up to
    // 60s to say so.
    void ctx.cache.refresh({ force: true });
    return { ok: true, prepared, quotaUnits: quotaUnits + sweepUnits, warning, notice };
  } catch (err) {
    const mapped = mapYouTubeError(err);
    if (isEligibilityError(mapped)) {
      // Riding mode: YouTube refused the channel, not the app (issue 061). Recorded here as
      // well as in the poll loop, because this is the one call that asks the question directly.
      if (mapped.reason) {
        await noteRidingMode(ctx.store, {
          reason: mapped.reason,
          message: mapped.message,
          now: new Date().toISOString(),
        });
      }
      return { ok: false, status: 409, error: mapped };
    }
    // A full channel is not a server fault either — it is a state the operator can fix, and the
    // message already says how. 502 would file it with the outages nobody can act on.
    if (mapped.code === "BROADCAST_LIMIT_REACHED") return { ok: false, status: 409, error: mapped };
    return { ok: false, status: 502, error: mapped };
  }
}

/**
 * Said when a preset press has nothing to update and no key to create a broadcast with: neither the
 * preset nor Settings names the key OBS uses.
 */
export const NO_KEY_TO_CREATE =
  "Nothing to update, and no stream key to create a broadcast with. Set the key OBS uses in Settings (Default stream key), then press again. Nothing was created.";

/**
 * The broadcast a preset press creates when nothing is live, pinned or waiting to air
 * (shared/presetPress.ts): the prepare flow above, starting now, with the preset's title,
 * description, privacy (the same public refusal), key (else the default key) and category (else
 * the default). Run inside the action queue (ActionRunner.runPreset), so the sweep runs there too.
 */
export function presetCreator(ctx: AppContext): PresetCreator {
  return async ({ preset, vars, onInserted }) => {
    const state = ctx.store.get();
    if (!(presetKeyForNew(preset) ?? state.defaults.defaultStreamBoundId)) {
      const refusal = new AppError("INVALID_REQUEST", NO_KEY_TO_CREATE);
      ctx.logger.push({ level: "warn", category: "action", code: refusal.code, message: refusal.message });
      throw noteLogged(refusal);
    }
    const body = prepareBody.parse({ presetId: preset.id, vars, scheduledStartTime: new Date().toISOString() });
    const done = await prepareNow(ctx, body, {
      inQueue: true,
      verb: `Created by the preset ${presetLabel(preset)}:`,
      pressMade: true,
      onInserted,
    });
    if (!done.ok) {
      // Only the public-by-Settings refusal is already on the feed (prepareNow says it, and marks
      // it said). Everything else (a field the prepare flow refuses, YouTube refusing the insert,
      // the broadcast limit, a channel that may not create) reaches the runner unsaid, and
      // createForPreset says it there, once.
      throw done.error;
    }
    const p = done.prepared;
    return {
      id: p.id,
      title: p.title,
      privacyStatus: p.privacyStatus,
      watchUrl: p.watchUrl,
      scheduledStartTime: p.scheduledStartTime,
      streamId: p.streamId,
      warning: done.warning,
    };
  };
}

/** A preset as the feed names it: its key label, else its title. */
function presetLabel(preset: { slug: string; title: string }): string {
  return `“${isolate(preset.slug.trim() || preset.title)}”`;
}

/** Companion sends this (and prepare-and-go's), so each field carries a short message — see ./fields.ts. */
export const prepareBody = z.object({
  /** Prepare from a preset, or null/absent for the ad-hoc fields below. */
  presetId: nonEmptyText("presetId").nullable().default(null),
  /** Values for the preset's `{name}` template variables, exactly as the apply path takes them. */
  vars: templateVars().prefault({}),
  title: nonEmptyText("title").optional(),
  description: text("description").optional(),
  privacyStatus: privacy("privacyStatus").optional(),
  /** Override; absent means the preset's, then the app default, then none. */
  category: nonEmptyText("category").nullable().optional(),
  /** An existing key to bind. Absent means the preset's, then the app default. */
  streamId: nonEmptyText("streamId").optional(),
  /** ISO-8601. YouTube requires one on every inserted broadcast, so this app does too. */
  scheduledStartTime: requiredText("scheduledStartTime"),
});

/**
 * Whether the press itself chose public: the button's own Privacy when it names one, else its
 * preset's. The default privacy in Settings is not a choice made by the press (see the prepare
 * route and prepare-and-go): a broadcast that would be public only because of it is refused.
 */
export function askedPublic(
  body: { presetId?: string | null; privacyStatus?: string },
  presets: ReadonlyArray<{ id: string; privacyStatus: string }>,
): boolean {
  if (body.privacyStatus !== undefined) return body.privacyStatus === "public";
  const preset = body.presetId ? presets.find((p) => p.id === body.presetId) : undefined;
  return preset?.privacyStatus === "public";
}

/** Said when a prepare press would make a public broadcast only because Settings says Public. */
export const PUBLIC_ONLY_BY_DEFAULT =
  "Not prepared: this would create a public broadcast only because Settings → New broadcasts says Public, and neither the button nor its preset chose public. Choose a privacy on the button or the preset, then press again.";

/**
 * Turns the request into the fully-resolved insert, or throws the AppError that says why it
 * cannot be one. Preset text is resolved here rather than inside the YouTube call so a missing
 * variable costs nothing.
 */
export function resolvePrepareInput(
  ctx: AppContext,
  body: z.infer<typeof prepareBody>,
): PrepareInput {
  const scheduled = new Date(body.scheduledStartTime);
  if (Number.isNaN(scheduled.getTime())) {
    throw new AppError(
      "INVALID_REQUEST",
      `“${isolate(body.scheduledStartTime)}” is not a date and time YouTube can schedule against.`,
    );
  }

  const state = ctx.store.get();
  const preset = body.presetId
    ? state.presets.find((p) => p.id === body.presetId)
    : null;
  if (body.presetId && !preset) {
    throw new AppError("INVALID_PRESET", `Preset '${body.presetId}' not found`);
  }

  let title = body.title;
  let description = body.description ?? "";
  if (preset) {
    const resolved = resolvePresetText(preset, body.vars);
    // Refused only for a title nobody can build — the request's own title stands in for the
    // preset's. Said in the action path's words, and on the activity feed, since a Companion
    // press has no other screen. A description that cannot be built is left empty: a new
    // broadcast has none to keep.
    if (body.title === undefined && resolved.titleMissing.length > 0) {
      const refusal = missingTitleVars(preset, resolved.titleMissing);
      ctx.logger.push({ level: "warn", category: "action", code: refusal.code, message: refusal.message });
      throw refusal;
    }
    title = body.title ?? resolved.title;
    description = body.description ?? (resolved.descriptionMissing.length > 0 ? "" : resolved.description);
  }
  if (!title) {
    throw new AppError("INVALID_REQUEST", "A broadcast needs a title before it is created.");
  }

  // A preset that keeps the broadcast's key has none to give a new broadcast, which has no key to
  // keep: it takes the default key, as a preset with no key of its own always has (presetKeyForNew).
  const streamId = body.streamId ?? presetKeyForNew(preset) ?? state.defaults.defaultStreamBoundId;
  if (!streamId) {
    // Never resolved by creating one: a new key would have to be pasted into OBS before the show,
    // which is the errand this whole feature exists to remove.
    throw new AppError(
      "INVALID_REQUEST",
      "No stream key to use. Set one on the preset or in Settings.",
    );
  }

  // `category: null` in the body is an explicit "leave YouTube's own default alone" and is
  // honoured as given — collapsing it into the app default would make "no category" impossible
  // to ask for, and would spend a read and a write nobody asked to spend.
  const categoryId =
    body.category !== undefined
      ? body.category
      : (preset?.category ?? state.defaults.defaultCategory ?? null);

  return {
    title,
    description,
    // The request's privacy, else the preset's (a recorded decision), else the default privacy in
    // Settings: public unless the owner changed it, because that is what this channel's broadcasts
    // are for (issue 074). Only ever the starting value of the broadcast about to be made, never a
    // change to one that exists. A press that would be public only because of the setting is
    // refused, by the prepare route and prepare-and-go alike (see `askedPublic`).
    privacyStatus: body.privacyStatus ?? preset?.privacyStatus ?? state.defaults.defaultPrivacy,
    scheduledStartTime: scheduled.toISOString(),
    streamId,
    categoryId,
    presetId: preset?.id ?? null,
    // Settings → New broadcasts → Latency. Only ever sent when a broadcast is made; null sends none.
    latencyPreference: state.defaults.latencyPreference ?? null,
  };
}

function asAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof z.ZodError) {
    return new AppError("INVALID_REQUEST", err.issues[0]?.message);
  }
  return new AppError("INVALID_REQUEST");
}

/** Rebinding the ingestion key — `liveBroadcasts.bind`, never a field in the update body. */
async function rebind(yt: youtube_v3.Youtube, id: string, streamId: string): Promise<void> {
  try {
    await yt.liveBroadcasts.bind({ id, part: ["id", "contentDetails", "status"], streamId });
  } catch (err) {
    throw mapYouTubeError(err);
  }
}

/**
 * A moment, refused here rather than at YouTube. An unparseable string forwarded to the API
 * comes back as a 502 — filed with the outages nobody can act on — when it is in fact the same
 * bad-request the prepare route already refuses before spending a unit of quota.
 */
const timestamp = z
  .string()
  .min(1)
  .refine((v) => Number.isFinite(Date.parse(v)), {
    message: "That is not a date and time YouTube can read.",
  });

/**
 * One edit, as the dashboard sends it. Every field optional and every one meaning "change this":
 * absent is "leave it alone", which is why nothing here has a default.
 */
const editBody = z
  .object({
    title: z.string().min(1),
    description: z.string(),
    scheduledStartTime: timestamp,
    /** Nullable on purpose — null is how an end time is removed, not how it is left alone. */
    scheduledEndTime: timestamp.nullable(),
    privacyStatus: privacyStatusSchema,
    /**
     * Not nullable: there is no way to unset a category, so a null here could only ever be
     * silently ignored — a press answered 200 having written nothing.
     */
    category: z.string().min(1),
    streamId: z.string().min(1),
    enableAutoStart: z.boolean(),
    enableAutoStop: z.boolean(),
    enableDvr: z.boolean(),
    enableClosedCaptions: z.boolean(),
    enableEmbed: z.boolean(),
    recordFromStart: z.boolean(),
    enableMonitorStream: z.boolean(),
  })
  .partial()
  .strict();

/**
 * The video's current category, or null when YouTube reports none. Read rather than assumed: the
 * form's category control has to open on what is actually set, and "the app default" is not that.
 */
async function readCategory(yt: youtube_v3.Youtube, videoId: string): Promise<string | null> {
  try {
    const res = await yt.videos.list({ part: ["snippet"], id: [videoId] });
    return res.data.items?.[0]?.snippet?.categoryId ?? null;
  } catch (err) {
    throw mapYouTubeError(err);
  }
}

/**
 * The broadcast resource, flattened into the fields the form actually has controls for. Flat
 * rather than the raw resource, so the dashboard never holds a half-copy of a YouTube object it
 * might send back — the merge that decides what gets written happens on the server, against the
 * resource read in the same request as the write.
 */
function editViewOf(b: youtube_v3.Schema$LiveBroadcast): Omit<BroadcastEditView, "category" | "categoryNote" | "quotaUnits"> {
  const details = b.contentDetails ?? {};
  return {
    id: b.id ?? null,
    title: b.snippet?.title ?? "",
    description: b.snippet?.description ?? "",
    scheduledStartTime: b.snippet?.scheduledStartTime ?? null,
    scheduledEndTime: b.snippet?.scheduledEndTime ?? null,
    privacyStatus: b.status?.privacyStatus ?? null,
    /** What the lock turns on. Read from the resource, never from the will-air marker. */
    lifeCycleStatus: b.status?.lifeCycleStatus ?? null,
    boundStreamId: details.boundStreamId ?? null,
    // Defaulted to false rather than left null: the form's controls are checkboxes, and a
    // tri-state one would be a control for a state YouTube does not have.
    enableAutoStart: details.enableAutoStart ?? false,
    enableAutoStop: details.enableAutoStop ?? false,
    enableDvr: details.enableDvr ?? false,
    enableClosedCaptions: details.enableClosedCaptions ?? false,
    enableEmbed: details.enableEmbed ?? false,
    recordFromStart: details.recordFromStart ?? false,
    // YouTube's own default when the object is absent (see broadcastWrite.ts).
    enableMonitorStream: details.monitorStream?.enableMonitorStream ?? true,
  };
}

/** What the edit route answers, decided inside the action queue and sent once it is left. */
interface EditReply {
  status: number;
  body: unknown;
  /** The edit landed: look at the channel again, outside the queue. */
  refresh: boolean;
}

/**
 * The body of `PATCH /:id` (issue 070), run inside the action queue by runBroadcastEdit. `record`
 * gives the hooks that build the undo point as the broadcast write lands. See the route for the
 * rules this follows.
 */
async function editBroadcast(
  ctx: AppContext,
  id: string,
  edit: BroadcastEdit,
  record: EditRecorder,
): Promise<EditReply> {
  let current;
  try {
    current = await getBroadcast(ctx.yt, id);
  } catch (err) {
    const mapped = mapYouTubeError(err);
    return { status: mapped.code === "NO_TARGET_FOUND" ? 404 : 502, body: toErrorBody(mapped), refresh: false };
  }
  let units = QUOTA_COST["liveBroadcasts.list"];

  // Refused before anything is written, and named field by field: "the setup is locked" is
  // only useful if the operator can tell which of the controls they touched is the locked one.
  // Cast as everywhere else this repo hands a googleapis resource to the read-modify-write
  // path: `BroadcastResource` is the deliberately-loose shape those functions traverse.
  const resource = current as BroadcastResource;
  const lock = lockOf(resource);
  const attempted = setupFieldsIn(edit);
  if (lock.locked && attempted.length > 0) {
    return {
      status: 409,
      body: toErrorBody(
        new AppError(
          "BROADCAST_STATE_LOCKED",
          `“${isolate(current.snippet?.title ?? id)}” cannot have ${attempted.join(", ")} changed. ${lock.reason}`,
        ),
      ),
      refresh: false,
    };
  }

  // The undo point of this edit, built from the read above as the write lands.
  const undoHooks = record(resource, edit);
  // The broadcast body only when the edit actually touches it — category included, since it
  // rides in the same write now (PRD-18). A rebind-only press re-sends nothing.
  const touchesBroadcast = Object.keys(edit).some((k) => k !== "streamId");
  // Separate calls, and nothing rolls the earlier ones back: a failure on the rebind leaves the
  // broadcast write in place. So what landed is tracked and said in the refusal, because
  // "could not save" over a title that *was* saved is what gets an operator to press again and
  // change something twice.
  // Units are counted per attempt, the way the quota tracker counts them, so a refusal still
  // states what the press spent.
  const landed: string[] = [];
  try {
    if (touchesBroadcast) {
      await writeBroadcastWithCategory(
        ctx.yt,
        resource,
        applyBroadcastEdit(resource, edit),
        edit.category ?? null,
        {
          spend: (method) => {
            units += QUOTA_COST[method];
          },
          // The category is the one field that can still fail after this point, on its video
          // fallback, so it is only called saved once the whole write has returned.
          onBroadcastWritten: (categoryOnBroadcast) => {
            landed.push(...Object.keys(edit).filter((k) => k !== "streamId" && k !== "category"));
            undoHooks.onBroadcastWritten?.(categoryOnBroadcast);
          },
          onVideoCategoryReplaced: undoHooks.onVideoCategoryReplaced,
        },
      );
      if (edit.category !== undefined) landed.push("category");
    }
    if (edit.streamId !== undefined) {
      units += QUOTA_COST["liveBroadcasts.bind"];
      await rebind(ctx.yt, id, edit.streamId);
      landed.push("streamId");
      // A rebind-only edit wrote no broadcast, so nothing above said it landed.
      if (!touchesBroadcast) undoHooks.onBroadcastWritten?.(false);
    }
  } catch (err) {
    // Whatever landed before the failure is what the channel now has, and the ownership record
    // has to say so — a half-applied edit that leaves a stale record is the same sweep hazard
    // as an unrecorded one.
    await syncPreparedAfterEdit(ctx, id, pick(edit, landed));
    const mapped = mapYouTubeError(err);
    const message =
      landed.length > 0
        ? `${mapped.message} Already saved: ${landed.join(", ")}.`
        : mapped.message;
    // A refusal the operator can act on is not a 502: 502 files it with the outages nobody can
    // do anything about, and this one has a next step in its own message.
    return {
      status: mapped.code === "BROADCAST_STATE_LOCKED" || mapped.code === "BROADCAST_WRITE_UNSAFE" ? 409 : 502,
      body: { ...toErrorBody(new AppError(mapped.code, message)), quotaUnits: units },
      refresh: false,
    };
  }

  // The ownership record carries its own copy of the title, the privacy and the scheduled
  // start — the "Made here" list, the delete confirmation and, above all, the sweep read from
  // it rather than from YouTube. Left stale, retiming a broadcast into the future leaves a
  // past start on the record and the next sweep deletes the broadcast just retimed.
  await syncPreparedAfterEdit(ctx, id, edit);

  ctx.logger.push({
    level: "info",
    category: "action",
    code: null,
    message: `Edited “${isolate(edit.title ?? current.snippet?.title ?? id)}” — changed ${Object.keys(edit).join(", ")}.`,
  });
  // The title it now has, so the audit entry can name it (tester report 4, item 5).
  return { status: 200, body: { id, title: edit.title ?? current.snippet?.title ?? null, quotaUnits: units }, refresh: true };
}

/** A route's answer, built inside the queue and sent once out of it. */
interface RouteReply {
  status: number;
  body: unknown;
}
const reply = (status: number, body: unknown): RouteReply => ({ status, body });

/**
 * The body of `DELETE /:id`. A confirmed delete runs in the action queue (runBroadcastDelete), so
 * no press on the broadcast is between its read and its write while this reads, deletes and
 * forgets what was waiting for it.
 */
async function deleteBroadcast(ctx: AppContext, id: string, confirmed: boolean): Promise<RouteReply> {
  const record = ctx.store.get().preparedBroadcasts.find((p) => p.id === id) ?? null;

  // One read, charged to the caller, whatever the store already knows. See the route's note: the
  // store cannot say whether the broadcast is on air, and that is the only guard here that
  // protects something irreplaceable.
  let found: youtube_v3.Schema$LiveBroadcast | undefined;
  try {
    const answer = await ctx.yt.liveBroadcasts.list({
      part: ["id", "snippet", "status"],
      id: [id],
      maxResults: 1,
    });
    found = (answer.data.items ?? [])[0];
  } catch (err) {
    return reply(502, toErrorBody(mapYouTubeError(err)));
  }
  const readUnits = QUOTA_COST["liveBroadcasts.list"];

  if (!found?.id) {
    // A record already stamped retired explains the absence in the operator's own terms; any
    // other absence is simply an id this channel does not have.
    return reply(
      record?.retiredAt ? 409 : 404,
      toErrorBody(
        record?.retiredAt
          ? new AppError(
              "INVALID_REQUEST",
              `“${isolate(record.title)}” has already been removed from YouTube.`,
            )
          : new AppError(
              "NO_TARGET_FOUND",
              `Broadcast ${id} is not on this channel, so there is nothing here to delete.`,
            ),
      ),
    );
  }

  // `airedAtOf` is the sweep's own reading of "has been on air", asked of the resource so that
  // one definition refuses a live, testing or completed broadcast for every caller alike. The
  // record's own stamp is honoured alongside it and never instead of it: nothing un-airs, so a
  // record that says it aired settles the question even if the resource has since stopped
  // saying so — but a record that says nothing settles nothing.
  if (record?.airedAt || airedAtOf(found) !== null) {
    return reply(409, toErrorBody(airedRefusal(record?.title ?? found.snippet?.title ?? id)));
  }

  // The record is the better source for what it covers — it is what the "Made here" list and
  // the share link were written from — and the resource fills in for a broadcast it never made.
  const subject: DeleteSubject = record
    ? subjectOf(record)
    : {
        title: found.snippet?.title ?? id,
        watchUrl: watchUrlFor(found.id),
        privacyStatus: found.status?.privacyStatus ?? null,
        appCreated: false,
      };

  const confirmation = deleteConfirmation(subject);
  if (!confirmed) {
    return reply(409, { ...toErrorBody(new AppError("CONFIRMATION_REQUIRED", confirmation.warning)), confirmation });
  }

  const reason = "Deleted by hand from the dashboard.";
  let retired: PreparedBroadcast | null = null;
  try {
    if (record) retired = await retireOne(ctx.yt, record, { now: Date.now(), reason });
    else await deleteUnowned(ctx.yt, id);
  } catch (err) {
    return reply(502, toErrorBody(mapYouTubeError(err)));
  }
  // From here the broadcast is gone from YouTube, whatever fails next: what follows is this app's
  // own bookkeeping, and a failure in it is reported as that, never as a failed delete. First the
  // one step that cannot fail: the runner refuses any latch or undo point for it from now on, so
  // a store write below that fails (a full disk) cannot leave one to be applied.
  ctx.runner.noteDeleted(id);
  let unrecorded: string | null = null;
  if (retired) {
    try {
      // Still recorded as retired, so the "Made here" list keeps the row and its history rather
      // than losing it — a cleanup the operator cannot see afterwards is indistinguishable from
      // a broadcast that went missing.
      await upsertPrepared(ctx, retired);
    } catch (err) {
      unrecorded = (err as Error).message;
    }
  }

  // The pin is an answer to "where do my actions land", and the broadcast it named is gone. It
  // is cleared rather than left dangling — but the operator is told, because falling back to
  // "choose automatically" without a word is the app quietly picking a different broadcast to
  // write to (issue 071).
  const pinCleared = ctx.store.get().targetPin?.id === id;
  // `lastTargetId` is cleared alongside it, and for the same reason `PUT /api/dashboard/target`
  // clears it: the forced refresh below is about to resolve a different broadcast, and comparing
  // that against the id we just deleted would report the operator's own press as TARGET_DRIFT —
  // "something else is creating broadcasts" — seconds after they pressed Delete. Cleared
  // whether or not a pin named it, because drift compares against the resolved target, pin or
  // no pin.
  const wasLastTarget = ctx.store.get().cache.lastTargetId === id;
  // What was waiting for this broadcast goes with it. A go-live latch for it would put its title
  // on the next broadcast YouTube starts on its key — a deleted "TEST QA … delete me" renaming
  // the real show — and an undo point for it can only ever be refused.
  const latched = ctx.store.get().cache.pendingMetadata?.targetId === id;
  const undoPoint = ctx.store.get().cache.undoSnapshot?.targetId === id;
  let uncleared: string | null = null;
  if (pinCleared || wasLastTarget || latched || undoPoint) {
    try {
      await ctx.store.update((s) => {
        if (pinCleared) s.targetPin = null;
        if (wasLastTarget) s.cache.lastTargetId = null;
        if (s.cache.pendingMetadata?.targetId === id) s.cache.pendingMetadata = null;
        if (s.cache.undoSnapshot?.targetId === id) s.cache.undoSnapshot = null;
      });
      // Every open tab says the pin went with the broadcast, not only the one that pressed Delete
      // (LIV-10). Noted only once the pin is cleared on disk, and pushed on its own: noted before,
      // a snapshot built while the write persisted read the old pin. The push is not left to the
      // write's own announcement, which may already have gone out.
      if (pinCleared) {
        pinGoneFor(ctx.store).note(id, subject.title);
        ctx.events.emitChange();
      }
    } catch (err) {
      // The store keeps memory and disk in step, so nothing was cleared. The runner already
      // refuses both (noteDeleted); the operator is told the rest.
      uncleared = (err as Error).message;
    }
  }

  ctx.logger.push({
    level: "info",
    category: "action",
    code: null,
    message:
      `Deleted “${isolate(subject.title)}” from YouTube — ${reason} Its link no longer works.` +
      (pinCleared && uncleared === null ? " It was the edit target, so actions now choose automatically." : ""),
  });
  const warnings = [
    unrecorded === null ? null : deletedUnrecorded(subject.title, unrecorded),
    uncleared === null ? null : waitingUncleared(subject.title, uncleared, { pinned: pinCleared }),
  ].filter((w): w is string => w !== null);
  const warning = warnings.length > 0 ? warnings.join(" ") : undefined;
  for (const w of warnings) ctx.logger.push({ level: "error", category: "action", code: null, message: w });
  void ctx.cache.refresh({ force: true });
  return reply(200, {
    ...(warning ? { warning } : {}),
    // Present only for a broadcast this app created — there is no ownership record to return
    // for one it did not, and inventing one would put a row in "Made here" that was never made
    // here.
    // Null as well when the retired stamp could not be saved: the store does not say it is retired.
    retired: record && unrecorded === null ? (ctx.store.get().preparedBroadcasts.find((p) => p.id === id) ?? null) : null,
    appCreated: subject.appCreated,
    // What went, made here or not, so the audit entry can name it (tester report 4, item 5).
    deleted: { id, title: subject.title },
    pinCleared: pinCleared && uncleared === null,
    quotaUnits: readUnits + QUOTA_COST["liveBroadcasts.delete"],
  });
}

/**
 * Said when YouTube deleted a broadcast but this app could not record it as retired: the delete
 * happened, so it is not a failed delete, but "Made here" still shows the broadcast as there.
 */
function deletedUnrecorded(title: string, cause: string): string {
  return (
    `Deleted “${isolate(title)}” from YouTube, but the app could not record it as removed ` +
    `(${cause}), so “Made here” may still list it. Nothing more needs deleting.`
  );
}

/**
 * Said when YouTube deleted a broadcast but the store write clearing what waited for it failed: a
 * title latched for go-live, an undo point, perhaps the edit target. The app refuses to apply any
 * of them for the deleted broadcast while it runs (ActionRunner.noteDeleted); they stay on disk
 * until a write succeeds.
 */
function waitingUncleared(title: string, cause: string, opts: { pinned: boolean }): string {
  return (
    `Deleted “${isolate(title)}” from YouTube, but the app could not clear what was waiting for it ` +
    `from disk (${cause}). Its waiting title and its Undo will not be applied to any broadcast. ` +
    (opts.pinned ? "It is still the edit target: choose another on the Broadcasts page. " : "") +
    "Free up disk space before restarting the app."
  );
}
