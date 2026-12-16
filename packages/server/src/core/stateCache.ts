import type { youtube_v3 } from "googleapis";
import type { JsonStore } from "../storage/jsonStore.js";
import type { CacheState, PendingMetadata, PreparedBroadcast, TargetConflict } from "../storage/schema.js";
import { autoStartOffIn, getBroadcast, listBroadcasts, readBroadcasts, resolveTarget, toStatus } from "../youtube/broadcasts.js";
import { isAuthError, isNetworkError, mapYouTubeError } from "../youtube/client.js";
import { RATE_LIMITED_READ } from "./errors.js";
import { failurePersists, initialHealth, onFailure, onSuccess, type HealthState } from "./health.js";
import type { StateEvents } from "./events.js";
import { categoryForCode, levelForCode, type Logger } from "./logger.js";
import { isFastWindow, pollIntervalMs, type CadenceInput } from "./pollCadence.js";
import { readIngestion } from "../youtube/ingestion.js";
import { eligibilityRefusal, isEligibilityError, noteRidingMode } from "../youtube/eligibility.js";
import { listWhatWillAir } from "../youtube/willAir.js";
import { airedAtOf } from "../youtube/retire.js";
import {
  decidePress,
  isolate,
  pressSpecOf,
  STALE_OVERDUE_MS,
  reuseWindowMs,
  sharedKeyPolicyOf,
  tieWindowMs,
  liveForPress,
  liveTakesPress,
  pressLeansOnCutList,
  pressKeyOf,
  type AirSnapshot,
  type PressBroadcast,
  type PressLive,
  type PressDecision,
  type PressSpec,
  type SignalKey,
} from "@app/shared";
import { pressBroadcastOf, readMade, rememberedFate } from "../youtube/presetPress.js";


/** A broadcast a preset press made that has not aired or gone, as the press rule reads it. */
export interface MadeByPress {
  id: string;
  /** The key it was made for (`intendedStreamId`), which a failed bind leaves off it. */
  key: string | null;
  createdMs: number;
  /** What the readout adds while the lists lack it, from the record. */
  broadcast: PressBroadcast;
}

/** The status lists one refresh read, as resolution hands them over. Null means "not read". */
interface ListsRead {
  active: youtube_v3.Schema$LiveBroadcast[] | null;
  upcoming: youtube_v3.Schema$LiveBroadcast[] | null;
  /** Whether each list was read to its end (not cut off at the page limit). */
  complete: { active: boolean; upcoming: boolean };
}

/**
 * Holds the state served to Companion feedback endpoints (PRD §5.4). All feedback reads
 * come from here, never a live YouTube call, so Companion polling costs zero quota.
 *
 * The cache is refreshed automatically after every successful action, plus a background
 * timer every `refreshIntervalMs` to catch out-of-band changes (e.g. a stream ended from
 * YouTube Studio).
 */
/**
 * How long a latched intent stays valid. Long enough to cover setting a title well before the
 * show and YouTube minting the broadcast at the last minute; short enough that yesterday's title
 * never lands on tonight's stream.
 */
const PENDING_TTL_MS = 6 * 60 * 60 * 1000;

/** Whether a latched intent is still young enough to replay — the TTL above, and nothing else. */
function latchFresh(pending: PendingMetadata, now: number): boolean {
  return Date.parse(pending.capturedAt) >= now - PENDING_TTL_MS;
}

/**
 * Whether a title is waiting to land: a latch is held, still fresh enough to replay, nothing is on
 * air, and the API switch is on. What `DashboardState.armed` reports.
 *
 * Measured with the replay's own lifetime ({@link PENDING_TTL_MS}, shared with
 * StateCache.replayEligible), not the 30-minute fast-probe window: the latch replays onto the
 * broadcast that airs for six hours, and the dashboard reads `armed` as "a title is waiting to
 * land" (review item 14). The fast window only decides how often the server looks.
 *
 * The switch is part of it because with it off the replay is refused and the dashboard stops
 * describing the channel; on air because going live is where the latch resolves, landing or
 * disarming.
 */
export function latchArmed({
  cache,
  apiEnabled,
  now,
}: {
  cache: CacheState;
  apiEnabled: boolean;
  now: number;
}): boolean {
  if (!apiEnabled) return false;
  const pending = cache.pendingMetadata;
  if (!pending || cache.status.isLive) return false;
  return latchFresh(pending, now);
}

/** The broadcast a refresh found as the target, with the stream key it is bound to (null: none). */
type OnAir = { id: string; isLive: boolean; boundStreamId: string | null };

/** Said on the activity feed when a replay left privacy alone instead of making it public. */
const PUBLIC_LEFT =
  "privacy was left as YouTube set it — make it public from the dashboard if you meant to.";

/**
 * What of a latched payload may replay. A replay never makes a broadcast public: it is a write
 * nobody pressed, onto a broadcast nobody picked, so `privacyStatus: "public"` is dropped and
 * `publicDropped` says so. Private and unlisted still replay; neither makes anything public.
 */
export function replayablePayload(payload: PendingMetadata["payload"]): {
  payload: PendingMetadata["payload"];
  publicDropped: boolean;
} {
  if (payload.privacyStatus !== "public") return { payload, publicDropped: false };
  const { privacyStatus: _public, ...rest } = payload;
  return { payload: rest, publicDropped: true };
}

/** Whether a latched payload carries anything to write at all. */
export function hasReplayableField(payload: PendingMetadata["payload"]): boolean {
  return Object.values(payload).some((v) => v !== undefined);
}

/**
 * Whether a latched intent is meant for this broadcast, once it is live: not the one it was
 * written to, but bound to the same stream key, and the latch is still fresh.
 *
 * The key check is what keeps the replay on the broadcast it is for. A broadcast YouTube
 * auto-starts for the operator's encoder is bound to the key the latched broadcast was; a test
 * on another key going live is not that broadcast, and replaying there once made a private test
 * public under the show's title. A key unknown on either side matches nothing.
 */
function replaysOnto(pending: PendingMetadata, id: string | null, boundStreamId: string | null): boolean {
  if (id === pending.targetId) return false;
  if (!pending.boundStreamId || pending.boundStreamId !== boundStreamId) return false;
  return latchFresh(pending, Date.now());
}

/**
 * Thrown by the runner when the broadcast a replay was checked against is no longer the target,
 * live, or on the latch's key by the time it runs. Nothing was written, so the latch is kept for
 * another look, up to MAX_REPLAY_REFUSALS.
 */
export class ReplayRefused extends Error {}

/**
 * How often one latch may be refused before it is dropped. At go-live YouTube's active list and its
 * GET can briefly disagree about a broadcast; if they keep disagreeing, every refresh would retry.
 */
const MAX_REPLAY_REFUSALS = 3;

/**
 * How long one refresh may take before it is abandoned as hung.
 *
 * The googleapis client has no request timeout of its own, so a socket that opens and then never
 * answers (captive portal, half-open NAT) leaves the promise pending forever. With refreshes
 * deduped onto the in-flight run, that one request would wedge every later refresh: health would
 * stay green on stale state and /action/refresh would never respond. Generous enough that a slow
 * link still completes within the 60s refresh interval.
 */
const REFRESH_TIMEOUT_MS = 20_000;

/**
 * The preset-press readout's own reads after a refresh (the upcoming list while live, the reads by
 * id of what presses made): their own watchdog, short, outside the refresh's. A slow one leaves the
 * readout as it was and never touches health (ninth review of #121, item 3).
 */
const PRESS_READ_TIMEOUT_MS = 8_000;

/**
 * How long a cached ingestion reading stays believable once the loop has stopped re-reading it.
 * Long enough that a manual check while idle is not thrown away on the next tick, short enough
 * that no surface reports "receiving video" about a show that ended hours ago.
 */
const INGESTION_STALE_MS = 5 * 60_000;

/** Rejects with a NETWORK_ERROR-shaped failure if `p` has not settled within the timeout. */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error(`YouTube did not respond within ${Math.round(ms / 1000)}s`) as Error & {
        code?: string;
      };
      err.code = "ETIMEDOUT";
      reject(err);
    }, ms);
    timer.unref?.(); // never hold the process open on the watchdog alone
    p.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/**
 * The target changed while we were idle and nothing else explained it — something outside this
 * app (almost always YouTube Studio) is creating broadcasts. Reported only when idle: once live,
 * the active broadcast is authoritative and a change of id is just the show starting.
 */
function driftConflict(
  previous: CacheState,
  target: { id: string; isLive: boolean; autoStartMint: boolean },
  riding: boolean,
): TargetConflict | null {
  if (target.isLive || !previous.lastTargetId || previous.lastTargetId === target.id) return null;
  // The show starting is not drift. With an auto-start encoder YouTube mints the broadcast that
  // airs about a minute before air (PRD-12 §2), so the target legitimately changes while still
  // idle — warning "close Studio's stream page" seconds before going live is pure noise, and the
  // pending-metadata replay already handles the handover.
  if (target.autoStartMint) return null;
  if (previous.status.isLive) return null; // a show just ended — a new target is expected
  // In riding mode YouTube may refuse this app's deletes too (its errors page lists two of the
  // three riding reasons on liveBroadcasts.delete), so the cleanup is Studio's Content page.
  const cleanup = riding
    ? "make the broadcast it made private or delete it in YouTube Studio under Content"
    : "delete the broadcast it made on the Broadcasts page";
  return {
    code: "TARGET_DRIFT",
    message: `The broadcast being edited changed on its own. Usually YouTube Studio's Stream tab is open: it makes a public broadcast on the key. Close it, ${cleanup}, and check which one you are about to start.`,
    ids: [previous.lastTargetId, target.id],
  };
}

export class StateCache {
  private health: HealthState = initialHealth();
  private timer: NodeJS.Timeout | null = null;
  /** Whether the poll loop is meant to keep re-arming; cleared by stop(). */
  private running = false;
  /** The refresh currently in flight, if any — see the note on refresh(). */
  private inFlight: Promise<void> | null = null;
  /** Set post-construction via setReplayHandler — see the note there on the runner/cache cycle. */
  private replay: ((pending: PendingMetadata, targetId: string) => Promise<unknown>) | null = null;
  /** The latch being replayed right now; it is off the cache by then. See activePresetId. */
  private replaying: PendingMetadata | null = null;
  /** How often the latch captured at `capturedAt` has been refused (see MAX_REPLAY_REFUSALS). */
  private refusals = { capturedAt: "", count: 0 };
  /**
   * No refresh has reached YouTube yet in this process. `lastTargetId` is persisted in the store,
   * so after a restart it names last session's target — comparing against it would raise a
   * TARGET_DRIFT banner for a full refresh interval, typically mid pre-show setup, when nothing
   * has drifted at all. Drift is a claim about change *observed while running*, so the first
   * refresh only records the target.
   */
  private firstRefresh = true;

  /**
   * When the last full refresh was started. The fast window replaces most ticks with a 1-unit
   * probe, but a probe answers only "is anything active?" — it never runs resolveTarget, so on
   * its own it would suspend conflict detection (MULTIPLE_UPCOMING, SHARED_STREAM_KEY,
   * TARGET_DRIFT), out-of-band Studio edits and the `lastRefreshedAt` heartbeat for the whole
   * 30 minutes, during exactly the pre-show setup those were built for. So the normal interval
   * keeps its full refresh; probes ride between them.
   */
  private lastFullRefreshStartedAt = 0;
  /** The stream the last-seen target broadcast is bound to, if any. See refreshIngestion. */
  private boundStreamId: string | null = null;
  /**
   * What the last refresh read, as the preset-press rule reads it (shared/presetPress.ts): the
   * broadcast on air, and the upcoming list (empty while live: it is not read then). Null until a
   * refresh has read the channel. Kept in memory: the first refresh after a start reads it again.
   */
  private pressLists: {
    /** With its key: a press for another key leaves it alone (shared `liveTakesPress`). */
    live: { id: string; title: string | null; key: string | null } | null;
    /**
     * Every show on air, from the active list: with two live on two keys, each preset reads the
     * one on its own key (shared `liveForPress`; thirteenth review of #121).
     */
    lives: PressLive[];
    upcoming: PressBroadcast[];
    /** The target the refresh resolved (a press with no key to create with lands there). */
    target: { id: string; title: string | null } | null;
    /**
     * Whether the upcoming list was read. Not while live, unless a preset on another key needed it
     * and that read worked: then only a press the live show takes is known (eleventh review of
     * #121, item 2).
     */
    upcomingRead: boolean;
    /**
     * Broadcasts presses made that the lists lack and that no read by id has judged this time (it
     * failed or did not finish): a press that would land on one is not known.
     */
    unchecked: ReadonlySet<string>;
    /** Whether each list read was read to its end; one not read counts as whole (see upcomingRead). */
    complete: { active: boolean; upcoming: boolean };
  } | null = null;
  /**
   * Records of broadcasts a press made that the store does not hold: the write after the insert
   * failed (a full disk). Kept only until the store has the record, so even then the next press
   * updates the broadcast rather than making a second one. Everything else is the store's.
   */
  private unrecorded = new Map<string, PreparedBroadcast>();
  /**
   * Broadcasts presses made that the last check found missing past the short grace (`missing`): the
   * press does not reuse them, so neither does the readout. Rebuilt by every check, never persisted.
   */
  private madeMissing = new Set<string>();
  /** What the last refresh read, for the preset-press readout's own reads (refreshPressReadout). */
  private pressPending: {
    lists: ListsRead;
    live: { id: string; title: string | null; key: string | null } | null;
    target: { id: string; title: string | null } | null;
  } | null = null;
  /**
   * Broadcasts a by-id read found that the status lists no longer show — completed ones. Asked
   * about once, so a latch or undo point for a finished show does not cost a unit every refresh.
   */
  private stillOnYouTube = new Set<string>();

  /**
   * Bumped every time the active preset is set or cleared. A refresh samples it before its GET and
   * hands it back to reconcileActivePreset, which then knows whether the title it is holding
   * predates the preset now on record.
   */
  private presetEpoch = 0;

  /**
   * Told about every broadcast observed on air, set post-construction (issue 047). Grace mode's
   * exit condition needs a go-live counter beside its clock, and the poll loop is the one place
   * that already watches broadcasts change state — so the counter is fed from here rather than
   * from a second watcher that would have its own quota cost and its own way to be wrong.
   */
  private onLive: ((broadcastId: string) => void | Promise<void>) | null = null;

  constructor(
    private readonly yt: youtube_v3.Youtube,
    private readonly store: JsonStore,
    private readonly opts: {
      refreshIntervalMs: number;
      healthFailureThreshold: number;
      /** How long the preset-press readout's own reads may take; {@link PRESS_READ_TIMEOUT_MS} when left out. */
      pressReadTimeoutMs?: number;
    },
    private readonly events?: StateEvents,
    private readonly logger?: Logger,
  ) {}

  /**
   * Registers the go-live watcher. Set after construction like the replay handler, because Auth
   * and the cache are built at different points in the boot and neither should have to know the
   * other exists to be constructed.
   */
  setGoLiveHandler(handler: (broadcastId: string) => void | Promise<void>): void {
    this.onLive = handler;
  }

  /**
   * Reports a broadcast seen on air. Deduplication of "the same show, seen every five seconds"
   * is the watcher's job, not this one's — it holds the id it last counted, and this call has no
   * memory of its own to drift from it.
   *
   * A failure here is swallowed: a counter for a migration readout must never be the reason a
   * refresh that reached YouTube gets recorded as a failed one.
   */
  private async noteGoLive(target: { id: string; isLive: boolean }): Promise<void> {
    if (!this.onLive || !target.isLive) return;
    try {
      await this.onLive(target.id);
    } catch (err) {
      console.warn("[stateCache] go-live watcher failed:", err);
    }
  }

  /** Emit a "connection recovered" line when a refresh clears a previously-unhealthy state. */
  private logRecovery(wasUnhealthy: boolean): void {
    if (!wasUnhealthy) return;
    this.logger?.push({
      level: "info",
      category: "system",
      code: null,
      message: "Connection to YouTube recovered",
    });
  }

  /** Current cache snapshot from the store. */
  snapshot(): CacheState {
    return this.store.get().cache;
  }

  /**
   * The insert of a preset press just answered with `record` (marked `pressMade`), before the
   * write that stores it: kept here until the store holds it (see {@link unrecorded}).
   */
  noteInserted(record: PreparedBroadcast): void {
    this.unrecorded.set(record.id, record);
  }

  /**
   * A preset press just rewrote `id`: the readout names it by its new title (and new start, when
   * the press moved an overdue one to now) at once, not only after the next refresh. Call before
   * the write that announces the state.
   */
  notePressed(id: string, title: string | null, startMs?: number): void {
    if (!this.pressLists) return;
    const { live, lives, upcoming, target } = this.pressLists;
    this.pressLists = {
      ...this.pressLists,
      // The key stays: dropped, every preset would read as the live show's (seventh review, item 2).
      live: live?.id === id ? { ...live, title } : live,
      lives: lives.map((l) => (l.id === id ? { ...l, title } : l)),
      target: target?.id === id ? { id, title } : target,
      upcoming: upcoming.map((b) => (b.id === id ? { ...b, title, startMs: startMs ?? b.startMs } : b)),
    };
  }

  /**
   * `id` was deleted here: it is off the readout's lists at once, not after a refresh. Its record
   * is stamped retired by the delete itself, which ends its reuse (see madeByPresses).
   */
  forgetCreated(id: string): void {
    this.unrecorded.delete(id);
    if (!this.pressLists) return;
    const { live, upcoming, target } = this.pressLists;
    this.pressLists = {
      ...this.pressLists,
      live,
      upcoming: upcoming.filter((b) => b.id !== id),
      target: target?.id === id ? null : target,
    };
  }

  /**
   * The broadcasts preset presses made that may still be reused (shared/presetPress.ts, rule 3),
   * newest first: their records say a press made them (`pressMade`), and they have not aired, been
   * retired or deleted, or passed {@link STALE_OVERDUE_MS} late. Persisted, so it holds across a
   * restart and whatever the bind did (fifth review of #121, item 2). The press and the readout
   * both read this one list.
   */
  madeByPresses(now = Date.now()): MadeByPress[] {
    const stored = this.store.get().preparedBroadcasts;
    for (const id of this.unrecorded.keys()) if (stored.some((r) => r.id === id)) this.unrecorded.delete(id);
    return [...stored, ...this.unrecorded.values()]
      .filter((r) => r.pressMade === true && r.retiredAt === null && r.airedAt === null && !r.pressEndedAt)
      .map((r) => {
        const startMs = Date.parse(r.scheduledStartTime ?? "");
        const createdMs = Date.parse(r.createdAt);
        return {
          id: r.id,
          key: r.intendedStreamId,
          createdMs,
          broadcast: {
            id: r.id,
            title: r.title,
            startMs,
            createdMs,
            key: r.streamId,
            bound: r.streamId !== null,
            autoStart: true,
          },
        };
      })
      .filter((m) => !(m.broadcast.startMs < now - STALE_OVERDUE_MS))
      .sort((a, b) => b.createdMs - a.createdMs);
  }

  /**
   * Records that no press reuses a broadcast a press made: a press's or a refresh's read by id found
   * it ended (`rememberedFate`). Stamped `pressEndedAt` only: whether it aired or is gone, and
   * retiring it, stay the sweep's findings (sixth review of #121, item 1).
   */
  async forgetMade(id: string, now = Date.now()): Promise<void> {
    this.unrecorded.delete(id);
    const at = new Date(now).toISOString();
    await this.store
      .update((s) => {
        s.preparedBroadcasts = s.preparedBroadcasts.map((r) => (r.id === id ? { ...r, pressEndedAt: r.pressEndedAt ?? at } : r));
      })
      .catch((err: unknown) => console.warn("[stateCache] could not record a broadcast a press made as ended:", err));
    if (!this.pressLists) return;
    this.pressLists = { ...this.pressLists, upcoming: this.pressLists.upcoming.filter((b) => b.id !== id) };
  }

  /**
   * What the next preset press would do, from the lists the last refresh read: the same rule the
   * press decides with (shared/presetPress.ts). Null until the channel has been read. The press
   * itself reads the lists afresh, so a readout one refresh behind never decides a write.
   *
   * `spec` is the keys one preset reads with (shared `pressSpecOf`); left out, a preset on the
   * default key (Companion's `nextPress`).
   */
  pressDecision(now = Date.now(), spec?: PressSpec): PressDecision | null {
    if (!this.pressLists) return null;
    const defaults = this.store.get().defaults;
    const listed = this.pressLists.upcoming;
    const made = this.madeByPresses(now);
    // Made by a press, and not on the list the refresh read (it lags an insert): from the record.
    // Not one the last check found missing past the short grace: the press does not reuse those.
    const remembered = made
      .filter((m) => !listed.some((b) => b.id === m.id) && !this.madeMissing.has(m.id))
      .map((m) => m.broadcast);
    const decision = decidePress({
      live: this.pressLists.live,
      lives: this.pressLists.lives,
      upcoming: [...listed, ...remembered],
      pinnedId: this.store.get().targetPin?.id ?? null,
      defaultKey: defaults?.defaultStreamBoundId ?? null,
      ...(spec ?? pressSpecOf(null, defaults?.defaultStreamBoundId ?? null)),
      target: this.pressLists.target,
      made: made.filter((m) => !this.madeMissing.has(m.id)).map(({ id, key }) => ({ id, key })),
      reuseWindowMs: reuseWindowMs(defaults),
      nowMs: now,
      tieWindow: tieWindowMs(defaults),
      policy: sharedKeyPolicyOf(defaults),
    });
    // What the refresh could not read makes a decision that needed it not known, never a confident
    // wrong one (eleventh review of #121, item 2): with no upcoming list only the live show's press
    // is known, and a press landing on a press-made broadcast no read by id judged is not.
    const { upcomingRead, unchecked } = this.pressLists;
    if (!upcomingRead && !(decision.action === "update" && decision.why === "live")) return null;
    if (decision.action === "update" && unchecked.has(decision.id)) return null;
    // As the press: one made for the key this press would create on that no read judged holds back
    // every answer but a pin (readPress, MADE_NOT_READABLE; fifteenth review of #121, item 2).
    const createKey = pressKeyOf({ defaultKey: defaults?.defaultStreamBoundId ?? null, ...(spec ?? pressSpecOf(null, defaults?.defaultStreamBoundId ?? null)) });
    const heldBack = made.some((m) => unchecked.has(m.id) && m.key !== null && m.key === createKey);
    if (heldBack && !(decision.action === "update" && decision.why === "pinned")) return null;
    // A list cut short by paging: not known where the press refuses (twelfth review, item 1).
    if (pressLeansOnCutList(decision, this.pressLists.complete, made.map((m) => m.id))) return null;
    return decision;
  }

  /**
   * The lists the preset-press readout reads. While live the refresh reads no upcoming list, and
   * every press the live show takes needs none; a preset on another key goes on to its own key's
   * broadcasts (shared `liveTakesPress`), so for it the upcoming list is read too: one unit a
   * refresh, only while live with such a preset. Null when that read failed: the readout stays as it was.
   */
  private async pressListsWith(
    lists: ListsRead,
    live: { id: string; title: string | null; key: string | null } | null,
  ): Promise<ListsRead | null> {
    if (!live || lists.upcoming !== null) return lists;
    const s = this.store.get();
    const defaultKey = s.defaults?.defaultStreamBoundId ?? null;
    const specs = [pressSpecOf(null, defaultKey), ...s.presets.map((p) => pressSpecOf(p, defaultKey))];
    const lives = livesIn(lists);
    if (specs.every((spec) => liveTakesPress(liveForPress({ live, lives, defaultKey, ...spec }), { defaultKey, ...spec }))) {
      return lists;
    }
    try {
      const read = await readBroadcasts(this.yt, { broadcastStatus: "upcoming" });
      return { ...lists, upcoming: read.items, complete: { ...lists.complete, upcoming: read.complete } };
    } catch (err) {
      console.warn("[stateCache] could not read the upcoming list for the preset readout:", err);
      return null;
    }
  }

  /**
   * The preset-press readout from what the refresh just read, with the reads only it needs (the
   * upcoming list while live, the reads by id of what presses made). Run after the refresh wrote the
   * cache and outside its watchdog, on {@link PRESS_READ_TIMEOUT_MS}; it never fails the refresh or
   * touches health. The refresh's own reading (the live show, the target, its lists) always reaches
   * the readout; of the extra reads only those that worked are folded in, and a preset whose press
   * needed one that failed or timed out reads not known (eleventh review of #121, item 2).
   */
  private async refreshPressReadout(): Promise<void> {
    const pending = this.pressPending;
    this.pressPending = null;
    if (!pending) return;
    const got: { lists?: ListsRead; unchecked?: Set<string> } = {};
    let abandoned = false;
    try {
      await withTimeout(
        (async () => {
          const read = await this.pressListsWith(pending.lists, pending.live);
          // Timed out meanwhile: what this read finds no longer reaches the readout.
          if (abandoned || !read) return;
          got.lists = read;
          const unchecked = await this.checkMade(read, () => !abandoned);
          if (!abandoned) got.unchecked = unchecked;
        })(),
        this.opts.pressReadTimeoutMs ?? PRESS_READ_TIMEOUT_MS,
      );
    } catch (err) {
      abandoned = true;
      console.warn("[stateCache] the preset-press readout's reads did not finish:", err);
    }
    const lists = got.lists ?? pending.lists;
    this.notePressLists(lists, pending.live, pending.target, got.unchecked ?? this.unlisted(lists));
    this.events?.emitChange();
  }

  /** Keeps what a refresh read for the preset-press readout, noting the creations the list shows. */
  private notePressLists(
    lists: ListsRead,
    live: { id: string; title: string | null; key: string | null } | null,
    target: { id: string; title: string | null } | null,
    unchecked: ReadonlySet<string>,
  ): void {
    const upcoming = (lists.upcoming ?? []).map(pressBroadcastOf);
    // One a press made that is on air is stamped aired by noteAired, which ends its reuse.
    this.pressLists = {
      live,
      lives: livesIn(lists),
      upcoming,
      target,
      upcomingRead: lists.upcoming !== null,
      unchecked,
      complete: { active: lists.complete.active, upcoming: lists.upcoming === null || lists.complete.upcoming },
    };
  }

  /** The broadcasts presses made that `lists` do not show: all unjudged when no read by id worked. */
  private unlisted(lists: ListsRead): Set<string> {
    const listed = new Set([...(lists.active ?? []), ...(lists.upcoming ?? [])].map((b) => b.id));
    return new Set(this.madeByPresses(Date.now()).map((m) => m.id).filter((id) => !listed.has(id)));
  }

  /**
   * Reads by id the broadcasts presses made that this refresh's full lists lack, in one call, and
   * judges each by the rule the press reads them by
   * (`rememberedFate`): the readout then forgets exactly what the press forgets. Only `ended` is
   * recorded (`pressEndedAt`); `missing` is held for the readout until the next check. One read,
   * only while one is missing from lists read to their end; a failed read keeps everything as it
   * was. A record whose broadcast shows on a list again is cleared of its `pressEndedAt`.
   *
   * `alive` says whether the readout still waits for this check: once it timed out, a late answer
   * changes nothing, no store write and no `madeMissing` (twelfth review of #121, item 3).
   */
  private async checkMade(lists: ListsRead, alive: () => boolean = () => true): Promise<Set<string>> {
    // Not read to its end (or not read): judged as before, by the records (no read by id).
    if (lists.upcoming === null || !lists.complete.upcoming) return new Set();
    const all = [...(lists.active ?? []), ...lists.upcoming];
    const listed = new Set(all.map((b) => b.id));
    const back = this.store.get().preparedBroadcasts.filter((r) => r.pressEndedAt && listed.has(r.id));
    if (back.length > 0 && alive()) {
      await this.store
        .update((s) => {
          s.preparedBroadcasts = s.preparedBroadcasts.map((r) => (r.pressEndedAt && listed.has(r.id) ? { ...r, pressEndedAt: null } : r));
        })
        .catch(() => {});
    }
    const now = Date.now();
    const missing = this.madeByPresses(now).filter((m) => !listed.has(m.id));
    if (missing.length === 0) {
      if (alive()) this.madeMissing = new Set();
      return new Set();
    }
    const read = await readMade(this.yt, missing.map((m) => m.id));
    // The read failed, or came too late: none of them was judged this time.
    if (!read || !alive()) return new Set(missing.map((m) => m.id));
    const stillMissing = new Set<string>();
    // Unseen (missing inside the grace after its insert): not judged yet. The press refuses over
    // it (MADE_NOT_READABLE), so the readout must not answer for it (fifteenth review, item 2).
    const unseen = new Set<string>();
    for (const m of missing) {
      const fate = rememberedFate(read.found.find((b) => b.id === m.id) ?? null, now - m.createdMs);
      if (fate === "ended") {
        if (!alive()) return new Set(missing.map((x) => x.id));
        await this.forgetMade(m.id, now);
      } else if (fate === "missing") stillMissing.add(m.id);
      else if (fate === "unseen") unseen.add(m.id);
    }
    if (alive()) this.madeMissing = stillMissing;
    return unseen;
  }

  /** Whether refreshes have been failing long enough that cached readings are stale (`health.ts`). */
  failurePersists(): boolean {
    return failurePersists(this.health, this.opts.healthFailureThreshold);
  }

  /**
   * Perform a live GET and repopulate the cache. Updates health on success/failure.
   *
   * Concurrent callers (the background timer and a manual /action/refresh) share the in-flight
   * run rather than racing. Two overlapping refreshes would both read the same armed latch and
   * replay it twice — a double write to the live broadcast, with the second replay's undo
   * snapshot capturing the first one's result.
   *
   * `force` opts out of joining an in-flight run and chains a fresh one behind it instead. The
   * operator pressing "Re-check" after deleting a stray broadcast needs an answer from a call
   * made *after* the deletion; joining a refresh that started earlier would report their correct
   * fix as unfixed.
   */
  refresh(opts: { force?: boolean } = {}): Promise<void> {
    if (this.inFlight && !opts.force) return this.inFlight;
    this.lastFullRefreshStartedAt = Date.now();
    const prior = this.inFlight;
    const run: Promise<void> = (async () => {
      // Its failure is its own caller's business — runRefresh already recorded it on health.
      if (prior) await prior.catch(() => {});
      const reached = await withTimeout(this.runRefresh(), REFRESH_TIMEOUT_MS).then(
        () => true,
        async (err) => {
          await this.recordFailure(err);
          return false;
        },
      );
      // Deliberately outside the watchdog above. Inside it, a hung `liveStreams.list` would trip
      // the 20s timeout and land on `recordFailure` — degrading health toward offline over a
      // secondary read, which is the exact opposite of what refreshIngestion promises. Skipped
      // when the refresh itself failed: YouTube is not answering, and a second call proves it
      // twice at twice the quota.
      // The preset-press readout's extra reads, for the same reason: after the cache write, outside
      // the watchdog, on their own short timeout (ninth review of #121, item 3).
      if (reached) await this.refreshPressReadout();
      if (reached) await this.refreshIngestion();
    })().finally(() => {
      // Only clear if no later forced refresh has since taken the slot.
      if (this.inFlight === run) this.inFlight = null;
    });
    this.inFlight = run;
    return run;
  }

  private async runRefresh(): Promise<void> {
    // Master switch off: make no YouTube call. The background timer keeps ticking so polling
    // resumes the instant the operator re-enables the API, but while off it costs zero quota.
    if (!this.store.get().service.apiEnabled) return;
    const wasUnhealthy = this.health.status !== "ok";
    // Captured before the GET: a preset applied while these calls are in flight makes the title
    // we are about to read stale, and reconciling a fresh preset against a pre-action title would
    // clear it the instant it was pressed. See reconcileActivePreset.
    const presetEpoch = this.presetEpoch;
    this.pressPending = null;
    // Filled in by resolution as it reads, so the air readout costs no call of its own (PRD-18).
    const lists: ListsRead = { active: null, upcoming: null, complete: { active: false, upcoming: false } };
    try {
      const { conflict, ...target } = await resolveTarget(
        this.yt,
        Date.now(),
        this.store.get().targetPin?.id ?? null,
        (status, items, complete) => {
          lists[status] = items;
          lists.complete[status] = complete;
        },
        this.store.get().defaults?.defaultStreamBoundId ?? null,
        tieWindowMs(this.store.get().defaults),
        sharedKeyPolicyOf(this.store.get().defaults),
      );
      const broadcast = await getBroadcast(this.yt, target.id);
      const status = toStatus(broadcast);
      // The key the broadcast about to air is actually bound to — which is not always the one
      // named as the default. See refreshIngestion.
      this.boundStreamId = broadcast.contentDetails?.boundStreamId ?? null;
      const onAir: OnAir = { id: target.id, isLive: target.isLive, boundStreamId: this.boundStreamId };
      this.health = onSuccess(this.health);
      this.logRecovery(wasUnhealthy);
      const previous = this.snapshot();
      const first = this.firstRefresh;
      this.firstRefresh = false;
      // A latched replay about to land the operator's metadata on this freshly minted broadcast
      // means the title just read is YouTube's placeholder, not evidence the preset came off air.
      // Skipping the reconcile leaves the preset lit; if the replay fails, activePresetId stops
      // reporting it, because the preset is not on this broadcast.
      const replaying = this.replayEligible(previous, onAir);
      const live = target.isLive ? { id: target.id, title: status.title, key: this.boundStreamId } : null;
      // Read for the preset-press readout after this refresh's write (refreshPressReadout).
      this.pressPending = { lists, live, target: { id: target.id, title: status.title } };
      await this.writeCache({
        status: { ...status, noTarget: false },
        health: "ok",
        healthMessage: null,
        lastRefreshedAt: new Date().toISOString(),
        targetConflict:
          conflict ??
          (first ? null : driftConflict(previous, target, this.store.get().liveEligibility.mode === "riding")),
        lastTargetId: target.id,
        air: this.airFrom(lists),
        // Only when the upcoming list was read: while something is live it is not, and the last
        // facts stand until it is read again.
        ...(lists.upcoming ? { autoStartOff: autoStartOffIn(lists.upcoming) } : {}),
        // Read before this write lands, so it compares against the preset recorded so far.
        ...(replaying
          ? {}
          : this.reconcileActivePreset(status.title ?? null, presetEpoch, target.id)),
      });
      await this.forgetGone(lists);
      await this.noteAired([...(lists.active ?? []), broadcast]);
      await this.followLatchedKey(onAir);
      // Ordered after the cache write so the dashboard reflects the live broadcast even if the
      // replay itself fails; the replay writes the cache again on success.
      await this.replayPendingIfNeeded(previous, onAir);
      await this.noteGoLive(target);
    } catch (err) {
      const mapped = mapYouTubeError(err);
      // An idle channel with no active or upcoming broadcast is an expected state, not a
      // health failure. Keep health green and flag it as "no target" rather than
      // escalating toward auth_error (PRD §5.4 is about API failures, not empty results).
      if (mapped.code === "NO_TARGET_FOUND") {
        // No broadcast, so nothing is bound to anything; fall back to the named default key.
        this.boundStreamId = null;
        this.pressPending = { lists, live: null, target: null };
        this.health = onSuccess(this.health);
        this.logRecovery(wasUnhealthy);
        await this.writeCache({
          status: {
            broadcastId: null,
            title: null,
            privacyStatus: null,
            isLive: false,
            noTarget: true,
          },
          health: "ok",
          healthMessage: null,
          lastRefreshedAt: new Date().toISOString(),
          // The channel has no target at all, so any conflict about *which* target we picked is
          // over. Forgetting the id matters just as much: keeping it would make the next
          // broadcast created — the normal way a show is set up — look like drift.
          targetConflict: null,
          lastTargetId: null,
          // Both lists were read and both were empty, which is exactly "nothing will air".
          air: this.airFrom(lists),
          autoStartOff: [],
          // No broadcast at all, so no preset is on air either — unless the preset was written to
          // a broadcast this refresh simply could not see. An empty list is routinely transient
          // during the upcoming -> active handover, and clearing on it drops the preset for good
          // (the replay lands the title but never re-lights the key), so pass no target id and let
          // reconcileActivePreset hold on to a preset that names one.
          ...this.reconcileActivePreset(null, presetEpoch, null),
        });
        await this.forgetGone(lists);
        return;
      }
      await this.recordFailure(mapped);
    }
  }

  /**
   * The one key "Signal in" is about, for the poll loop, the Check now route and every surface
   * that names it: the key the target broadcast is bound to, else the default stream key.
   *
   * The bound key first: the question is "is video arriving for tonight's show", and the show is
   * the broadcast about to air. When it is bound to a key other than the named default — the
   * mismatch willAir.ts models — reporting on the default answers the wrong question in both
   * directions, green while nothing arrives and red while the show is fine. The route used to read
   * the default while this loop read the bound key, and both said "the default stream key".
   */
  signalKey(): SignalKey | null {
    if (this.boundStreamId) return { streamId: this.boundStreamId, source: "target" };
    const fallback = this.store.get().defaults.defaultStreamBoundId;
    return fallback ? { streamId: fallback, source: "default" } : null;
  }

  /**
   * Reads what YouTube is seeing on the ingestion key the show is bound to, and caches it (059).
   *
   * Cached rather than read per request because every Companion feedback is served from this
   * cache at zero quota, and a feedback that reached out to YouTube on each poll would cost more
   * than the whole rest of the module put together.
   *
   * The cost is paid only when the answer can matter: while a broadcast is live, and inside the
   * same armed window the fast probe uses — the pre-show "is it stuck on preparing?" gap. At one
   * unit per full refresh that is ~60 units an hour on a show night, against 10,000 a day. Idle at
   * three in the afternoon it spends nothing, which is the state the app is in most of its life.
   *
   * A failure here is swallowed on purpose: the refresh that just ran *did* reach YouTube, and
   * letting a secondary read degrade health would report a working connection as broken.
   */
  private async refreshIngestion(): Promise<void> {
    const streamId = this.signalKey()?.streamId ?? null;
    // No key named, so there is nothing to ask about — and any reading still held is about a key
    // the operator has since stopped calling the default. Stale is tolerable, wrong is not.
    if (!streamId) {
      if (this.snapshot().ingestion) await this.writeCache({ ingestion: null });
      return;
    }
    // A reading about some other key is about a question nobody asked; drop it rather than let
    // the panel name one key while the lamp reports another.
    const held = this.snapshot().ingestion;
    if (held && held.streamId !== streamId) await this.writeCache({ ingestion: null });
    if (!this.ingestionWorthReading()) {
      await this.expireStaleIngestion();
      return;
    }
    try {
      const snapshot = await withTimeout(
        readIngestion(this.yt, streamId, new Date().toISOString()),
        REFRESH_TIMEOUT_MS,
      );
      await this.writeCache({ ingestion: snapshot });
    } catch (err) {
      // Not recordFailure: see the note above. Logged at debug level only — a mid-show panel
      // filling with "could not read ingestion" would bury the entries that matter.
      console.warn("[stateCache] ingestion read failed:", err);
    }
  }

  /**
   * Drops a reading that has stopped being re-read (issue 059).
   *
   * The loop only spends a unit while a show is on or a latch is armed. Without this, the last
   * reading taken before the show ended stays in the cache forever — so a Companion key bound to
   * the ingestion feedback sits green all night on a key nothing has pushed to since ten o'clock.
   * The grace window is what keeps a manual "Check now" at three in the afternoon useful: the
   * answer the operator just paid for survives the next idle tick, it just does not survive the
   * evening.
   */
  private async expireStaleIngestion(): Promise<void> {
    const held = this.snapshot().ingestion;
    if (!held) return;
    const age = Date.now() - Date.parse(held.checkedAt);
    if (Number.isFinite(age) && age < INGESTION_STALE_MS) return;
    await this.writeCache({ ingestion: null });
  }

  /**
   * Whether an ingestion reading is worth a quota unit right now: something is on air, or a latch
   * is armed and still inside the fast window. The same predicate the poll cadence uses, so the
   * readout is fresh exactly while the app is already looking hard, and free the rest of the time.
   */
  private ingestionWorthReading(): boolean {
    if (!this.store.get().service.apiEnabled) return false;
    if (this.snapshot().status.isLive) return true;
    return isFastWindow(this.cadenceInput());
  }

  /**
   * Marks the connection healthy after a call that reached YouTube. `onSuccess` runs
   * unconditionally — a run of failures still under the threshold leaves health "ok" but the
   * counter part-way to `offline`, and that counter is exactly what a success has to clear.
   */
  private async recordSuccess(): Promise<void> {
    const wasUnhealthy = this.health.status !== "ok";
    this.health = onSuccess(this.health);
    if (!wasUnhealthy) return;
    this.logRecovery(wasUnhealthy);
    await this.writeCache({ health: "ok", healthMessage: null });
  }

  /**
   * Degrades health and reports a failed refresh. Called from runRefresh's own catch, and from
   * refresh() for a run abandoned by the watchdog — that rejection never reaches the catch below,
   * because the hung request simply never settles.
   */
  private async recordFailure(err: unknown): Promise<void> {
    const mapped = mapYouTubeError(err);
    // YouTube answered, and answered definitively: this channel may not create broadcasts
    // (issue 061). That is a permissions fact about the channel, not a failure of the
    // connection — the same reasoning that keeps NO_TARGET_FOUND above out of health. Degrading
    // here would eventually read as `offline` on a channel we are talking to perfectly well, and
    // the refusal would come back on the very next poll, so it would never clear.
    if (isEligibilityError(mapped)) {
      // The reason rides on the AppError: the calls in broadcasts.ts map their errors at the call
      // site, so the Gaxios body is long gone by the time a failure reaches here.
      const refusal = mapped.reason ?? eligibilityRefusal(err);
      const entered = refusal
        ? await noteRidingMode(this.store, {
            reason: refusal,
            message: mapped.message,
            now: new Date().toISOString(),
          })
        : false;
      await this.recordSuccess();
      if (entered) {
        // Only on the transition. The refusal repeats every poll for as long as the channel stays
        // ineligible — which can be months — so logging it unconditionally would push the rest of
        // the Activity ring buffer out with copies of one standing fact.
        this.logger?.push({
          level: "warn",
          category: "system",
          code: mapped.code,
          message: mapped.message,
        });
      }
      return;
    }
    const kind = isAuthError(mapped) ? "auth" : isNetworkError(mapped) ? "network" : "transient";
    // A read nobody pressed: the rate limit said without "press again" (QA of #124, note 4).
    const message = mapped.code === "RATE_LIMITED" ? RATE_LIMITED_READ : mapped.message;
    this.health = onFailure(this.health, {
      kind,
      threshold: this.opts.healthFailureThreshold,
      message,
    });
    // targetConflict/lastTargetId are deliberately left alone: the call failed, so we learned
    // nothing new about the target. Clearing them would drop a real conflict on one flaky
    // request; they are recomputed by the next refresh that actually reaches YouTube.
    await this.writeCache({
      health: this.health.status,
      healthMessage: this.health.message,
    });
    this.logger?.push({
      level: levelForCode(mapped.code),
      category: categoryForCode(mapped.code),
      code: mapped.code,
      message,
    });
    console.warn(`[stateCache] refresh failed (${mapped.code}): ${message}`);
  }

  /**
   * Merge a partial cache update into the store. Used by the action runner after a
   * successful action so feedback reflects the new state immediately.
   */
  async writeCache(patch: Partial<CacheState>): Promise<void> {
    // The write announces itself to subscribers (announceStoreWrites); they dedupe themselves.
    await this.store.update((s) => {
      s.cache = { ...s.cache, ...patch };
    });
  }

  /**
   * Lands metadata the operator set while idle onto the broadcast that actually went live.
   *
   * Fires exactly when the shape of the go-live bug appears: something is live now, it is not
   * the broadcast we wrote to, and a latched intent is still fresh. The replay is cleared
   * whether it succeeds or fails — a stuck latch would re-fire every refresh for the rest of the
   * show, which is far worse than one missed title.
   *
   * A live broadcast the latch is not for drops it too, with a warning. Kept armed instead, it
   * outlived a show that aired on another key and renamed the next show on its own.
   */
  private async replayPendingIfNeeded(previous: CacheState, target: OnAir): Promise<void> {
    const pending = previous.pendingMetadata;
    if (!pending || !this.replay) return;
    if (!target.isLive) return;
    // Not eligible, but still latched: disarm rather than leave it primed. Found in a live test —
    // a latch left armed after the broadcast we wrote to aired would replay this show's title
    // onto the next show started inside the TTL.
    if (!this.replayEligible(previous, target)) {
      await this.writeCache({ pendingMetadata: null });
      // Its own broadcast airing needs no replay, and an expired change is not one to apply again.
      if (target.id === pending.targetId || !latchFresh(pending, Date.now())) return;
      this.logger?.push({
        level: "warn",
        category: "action",
        code: null,
        message:
          "The broadcast now live is not known to be on the stream key of the one you changed, so your change will not be re-applied — apply the preset again if the show needs it.",
      });
      return;
    }
    this.replaying = pending;
    try {
      await this.replayOnto(pending, target);
    } finally {
      this.replaying = null;
      // The preset it carried is either on this broadcast now or not reported any more.
      this.events?.emitChange();
    }
  }

  /** Takes the latch off the cache and replays it onto `target`, the live broadcast it is for. */
  private async replayOnto(pending: PendingMetadata, target: OnAir): Promise<void> {
    if (!this.replay) return;
    await this.writeCache({ pendingMetadata: null });
    const { payload, publicDropped } = replayablePayload(pending.payload);
    if (!hasReplayableField(payload)) {
      // Public was all there was to re-apply, and a replay never makes a broadcast public.
      this.logger?.push({
        level: "warn",
        category: "action",
        code: null,
        message: `YouTube started a new broadcast — ${PUBLIC_LEFT}`,
      });
      return;
    }
    try {
      // null means the runner dropped the replay because a newer operator action already wrote to
      // the broadcast that aired. Nothing was applied, and nothing should be said about it.
      if ((await this.replay({ ...pending, payload }, target.id)) === null) return;
      await this.adoptReplayedTarget(target.id, payload.title ?? null);
      this.logger?.push({
        level: publicDropped ? "warn" : "info",
        category: "action",
        code: null,
        message: `YouTube started a new broadcast — re-applied your metadata${payload.title ? ` (“${isolate(payload.title)}”)` : ""}${publicDropped ? `; ${PUBLIC_LEFT}` : ""}`,
      });
    } catch (err) {
      if (err instanceof ReplayRefused && this.refusedTooOften(pending)) {
        this.logger?.push({
          level: "warn",
          category: "action",
          code: null,
          message:
            "Your change was not re-applied: the app could not confirm the new broadcast is live on the same stream key — apply the preset again if the show needs it.",
        });
        return;
      }
      const mapped = mapYouTubeError(err);
      // The runner wrote nothing: the busy queue was full, the API is switched off, or this is no
      // longer the broadcast that was checked. Re-arm and let the next refresh look again; only a
      // failure YouTube answered with burns the latch.
      if (err instanceof ReplayRefused || mapped.code === "BUSY_TRY_AGAIN" || mapped.code === "SERVICE_DISABLED") {
        // Only if nothing newer was latched while we were away. An action that ran meanwhile
        // arms its own latch describing the operator's current intent; writing the pre-failure
        // payload back over it would revert their edit on the next refresh.
        if (!this.snapshot().pendingMetadata) await this.writeCache({ pendingMetadata: pending });
        return;
      }
      this.logger?.push({
        level: "warn",
        category: categoryForCode(mapped.code),
        code: mapped.code,
        message: `Could not re-apply your metadata to the new broadcast: ${mapped.message}`,
      });
    }
  }

  /** Counts a refusal of this latch, and says whether it was the last one allowed. */
  private refusedTooOften({ capturedAt }: PendingMetadata): boolean {
    const count = this.refusals.capturedAt === capturedAt ? this.refusals.count + 1 : 1;
    this.refusals = { capturedAt, count };
    return count >= MAX_REPLAY_REFUSALS;
  }

  /**
   * Drops a go-live latch or undo point whose broadcast YouTube no longer has (review item 6).
   *
   * The runner refuses both for a broadcast this process deleted (noteDeleted), but that set lives
   * in memory: after a restart, a delete whose store write failed, or a broadcast deleted in
   * Studio, leaves a latch that would put its title on the next broadcast YouTube starts on its
   * key. So a refresh that read both lists *to the end* looks for the broadcasts they name; one in
   * neither list is then asked about by id (one unit, and only when something is missing), because
   * a completed broadcast is in neither list too, and the lists can briefly lose a broadcast at the
   * go-live handover. Only one the by-id read does not return is gone. Nothing is dropped on a list
   * cut short, a list not read (something live: the upcoming list is skipped) or a read that fails.
   */
  private async forgetGone(lists: ListsRead): Promise<void> {
    if (lists.active === null || lists.upcoming === null) return;
    if (!lists.complete.active || !lists.complete.upcoming) return;
    const c = this.snapshot();
    const listed = new Set([...lists.active, ...lists.upcoming].map((b) => b.id));
    const missing = [
      ...new Set(
        // A spent undo point is not worth a YouTube read to check (see actionRunner.spendUndoPoint).
        [c.pendingMetadata?.targetId, c.undoSnapshot?.spent ? undefined : c.undoSnapshot?.targetId].filter(
          (id): id is string => !!id && !listed.has(id) && !this.stillOnYouTube.has(id),
        ),
      ),
    ];
    if (missing.length === 0) return;
    let found: Set<string>;
    try {
      const res = await this.yt.liveBroadcasts.list({ part: ["id", "status"], id: missing, maxResults: missing.length });
      found = new Set((res.data.items ?? []).map((b) => b.id ?? ""));
    } catch (err) {
      console.warn("[stateCache] could not check what the latch or undo point names:", err);
      return;
    }
    for (const id of found) this.stillOnYouTube.add(id);
    const gone = new Set(missing.filter((id) => !found.has(id)));
    if (gone.size === 0) return;
    const latched = gone.has(c.pendingMetadata?.targetId ?? "");
    const undoPoint = !c.undoSnapshot?.spent && gone.has(c.undoSnapshot?.targetId ?? "");
    await this.store.update((s) => {
      if (gone.has(s.cache.pendingMetadata?.targetId ?? "")) s.cache.pendingMetadata = null;
      if (gone.has(s.cache.undoSnapshot?.targetId ?? "")) s.cache.undoSnapshot = null;
    });
    const what = [latched ? "the title waiting to land" : null, undoPoint ? "Undo" : null].filter(Boolean).join(" and ");
    this.logger?.push({
      level: "info",
      category: "system",
      code: null,
      message: `Cleared ${what}: the broadcast they were for is no longer on YouTube.`,
    });
  }

  /**
   * Stamps `airedAt` on this app's records for broadcasts this refresh saw on air or finished (the
   * active list and the target it read by id), so "the next broadcast prepared" moves on as the
   * show starts rather than when the sweep next runs, which is only on a retire or a prepare
   * (review 2 of #118, item 1). The stamp persists, and is the sweep's own reading (`airedAtOf`),
   * so the next sweep agrees with it. Costs no call: these are reads the refresh already made.
   */
  private async noteAired(seen: youtube_v3.Schema$LiveBroadcast[]): Promise<void> {
    const aired = new Map<string, string>();
    for (const b of seen) {
      const at = b.id ? airedAtOf(b) : null;
      if (b.id && at) aired.set(b.id, at);
    }
    if (aired.size === 0) return;
    const fresh = (r: { id: string; airedAt: string | null }) => r.airedAt === null && aired.has(r.id);
    if (!this.store.get().preparedBroadcasts.some(fresh)) return;
    await this.store.update((s) => {
      s.preparedBroadcasts = s.preparedBroadcasts.map((r) => (fresh(r) ? { ...r, airedAt: aired.get(r.id)! } : r));
    });
  }

  /**
   * Keeps the latch on the key its broadcast is bound to: re-bound in Studio before the show, the
   * broadcast YouTube auto-starts is on the new key. Changes the key only, inside the update, so a
   * newer latch written meanwhile keeps its own payload.
   */
  private async followLatchedKey(target: OnAir): Promise<void> {
    const isBehind = (p: CacheState["pendingMetadata"]): p is PendingMetadata =>
      !!p && !target.isLive && p.targetId === target.id && p.boundStreamId !== target.boundStreamId;
    if (!target.boundStreamId || !isBehind(this.snapshot().pendingMetadata)) return;
    await this.store.update((s) => {
      if (isBehind(s.cache.pendingMetadata)) s.cache.pendingMetadata.boundStreamId = target.boundStreamId;
    });
  }

  /**
   * Moves the active preset onto the broadcast a replay just landed on, so later refreshes can go
   * back to reconciling it. Without this the preset would name a broadcast that is no longer the
   * target and stay lit forever, immune to the outside-edit check that is the whole point of
   * reconcileActivePreset.
   *
   * The replayed title is what is on air now: if it is not what the preset wrote (the latch
   * carried an ad-hoc edit, or no title at all), the preset is genuinely off air and drops.
   */
  private async adoptReplayedTarget(targetId: string, title: string | null): Promise<void> {
    const c = this.snapshot();
    if (!c.activePresetId || c.activePresetTitle === null) return;
    if (c.activePresetTitle.trim() !== (title ?? "").trim()) {
      await this.setActivePreset(null);
      return;
    }
    await this.setActivePreset(c.activePresetId, c.activePresetTitle, targetId);
  }

  /**
   * "Will anything air?" from the lists this refresh read (PRD-18). The keys are not read, so the
   * operator's default key is taken as stated. Leftovers are judged against the ownership record,
   * because only it knows which broadcasts this app made. Null when resolution read nothing.
   */
  private airFrom(lists: ListsRead): AirSnapshot | null {
    if (lists.active === null) return null;
    const state = this.store.get();
    return listWhatWillAir({
      active: lists.active,
      upcoming: lists.upcoming,
      streams: null,
      defaultStreamBoundId: state.defaults.defaultStreamBoundId,
      appCreatedIds: new Set(state.preparedBroadcasts.map((p) => p.id)),
    }).air;
  }

  /**
   * Whether a latched intent will actually be replayed onto `target`: it is live now, and it is
   * the broadcast the latch is for (replaysOnto). Shared with runRefresh, which has to know a
   * replay is coming *before* it reconciles the active preset.
   */
  private replayEligible(previous: CacheState, target: OnAir): boolean {
    const pending = previous.pendingMetadata;
    if (!pending || !this.replay) return false;
    return target.isLive && replaysOnto(pending, target.id, target.boundStreamId);
  }

  /**
   * The active preset as reported to Companion and the dashboard: only while the broadcast it was
   * written to is the target, or a replay is about to carry it to the one that is. The record
   * itself is kept through a target switch (see reconcileActivePreset), so reporting it as it
   * stands would light the preset over a test broadcast that never had it.
   *
   * With no target in sight — the list is briefly empty at the go-live handover — an armed latch
   * is still about to carry it.
   */
  activePresetId(): string | null {
    const c = this.snapshot();
    if (c.activePresetTargetId === null || c.activePresetTargetId === c.status.broadcastId) return c.activePresetId;
    const pending = c.pendingMetadata ?? this.replaying;
    if (pending?.targetId !== c.activePresetTargetId) return null;
    const carried = c.status.noTarget
      ? latchFresh(pending, Date.now())
      : replaysOnto(pending, c.status.broadcastId, this.boundStreamId);
    return carried ? c.activePresetId : null;
  }

  /**
   * Records which preset was last applied (PRD §5.4 active-preset feedback). `title` is the text
   * that preset actually wrote, kept so a later refresh can tell the preset is still what is on
   * air — see reconcileActivePreset.
   */
  async setActivePreset(
    presetId: string | null,
    title: string | null = null,
    targetId: string | null = null,
  ): Promise<void> {
    this.presetEpoch += 1;
    await this.writeCache({
      activePresetId: presetId,
      activePresetTitle: presetId ? title : null,
      activePresetTargetId: presetId ? targetId : null,
    });
  }

  /**
   * Drops the active preset when the live title no longer matches what that preset wrote.
   *
   * Every route through this app clears the active preset itself, but an edit made in YouTube
   * Studio (or the mobile app, or by a second operator) never reaches them — the preset key on
   * Companion stayed lit, and the slug image kept naming a preset that was no longer on air.
   * Returns the patch to fold into the caller's cache write rather than writing itself, so the
   * refresh still lands in a single store update.
   *
   * `epoch` is the preset generation observed before the refresh's GET. A refresh that started
   * before a preset was applied is carrying a title from before that write; comparing it would
   * clear the preset the operator just pressed, and — unlike the equally stale `status` in the
   * same patch — nothing later puts it back. A newer generation means "not my business, skip".
   *
   * `targetId` is the broadcast the title was read from. A different broadcast is not an outside
   * edit — it is a target switch, and the only thing that can say whether the preset survived it
   * is the pending replay (see adoptReplayedTarget). Only a title read from the very broadcast
   * the preset wrote to is evidence about that preset.
   */
  private reconcileActivePreset(
    title: string | null,
    epoch: number,
    targetId: string | null,
  ): Partial<CacheState> {
    if (epoch !== this.presetEpoch) return {};
    const c = this.snapshot();
    if (!c.activePresetId || c.activePresetTitle === null) return {};
    if (c.activePresetTargetId !== null && c.activePresetTargetId !== targetId) return {};
    // Trimmed on both sides: YouTube normalizes what it stores, so a title that came back with
    // surrounding whitespace stripped is the same title, not an edit made elsewhere.
    if (c.activePresetTitle.trim() === (title ?? "").trim()) return {};
    return { activePresetId: null, activePresetTitle: null, activePresetTargetId: null };
  }

  /**
   * Stores the pre-change metadata so the last action can be undone. A new point is for the last
   * change, so the note of a press Undo cannot take back (`lastPressElsewhere`) ends with it. A
   * spent point is the old one, used: the note stays.
   */
  async setUndoSnapshot(snapshot: CacheState["undoSnapshot"]): Promise<void> {
    await this.writeCache({ undoSnapshot: snapshot, ...(snapshot && !snapshot.spent ? { lastPressElsewhere: null } : {}) });
  }

  /** Arms (or clears) the intent to re-apply metadata onto whatever broadcast goes live next. */
  async setPendingMetadata(pending: CacheState["pendingMetadata"]): Promise<void> {
    await this.writeCache({ pendingMetadata: pending });
  }

  /**
   * Wires the replay callback after construction. The runner needs the cache and the cache needs
   * the runner, so the cycle is broken here rather than in either constructor.
   */
  setReplayHandler(replay: (pending: PendingMetadata, targetId: string) => Promise<unknown>): void {
    this.replay = replay;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.scheduleNext();
    // Kick off an immediate refresh so the cache is warm shortly after boot.
    void this.refresh();
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /**
   * How long until the next poll, from the current snapshot. Public so the dashboard and tests
   * can see the cadence the timer is about to use without waiting for it to fire.
   */
  nextPollIntervalMs(): number {
    return pollIntervalMs(this.cadenceInput());
  }

  private cadenceInput(): CadenceInput {
    return {
      cache: this.snapshot(),
      apiEnabled: this.store.get().service.apiEnabled,
      normalIntervalMs: this.opts.refreshIntervalMs,
      now: Date.now(),
    };
  }

  /**
   * One tick of the poll loop: a cheap probe while a go-live is plausible, a full refresh
   * otherwise. Separated from the timer so the choice can be tested without waiting on one.
   */
  async pollOnce(): Promise<void> {
    if (!isFastWindow(this.cadenceInput())) return this.refresh();
    // The full refresh still runs on its normal interval — a probe is an extra look between
    // them, never a replacement for one. See lastFullRefreshStartedAt.
    if (Date.now() - this.lastFullRefreshStartedAt >= this.opts.refreshIntervalMs) {
      return this.refresh();
    }
    return this.probe();
  }

  /**
   * The fast tick. Asks one question — is anything active? — for 1 quota unit, against the 3–4 a
   * full refresh costs. A non-empty answer hands off to refresh(), which resolves the target
   * properly and drives PRD-12's replay; there is deliberately no targeting logic here.
   */
  private async probe(): Promise<void> {
    // The kill switch is already part of the cadence predicate, but probe() is reachable on its
    // own and "API off" must mean no YouTube call from any path.
    if (!this.store.get().service.apiEnabled) return;
    // A refresh already running asks a strictly better version of the same question. Probing
    // alongside it would spend a unit to learn something the in-flight run is about to write.
    if (this.inFlight) return this.inFlight;
    try {
      const active = await withTimeout(
        listBroadcasts(this.yt, { broadcastStatus: "active" }),
        REFRESH_TIMEOUT_MS,
      );
      if (active.length === 0) {
        // A probe that reached YouTube is the same evidence of a working connection that a
        // refresh is. Without this, health could only degrade for the whole fast window: one
        // blip would escalate to `offline` six times faster (failures now accrue every 10s) and
        // stay red until the window expired.
        await this.recordSuccess();
        return;
      }
    } catch (err) {
      // Same treatment as a failed refresh: the probe is a real API call, and a probe that
      // cannot reach YouTube is the same evidence about the connection that a refresh would be.
      await this.recordFailure(err);
      return;
    }
    await this.refresh();
  }

  /** Re-arms the single poll timer with the interval the current state calls for. */
  private scheduleNext(): void {
    if (!this.running) return;
    // Clear first: a stop()/start() cycle while a tick is awaiting an API call would otherwise
    // leave the old chain armed alongside the new one, doubling the poll rate for good.
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tick();
    }, this.nextPollIntervalMs());
  }

  /**
   * One scheduling path: every tick re-arms exactly one timer with the freshly-computed interval,
   * rather than switching between a fast and a slow `setInterval` that could both end up running.
   */
  private async tick(): Promise<void> {
    try {
      await this.pollOnce();
    } finally {
      this.scheduleNext();
    }
  }
}

/** Every show on air in `lists`, as the press rule reads it (shared `PressFacts.lives`). */
function livesIn(lists: ListsRead): PressLive[] {
  return (lists.active ?? []).map((b) => ({ id: b.id ?? "", title: b.snippet?.title ?? null, key: b.contentDetails?.boundStreamId ?? null }));
}
