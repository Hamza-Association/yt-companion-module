import type { DefaultSettings, Preset, PrivacyStatus } from "../storage/schema.js";

/**
 * The fields this app owns. Everything else on the YouTube broadcast/video is passed
 * through unchanged (PRD §6, Read-Modify-Write rule).
 */
export interface MetadataPayload {
  title?: string;
  description?: string;
  privacyStatus?: PrivacyStatus;
  /** Override; null/undefined => inherit app default. */
  category?: string | null;
  /** Override; null/undefined => inherit app default. */
  streamBoundId?: string | null;
}

/** Minimal shape of a YouTube liveBroadcast resource we read and mutate. */
export interface BroadcastResource {
  id?: string | null;
  snippet?: {
    title?: string | null;
    description?: string | null;
    [key: string]: unknown;
  } | null;
  status?: {
    privacyStatus?: string | null;
    [key: string]: unknown;
  } | null;
  contentDetails?: {
    boundStreamId?: string | null;
    [key: string]: unknown;
  } | null;
  [key: string]: unknown;
}

export interface ResolvedPlan {
  /**
   * The resource exactly as the GET returned it. Carried alongside the merged copy so the write
   * path can refuse a body that has lost one of its fields — `liveBroadcasts.update` deletes
   * whatever the request omits (issue 056).
   */
  original: BroadcastResource;
  /**
   * Full broadcast object to PUT back via liveBroadcasts.update. All non-owned fields
   * (thumbnail, game id, etc.) are preserved from the GET.
   */
  broadcast: BroadcastResource;
  /**
   * The categoryId to set — on the broadcast's `snippet.categoryId`, with `videos.update` as the
   * fallback (PRD-18, `youtube/category.ts`) — or null to leave untouched.
   */
  categoryId: string | null;
  /** The stream to bind (liveBroadcasts.bind streamId), or null to leave untouched. */
  streamBoundId: string | null;
}

/**
 * Turn a preset into a metadata payload. A preset that keeps the broadcast's key names none, even
 * if a key is stored beside it; the caller also skips the default key (runPreset).
 */
export function presetToPayload(preset: Preset): MetadataPayload {
  return {
    title: preset.title,
    description: preset.description,
    privacyStatus: preset.privacyStatus,
    category: preset.category,
    streamBoundId: preset.keepStream ? undefined : preset.streamBoundId,
  };
}

/**
 * The key a preset gives a broadcast it is about to create (prepare, prepare-and-go, Schedule), or
 * null to fall back to the default key. A new broadcast has no key to keep, so a preset that keeps
 * the broadcast's key gives none and the default key is used, as for a preset with no key.
 */
export function presetKeyForNew(preset: Pick<Preset, "keepStream" | "streamBoundId"> | null | undefined): string | null {
  if (!preset || preset.keepStream) return null;
  return preset.streamBoundId;
}

/**
 * Field resolution order (PRD §3.3). Starts from the live GET, overlays owned fields,
 * and resolves category/streamBoundId as override -> app default -> leave untouched.
 *
 * `current` is deep-cloned so the input GET object is never mutated.
 */
export function resolve(
  current: BroadcastResource,
  payload: MetadataPayload,
  /** Only the two fields an update falls back to: the default privacy is for new broadcasts only. */
  defaults: Pick<DefaultSettings, "defaultCategory" | "defaultStreamBoundId">,
): ResolvedPlan {
  const broadcast: BroadcastResource = structuredClone(current);

  // 4. Overlay title / description / privacyStatus from the payload (preset or ad-hoc).
  broadcast.snippet = broadcast.snippet ?? {};
  broadcast.status = broadcast.status ?? {};
  if (payload.title !== undefined) broadcast.snippet.title = payload.title;
  if (payload.description !== undefined) broadcast.snippet.description = payload.description;
  if (payload.privacyStatus !== undefined) broadcast.status.privacyStatus = payload.privacyStatus;

  // 2. category = preset override -> app default -> leave untouched.
  const categoryId = firstDefined(payload.category, defaults.defaultCategory);
  // 3. streamBoundId = preset override -> app default -> leave untouched.
  const streamBoundId = firstDefined(payload.streamBoundId, defaults.defaultStreamBoundId);

  return { original: current, broadcast, categoryId, streamBoundId };
}

/** Returns the first non-null/non-undefined value, or null if none. */
function firstDefined(...values: Array<string | null | undefined>): string | null {
  for (const value of values) {
    if (value !== null && value !== undefined) return value;
  }
  return null;
}
