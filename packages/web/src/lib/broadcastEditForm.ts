/**
 * The two things the edit form turns on that are worth pinning apart from the component
 * (issue 070): **what actually changed**, and **what pressing Save will cost**.
 *
 * Both are the same question asked twice. The form holds every field, but a PUT that re-sends
 * the whole resource is charged per call — a read and a write, 1 unit each — and the category
 * now rides in that same write (PRD-18), with the 51-unit video write only as the fallback.
 * Sending only what moved is what keeps the cost line honest.
 */
import type { BroadcastEditRequest, BroadcastEditView, PrivacyStatus } from "../api.js";
import type { FieldStatus } from "./dateTimeField.js";
import { isoToLocalInput, localInputToIso } from "./prepareForm.js";

/** The form's own state — strings and booleans, in the shapes the controls hold them in. */
export interface EditFormValues {
  title: string;
  description: string;
  /** `datetime-local` values, in the operator's own clock. Empty means "no time". */
  startsAt: string;
  endsAt: string;
  privacyStatus: PrivacyStatus;
  category: string | null;
  streamId: string | null;
  enableAutoStart: boolean;
  enableAutoStop: boolean;
  enableDvr: boolean;
  enableClosedCaptions: boolean;
  enableEmbed: boolean;
  recordFromStart: boolean;
  enableMonitorStream: boolean;
}

/** The form, opened on what YouTube currently has. */
export function formFrom(view: BroadcastEditView): EditFormValues {
  return {
    title: view.title,
    description: view.description,
    startsAt: view.scheduledStartTime ? isoToLocalInput(view.scheduledStartTime) : "",
    endsAt: view.scheduledEndTime ? isoToLocalInput(view.scheduledEndTime) : "",
    privacyStatus: (view.privacyStatus as PrivacyStatus) ?? "public",
    category: view.category,
    streamId: view.boundStreamId,
    enableAutoStart: view.enableAutoStart,
    enableAutoStop: view.enableAutoStop,
    enableDvr: view.enableDvr,
    enableClosedCaptions: view.enableClosedCaptions,
    enableEmbed: view.enableEmbed,
    recordFromStart: view.recordFromStart,
    enableMonitorStream: view.enableMonitorStream,
  };
}

const FLAGS = [
  "enableAutoStart",
  "enableAutoStop",
  "enableDvr",
  "enableClosedCaptions",
  "enableEmbed",
  "recordFromStart",
  "enableMonitorStream",
] as const;

/**
 * What moved, and only what moved.
 *
 * Times are compared in the form's own representation — the `datetime-local` string the field
 * was opened with — rather than as instants. Two reasons, and the second is the one that bites:
 * the form holds them in the operator's clock while YouTube states them in UTC, and the field
 * has no seconds, so a broadcast scheduled at 18:00:30 (an auto-start mint, or Studio's "Stream
 * now") opens as 18:00 and would compare unequal to itself. That reported a retiming nobody
 * asked for, on a form the operator had not touched — a write on every press, and a will-air
 * ranking reordered by 30 seconds of rounding.
 */
export function editDiff(view: BroadcastEditView, form: EditFormValues): BroadcastEditRequest {
  const diff: BroadcastEditRequest = {};
  if (form.title !== view.title) diff.title = form.title;
  if (form.description !== view.description) diff.description = form.description;

  const startIso = localInputToIso(form.startsAt);
  if (startIso !== null && !sameField(form.startsAt, view.scheduledStartTime))
    diff.scheduledStartTime = startIso;

  const endIso = form.endsAt.trim() === "" ? null : localInputToIso(form.endsAt);
  if (!sameField(form.endsAt, view.scheduledEndTime)) diff.scheduledEndTime = endIso;

  if (form.privacyStatus !== view.privacyStatus) diff.privacyStatus = form.privacyStatus;
  // Null is a real value here — "leave YouTube's own default alone" — so it is compared, not
  // skipped. It is simply never *sent* as a change, because there is no way to unset a category.
  if (form.category !== view.category && form.category !== null) diff.category = form.category;
  if (form.streamId !== view.boundStreamId && form.streamId !== null)
    diff.streamId = form.streamId;

  for (const flag of FLAGS) {
    if (form[flag] !== view[flag]) diff[flag] = form[flag];
  }
  return diff;
}

/** True when the field still holds exactly what the broadcast opened it with — empty included. */
function sameField(input: string, iso: string | null): boolean {
  return input.trim() === (iso ? isoToLocalInput(iso) : "");
}

/** The `contentDetails` flags and the key — the fields the setup lock covers. */
export function touchesSetup(edit: BroadcastEditRequest): boolean {
  return FLAGS.some((f) => edit[f] !== undefined) || edit.streamId !== undefined;
}

/**
 * What Save will spend, stated in the form before the press (PRD-16 §9).
 *
 * Every edit starts with a read, because the whole resource has to be re-sent and only YouTube
 * knows what the rest of it currently is. Then the broadcast write (category included) and the
 * bind, 1 unit each in YouTube's quota table; the video write is named only as the fallback.
 */
export function describeEditCost(edit: BroadcastEditRequest): string {
  const touchesBroadcast = Object.keys(edit).some((k) => k !== "streamId");
  const withCategory = edit.category !== undefined && edit.category !== null;
  let units = 1;
  const parts: string[] = ["read the broadcast"];
  if (touchesBroadcast) {
    units += 1;
    parts.push(withCategory ? "write it back whole with the category" : "write it back whole");
  }
  if (edit.streamId !== undefined) {
    units += 1;
    parts.push("rebind the key");
  }
  const fallback = withCategory ? " (51 more if YouTube needs the category set on the video instead)" : "";
  return `Costs ${units} of the day's 10,000 quota units — ${parts.join(", ")}${fallback}.`;
}

/** The line before the press: nothing yet, or what Save will spend (spec 4.4, exact). */
export function editCostLine(edit: BroadcastEditRequest): string {
  return Object.keys(edit).length === 0 ? "Nothing has changed yet." : describeEditCost(edit);
}

/** The seven yes/no settings of "How it runs" (spec 4.4), in order, in the operator's words. */
export const RUN_SETTINGS: ReadonlyArray<{ flag: (typeof FLAGS)[number]; label: string }> = [
  { flag: "enableAutoStart", label: "Start when the encoder starts" },
  { flag: "enableAutoStop", label: "Stop when the encoder stops" },
  { flag: "recordFromStart", label: "Record from the start" },
  { flag: "enableDvr", label: "Let viewers rewind (DVR)" },
  { flag: "enableClosedCaptions", label: "Accept closed captions" },
  { flag: "enableEmbed", label: "Allow embedding on other sites" },
  { flag: "enableMonitorStream", label: "Preview in Studio before it airs" },
];

/** An edit that turns a broadcast public: the dashboard asks before it goes. */
export function makesPublic(edit: BroadcastEditRequest): boolean {
  return edit.privacyStatus === "public";
}

/**
 * Why Save cannot be pressed yet, or null (spec 4.4). Half a time is refused rather than read as
 * "no time": an end left half-typed would otherwise be sent as a removed end.
 */
export function saveBlocker(s: {
  diff: BroadcastEditRequest;
  form: EditFormValues;
  saving: boolean;
  startStatus: FieldStatus;
  endStatus: FieldStatus;
}): string | null {
  if (s.saving) return "Saving…";
  if (s.form.title.trim() === "") return "A broadcast needs a title.";
  if (s.startStatus === "partial") return "Finish the start: it needs a day and a time.";
  if (s.endStatus === "partial") return "Finish the end time, or clear it.";
  if (Object.keys(s.diff).length === 0) return "Nothing has changed yet.";
  return null;
}
