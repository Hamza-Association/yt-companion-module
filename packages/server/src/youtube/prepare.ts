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
import { STREAM_TAB_WARNING } from "@app/shared";
import type { PreparedBroadcast, PrivacyStatus } from "../storage/schema.js";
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
    },
  };
}

/**
 * The insert, with the category retried away if YouTube refuses that one field. A refused insert
 * created nothing, so the retry cannot put a second broadcast on the channel; any other refusal is
 * thrown as it came, mapped.
 */
async function insertBroadcast(
  yt: youtube_v3.Youtube,
  input: PrepareInput,
  spend: (units: number) => void,
): Promise<youtube_v3.Schema$LiveBroadcast> {
  const insert = async (body: youtube_v3.Schema$LiveBroadcast) => {
    spend(QUOTA_COST["liveBroadcasts.insert"]);
    return (
      await yt.liveBroadcasts.insert({
        part: ["snippet", "status", "contentDetails"],
        requestBody: body,
      })
    ).data;
  };
  try {
    return await insert(buildInsertBody(input));
  } catch (err) {
    if (input.categoryId === null || !isCategoryRefusal(err)) throw err;
    return insert(buildInsertBody({ ...input, categoryId: null }));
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
  try {
    created = await insertBroadcast(yt, input, spend);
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
    const next = refusedAgainByEdit(err)
      ? `Edit on the Broadcasts page makes the same request and would be refused the same way, so ` +
        `attach the key in YouTube Studio instead (Live Control Room, Manage tab, then this broadcast). ` +
        `${STREAM_TAB_WARNING} Or delete it on the Broadcasts page and try again`
      : `Attach its key with Edit on the Broadcasts page, or delete it there and try again`;
    return {
      broadcast: record,
      warning:
        `The broadcast exists, but the ingestion key could not be bound to it ` +
        `(${mapYouTubeError(err).message}). ${next} — do not press create a second time, that makes a duplicate.`,
      quotaUnits,
    };
  }

  const bound: PreparedBroadcast = { ...record, streamId: input.streamId };
  await opts.onRecord?.(bound);

  // Landed at insert when YouTube's answer carries it; otherwise the video write sets it.
  if (input.categoryId !== null && categoryOf(created) !== input.categoryId) {
    try {
      spend(QUOTA_COST["videos.list"] + QUOTA_COST["videos.update"]);
      await setVideoCategory(yt, id, input.categoryId);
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
        quotaUnits,
      };
    }
  }

  return { broadcast: bound, warning: null, quotaUnits };
}

/**
 * Whether Edit on the Broadcasts page, which makes the same YouTube call, would be refused the
 * same way. A 4xx refusal is about the request or the channel (a key YouTube does not know, a bind
 * it does not allow, a category it rejects, a channel it will not let stream) and repeats. A 5xx,
 * a dropped connection, the day's quota running out or a lapsed sign-in can pass, so Edit is the
 * right next step for those.
 */
function refusedAgainByEdit(err: unknown): boolean {
  const mapped = mapYouTubeError(err);
  if (mapped.code === "YOUTUBE_QUOTA_EXCEEDED") return false;
  if (mapped.code === "LIVE_NOT_ELIGIBLE" || mapped.code === "BROADCAST_STATE_LOCKED") return true;
  // Read by reason on a raw error, by its text once mapped: `setVideoCategory` maps its own.
  if (isCategoryRefusal(err)) return true;
  const raw = err as { response?: { status?: number }; status?: number; code?: number | string } | null;
  const status = Number(raw?.response?.status ?? raw?.status ?? raw?.code);
  // Already mapped, the status is gone. A sign-in refusal right after the insert and bind went
  // through with the same token is a 403 on this video (forbidden), not a lapsed sign-in.
  if (Number.isNaN(status)) return mapped.code === "YOUTUBE_AUTH_ERROR";
  return status >= 400 && status < 500 && status !== 401;
}
