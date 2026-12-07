import { isolate } from "@app/shared";
import type { Preset } from "../api.js";
import { detectVars, extractVars, resolveField, resolvePresetText, type ResolvedField, type VarSource } from "./template.js";

/**
 * What the fill step shows for a preset and the values typed so far (spec 4.12). Pure, so the
 * example text, the source notes, the preview and the missing warning are tested without a DOM;
 * `features/fill/FillStep.tsx` only lays it out.
 */

/** The step's note. The spec's "greyed default" is now the example text shown in the box. */
export const FILL_NOTE =
  "Fill the variables, then apply. A blank box uses the example shown in it, or the field’s fallback text.";

export interface FillVarView {
  name: string;
  /** Example text: the default, or "required", or "leave blank for fallback". */
  placeholder: string;
  /** Leaving it blank leaves its field with nothing to say (no default, a field with no fallback). */
  required: boolean;
  /** Required and blank: marked invalid. */
  invalid: boolean;
  /** Where the value will come from, or "missing" when nothing will fill it. */
  source: VarSource | "missing";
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
  descriptionMissing: boolean;
  missing: string[];
  missingWarning: string | null;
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
  const missing = new Set(resolved.missing);

  const vars = extractVars(preset).map((v): FillVarView => {
    const typed = (values[v.name] ?? "").trim() !== "";
    // Where this variable's own value comes from, judged by itself: a default is still a default
    // when another variable leaves its field without a value.
    const source: FillVarView["source"] = typed
      ? "provided"
      : v.default !== null
        ? "default"
        : missing.has(v.name)
          ? "missing"
          : "fallback";
    const fallingBack = fields.filter((f) => f.names.has(v.name) && f.state === "fallback").map((f) => f.label);
    return {
      name: v.name,
      placeholder: v.default ?? (v.required ? "required" : "leave blank for fallback"),
      required: v.required,
      invalid: v.required && !typed,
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
    missing: resolved.missing,
    missingWarning: resolved.missing.length > 0 ? missingWarning(resolved.missing) : null,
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
  if (source === "missing") return "Required: it has no default and its field has no fallback text.";
  if (source === "fallback") return "Blank, so its field uses the fallback text.";
  const base =
    source === "provided"
      ? "Uses what you typed."
      : `Blank, so it uses the default “${isolate(fallbackDefault ?? "")}”.`;
  if (fallingBack.length === 0) return base;
  // Its value is set, but a field it is in still falls back as a whole until every value is filled.
  const where = fallingBack.length === 2 ? "The title and description use" : `The ${fallingBack[0]} uses`;
  return `${base} ${where} the fallback text until every value in ${fallingBack.length === 2 ? "them" : "it"} is filled.`;
}

export type TemplatePart = { text: string } | { variable: string };

/**
 * A preset's raw title as text and variables, for showing it before it is filled: a title such as
 * `درس {topic} — {speaker|الشيخ}` shown as typed puts braces and pipes into right-to-left text,
 * where they land in the wrong places. Read with the template engine's rules: `{{` and `}}` are
 * braces, `{name|default}` is a variable, and a brace that opens nothing is text.
 */
export function templateParts(text: string): TemplatePart[] {
  const parts: TemplatePart[] = [];
  let literal = "";
  const flush = () => {
    if (literal) parts.push({ text: literal });
    literal = "";
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if ((c === "{" || c === "}") && text[i + 1] === c) {
      literal += c;
      i += 2;
      continue;
    }
    if (c === "{") {
      const end = text.indexOf("}", i + 1);
      const name = end === -1 ? "" : text.slice(i + 1, end).split("|")[0].trim();
      if (end !== -1 && name) {
        flush();
        parts.push({ variable: name });
        i = end + 1;
        continue;
      }
      if (end !== -1) {
        literal += text.slice(i, end + 1);
        i = end + 1;
        continue;
      }
    }
    literal += c;
    i += 1;
  }
  flush();
  return parts;
}

/** The same, as plain text with each variable by its name: for accessible names and announcements. */
export function plainTemplate(text: string): string {
  return templateParts(text)
    .map((p) => ("text" in p ? p.text : p.variable))
    .join("");
}

/** "{names} has/have no value and no fallback — applying will report it as missing." */
export function missingWarning(names: string[]): string {
  const list = names.map((n) => isolate(n));
  const joined = list.length === 1 ? list[0] : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
  return list.length === 1
    ? `${joined} has no value and no fallback — applying will report it as missing.`
    : `${joined} have no value and no fallback — applying will report them as missing.`;
}
