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
 * YouTube's documented reason comes first: `invalidCategoryId` (a 400 on both
 * `liveBroadcasts.insert` and `.update`), or any error located at `snippet.categoryId`. Read off
 * the details `mapYouTubeError` carries on the AppError, so it works the same on a raw error and
 * on one `writeBroadcast` already mapped, and decides even if the refusal ever arrives on a 403,
 * which maps to a sign-in failure. The message text is the backup, for a field YouTube does not
 * know yet ("Unknown name categoryId"), which carries no such reason; it is trusted only on a
 * refusal that maps to YOUTUBE_ERROR, never on an auth or quota one. Anything else (a past start
 * time, an auth failure, a full channel) is not a reason to retry.
 */
export function isCategoryRefusal(err: unknown): boolean {
  const mapped = mapYouTubeError(err);
  if (mapped.youtubeErrors.some((e) => e.reason === "invalidCategoryId" || /categoryId/i.test(e.location ?? ""))) {
    return true;
  }
  return mapped.code === "YOUTUBE_ERROR" && /categor/i.test(mapped.message);
}

/**
 * The resource without `snippet.categoryId`, taken out of both sides of a write so the guard
 * (which refuses any field `current` has and `next` lacks) does not stop it.
 *
 * Safe to omit, which most fields are not: the `liveBroadcasts.update` reference
 * (developers.google.com/youtube/v3/live/docs/liveBroadcasts/update, request body, `snippet`)
 * says, word for word: "Requires snippet.scheduledStartTime; omitted title, description,
 * categoryId, and scheduledEndTime values preserve their existing values." The field arrived in
 * the 2026-08-17 revision: "The liveBroadcast resource's new snippet.categoryId property lets you
 * set, update, and retrieve the video category associated with a live broadcast."
 */
function withoutCategory(resource: BroadcastResource): BroadcastResource {
  const { categoryId: _dropped, ...snippet } = (resource.snippet ?? {}) as SnippetWithCategory;
  return { ...resource, snippet };
}

/** What a caller that reports its own spend, or its own partial landing, wants to hear. */
export interface CategoryWriteHooks {
  /**
   * Called immediately before each YouTube call, with its method: calls actually made, as the
   * quota tracker counts them, never one a guard or an earlier failure stopped.
   */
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
  const update = () => spend("liveBroadcasts.update");
  if (categoryId === null) {
    // No category asked for, so none is sent. The GET's value is not trusted yet: a broadcast
    // made before PRD-18 may report YouTube's default while the video holds the real category,
    // and echoing it back could overwrite that. An omitted `snippet.categoryId` keeps its existing
    // value (the reference's words are quoted at `withoutCategory`). The guard compares against
    // `current`, so the field leaves both sides of the check, exactly as the retry below does.
    await writeBroadcast(yt, withoutCategory(current), withoutCategory(next), update);
    hooks.onBroadcastWritten?.(false);
    return null;
  }
  const withCategory: BroadcastResource = { ...next, snippet: { ...(next.snippet ?? {}), categoryId } };
  let answer: youtube_v3.Schema$LiveBroadcast | null;
  try {
    answer = await writeBroadcast(yt, current, withCategory, update);
  } catch (err) {
    if (!isCategoryRefusal(err)) throw err;
    // The refused write changed nothing. The retry carries no category field at all: `next`
    // still holds the one the GET returned, and sending the field YouTube just refused would be
    // refused the same way, taking the title down with it. An omitted `snippet.categoryId` keeps
    // its existing value (quoted at `withoutCategory`), and the video write below sets it.
    // The guard compares against `current`, so the field leaves both sides of the check.
    await writeBroadcast(yt, withoutCategory(current), withoutCategory(next), update);
    answer = null;
  }
  const landed = categoryOf(answer) === categoryId;
  hooks.onBroadcastWritten?.(landed);
  if (landed) return "broadcast";
  const id = (current.id as string | null | undefined) ?? null;
  if (!id) throw new AppError("NO_TARGET_FOUND", "Resolved broadcast has no id");
  const before = await setVideoCategory(yt, id, categoryId, spend);
  hooks.onVideoCategoryReplaced?.(before);
  return "video";
}

/**
 * The fallback: category on the video resource. A read-modify-write on the video snippet, because
 * `videos.update` deletes any snippet field the body omits — and the title is one of them.
 *
 * Costs a `videos.list` (1) and a `videos.update` (50), each reported to `spend` just before it
 * is made. Written once here; it used to be three copies, one per caller.
 *
 * Returns the category the read found — the one this write replaced — or null when the video
 * reported none. Undo keeps it, so remembering the old category costs no read of its own.
 */
export async function setVideoCategory(
  yt: youtube_v3.Youtube,
  videoId: string,
  categoryId: string,
  spend: (method: QuotaMethod) => void = () => {},
): Promise<string | null> {
  try {
    spend("videos.list");
    const res = await yt.videos.list({ part: ["snippet"], id: [videoId] });
    const video = res.data.items?.[0];
    const snippet = video?.snippet;
    if (!snippet) throw new AppError("NO_TARGET_FOUND", `Video ${videoId} not found`);
    const before = categoryOf(video);
    snippet.categoryId = categoryId;
    spend("videos.update");
    await yt.videos.update({ part: ["snippet"], requestBody: { id: videoId, snippet } });
    return before;
  } catch (err) {
    throw mapYouTubeError(err);
  }
}
