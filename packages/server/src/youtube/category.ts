/**
 * Category on the broadcast resource, with the video write kept as a fallback (PRD-18).
 *
 * Since 2026-08-17 `liveBroadcast.snippet.categoryId` "lets you set, update, and retrieve the
 * video category associated with a live broadcast", and omitted at insert YouTube assigns
 * Entertainment. Before that, category lived only on the video resource, so this app set it with
 * a second call — `videos.update`, the one method still billed at 50 units — after every insert
 * and every apply.
 *
 * The field is documented but **not yet exercised on this channel**, so nothing here trusts it
 * blindly. Each write sends the category on the broadcast, then reads YouTube's answer: when the
 * answer carries the category asked for, it landed and the video write is skipped; when it does
 * not, the old `videos.update` path sets it exactly as before. And if YouTube refuses the request
 * *because of* the field, the write is retried without it — a refused request changed nothing, so
 * the retry cannot duplicate anything — and the video write follows. Once an operator-run,
 * unlisted live check confirms the field, the fallback can go.
 */
import type { youtube_v3 } from "googleapis";
import { AppError } from "../core/errors.js";
import type { QuotaMethod } from "../core/quota.js";
import type { BroadcastResource } from "../core/resolve.js";
import { mapYouTubeError } from "./client.js";
import { writeBroadcast } from "./broadcastWrite.js";

/** Where a category write ended up: on the broadcast, on the video (the fallback), or nowhere. */
export type CategoryLanding = "broadcast" | "video" | null;

/** googleapis' snippet type predates the field; this is the documented one. */
export type SnippetWithCategory = youtube_v3.Schema$LiveBroadcastSnippet & {
  categoryId?: string | null;
};

/** The category YouTube reports on a broadcast resource, or null when it reports none. */
export function categoryOf(resource: { snippet?: unknown } | null | undefined): string | null {
  const snippet = resource?.snippet as { categoryId?: unknown } | null | undefined;
  return typeof snippet?.categoryId === "string" && snippet.categoryId !== "" ? snippet.categoryId : null;
}

/**
 * True when YouTube refused a broadcast write because of the category field itself — an unknown
 * field on a deployment that does not have it yet, or a category it will not take.
 *
 * Read off the mapped error's message on purpose: every call site in this repo maps at the call,
 * and a 400 maps to YOUTUBE_ERROR carrying YouTube's own text, which names the field it choked on.
 * Anything else — a past start time, an auth failure, a full channel — is not a reason to retry.
 */
export function isCategoryRefusal(err: unknown): boolean {
  const mapped = mapYouTubeError(err);
  return mapped.code === "YOUTUBE_ERROR" && /categor/i.test(mapped.message);
}

/** What a caller that reports its own spend, or its own partial landing, wants to hear. */
export interface CategoryWriteHooks {
  /** Called before each YouTube call, with its method — attempts, like the quota tracker counts. */
  spend?: (method: QuotaMethod) => void;
  /**
   * Called once the broadcast write has landed, before any video fallback. A fallback that then
   * fails does not undo it, so a caller that says what was saved needs to know it happened.
   * `categoryOnBroadcast` says whether the category asked for landed with it (false when none
   * was asked for, or when the video fallback is next).
   */
  onBroadcastWritten?: (categoryOnBroadcast: boolean) => void;
  /**
   * Called once the video fallback has landed, with the category the video had before it (null
   * when it reported none). What undo keeps on a channel whose broadcast does not report one.
   */
  onVideoCategoryReplaced?: (before: string | null) => void;
}

/**
 * The guarded broadcast write (`writeBroadcast`, issue 056) with the category riding on it.
 *
 * `next` is the merged resource without any category change; `categoryId` is the category to
 * set, or null to leave whatever the GET returned. Returns where the category landed: on the
 * broadcast (1 unit), on the video (51 more), or nowhere when none was asked for.
 */
export async function writeBroadcastWithCategory(
  yt: youtube_v3.Youtube,
  current: BroadcastResource,
  next: BroadcastResource,
  categoryId: string | null,
  hooks: CategoryWriteHooks = {},
): Promise<CategoryLanding> {
  const spend = hooks.spend ?? (() => {});
  if (categoryId === null) {
    spend("liveBroadcasts.update");
    await writeBroadcast(yt, current, next);
    hooks.onBroadcastWritten?.(false);
    return null;
  }
  const withCategory: BroadcastResource = { ...next, snippet: { ...(next.snippet ?? {}), categoryId } };
  let answer: youtube_v3.Schema$LiveBroadcast | null;
  try {
    spend("liveBroadcasts.update");
    answer = await writeBroadcast(yt, current, withCategory);
  } catch (err) {
    if (!isCategoryRefusal(err)) throw err;
    // The refused write changed nothing, so this is the write exactly as it was before PRD-18.
    spend("liveBroadcasts.update");
    await writeBroadcast(yt, current, next);
    answer = null;
  }
  const landed = categoryOf(answer) === categoryId;
  hooks.onBroadcastWritten?.(landed);
  if (landed) return "broadcast";
  const id = (current.id as string | null | undefined) ?? null;
  if (!id) throw new AppError("NO_TARGET_FOUND", "Resolved broadcast has no id");
  spend("videos.list");
  spend("videos.update");
  const before = await setVideoCategory(yt, id, categoryId);
  hooks.onVideoCategoryReplaced?.(before);
  return "video";
}

/**
 * The fallback: category on the video resource. A read-modify-write on the video snippet, because
 * `videos.update` deletes any snippet field the body omits — and the title is one of them.
 *
 * Costs a `videos.list` (1) and a `videos.update` (50). Written once here; it used to be three
 * copies, one per caller.
 *
 * Returns the category the read found — the one this write replaced — or null when the video
 * reported none. Undo keeps it, so remembering the old category costs no read of its own.
 */
export async function setVideoCategory(
  yt: youtube_v3.Youtube,
  videoId: string,
  categoryId: string,
): Promise<string | null> {
  try {
    const res = await yt.videos.list({ part: ["snippet"], id: [videoId] });
    const video = res.data.items?.[0];
    const snippet = video?.snippet;
    if (!snippet) throw new AppError("NO_TARGET_FOUND", `Video ${videoId} not found`);
    const before = categoryOf(video);
    snippet.categoryId = categoryId;
    await yt.videos.update({ part: ["snippet"], requestBody: { id: videoId, snippet } });
    return before;
  } catch (err) {
    throw mapYouTubeError(err);
  }
}
