import { isolate, type BaseUrlInfo, type PressReadout } from "@app/shared";
import type { Category, DashboardState, DefaultSettings, Preset, PresetInput, PrivacyStatus, StreamInfo } from "../api.js";
import { NO_BROADCAST_HINT, pressReadoutFor } from "./decidedTarget.js";
import { buildFillUrl } from "./fillRoute.js";
import { bindingLabel, isStaleBinding } from "./streamBinding.js";
import type { Liveness } from "./liveness.js";

/**
 * The preset library's small decisions (spec 4.10, 4.11, 7.2), out of the components so they can
 * be tested: what a backup file holds, what Companion is handed, where a preset's category and key
 * come from, and when applying one has to ask first.
 */

/**
 * Said on the Presets page to anyone who may apply presets but not change them: a user on an
 * install with accounts (owner's decision, 2026-12-10). The server's refusal says the same, so a
 * write that slips past the page reads the same either way.
 */
export const PRESETS_ADMIN_ONLY = "Only an admin can change presets.";

/** Spec 4.10: the refusal for a file that is neither `{presets: [...]}` nor a bare array. */
export const NO_PRESETS_ARRAY = "File has no presets array";

/** The presets in a backup file's text, or null when it holds none (or is not JSON at all). */
export function parsePresetImport(text: string): unknown[] | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (Array.isArray(data)) return data;
  if (data && typeof data === "object" && Array.isArray((data as { presets?: unknown }).presets)) {
    return (data as { presets: unknown[] }).presets;
  }
  return null;
}

/** `presets-YYYY-MM-DD.json`, for the operator's own day. */
export function exportFileName(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `presets-${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}.json`;
}

export function countOf(n: number): string {
  return `${n} ${n === 1 ? "preset" : "presets"}`;
}

export function exportedMessage(n: number): string {
  return `Exported ${countOf(n)}`;
}

export type ImportMode = "replace" | "merge";

export function importedMessage(n: number, mode: ImportMode): string {
  return `Imported ${countOf(n)} (${mode === "replace" ? "replaced the library" : "added as copies"})`;
}

/** Spec 4.10: "Duplicate" creates "{title} (copy)", every other field as it is. */
export function duplicateOf(preset: Preset): PresetInput {
  const { id: _id, ...fields } = preset;
  return { ...fields, title: `${preset.title} (copy)` };
}

/**
 * The fill link a Companion key opens (spec 6.1, 7.1): built from the address other machines reach
 * this app on, never from the address this page happens to be open at. Null when there is no such
 * address, or it is not known yet: a `localhost` link is never offered as if it worked elsewhere.
 */
export function presetFillUrl(base: BaseUrlInfo | null, presetId: string): string | null {
  if (!base?.url) return null;
  return buildFillUrl(base.url, presetId);
}

/** The direct-API body for a Companion HTTP action (spec 7.2). */
export function presetApiBody(presetId: string): string {
  return `{ "presetId": ${JSON.stringify(presetId)} }`;
}

/** What the Companion button shows: the button label, or the id when it has none (spec 4.11). */
export function buttonLabel(preset: Pick<Preset, "id" | "slug">): { text: string; fromId: boolean } {
  const slug = preset.slug.trim();
  return slug ? { text: slug, fromId: false } : { text: preset.id, fromId: true };
}

/** A category or key as applied: its value, and whether the preset sets it or follows Settings. */
export interface SourceLine {
  value: string;
  own: boolean;
  note: string;
}

const OWN = "this preset's";
const DEFAULT = "from Settings";
const NO_DEFAULT = "no default set";
/** Neither the preset nor Settings names one, so the update leaves the broadcast's own alone. */
const UNTOUCHED = "Not changed";

export function categoryLine(
  preset: Pick<Preset, "category">,
  settings: DefaultSettings | null,
  categories: Category[],
): SourceLine {
  const name = (id: string) => categories.find((c) => c.id === id)?.title ?? `Category ${id}`;
  if (preset.category) return { value: name(preset.category), own: true, note: OWN };
  const fallback = settings?.defaultCategory ?? null;
  return fallback
    ? { value: name(fallback), own: false, note: DEFAULT }
    : { value: UNTOUCHED, own: false, note: NO_DEFAULT };
}

/** What a preset that keeps the broadcast's key says, in the editor and on its card. */
export const KEEP_LABEL = "Keep the broadcast's key";

export function streamLine(
  preset: Pick<Preset, "streamBoundId" | "keepStream">,
  settings: DefaultSettings | null,
  streams: StreamInfo[],
): SourceLine & { stale: boolean } {
  if (preset.keepStream) return { value: KEEP_LABEL, own: true, note: OWN, stale: false };
  if (preset.streamBoundId) {
    return {
      value: bindingLabel(preset.streamBoundId, streams),
      own: true,
      note: OWN,
      stale: isStaleBinding(preset.streamBoundId, streams),
    };
  }
  const fallback = settings?.defaultStreamBoundId ?? null;
  return fallback
    ? { value: bindingLabel(fallback, streams), own: false, note: DEFAULT, stale: isStaleBinding(fallback, streams) }
    : { value: UNTOUCHED, own: false, note: NO_DEFAULT, stale: false };
}

/** The select value that means "follow the default in Settings". */
export const INHERIT = "__inherit__";
/** The key select's value that means "keep the key the broadcast has" (`keepStream`). */
export const KEEP = "__keep__";

/** The editor's fields as typed: every one a string, so inputs stay controlled. */
export interface EditorForm {
  title: string;
  slug: string;
  titleFallback: string;
  description: string;
  descriptionFallback: string;
  privacyStatus: PrivacyStatus;
  category: string;
  /** A key id, {@link INHERIT} (the default key) or {@link KEEP} (the broadcast's own). */
  streamBoundId: string;
}

/**
 * A new preset opens on private (spec 4.11), inheriting the category and keeping the broadcast's
 * key. The operator starts a stream private or unlisted and presses the public key once it is live,
 * so a preset made without a second look must not put a broadcast out public. Nor move it off its
 * key: applied to a broadcast on another key (Vertical), the default key took it onto the
 * encoder's (owner's decision, 2026-12-11). A preset saved before the choice opens on Default.
 */
export function editorFormOf(preset: Preset | null): EditorForm {
  return {
    title: preset?.title ?? "",
    slug: preset?.slug ?? "",
    titleFallback: preset?.titleFallback ?? "",
    description: preset?.description ?? "",
    descriptionFallback: preset?.descriptionFallback ?? "",
    privacyStatus: preset?.privacyStatus ?? "private",
    category: preset?.category ?? INHERIT,
    streamBoundId: preset === null || preset.keepStream ? KEEP : (preset.streamBoundId ?? INHERIT),
  };
}

/**
 * What the server is sent. A blank fallback goes as none: an empty string is a fallback, and would
 * blank the whole field the moment one variable went unanswered instead of reporting it missing.
 */
export function presetInputOf(form: EditorForm): PresetInput {
  const orNull = (v: string) => (v.trim() === "" ? null : v);
  return {
    title: form.title.trim(),
    slug: form.slug.trim(),
    description: form.description,
    privacyStatus: form.privacyStatus,
    category: form.category === INHERIT ? null : form.category,
    streamBoundId: form.streamBoundId === INHERIT || form.streamBoundId === KEEP ? null : form.streamBoundId,
    keepStream: form.streamBoundId === KEEP,
    titleFallback: orNull(form.titleFallback),
    descriptionFallback: orNull(form.descriptionFallback),
  };
}

/**
 * Whether sending `privacy` asks first. Anything that sets public asks, as every other way to go
 * public does, unless the cache can vouch for where it lands: contact is live and the write goes to
 * the broadcast on air, which is already public. The cached privacy alone is not enough: it can be a
 * minute old (more while contact is lost), and the server resolves the target at write time.
 */
export function makesPublic(privacy: PrivacyStatus | undefined, state: DashboardState | null, liveness: Liveness): boolean {
  if (privacy !== "public") return false;
  const vouched =
    liveness.kind === "live" &&
    state !== null &&
    state.target.state === "live" &&
    state.status.isLive &&
    state.status.privacyStatus === "public";
  return !vouched;
}

/**
 * Whether pressing preset `presetId` with `privacy` asks first. As {@link makesPublic}, and the
 * vouch for the public show on air holds only when this preset's own press updates that show
 * (`presetPress`, why "live"): a press that creates, or lands on another broadcast (its own key
 * beside another key's live show), makes something public that is not public yet, so it asks
 * (eighth review of #121).
 */
export function pressMakesPublic(
  privacy: PrivacyStatus | undefined,
  state: DashboardState | null,
  liveness: Liveness,
  presetId: string,
): boolean {
  if (privacy !== "public") return false;
  const press = pressReadoutFor(state, presetId);
  const onAir = press?.action === "update" && press.why === "live" && press.id === state?.status.broadcastId;
  return !onAir || makesPublic(privacy, state, liveness);
}

/**
 * Where the public question says the broadcast a preset press updates stands, from that preset's
 * own readout: on air or waiting, and the target in Status only when it is (QA of #121, bug 2).
 */
export function pressActsOn(state: DashboardState | null, presetId: string): string {
  const press = pressReadoutFor(state, presetId);
  const isTarget = !!press?.id && press.id === state?.status.broadcastId;
  if (press?.why === "live") {
    return isTarget ? "It is on air now, and it is the target shown in Status." : "It is on air now, on this preset's stream key. It is not the target shown in Status.";
  }
  return isTarget
    ? "It is the target shown in Status."
    : "It waits to air on this preset's stream key. It is not the target shown in Status.";
}

/** The stream key a preset's press creates on, by name: its own, else the default key. */
export function pressCreatesOn(
  preset: Pick<Preset, "streamBoundId" | "keepStream">,
  settings: DefaultSettings | null,
  streams: StreamInfo[],
): string | null {
  const key = (!preset.keepStream && preset.streamBoundId) || settings?.defaultStreamBoundId || null;
  return key ? bindingLabel(key, streams) : null;
}

/**
 * Why no preset can be applied now, whatever it is (spec 4.10: unavailable while busy or paused),
 * or null. {@link applyBlockedReason} adds what one preset's press would do.
 */
export function applyHeldReason(
  state: DashboardState | null,
  api: { apiKnown: boolean; apiEnabled: boolean },
): string | null {
  if (!state || !api.apiKnown) return "Waiting for the connection…";
  if (!api.apiEnabled) return "YouTube API is paused";
  if (state.busy) return "Busy with a change. Wait a moment.";
  return null;
}

/**
 * Why "Apply now" cannot be pressed, or null when it can. With no broadcast to update a press
 * creates one (shared/presetPress.ts), so only a press that would do nothing (its readout's action
 * "none": not known, the channel cannot create here, no key to create with) is held, with its
 * reason. `presetId` reads that preset's own readout (`presetPress`, its own keys); without it,
 * a preset on the default key's (`nextPress`).
 */
export function applyBlockedReason(
  state: DashboardState | null,
  api: { apiKnown: boolean; apiEnabled: boolean },
  presetId?: string,
): string | null {
  const held = applyHeldReason(state, api);
  if (held || !state) return held;
  const press = pressReadoutFor(state, presetId);
  // A server from before presses created sends no readout: no broadcast is no press then.
  if (!press) return state.status.noTarget || !state.status.broadcastId ? NO_BROADCAST_HINT : null;
  if (press.action === "none") return press.reason ?? NO_BROADCAST_HINT;
  return null;
}

/**
 * A line for one preset whose press does something else than the line above the list says (that
 * line reads as a preset on the default key: {@link nextPressLine}): one with its own key creates
 * there, a Keep preset updates one on another key, or it cannot be applied. Null when it does the same.
 */
export function presetPressNote(state: DashboardState | null, presetId: string): string | null {
  const own = state?.presetPress?.[presetId];
  const next = state?.nextPress;
  if (!own || !next) return null;
  if (own.action === next.action && own.id === next.id && own.reason === next.reason) return null;
  if (own.action === "none") return `Can't apply: ${own.reason ?? NO_BROADCAST_HINT}`;
  return pressLine("This preset's press", own);
}

/**
 * What the next preset press will do, in one line for where presets are applied: "Next preset
 * press updates “X”", or "… creates a new broadcast, starting now". Null when it would do nothing:
 * {@link applyBlockedReason} says why there.
 */
export function nextPressLine(press: PressReadout | null | undefined): string | null {
  if (!press || press.action === "none") return null;
  return pressLine("Next preset press", press);
}

function pressLine(subject: string, press: PressReadout): string {
  // Beside a broadcast waiting on its key: why that one is not reused (QA of #121, UX 1).
  if (press.action === "create") return `${subject} creates a new broadcast, starting now${press.note ? `. ${press.note}.` : ""}`;
  const named = press.title ? `“${isolate(press.title)}”` : "the broadcast that will air";
  const why = press.why === "live" ? " (on air)" : press.why === "pinned" ? " (pinned)" : "";
  return `${subject} updates ${named}${why}`;
}
