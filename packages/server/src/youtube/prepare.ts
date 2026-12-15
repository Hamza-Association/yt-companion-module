/**
 * Preparing a broadcast ahead of time (PRD-16 §2, issue 062).
 *
 * The operator's actual ask: make tonight's broadcast now, get its link out to the audience, and
 * have the title right on the *first* frame instead of corrected a few seconds after air. That is
 * two YouTube calls in a fixed order, and every one of them is a decision:
 *
 *   1. `liveBroadcasts.insert` — with the metadata in the insert body, category included (PRD-18).
 *      Not inserted blank and patched afterwards: a patch is a second write that can fail on its
 *      own, and the window between the two is exactly the window where a placeholder title is
 *      what the audience sees.
 *   2. `liveBroadcasts.bind` — to the **existing** reusable key, the one OBS already holds.
 *      Creating a stream here would mean re-pasting a key into OBS before every show, which is
 *      the chore this whole feature exists to remove. Nothing in this module creates a stream.
 *
 * A third call, `videos.update`, happens only when YouTube's answer to the insert does not carry
 * the category asked for — the fallback `category.ts` explains.
 *
 * Cost: 1 unit for the insert and 1 for the bind; 51 more only when the category falls back.
 */
import type { youtube_v3 } from "googleapis";
import { STREAM_TAB_WARNING, STREAM_TAB_WARNING_RIDING } from "@app/shared";
import type { LatencyPreference, PreparedBroadcast, PrivacyStatus } from "../storage/schema.js";
import { AppError } from "../core/errors.js";
import { QUOTA_COST } from "../core/quota.js";
import { mapYouTubeError } from "./client.js";
import { categoryOf, isCategoryRefusal, setVideoCategory, type SnippetWithCategory } from "./category.js";

/** Everything the insert needs, already resolved — presets, defaults and templates are the caller's job. */
export interface PrepareInput {
  title: string;
  description: string;
  privacyStatus: PrivacyStatus;
  /** ISO-8601. YouTube requires a scheduled start on every inserted broadcast. */
  scheduledStartTime: string;
  /** The existing key to bind. Required: an unbound broadcast is not a prepared one. */
  streamId: string;
  /** Resolved category, or null to leave YouTube's default alone. */
  categoryId: string | null;
  /** The preset this came from, recorded for the operator's benefit. Null for an ad-hoc payload. */
  presetId: string | null;
  /**
   * The latency to ask YouTube for (Settings → New broadcasts), or null to send none and leave
   * YouTube's own default. Optional so a caller from before the setting sends none.
   */
  latencyPreference?: LatencyPreference | null;
}

export interface PrepareOptions {
  /** ISO timestamp for the ownership record; injected so tests are not clock-dependent. */
  now: string;
  /**
   * Upserts the ownership record by id. Called the moment the broadcast exists on YouTube —
   * **before** the bind — and again once the bind has actually landed.
   *
   * The ownership record is the only thing that ever makes a broadcast a cleanup candidate
   * (issue 064) — no API field distinguishes one this app made from one a human made in Studio.
   * A bind that fails after a successful insert would otherwise leave a broadcast on the channel
   * that nothing may ever delete, and those accumulate until `insert` itself starts failing with
   * `limitExceeded` on the night it matters most. It is written with `streamId: null` because at
   * that point no key is bound, and the schema means that field literally.
   */
  onRecord?: (record: PreparedBroadcast) => Promise<void>;
}

/**
 * The broadcast, plus whatever did not land after it already existed.
 *
 * A bind or category write that fails is *not* an error the caller may throw away: the broadcast
 * is on the channel with a public link, and an operator told only "it failed" presses again and
 * puts a second one there. So the id and the watch URL always come back, and the part that did
 * not happen is said in words next to them.
 */
export interface PrepareResult {
  broadcast: PreparedBroadcast;
  /** What still needs doing by hand, or null when the whole preparation landed. */
  warning: string | null;
  /**
   * Information about a preparation that did land whole, or null: today only that YouTube would
   * not take the latency in Settings, so the broadcast uses its own. Kept apart from `warning`,
   * which callers (the module's PREPARE_INCOMPLETE, the Schedule form) read as "half made".
   */
  notice: string | null;
  /** What the calls this preparation made cost, from YouTube's per-method quota table. */
  quotaUnits: number;
}

/** The public link, ready to copy the moment the broadcast exists. */
export function watchUrlFor(id: string): string {
  return `https://www.youtube.com/watch?v=${id}`;
}

/**
 * The insert body. Split out from the call so the one thing that matters here — that the
 * operator's own metadata is *in* the creating request — is assertable without a fake client.
 */
export function buildInsertBody(input: PrepareInput): youtube_v3.Schema$LiveBroadcast {
  const snippet: SnippetWithCategory = {
    title: input.title,
    description: input.description,
    scheduledStartTime: input.scheduledStartTime,
  };
  // Left out entirely when none was resolved, so YouTube's own default applies — sending null
  // would be a value, and not one anybody chose.
  if (input.categoryId !== null) snippet.categoryId = input.categoryId;
  return {
    snippet,
    status: {
      privacyStatus: input.privacyStatus,
      // YouTube rejects an insert that does not declare this. False is the honest answer for a
      // church/venue stream and the only one this app has ever needed; it is stated rather than
      // left to a default so the refusal cannot appear on the operator's first press.
      selfDeclaredMadeForKids: false,
    },
    contentDetails: {
      // The pair that makes the encoder the only thing the operator has to start. Set at insert
      // because PRD-13's whole finding was that a broadcast without them waits for a human press
      // in Studio, which is the trip this feature removes.
      enableAutoStart: true,
      enableAutoStop: true,
      // Off, as OBS's own YouTube integration inserts, and as Test 4's airing broadcasts were
      // (PRD-18). With it on, YouTube documents a `testing` stage before `live`; auto-start
      // happened to cope with that in Test 3, but nothing promises it always will.
      monitorStream: { enableMonitorStream: false },
      // Only when Settings names one. Left out, YouTube's own default applies, as it did before the
      // setting. Sent at insert only: YouTube refuses a change once testing or live starts, and
      // nothing here changes a broadcast that already exists.
      ...(input.latencyPreference ? { latencyPreference: input.latencyPreference } : {}),
    },
  };
}

/** The latency setting in the operator's words, for the notice when YouTube would not take it. */
const LATENCY_WORD: Record<LatencyPreference, string> = { normal: "Normal", low: "Low", ultraLow: "Ultra-low" };

/**
 * True when YouTube refused an insert because of the latency asked for: its documented reason,
 * `invalidLatencyPreferenceOptions` ("not all settings are supported with the chosen latency
 * preference", liveBroadcasts.insert on YouTube's errors page), or an error located at the field.
 * The message text is the backup, trusted only on a refusal that maps to YOUTUBE_ERROR.
 */
export function isLatencyRefusal(err: unknown): boolean {
  const mapped = mapYouTubeError(err);
  // A refusal of the request is a 4xx (YouTube documents 400). A server fault or a dropped
  // connection says nothing about the setting, and retrying without it would drop the operator's
  // choice for nothing.
  if (mapped.status === null || mapped.status < 400 || mapped.status > 499) return false;
  if (mapped.youtubeErrors.some((e) => e.reason === "invalidLatencyPreferenceOptions" || /latencyPreference/i.test(e.location ?? ""))) {
    return true;
  }
  return mapped.code === "YOUTUBE_ERROR" && /latency/i.test(mapped.message);
}

/** Said beside the result when the broadcast was made without the latency Settings asked for. */
export function latencyDroppedNote(latency: LatencyPreference): string {
  return `YouTube would not take the latency set in Settings (${LATENCY_WORD[latency]}), so this broadcast uses YouTube's own. Change it in Settings → New broadcasts if this keeps happening.`;
}

/**
 * The insert, with the category or the latency retried away if YouTube refuses that one field. A
 * refused insert created nothing, so a retry cannot put a second broadcast on the channel; any
 * other refusal is thrown as it came, mapped. The latency is a preference: tonight's broadcast
 * matters more than its delay, so a refused one is dropped and said, never a reason to fail.
 */
async function insertBroadcast(
  yt: youtube_v3.Youtube,
  input: PrepareInput,
  spend: (units: number) => void,
): Promise<{ created: youtube_v3.Schema$LiveBroadcast; latencyDropped: boolean }> {
  const insert = async (body: youtube_v3.Schema$LiveBroadcast) => {
    spend(QUOTA_COST["liveBroadcasts.insert"]);
    return (
      await yt.liveBroadcasts.insert({
        part: ["snippet", "status", "contentDetails"],
        requestBody: body,
      })
    ).data;
  };
  let attempt = input;
  let latencyDropped = false;
  // Each retry takes one field away, so this ends after at most three inserts.
  for (;;) {
    try {
      return { created: await insert(buildInsertBody(attempt)), latencyDropped };
    } catch (err) {
      if (attempt.latencyPreference && isLatencyRefusal(err)) {
        attempt = { ...attempt, latencyPreference: null };
        latencyDropped = true;
        continue;
      }
      if (attempt.categoryId !== null && isCategoryRefusal(err)) {
        attempt = { ...attempt, categoryId: null };
        continue;
      }
      throw err;
    }
  }
}

/** Inserts the broadcast, binds it to the existing key, and sets the category if there is one. */
export async function prepareBroadcast(
  yt: youtube_v3.Youtube,
  input: PrepareInput,
  opts: PrepareOptions,
): Promise<PrepareResult> {
  // Counted call by call, the way the quota tracker counts them, so the cost the reply states is
  // what this press spent — including a category fallback, which is the 51 units of it.
  let quotaUnits = 0;
  const spend = (units: number) => {
    quotaUnits += units;
  };
  let created: youtube_v3.Schema$LiveBroadcast;
  let latencyNote: string | null = null;
  try {
    const inserted = await insertBroadcast(yt, input, spend);
    created = inserted.created;
    if (inserted.latencyDropped && input.latencyPreference) latencyNote = latencyDroppedNote(input.latencyPreference);
  } catch (err) {
    // mapYouTubeError names the eligibility refusals before the 403 family, so an ineligible
    // channel arrives at the caller as LIVE_NOT_ELIGIBLE — riding mode — and not as a login
    // problem no reconnect can fix (issue 061).
    throw mapYouTubeError(err);
  }

  const id = created.id;
  if (!id) {
    throw new AppError(
      "YOUTUBE_ERROR",
      "YouTube accepted the broadcast but returned no id, so there is nothing to bind or share.",
    );
  }

  const record: PreparedBroadcast = {
    id,
    title: input.title,
    privacyStatus: input.privacyStatus,
    scheduledStartTime: input.scheduledStartTime,
    // Null until the bind lands: the field says which key is bound, and claiming one that is not
    // would make an unfeedable broadcast look ready in every list that reads this record.
    streamId: null,
    watchUrl: watchUrlFor(id),
    createdAt: opts.now,
    presetId: input.presetId,
    // Never aired, never retired — a broadcast that was made a moment ago. The three fields the
    // cleanup sweep reads (issue 064) are stated here so a fresh record is a complete one.
    airedAt: null,
    retiredAt: null,
    retiredReason: null,
    // The key this press asked for, kept apart from `streamId` (the key that landed), so the
    // prepared readout can tell a bind that went elsewhere from a broadcast made for another key.
    intendedStreamId: input.streamId,
  };
  await opts.onRecord?.(record);

  try {
    spend(QUOTA_COST["liveBroadcasts.bind"]);
    await yt.liveBroadcasts.bind({
      part: ["id", "contentDetails", "status"],
      id,
      streamId: input.streamId,
    });
  } catch (err) {
    // The category is set after the bind, so a failed bind leaves it unset too when the insert's
    // answer did not carry it. Said, or the operator fixes the key in Studio and goes live on
    // YouTube's default category.
    const categoryMissing = input.categoryId !== null && categoryOf(created) !== input.categoryId;
    return {
      broadcast: record,
      warning:
        `The broadcast exists, but the ingestion key could not be bound to it ` +
        `(${mapYouTubeError(err).message}).` +
        (categoryMissing
          ? ` Its category is not set either: set it in the same Edit, or in YouTube Studio under Content if Edit is refused.`
          : ``) +
        ` ${afterFailedBind(err)} — do not press create a second time, that makes a duplicate.`,
      notice: latencyNote,
      quotaUnits,
    };
  }

  const bound: PreparedBroadcast = { ...record, streamId: input.streamId };
  await opts.onRecord?.(bound);

  // Landed at insert when YouTube's answer carries it; otherwise the video write sets it.
  if (input.categoryId !== null && categoryOf(created) !== input.categoryId) {
    try {
      await setVideoCategory(yt, id, input.categoryId, (method) => spend(QUOTA_COST[method]));
    } catch (err) {
      // Studio's Content page sets a video's category without the Stream tab (YouTube Help, "Edit
      // video settings": Content, the video, SHOW MORE, Category), so no warning is owed there.
      const next = refusedAgainByEdit(err)
        ? `Edit on the Broadcasts page sets it the same way and would be refused the same way, so ` +
          `set it in YouTube Studio under Content (open the video, then Show more, then Category)`
        : `Set it with Edit on the Broadcasts page`;
      return {
        broadcast: bound,
        warning:
          `The broadcast is created and bound, but its category could not be set ` +
          `(${mapYouTubeError(err).message}). ${next} — everything else is ready.`,
        notice: latencyNote,
        quotaUnits,
      };
    }
  }

  return { broadcast: bound, warning: null, notice: latencyNote, quotaUnits };
}

/**
 * What to do about a broadcast whose bind failed: Edit when that can work, Studio when Edit would
 * be refused the same way, and never a fresh press that would be.
 *
 * - `liveStreamNotFound`: the key itself is gone ("The stream specified by the streamId parameter
 *   does not exist", liveBroadcasts.bind on YouTube's errors page). Edit can attach another key;
 *   a fresh press uses the same one until Settings or the preset names a valid key.
 * - Riding mode: YouTube may refuse this app's deletes too, so the cleanup is Studio's Content page.
 */
function afterFailedBind(err: unknown): string {
  const mapped = mapYouTubeError(err);
  if (mapped.youtubeErrors.some((e) => e.reason === "liveStreamNotFound")) {
    return (
      `YouTube has no key with that id on this channel, so attach one it has with Edit on the ` +
      `Broadcasts page, or delete the broadcast there and press again once Settings (or the preset) ` +
      `names a valid key; pressed before that, it is refused the same way`
    );
  }
  if (!refusedAgainByEdit(mapped)) {
    return `Attach its key with Edit on the Broadcasts page, or delete it there and try again`;
  }
  // Each message carries its route and its warning whole, so the guard (studioGuard.test.ts) reads
  // them as one string.
  if (mapped.code === "LIVE_NOT_ELIGIBLE") {
    return (
      `YouTube is refusing this channel's live requests, and this app's Edit would be refused the ` +
      `same way, so attach the key in YouTube Studio instead (Live Control Room, Manage tab, then ` +
      `this broadcast). ${STREAM_TAB_WARNING_RIDING} Or delete it in YouTube Studio under Content`
    );
  }
  return (
    `Edit on the Broadcasts page makes the same request and would be refused the same way, so ` +
    `attach the key in YouTube Studio instead (Live Control Room, Manage tab, then this broadcast). ` +
    `${STREAM_TAB_WARNING} Or delete it on the Broadcasts page; a fresh press is likely refused ` +
    `the same way until the cause above is fixed`
  );
}

/** Reasons YouTube gives for "too many requests just now". They pass, whatever status carries them. */
const RATE_LIMITED = /ratelimit|quotaexceeded|dailylimitexceeded/i;

/**
 * Whether Edit on the Broadcasts page, which makes the same YouTube call, would be refused the
 * same way. One rule for the bind and the category write, read off the mapped error, which carries
 * YouTube's status and reasons (the category's error arrives already mapped).
 *
 * Repeats: a 4xx about the request or the channel (a key YouTube does not know, a bind it does not
 * allow, a category it rejects, a channel it will not let stream). Passes: a 5xx, a dropped
 * connection, a timeout (408), a rate limit (429, or a rate-limit reason on any status), the
 * day's quota, and a lapsed sign-in (401), which a reconnect fixes.
 */
function refusedAgainByEdit(err: unknown): boolean {
  const mapped = mapYouTubeError(err);
  if (mapped.code === "LIVE_NOT_ELIGIBLE" || mapped.code === "BROADCAST_STATE_LOCKED") return true;
  if (mapped.code === "YOUTUBE_QUOTA_EXCEEDED" || mapped.code === "RATE_LIMITED" || mapped.code === "NETWORK_ERROR") return false;
  if (mapped.youtubeErrors.some((e) => RATE_LIMITED.test(e.reason))) return false;
  const status = mapped.status;
  if (status === null || status === 401 || status === 408 || status === 429) return false;
  return status >= 400 && status < 500;
}
