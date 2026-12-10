import { isolate } from "@app/shared";
import type { Preset } from "../api.js";
import { detectVars, extractVars, resolveField, resolvePresetText, templateSegments, type ResolvedField, type VarSource } from "./template.js";

/**
 * What the fill step shows for a preset and the values typed so far (spec 4.12). Pure, so the
 * example text, the source notes, the preview and the missing warning are tested without a DOM;
 * `features/fill/FillStep.tsx` only lays it out.
 */

/** The step's note. The spec's "greyed default" is now the example text shown in the box. */
export const FILL_NOTE =
  "A blank box uses the example shown in it.";

/** The note when no box shows an example: every one is required (tester report 4, item 25). */
export const FILL_NOTE_ALL_REQUIRED = "Every box needs a value.";

export interface FillVarView {
  name: string;
  /** Example text: the default, or "leave blank for fallback"; none for a required box, whose note says so. */
  placeholder: string;
  /** Leaving it blank leaves its field with nothing to say (no default, a field with no fallback). */
  required: boolean;
  /** Required and blank: marked invalid. */
  invalid: boolean;
  /**
   * Where the value will come from, "missing" when nothing will fill it and the title needs it, or
   * "kept" when only the description needs it: the press then leaves the description as it is.
   */
  source: VarSource | "missing" | "kept";
  /** The same, as a sentence under the input. */
  note: string;
}

export interface FillStepView {
  vars: FillVarView[];
  /** The title as it would be applied now ("" while a value is missing and there is no fallback). */
  title: string;
  description: string;
  /** The title has no value to show yet: a variable in it is missing and it has no fallback. */
  titleMissing: boolean;
  /** The description cannot be built from the values so far: applying keeps the broadcast's own. */
  descriptionMissing: boolean;
  /** The values the title still needs. Applying is refused while any is blank. */
  missing: string[];
  missingWarning: string | null;
  /** The step's note: {@link FILL_NOTE} when some box shows an example, else {@link FILL_NOTE_ALL_REQUIRED}. */
  note: string;
}

export function fillStepView(
  preset: Pick<Preset, "title" | "description" | "titleFallback" | "descriptionFallback">,
  values: Record<string, string>,
): FillStepView {
  const resolved = resolvePresetText(preset, values);
  const title = resolveField(preset.title, preset.titleFallback, values);
  const description = resolveField(preset.description, preset.descriptionFallback, values);
  // How each field comes out as a whole: one missing value and the field falls back (or stays
  // empty), whatever the other values in it are.
  const fields: Array<{ label: "title" | "description"; names: Set<string>; state: FieldState }> = [
    { label: "title", names: new Set(detectVars(preset.title).map((r) => r.name)), state: fieldState(title) },
    {
      label: "description",
      names: new Set(detectVars(preset.description).map((r) => r.name)),
      state: fieldState(description),
    },
  ];
  // Only the title's: the server refuses a press whose title it cannot build, and applies one whose
  // description it cannot, leaving the broadcast's description as it is.
  const missing = new Set(title.missing);
  const kept = new Set(description.missing);
  // Needed: left blank, it leaves the title unresolved with no fallback, which the server refuses.
  // Judged per field, as the server does: a default given in the description does not fill the
  // same name in a title that gives none.
  const needed = new Set(resolveField(preset.title, preset.titleFallback, {}).missing);

  const vars = extractVars(preset).map((v): FillVarView => {
    const typed = (values[v.name] ?? "").trim() !== "";
    // Where this variable's own value comes from, judged by itself: a default is still a default
    // when another variable leaves its field without a value.
    const source: FillVarView["source"] = typed
      ? "provided"
      : missing.has(v.name)
        ? "missing"
        : kept.has(v.name)
          ? "kept"
          : v.default !== null
          ? "default"
          : "fallback";
    const fallingBack = fields.filter((f) => f.names.has(v.name) && f.state === "fallback").map((f) => f.label);
    return {
      name: v.name,
      placeholder: needed.has(v.name) ? "" : (v.default ?? "leave blank for fallback"),
      required: needed.has(v.name),
      invalid: needed.has(v.name) && !typed,
      source,
      note: noteFor(source, v.default, fallingBack),
    };
  });
  return {
    vars,
    title: resolved.title,
    description: resolved.description,
    titleMissing: title.missing.length > 0,
    descriptionMissing: description.missing.length > 0,
    missing: title.missing,
    missingWarning: title.missing.length > 0 ? missingWarning(title.missing) : null,
    note: vars.some((v) => v.placeholder !== "") ? FILL_NOTE : FILL_NOTE_ALL_REQUIRED,
  };
}

type FieldState = "resolved" | "fallback" | "missing";

function fieldState(field: ResolvedField): FieldState {
  if (field.missing.length > 0) return "missing";
  if (field.vars.some((v) => v.source === "fallback")) return "fallback";
  return "resolved";
}

function noteFor(
  source: FillVarView["source"],
  fallbackDefault: string | null,
  fallingBack: Array<"title" | "description">,
): string {
  if (source === "missing") return "Required";
  if (source === "kept") return "Blank, so the description stays as it is on YouTube.";
  if (source === "fallback") return "Blank, so the fallback text is used.";
  const base =
    source === "provided"
      ? "Uses what you typed."
      : `Blank, so it uses the default “${isolate(fallbackDefault ?? "")}”.`;
  if (fallingBack.length === 0) return base;
  // Its value is set, but a field it is in still falls back as a whole until every value is filled.
  const where = fallingBack.length === 2 ? "The title and description use" : `The ${fallingBack[0]} uses`;
  return `${base} ${where} the fallback text until every value is filled.`;
}

export type TemplatePart = { text: string } | { variable: string };

/**
 * A preset's raw title as text and variables, for showing it before it is filled: a title such as
 * `درس {topic} — {speaker|الشيخ}` shown as typed puts braces and pipes into right-to-left text,
 * where they land in the wrong places. Read with the template engine's rules: `{{` and `}}` are
 * braces, `{name|default}` is a variable, and a brace that opens nothing is text.
 */
export function templateParts(text: string): TemplatePart[] {
  return templateSegments(text).map((s) => ("ref" in s ? { variable: s.ref.name } : { text: s.literal }));
}

/** The same, as plain text with each variable by its name: for accessible names and announcements. */
export function plainTemplate(text: string): string {
  return templateParts(text)
    .map((p) => ("text" in p ? p.text : p.variable))
    .join("");
}

/**
 * "{names} need(s) a value. Nothing was applied." The step shows it after Apply was pressed with
 * values missing, and sends nothing then: the server refuses a fill with a value missing anyway.
 */
export function missingWarning(names: string[]): string {
  const list = names.map((n) => isolate(n));
  const joined = list.length === 1 ? list[0] : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
  return `${joined} ${list.length === 1 ? "needs" : "need"} a value. Nothing was applied.`;
}
