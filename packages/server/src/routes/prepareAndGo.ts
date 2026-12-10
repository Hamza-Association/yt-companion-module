import { Router } from "express";
import type { youtube_v3 } from "googleapis";
import { z } from "zod";
import { isolate, sharedKeyPolicyOf, tieWindowMs, type AirLeftover } from "@app/shared";
import type { AppContext } from "./context.js";
import { AppError, toErrorBody } from "../core/errors.js";
import { mapYouTubeError } from "../youtube/client.js";
import { getBroadcast, listBroadcasts } from "../youtube/broadcasts.js";
import { applyBroadcastEdit, lockOf, withoutPrivacy } from "../youtube/broadcastEdit.js";
import { writeBroadcastWithCategory } from "../youtube/category.js";
import { presetKeyForNew, type BroadcastResource } from "../core/resolve.js";
import { prepareBroadcast, watchUrlFor, type PrepareInput } from "../youtube/prepare.js";
import { decideGo, publicUnasked, shortStart, WAKE_WINDOW_MS, type GoBroadcast, type GoParked } from "../youtube/goLive.js";
import { isEligibilityError, noteDriving, noteRidingMode } from "../youtube/eligibility.js";
import { askedPublic as pressAskedPublic, prepareBody, resolvePrepareInput, sweepQuietly } from "./broadcasts.js";
import { nonEmptyText } from "./fields.js";
import { noteAudit } from "../audit/middleware.js";

/**
 * One press that makes sure the show will air, then says whether OBS may start (PRD-18).
 *
 * `POST /api/dashboard/broadcasts/prepare-and-go`. It makes sure a broadcast is bound to the
 * key with auto-start on: one this app already made, else a new one from the preset. It never
 * starts OBS. Its answer is what lets something else start OBS safely. That is a Companion
 * button's next step, gated on `$(ytmeta:go_state)` being `ready`.
 *
 * - `ready` (200): something of ours is bound, or already on air. Starting OBS airs it. Any
 *   broadcast of ours on the key prepared for another show (its start more than `WAKE_WINDOW_MS`
 *   ahead, or more than `RETIRE_GRACE_MS` past) has had its auto-start turned off, and the
 *   message names it.
 * - `refused` (409, or 400 for a request that could never work): OBS must not start. Something
 *   public could air that nothing asked for, the last press left a broadcast unbound, or one to be
 *   set aside cannot be changed now. No broadcast is made or changed, though a press that got as
 *   far as making one may first have run the sweep, which only retires this app's old leftovers.
 * - `failed` (502, or 409 for a channel-side refusal): YouTube did not do its part. OBS must not
 *   start. When a set-aside fails after tonight's was made, tonight's has its auto-start turned
 *   off too, so two cannot air, and the message says nothing will air until it is fixed.
 *
 * Every answer carries `go`, so the module never has to guess what an error body meant for OBS.
 */
export type GoState = "ready" | "refused" | "failed";

export interface GoReply {
  state: GoState;
  /** What happened and what to do, in words for the operator. */
  message: string;
  /** True when an existing broadcast was used rather than a new one made. */
  reused: boolean;
  broadcast: GoBroadcast | null;
  /** Broadcasts on the same key, not made here, that also start on their own. */
  leftovers: AirLeftover[];
}

interface Outcome {
  status: number;
  go: GoReply;
  error?: AppError;
  /** What this press set aside, for its audit entry. */
  parked?: GoParked[];
  /** True for a press that joined a running one: the answer is shared, the writes were not its. */
  joined?: boolean;
}

/** The prepare request, with the start time optional: a press with none means "now". */
const goBody = prepareBody.extend({ scheduledStartTime: nonEmptyText("scheduledStartTime").optional() });
type GoBody = z.infer<typeof goBody>;

export function prepareAndGoRouter(ctx: AppContext): Router {
  const router = Router();
  // One go at a time. A press identical to the one running joins it and gets its answer: that is
  // the double press, and it can never reach a second insert. A press that asks for anything
  // else (another key, preset or privacy) must get its own decision, never a borrowed `ready`, so
  // it waits for the running one to finish and then decides for itself. By then the first press's
  // broadcast is on the books, so the wait cannot lead to a second insert either.
  let running: { key: string; outcome: Promise<Outcome> } | null = null;

  async function serialized(body: GoBody): Promise<Outcome> {
    const key = joinKey(body);
    while (running) {
      // The answer is shared; what was set aside is the running press's doing, not this one's.
      if (running.key === key) return { ...(await running.outcome), joined: true };
      await running.outcome;
    }
    const entry = { key, outcome: goLiveSafely(ctx, body) };
    running = entry;
    try {
      return await entry.outcome;
    } finally {
      if (running === entry) running = null;
    }
  }

  router.post("/", async (req, res) => {
    // Every path answers. The Companion button waits on this reply before it decides about OBS,
    // so a press left hanging stalls the whole group on `working`.
    let outcome: Outcome;
    try {
      if (!ctx.store.get().service.apiEnabled) {
        outcome = refused(409, new AppError("SERVICE_DISABLED"));
      } else {
        const parsed = goBody.safeParse(req.body ?? {});
        outcome = parsed.success ? await serialized(parsed.data) : refused(400, asAppError(parsed.error));
      }
    } catch (err) {
      outcome = failed(ctx, unexpected(err));
    }
    // The press's audit entry (recorded by the audit middleware, as the dashboard edit's is) says
    // when it changed a broadcast nobody touched tonight, and which one.
    if (!outcome.joined) noteGoAudit(req, outcome);
    send(res, outcome);
  });

  return router;
}

/**
 * Everything a press asked for, template vars and an explicit start time included, in a form
 * where key order does not matter. A press for "now" sends no start time at all (the Companion
 * action leaves it out, and the route fills in its own now), so two presses of one key still
 * match; an explicit time stays in, because a different time is a different broadcast.
 */
function joinKey(body: GoBody): string {
  return JSON.stringify(sortedCopy(body));
}

/** A copy with every object's keys sorted, all the way down. */
function sortedCopy(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedCopy);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, sortedCopy((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}

/** `goLive`, guaranteed to settle with an answer: a throw it did not handle becomes `failed`. */
async function goLiveSafely(ctx: AppContext, body: GoBody): Promise<Outcome> {
  try {
    return await goLive(ctx, body);
  } catch (err) {
    return failed(ctx, unexpected(err));
  }
}

function unexpected(err: unknown): AppError {
  return err instanceof AppError ? err : new AppError("SERVER_ERROR", err instanceof Error ? err.message : String(err));
}

async function goLive(ctx: AppContext, rawBody: GoBody): Promise<Outcome> {
  // A raw API caller may send any start `new Date` reads ("Fri, 11 Dec 2026 19:30:00 GMT");
  // Companion sends ISO. Normalised once here, so the decision's match on the press's own start
  // and the insert read the same instant. One that is not a date is left for the insert's own
  // validation to refuse, and matches nothing in the decision.
  const body = { ...rawBody, scheduledStartTime: isoOrAsSent(rawBody.scheduledStartTime) };
  const state = ctx.store.get();
  const preset = body.presetId ? state.presets.find((p) => p.id === body.presetId) : null;
  if (body.presetId && !preset) {
    return refused(400, new AppError("INVALID_PRESET", `Preset '${body.presetId}' not found`));
  }
  // A preset that keeps the broadcast's key has none to give a new broadcast, which has no key to
  // keep: it takes the default key, as a preset with no key of its own always has (presetKeyForNew).
  const streamId = body.streamId ?? presetKeyForNew(preset) ?? state.defaults.defaultStreamBoundId;
  if (!streamId) {
    return refused(
      400,
      new AppError(
        "INVALID_REQUEST",
        "No ingestion key to go live on — set one on the preset or as the app default.",
      ),
    );
  }
  // Public counts as asked only when the button or its preset chose it. The default privacy in
  // Settings (public unless changed, issue 074) is a starting value, not a choice made here: a
  // press that would create public only because of it is refused (insertAndBind).
  const askedPublic = pressAskedPublic(body, state.presets);

  let decision;
  try {
    const [active, upcoming] = await Promise.all([
      listBroadcasts(ctx.yt, { broadcastStatus: "active" }),
      listBroadcasts(ctx.yt, { broadcastStatus: "upcoming" }),
    ]);
    decision = decideGo({
      active,
      upcoming,
      streamId,
      // Read after the lists, so a press that just finished is already on the books.
      records: ctx.store.get().preparedBroadcasts,
      askedPublic,
      nowMs: Date.now(),
      presetId: body.presetId ?? null,
      // The button's own Privacy, not the preset's: one that is not public never airs a public
      // broadcast, whatever the preset (goLive.ts publicNotForThisPress).
      requestedPrivacy: body.privacyStatus ?? null,
      presets: state.presets,
      requestedStart: body.scheduledStartTime ?? null,
      riding: ctx.store.get().liveEligibility.mode === "riding",
      // The target's own ranking, with the window it is read with (as the default key is).
      tieWindow: tieWindowMs(ctx.store.get().defaults),
      // Two or more of ours on the key: go with the soonest and warn, or refuse (Settings). Read as
      // the target reads it, so under `soonest` both name the earliest on the key.
      sharedKeyPolicy: sharedKeyPolicyOf(ctx.store.get().defaults),
    });
  } catch (err) {
    return failed(ctx, mapYouTubeError(err));
  }

  switch (decision.kind) {
    case "refuse":
      return refused(409, new AppError("GO_REFUSED", decision.message), ctx);
    case "on-air":
      return ready(ctx, decision.broadcast, false, [], `“${isolate(decision.broadcast.title)}” is already on air.`);
    case "reuse": {
      const set = await setAside(ctx, decision.park, streamId);
      if (!set.ok) return setAsideFailed(ctx, set.failure, null, false);
      return {
        ...ready(
          ctx,
          decision.broadcast,
          true,
          decision.leftovers,
          `Going live on “${isolate(decision.broadcast.title)}”, prepared earlier. Starting OBS airs it.${decision.warning ? ` ${decision.warning}` : ""}${set.note}`,
          Boolean(decision.warning),
        ),
        parked: set.parked,
      };
    }
    case "wake":
      return wakeAndGo(ctx, decision.broadcast, decision.leftovers, streamId, askedPublic, decision.park);
    case "insert":
      return insertAndBind(ctx, body, streamId, askedPublic, decision.leftovers, decision.park);
  }
}

type SetAside = { ok: true; parked: GoParked[]; note: string } | { ok: false; failure: SetAsideFailure };

/** Where a set-aside stopped, and what it had already done. */
interface SetAsideFailure {
  /** The one it could not set aside, with its start: `“Sunday tafsir” (Sun 13 Dec 17:00 UTC)`. */
  named: string;
  title: string;
  code: AppError["code"];
  status: number;
  /** Set aside before it stopped. They stay set aside. */
  parked: GoParked[];
}

/**
 * Sets aside each broadcast of ours on the key prepared for another show (`decideGo`'s `park`):
 * turns its auto-start off, so OBS starting now cannot air tonight's show on it, and changes
 * nothing else. Run only once the press is going ahead, so a press refused for any other reason
 * has written nothing. On the insert path it runs after tonight's is made and bound: an insert
 * YouTube refuses (riding mode, a full channel) must not leave the channel with nothing that airs.
 *
 * The write is the dashboard edit's own: a fresh read, YouTube's setup lock checked first, and the
 * guarded `liveBroadcasts.update` that re-sends every other field as it was. Two things are left
 * out of it: the category (as the wake does), and the privacy, which YouTube then keeps as it is,
 * so this can never make anything public (`withoutPrivacy`). It costs what an edit of one flag
 * costs, a read and an update (1 unit each), metered by the quota tracker like every call.
 *
 * Not an Undo point: Undo stays tied to the broadcast the press goes live on. The broadcast's own
 * press, within `WAKE_WINDOW_MS` of its start, turns auto-start back on (the wake).
 *
 * One the fresh read shows already off, moved off the key, or gone no longer competes, and is
 * skipped. If one cannot be set aside, it stops there and says so (`setAsideFailed` words it).
 */
async function setAside(ctx: AppContext, park: GoParked[], streamId: string): Promise<SetAside> {
  const parked: GoParked[] = [];
  for (const p of park) {
    const named = namedWithStart(p);
    const stop = (code: AppError["code"], status: number, why: string): SetAside => {
      // YouTube's reason goes to the feed; the press's message stays short.
      ctx.logger.push({ level: "warn", category: "action", code, message: `Could not set aside ${named}: ${why}` });
      return { ok: false, failure: { named, title: p.title, code, status, parked } };
    };
    try {
      const current = await stillCompeting(ctx, p.id, streamId);
      if (!current) continue;
      const lock = lockOf(current);
      if (lock.locked) return stop("BROADCAST_STATE_LOCKED", 409, lock.reason ?? "");
      await turnAutoStartOff(ctx, current);
    } catch (err) {
      const mapped = mapYouTubeError(err);
      const actionable = mapped.code === "BROADCAST_STATE_LOCKED" || mapped.code === "BROADCAST_WRITE_UNSAFE";
      return stop(mapped.code, actionable ? 409 : 502, mapped.message);
    }
    parked.push(p);
    ctx.logger.push({
      level: "warn",
      category: "action",
      code: null,
      message: `Prepare and go set aside ${named}: its auto-start is off, so it cannot air in place of this show. Its privacy, title, start and link are unchanged. A press within ${WAKE_WINDOW_MS / 3_600_000} hours of its start turns auto-start back on.`,
    });
  }
  if (parked.length > 0) void ctx.cache.refresh({ force: true });
  return { ok: true, parked, note: setAsideNote(parked) };
}

/**
 * Before the insert path makes anything: refuses when a broadcast to be set aside is one YouTube
 * will not let this app change now (the edit's setup lock, `lockOf`). Made first, tonight's and it
 * would both start when OBS does. No broadcast is made or changed; the sweep has run by then, and
 * may have retired this app's own old leftovers. A read each (1 unit), on top of the set-aside's
 * own fresh read after the insert. A read that fails throws, for the caller to answer.
 */
async function refuseUnchangeable(ctx: AppContext, park: GoParked[], streamId: string): Promise<Outcome | null> {
  for (const p of park) {
    const current = await stillCompeting(ctx, p.id, streamId);
    if (!current) continue;
    const lock = lockOf(current);
    if (lock.locked) {
      return refused(
        409,
        new AppError(
          "GO_REFUSED",
          `Not going live: ${namedWithStart(p)} starts on its own when OBS does, and YouTube will not change its setup now. ${lock.reason} Then press again.`,
        ),
        ctx,
      );
    }
  }
  return null;
}

/** The fresh read of a broadcast to set aside, or null when it no longer competes for the key. */
async function stillCompeting(ctx: AppContext, id: string, streamId: string): Promise<BroadcastResource | null> {
  let current: BroadcastResource;
  try {
    current = (await getBroadcast(ctx.yt, id)) as BroadcastResource;
  } catch (err) {
    if (mapYouTubeError(err).code === "NO_TARGET_FOUND") return null;
    throw err;
  }
  const read = current as youtube_v3.Schema$LiveBroadcast;
  if (read.contentDetails?.boundStreamId !== streamId || read.contentDetails?.enableAutoStart !== true) return null;
  return current;
}

/** The edit's guarded write with auto-start off and nothing else; privacy left out, so kept. */
async function turnAutoStartOff(ctx: AppContext, current: BroadcastResource): Promise<void> {
  await writeBroadcastWithCategory(
    ctx.yt,
    withoutPrivacy(current),
    withoutPrivacy(applyBroadcastEdit(current, { enableAutoStart: false })),
    null,
  );
}

/**
 * Tonight's, just made, with its auto-start turned off, because a set-aside failed after it was
 * made: it and the one that could not be set aside must not both start when OBS does. Kept, never
 * deleted (made unlisted or private), so its link stays good. False when that write fails too.
 */
async function parkTonights(ctx: AppContext, made: GoBroadcast): Promise<boolean> {
  try {
    const current = (await getBroadcast(ctx.yt, made.id)) as BroadcastResource;
    const lock = lockOf(current);
    if (lock.locked) {
      ctx.logger.push({
        level: "warn",
        category: "action",
        code: "BROADCAST_STATE_LOCKED",
        message: `Could not turn off auto-start on “${isolate(made.title)}”: ${lock.reason ?? "YouTube will not change its setup now."}`,
      });
      return false;
    }
    await turnAutoStartOff(ctx, current);
    // The rail's next read shows it parked, rather than tonight's as the one that will air.
    void ctx.cache.refresh({ force: true });
    return true;
  } catch (err) {
    ctx.logger.push({
      level: "warn",
      category: "action",
      code: mapYouTubeError(err).code,
      message: `Could not turn off auto-start on “${isolate(made.title)}”: ${mapYouTubeError(err).message}`,
    });
    return false;
  }
}

/**
 * The press's `failed` answer when a set-aside stopped. `made` is tonight's, when the insert path
 * had made it; `madeOff` whether its auto-start is now off. What was set aside before it stopped
 * stays set aside, and the message, the feed and the rail all say so.
 */
function setAsideFailed(ctx: AppContext, f: SetAsideFailure, made: GoBroadcast | null, madeOff: boolean): Outcome {
  if (f.parked.length > 0) {
    ctx.logger.push({
      level: "warn",
      category: "action",
      code: null,
      message: `Prepare and go stopped after setting aside ${f.parked.map(namedWithStart).join(", ")}. Their auto-start stays off; their links are unchanged.`,
    });
    void ctx.cache.refresh({ force: true });
  }
  const next = !made
    ? " Untick Start when the encoder starts on it on the Broadcasts page, then press again."
    : madeOff
      ? ` Tonight's “${isolate(made.title)}” was made with its auto-start off too, so nothing will air until this is fixed. Untick Start when the encoder starts on “${isolate(f.title)}” on the Broadcasts page, then press again.`
      : ` Tonight's “${isolate(made.title)}” was made and also starts on its own, so do not start OBS. On the Broadcasts page, untick Start when the encoder starts on one of them, then press again.`;
  const error = new AppError(
    f.code,
    `Not going live: ${f.named} could air instead, and its auto-start could not be turned off.${next}${setAsideNote(f.parked)}`,
  );
  return { ...failed(ctx, error, made, f.status), parked: f.parked };
}

/** A broadcast set aside, named with its start, for the operator. */
function namedWithStart(p: GoParked): string {
  return `“${isolate(p.title)}” (${shortStart(p.scheduledStartTime)})`;
}

/** What the press's message says about each broadcast it set aside. Empty when none. */
function setAsideNote(parked: GoParked[]): string {
  return parked.map((p) => ` Set aside ${namedWithStart(p)}: auto-start off, link kept.`).join("");
}

/**
 * Turns auto-start back on for a broadcast of ours parked on the key, then answers `ready`: the
 * same broadcast and link the operator kept by parking it. The write is the dashboard edit's own:
 * a fresh read, YouTube's setup lock checked first, and the guarded `liveBroadcasts.update` that
 * re-sends every other field as it was and refuses rather than drop one. No category is sent.
 *
 * The decision was made on the list; the fresh read is what gets written back, so the two checks
 * that make waking safe are asked again of it: still on this key (else it would not air from
 * here, and `ready` would be false), and not public unless public was asked for or prepared.
 */
async function wakeAndGo(
  ctx: AppContext,
  broadcast: GoBroadcast,
  leftovers: AirLeftover[],
  streamId: string,
  askedPublic: boolean,
  park: GoParked[],
): Promise<Outcome> {
  let set: Extract<SetAside, { ok: true }> | null = null;
  try {
    const current = (await getBroadcast(ctx.yt, broadcast.id)) as BroadcastResource;
    const read = current as youtube_v3.Schema$LiveBroadcast;
    if (read.contentDetails?.boundStreamId !== streamId) {
      return refused(
        409,
        new AppError(
          "GO_REFUSED",
          `Not going live: “${isolate(broadcast.title)}” was just moved off this key, so it would not air from here. Check it on the Broadcasts page, then press again.`,
        ),
        ctx,
      );
    }
    const record = ctx.store.get().preparedBroadcasts.find((p) => p.id === broadcast.id);
    const unasked = publicUnasked(read, { privacyStatus: record?.privacyStatus ?? null }, askedPublic);
    if (unasked) return refused(409, new AppError("GO_REFUSED", unasked.message), ctx);
    const lock = lockOf(current);
    if (lock.locked) {
      return failed(
        ctx,
        new AppError(
          "BROADCAST_STATE_LOCKED",
          `Not going live: “${isolate(broadcast.title)}” is on the key with auto-start off, and its auto-start cannot be turned on now. ${lock.reason}`,
        ),
        null,
        409,
      );
    }
    // Set aside after the checks above, so a wake refused here has written nothing; before the
    // wake, so a set-aside that fails leaves this one parked rather than two that could air.
    const setting = await setAside(ctx, park, streamId);
    if (!setting.ok) return setAsideFailed(ctx, setting.failure, null, false);
    set = setting;
    await writeBroadcastWithCategory(ctx.yt, current, applyBroadcastEdit(current, { enableAutoStart: true }), null);
  } catch (err) {
    const mapped = mapYouTubeError(err);
    const actionable = mapped.code === "BROADCAST_STATE_LOCKED" || mapped.code === "BROADCAST_WRITE_UNSAFE";
    // What was set aside before the wake failed stays set aside, and the message and the audit
    // entry say so.
    const parked = set?.parked ?? [];
    const error = parked.length > 0 ? new AppError(mapped.code, `${mapped.message}${setAsideNote(parked)}`) : mapped;
    return { ...failed(ctx, error, null, actionable ? 409 : 502), parked };
  }
  void ctx.cache.refresh({ force: true });
  return {
    ...ready(
      ctx,
      broadcast,
      true,
      leftovers,
      `Going live on “${isolate(broadcast.title)}”, prepared earlier. Its auto-start was off, so it is back on; the link is the same. Starting OBS airs it.${set.note}`,
    ),
    parked: set.parked,
  };
}

async function insertAndBind(
  ctx: AppContext,
  body: GoBody,
  streamId: string,
  askedPublic: boolean,
  leftovers: AirLeftover[],
  park: GoParked[],
): Promise<Outcome> {
  let input: PrepareInput;
  try {
    input = resolvePrepareInput(
      ctx,
      prepareBody.parse({ ...body, streamId, scheduledStartTime: body.scheduledStartTime ?? new Date().toISOString() }),
    );
  } catch (err) {
    return refused(400, asAppError(err), ctx);
  }
  if (input.privacyStatus === "public" && !askedPublic) {
    return refused(
      409,
      new AppError(
        "GO_REFUSED",
        "Not going live: this press would create a public broadcast, and neither the button nor its preset chose public. Choose a privacy on the button, then press again.",
      ),
      ctx,
    );
  }

  // The same courtesy sweep the prepare route runs, for the same reason: a full channel must not
  // be what stops tonight's broadcast being made. It only ever retires broadcasts this app made.
  await sweepQuietly(ctx);

  // Before anything is made: one YouTube will not let this app set aside now is a refusal, with
  // no broadcast made or changed (the sweep above may have tidied away old leftovers of ours).
  // Found only after the insert, tonight's would have to be parked as well. After the sweep, so a
  // leftover it just retired cannot be the reason.
  try {
    const refusal = await refuseUnchangeable(ctx, park, streamId);
    if (refusal) return refusal;
  } catch (err) {
    return failed(ctx, mapYouTubeError(err));
  }

  try {
    const { broadcast: prepared, warning, notice } = await prepareBroadcast(ctx.yt, input, {
      now: new Date().toISOString(),
      // Ours from the moment the insert returns, exactly as the prepare route records it, so the
      // sweep can clean up a half-finished one and the next press can find it.
      onRecord: async (record) => {
        await ctx.store.update((s) => {
          const rest = s.preparedBroadcasts.filter((p) => p.id !== record.id);
          s.preparedBroadcasts = [...rest, record];
        });
      },
    });
    await noteDriving(ctx.store, prepared.createdAt);
    void ctx.cache.refresh({ force: true });
    const made: GoBroadcast = {
      id: prepared.id,
      title: prepared.title,
      privacyStatus: prepared.privacyStatus,
      watchUrl: prepared.watchUrl ?? watchUrlFor(prepared.id),
    };
    if (prepared.streamId === null) {
      // Created, not bound: OBS starting now airs nothing of ours.
      return failed(ctx, new AppError("YOUTUBE_ERROR", `Not going live: ${warning ?? "the key could not be bound."}`), made, 502);
    }
    // Only now, with tonight's made and bound, are the others set aside. Done first, an insert
    // YouTube then refused would leave them off and nothing on the key that airs, and a channel
    // that refusal marks as riding would not make one on the next press either. If this fails,
    // tonight's has its auto-start turned off too, so the two cannot both air, and is kept (made
    // unlisted or private, never deleted). OBS does not start.
    const set = await setAside(ctx, park, streamId);
    if (!set.ok) return setAsideFailed(ctx, set.failure, made, await parkTonights(ctx, made));
    // Bound, with something smaller left undone (the category): still ready, and said so.
    // A notice (the latency YouTube would not take) is information about a whole preparation: it
    // rides on the ready message, never as a failure.
    const note = `${warning ? ` ${warning}` : ""}${notice ? ` ${notice}` : ""}`;
    return {
      ...ready(ctx, made, false, leftovers, `Prepared “${isolate(made.title)}” and attached it to the key. Starting OBS airs it.${note}${set.note}`),
      parked: set.parked,
    };
  } catch (err) {
    const mapped = mapYouTubeError(err);
    if (isEligibilityError(mapped) && mapped.reason) {
      // Best effort: the answer the operator needs is YouTube's refusal, and a store that cannot
      // be written must not replace it (the next refresh notes riding mode anyway).
      await noteRidingMode(ctx.store, { reason: mapped.reason, message: mapped.message, now: new Date().toISOString() }).catch(
        (writeErr: unknown) =>
          ctx.logger.push({
            level: "warn",
            category: "system",
            code: null,
            message: `Could not record riding mode: ${writeErr instanceof Error ? writeErr.message : String(writeErr)}`,
          }),
      );
    }
    const channelSide = isEligibilityError(mapped) || mapped.code === "BROADCAST_LIMIT_REACHED";
    return failed(ctx, mapped, null, channelSide ? 409 : 502);
  }
}

/**
 * Names the press's audit entry when it changed something beyond tonight's broadcast, or failed
 * having changed something: what it set aside, and a broadcast it made that is not going live.
 * Either way the record says so, failed presses included. Not notable, like the dashboard edit.
 */
function noteGoAudit(req: import("express").Request, outcome: Outcome): void {
  const parked = outcome.parked ?? [];
  const made = outcome.go.state !== "ready" ? outcome.go.broadcast : null;
  if (parked.length === 0 && !made) return;
  const aside = parked.length === 1 ? "a broadcast" : `${parked.length} broadcasts`;
  let action: string;
  if (outcome.go.state === "ready") action = `went live, setting aside ${aside} prepared for another show`;
  else if (!made) action = `did not go live; set aside ${aside} prepared for another show`;
  else if (parked.length === 0) action = "did not go live; made a broadcast";
  else action = `did not go live; made a broadcast and set aside ${aside} prepared for another show`;
  noteAudit(req, {
    action,
    notable: false,
    target: [...(made ? [made.id] : []), ...parked.map((p) => p.id)].join(", "),
  });
}

function ready(
  ctx: AppContext,
  broadcast: GoBroadcast,
  reused: boolean,
  leftovers: AirLeftover[],
  message: string,
  /** The message carries a warning of its own (another of ours waits on the key): logged as one. */
  warned = false,
): Outcome {
  // Not a refusal: a private or unlisted broadcast not made here can still win the key, which
  // would air the wrong title but nothing public by accident. Said, so the operator can decide.
  const others =
    leftovers.length > 0
      ? ` Also on this key, starting on its own: ${leftovers.map((l) => `“${isolate(l.title)}” (${l.privacyStatus ?? "unknown"})`).join(", ")}. YouTube decides which one airs. Delete ${leftovers.length === 1 ? "it" : "them"} on the Broadcasts page to be sure.`
      : "";
  const go: GoReply = { state: "ready", message: message + others, reused, broadcast, leftovers };
  ctx.logger.push({ level: others || warned ? "warn" : "info", category: "action", code: null, message: `Prepare and go: ${go.message}` });
  return { status: 200, go };
}

function refused(status: number, error: AppError, ctx?: AppContext): Outcome {
  ctx?.logger.push({ level: "warn", category: "action", code: error.code, message: `Prepare and go refused: ${error.message}` });
  return { status, error, go: { state: "refused", message: error.message, reused: false, broadcast: null, leftovers: [] } };
}

function failed(ctx: AppContext, error: AppError, broadcast: GoBroadcast | null = null, status = 502): Outcome {
  const message = error.message.startsWith("Not going live") ? error.message : `Not going live: ${error.message}`;
  ctx.logger.push({ level: "warn", category: "action", code: error.code, message: `Prepare and go failed: ${message}` });
  return { status, error, go: { state: "failed", message, reused: false, broadcast, leftovers: [] } };
}

function send(res: import("express").Response, outcome: Outcome): void {
  res.status(outcome.status).json({ ...(outcome.error ? toErrorBody(outcome.error) : {}), go: outcome.go });
}

/** A start as ISO-8601, or as sent when it is not a date (or absent). */
function isoOrAsSent(start: string | undefined): string | undefined {
  if (start === undefined) return undefined;
  const at = new Date(start);
  return Number.isNaN(at.getTime()) ? start : at.toISOString();
}

function asAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof z.ZodError) return new AppError("INVALID_REQUEST", err.issues[0]?.message);
  return new AppError("INVALID_REQUEST");
}
