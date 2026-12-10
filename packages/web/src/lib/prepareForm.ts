/**
 * The small conversions the prepare form turns on (issue 062), kept out of the component so the
 * one that can be wrong by hours is testable. Also the form's rules (spec 4.6, 10.2): the opening
 * text, the "ready to create" rule, the effective category for the cost line, the request, and the
 * reset after a create.
 */
import { isolate } from "@app/shared";
import type { DefaultSettings, PrepareInput, PreparedBroadcast, Preset, PrivacyStatus } from "../api.js";
import type { FieldStatus } from "./dateTimeField.js";
import { resolvePresetText, type VarField } from "./template.js";
import { SCHEDULE_IN_STUDIO } from "./studioCopy.js";

/**
 * A `datetime-local` value as an instant.
 *
 * `new Date("2026-09-04T19:00")` is already local-time in every current browser, but the same
 * string with a `Z` or an offset is not, and the difference is a service scheduled hours away
 * from when the operator said. The parts are read explicitly so the reading cannot drift.
 */
export function localInputToIso(value: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h, min] = m.map(Number);
  const at = new Date(y, mo - 1, d, h, min);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/** The inverse, for showing a scheduled time back in the operator's own clock. */
export function isoToLocalInput(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(
    at.getHours(),
  )}:${pad(at.getMinutes())}`;
}

/**
 * What a preparation costs, stated where the operator decides to spend it (PRD-16 §2 asks for
 * this in the UI or the guide; the button is where the question is actually asked).
 */
export function describePrepareCost(withCategory: boolean): string {
  // YouTube's quota table (PRD-18): insert and bind are 1 unit each. The category rides in the
  // create; the video write it used to need (51) is now only the fallback.
  return withCategory
    ? "Uses 2 of the day's 10,000 quota units (53 at most, with a category)."
    : "Uses 2 of the day's 10,000 quota units.";
}

/** Told before the press (spec 4.6, exact). */
export const PREPARE_TERMS = "It starts when OBS starts and ends when OBS stops. Nothing else to press.";

/** The page's opening sentence, by state (spec 4.6). */
/** Why nothing can be prepared while riding: the opening's first sentence, and each control's reason. */
export const RIDING_REASON = "YouTube won't let this channel create broadcasts, so you can't prepare one here.";

/** What to do instead, after the reason (PR #83's rule: the Manage tab, and the warning). */
export const RIDING_INSTEAD = SCHEDULE_IN_STUDIO;

export const OPENING = {
  riding: `${RIDING_REASON} ${RIDING_INSTEAD}`,
  paused: "The YouTube API is paused. Turn it on to create a broadcast.",
  ready: "Creates tonight's broadcast now, on the key OBS uses. Its link works straight away.",
} as const;

export function openingText(s: { apiKnown: boolean; apiEnabled: boolean; riding: boolean }): string {
  if (s.apiKnown && s.riding) return OPENING.riding;
  if (s.apiKnown && !s.apiEnabled) return OPENING.paused;
  return OPENING.ready;
}

/** What the form holds. `null` for preset, category or key means "not chosen here". */
export interface PrepareDraft {
  presetId: string | null;
  /** The one-off title. Ignored while a preset is chosen: the preset's title is created. */
  title: string;
  vars: Record<string, string>;
  /** A `datetime-local` value in the operator's own clock, or "" until both halves are given. */
  startsAt: string;
  privacyStatus: PrivacyStatus;
  /**
   * The operator chose the privacy on this form. From then on it is theirs: choosing or clearing a
   * preset no longer changes it.
   */
  privacyTouched: boolean;
  category: string | null;
  streamId: string | null;
}

/**
 * A fresh form, before Settings are read. It opens on public (issue 074, and the setting's own
 * default); once Settings arrive an untouched privacy follows their default privacy
 * ({@link followDefault}), unless a preset says otherwise.
 */
export const EMPTY_DRAFT: PrepareDraft = {
  presetId: null,
  title: "",
  vars: {},
  startsAt: "",
  privacyStatus: "public",
  privacyTouched: false,
  category: null,
  streamId: null,
};

/**
 * The privacy a broadcast made without a preset starts on: the default privacy in Settings, public
 * while they are not read yet (and on a server from before the setting).
 */
export function defaultPrivacyOf(settings: Pick<DefaultSettings, "defaultPrivacy"> | null | undefined): PrivacyStatus {
  return settings?.defaultPrivacy ?? "public";
}

/**
 * Choosing (or clearing) a preset: its variables start blank. Privacy follows it only while the
 * operator has not chosen one here — back to the default privacy in Settings when it is cleared,
 * so a preset's "unlisted" never lingers on a one-off. A privacy they chose stays: picking a public
 * preset after choosing Private must not put the broadcast out public.
 */
export function draftForPreset(
  draft: PrepareDraft,
  preset: Preset | null,
  /** The default privacy in Settings ({@link defaultPrivacyOf}). */
  fallback: PrivacyStatus = "public",
): PrepareDraft {
  return {
    ...draft,
    presetId: preset?.id ?? null,
    vars: {},
    privacyStatus: draft.privacyTouched ? draft.privacyStatus : preset ? preset.privacyStatus : fallback,
  };
}

/**
 * An untouched privacy with no preset follows the default privacy in Settings as this tab knows
 * it: the settings read arriving after the form opened, or a save made on Settings in this tab
 * since. The dashboard reads the settings once, on load, so a save in another tab reaches this form
 * only after a reload. The same
 * draft back when the operator chose a privacy here, a preset gives one, or it already matches.
 */
export function followDefault(draft: PrepareDraft, fallback: PrivacyStatus): PrepareDraft {
  if (draft.privacyTouched || draft.presetId !== null || draft.privacyStatus === fallback) return draft;
  return { ...draft, privacyStatus: fallback };
}

/** The operator chose a privacy on the form. */
export function withPrivacy(draft: PrepareDraft, privacyStatus: PrivacyStatus): PrepareDraft {
  return { ...draft, privacyStatus, privacyTouched: true };
}

/**
 * An untouched privacy follows the preset as it is now: a preset edited (on the Presets page, or in
 * another tab) after it was chosen here would otherwise leave the form sending its old privacy
 * under a hint that says "From the preset.". The same draft back when there is nothing to follow.
 */
export function followPreset(draft: PrepareDraft, preset: Preset | null): PrepareDraft {
  if (draft.privacyTouched || !preset || draft.privacyStatus === preset.privacyStatus) return draft;
  return { ...draft, privacyStatus: preset.privacyStatus };
}

const PRIVACY_WORD: Record<PrivacyStatus, string> = { public: "Public", unlisted: "Unlisted", private: "Private" };

/**
 * Where the privacy shown came from, said under the control, and only what is true of it now:
 * "From the preset." while it is the preset's current value and untouched, "Unlisted by default
 * (Settings)." (or Public, or Private) while it is the untouched default privacy in Settings with no
 * preset, and the preset's deletion said outright.
 */
export function privacyHint(
  draft: PrepareDraft,
  preset: Preset | null,
  /** The default privacy in Settings ({@link defaultPrivacyOf}). */
  fallback: PrivacyStatus = "public",
): string {
  if (!draft.privacyTouched) {
    if (preset && draft.privacyStatus === preset.privacyStatus) return "From the preset.";
    if (!preset && draft.presetId !== null) return "From a preset that was deleted. Choose a privacy here.";
    if (!preset && draft.privacyStatus === fallback) return `${PRIVACY_WORD[fallback]} by default (Settings).`;
  }
  return "Chosen for this broadcast.";
}

/**
 * The key's first hint line. "The key OBS uses." only when the key the broadcast gets is the app
 * default (the one Settings says OBS streams to) and that key is on the channel; a key chosen here that is not says so, as the
 * category does. A key the preset brings that is not the default gets no line of its own: the
 * "Now …, from the preset." line names it.
 */
export function keyHint(
  chosen: string | null,
  from: { id: string | null; source: "chosen" | "preset" | "default" | "none" },
  defaultKey: string | null | undefined,
  /** The default key is not on the channel: then it is not the key OBS uses, whatever Settings say. */
  defaultStale = false,
): string | null {
  const effective = chosen ?? from.id;
  if (defaultKey && effective === defaultKey) return defaultStale ? null : "The key OBS uses.";
  if (chosen !== null) return "Chosen for this broadcast.";
  return null;
}

/** The title as it will actually be created: a preset's with its variables resolved, or the typed one. */
export function createdTitle(draft: PrepareDraft, preset: Preset | null): { title: string; missing: string[] } {
  if (!preset) return { title: draft.title, missing: [] };
  const resolved = resolvePresetText(preset, draft.vars);
  return { title: resolved.title, missing: resolved.missing };
}

/** A variable input's example text (spec 4.6). */
export function varPlaceholder(field: VarField): string {
  if (field.default !== null) return field.default;
  return field.required ? "required" : "leave blank for fallback";
}

/** The required variables still blank: each is marked invalid, and Create waits for them. */
export function missingVars(fields: VarField[], vars: Record<string, string>): string[] {
  return fields.filter((f) => f.required && (vars[f.name] ?? "").trim() === "").map((f) => f.name);
}

/** A value chosen here, else the preset's, else the app default — and which of them it was. */
export function inherited(
  chosen: string | null,
  fromPreset: string | null | undefined,
  fromDefault: string | null | undefined,
): { id: string | null; source: "chosen" | "preset" | "default" | "none" } {
  if (chosen) return { id: chosen, source: "chosen" };
  if (fromPreset) return { id: fromPreset, source: "preset" };
  if (fromDefault) return { id: fromDefault, source: "default" };
  return { id: null, source: "none" };
}

/**
 * The category the broadcast will be created with, which decides the cost line: chosen here, the
 * preset's, or the app default all count (spec 4.6).
 */
export function effectiveCategory(
  draft: PrepareDraft,
  preset: Preset | null,
  settings: Pick<DefaultSettings, "defaultCategory" | "defaultStreamBoundId"> | null,
): string | null {
  return inherited(draft.category, preset?.category, settings?.defaultCategory).id;
}

function names(list: string[]): string {
  if (list.length <= 1) return list.join("");
  return `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}

/**
 * Why Create cannot be pressed yet, or null when it can (spec 4.6): the API on, not riding,
 * nothing in flight, the title present, no required variable missing, and a valid start.
 */
export function createBlocker(s: {
  apiKnown: boolean;
  apiEnabled: boolean;
  riding: boolean;
  creating: boolean;
  draft: PrepareDraft;
  preset: Preset | null;
  startStatus: FieldStatus;
}): string | null {
  if (!s.apiKnown) return "Waiting for the connection…";
  if (!s.apiEnabled) return OPENING.paused;
  if (s.riding) return RIDING_REASON;
  if (s.creating) return "Creating the broadcast…";
  const { title, missing } = createdTitle(s.draft, s.preset);
  if (missing.length > 0) return `Fill in ${names(missing)}.`;
  if (title.trim() === "")
    return s.preset ? "The title is empty. Fill in the variables." : "Add a title, or choose a preset.";
  if (s.startStatus === "partial") return "The start needs both a day and a time.";
  if (localInputToIso(s.draft.startsAt) === null) return "Add the day and time it starts.";
  return null;
}

/**
 * The request body (spec 4.6): the preset or the typed title, the variables that were filled in
 * (so the broadcast is not made under fallback text), privacy, and key and category only when
 * chosen here — absent, the server takes the preset's, then the app default.
 */
export function prepareRequest(draft: PrepareDraft, preset: Preset | null): PrepareInput {
  const scheduledStartTime = localInputToIso(draft.startsAt);
  if (scheduledStartTime === null) throw new Error("prepareRequest needs a start time");
  const vars = Object.fromEntries(Object.entries(draft.vars).filter(([, v]) => v.trim() !== ""));
  return {
    ...(preset ? { presetId: preset.id } : { title: draft.title.trim() }),
    ...(preset && Object.keys(vars).length > 0 ? { vars } : {}),
    privacyStatus: draft.privacyStatus,
    ...(draft.streamId ? { streamId: draft.streamId } : {}),
    ...(draft.category ? { category: draft.category } : {}),
    scheduledStartTime,
  };
}

/**
 * The form after a create (PR #70): title, start and variables clear, so a second press cannot
 * make a second broadcast under the same title; preset, privacy, category and key stay, because the
 * next broadcast usually repeats them.
 */
export function spentDraft(draft: PrepareDraft): PrepareDraft {
  return { ...draft, title: "", vars: {}, startsAt: "" };
}

/** What "Clear old broadcasts" reports when nothing qualified (spec 4.6). */
export const NOTHING_OLD_ENOUGH =
  "Nothing was old enough to remove. This app didn't make the broadcasts filling the channel. Delete unused ones on the Broadcasts page.";

/** The sweep's answer, in one line. */
export function describeRetire(result: {
  retired: PreparedBroadcast[];
  failed: Array<{ id: string; title: string; message: string }>;
  aired?: PreparedBroadcast[];
  gone?: PreparedBroadcast[];
  quotaUnits?: number;
}): string {
  const n = result.retired.length;
  if (n === 0 && result.failed.length === 0) return NOTHING_OLD_ENOUGH;
  const parts: string[] = [];
  if (n > 0) parts.push(`Removed ${n} unused old broadcast${n === 1 ? "" : "s"}.`);
  for (const f of result.failed) parts.push(`Could not remove “${isolate(f.title)}”: ${f.message.replace(/\.$/, "")}.`);
  parts.push("Try creating again.");
  return parts.join(" ");
}
