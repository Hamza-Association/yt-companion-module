import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STREAM_TAB_WARNING, STREAM_TAB_WARNING_RIDING } from "./glossary.js";

/**
 * A grep guard on copy that sends an operator into YouTube Studio (PRD-18).
 *
 * Opening Studio's Stream tab creates a public, auto-start broadcast on the encoder's key (Test 4
 * round 2). So copy that sends someone into Studio either names a page that is not the Stream tab
 * (Content: deleting, privacy and category all live there, per YouTube's help) in the same
 * sentence, or carries the warning (`STREAM_TAB_WARNING`, or its riding form) in the same string.
 * Whatever this app can do itself points at the app instead, which this guard cannot check but the
 * review can.
 *
 * It reads the string literals of every server and shared source, comments removed, rather than a
 * list of known strings: a new message is caught the day it is written. Literals joined with `+`
 * count as one string, because long messages are written that way; a template's `${NAME}` is kept
 * as written, so `${STREAM_TAB_WARNING}` counts as the warning. `packages/web` is left out on
 * purpose: the dashboard redesign replaces those files and handles its own copy.
 */
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SOURCES = ["packages/server/src", "packages/shared/src"];

/**
 * "in Studio", "into YouTube Studio", "open Studio", "Make the change in YouTube Studio", … Not
 * "set in Studio" or "made in Studio": those say where something was done, and send no one there.
 */
const SENDS =
  /(?<!\b(?:set|made|created|chosen|scheduled|edited)\s)\b(?:in|into|open|opening|from|via|using|through)\s+(?:YouTube\s+)?Studio\b/gi;

function filesUnder(target: string): string[] {
  const abs = path.join(repoRoot, target);
  if (!statSync(abs).isDirectory()) return [abs];
  return readdirSync(abs, { withFileTypes: true }).flatMap((e) =>
    e.name === "node_modules" || e.name === "dist" ? [] : filesUnder(path.join(target, e.name)),
  );
}

/** The source with comments taken out, so a comment explaining the rule is not held to it. */
function withoutComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => (/^\s*\/\//.test(line) ? "" : line.replace(/(^|[^:"'`])\/\/.*$/, "$1")))
    .join("\n");
}

/** A quoted string starting at `i`: its text and the index just past its closing quote. */
function readQuoted(code: string, i: number): { text: string; end: number } {
  const quote = code[i];
  let text = "";
  let j = i + 1;
  while (j < code.length && code[j] !== quote && code[j] !== "\n") {
    if (code[j] === "\\") {
      text += code[j + 1] ?? "";
      j += 2;
    } else text += code[j++];
  }
  return { text, end: j + 1 };
}

/**
 * A template literal starting at `i`. `${NAME}` stays as written so the warning constant is
 * recognisable; any other expression becomes `${…}`, and the literals inside it are read too.
 */
function readTemplate(code: string, i: number, out: string[]): { text: string; end: number } {
  let text = "";
  let j = i + 1;
  while (j < code.length && code[j] !== "`") {
    if (code[j] === "\\") {
      text += code[j + 1] ?? "";
      j += 2;
    } else if (code[j] === "$" && code[j + 1] === "{") {
      const end = expressionEnd(code, j + 2);
      const expr = code.slice(j + 2, end - 1);
      text += /^\s*[A-Za-z_$][\w$]*\s*$/.test(expr) ? `\${${expr.trim()}}` : "${…}";
      literalsIn(expr, out);
      j = end;
    } else text += code[j++];
  }
  return { text, end: j + 1 };
}

/** The index just past the `}` that closes an expression whose body starts at `i`. */
function expressionEnd(code: string, i: number): number {
  let depth = 1;
  let j = i;
  while (j < code.length) {
    const c = code[j];
    if (c === '"' || c === "'") j = readQuoted(code, j).end;
    else if (c === "`") j = readTemplate(code, j, []).end;
    else {
      if (c === "{") depth++;
      if (c === "}" && --depth === 0) return j + 1;
      j++;
    }
  }
  return j;
}

/** Every string in the code, with literals joined by `+` read as the one string they make. */
function literalsIn(code: string, out: string[] = []): string[] {
  let current: { text: string; end: number } | null = null;
  let i = 0;
  while (i < code.length) {
    const c = code[i];
    if (c !== '"' && c !== "'" && c !== "`") {
      i++;
      continue;
    }
    const read = c === "`" ? readTemplate(code, i, out) : readQuoted(code, i);
    if (current && /^\s*\+\s*$/.test(code.slice(current.end, i))) {
      current = { text: current.text + read.text, end: read.end };
    } else {
      if (current) out.push(current.text);
      current = read;
    }
    i = read.end;
  }
  if (current) out.push(current.text);
  return out;
}

const WARNED = [STREAM_TAB_WARNING, STREAM_TAB_WARNING_RIDING, "${STREAM_TAB_WARNING}", "${STREAM_TAB_WARNING_RIDING}"];

/** The sentence of `text` that holds the character at `index`. */
function sentenceAt(text: string, index: number): string {
  const starts = [0, ...[...text.matchAll(/[.!?](?=\s)/g)].map((m) => m.index + 1)];
  const start = Math.max(...starts.filter((s) => s <= index));
  const next = starts.find((s) => s > index) ?? text.length;
  return text.slice(start, next);
}

function offenders(source: string): string[] {
  return literalsIn(withoutComments(source)).flatMap((text) =>
    [...text.matchAll(SENDS)]
      .filter((m) => !WARNED.some((w) => text.includes(w)) && !/under Content/.test(sentenceAt(text, m.index)))
      .map((m) => sentenceAt(text, m.index).trim()),
  );
}

describe("copy that sends the operator into YouTube Studio", () => {
  const files = SOURCES.flatMap(filesUnder).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));

  it("carries the Stream-tab warning in the same string, or names Content in the same sentence, every time", () => {
    // The message builders the review named are in the scan, and the scan does find phrases there.
    for (const name of ["youtube/willAir.ts", "routes/broadcasts.ts", "core/stateCache.ts", "youtube/prepare.ts", "glossary.ts"]) {
      expect(files.some((f) => f.endsWith(name)), name).toBe(true);
    }
    // Every phrase in the code is inside a string the guard read: a quote the reader mis-paired
    // would otherwise hide a message from it without failing.
    for (const f of files) {
      const code = withoutComments(readFileSync(f, "utf8"));
      const inCode = [...code.matchAll(SENDS)].length;
      const inStrings = literalsIn(code).flatMap((t) => [...t.matchAll(SENDS)]).length;
      expect(inStrings, path.relative(repoRoot, f)).toBe(inCode);
    }

    const bad = files.flatMap((f) => offenders(readFileSync(f, "utf8")).map((o) => `${path.relative(repoRoot, f)}: ${o}`));
    expect(bad).toEqual([]);
  });

  it("never points at the Stream tab as the way in", () => {
    const bad = files.filter((f) => /Go live → Stream/.test(withoutComments(readFileSync(f, "utf8"))));
    expect(bad).toEqual([]);
  });

  it("catches the phrasings the review named, and lets the warning and Content through", () => {
    expect(offenders(`const m = "End the others in YouTube Studio.";`)).toHaveLength(1);
    expect(offenders(`const m = "Make the change in YouTube Studio.";`)).toHaveLength(1);
    expect(offenders(`const m = "Go into Studio and bind it.";`)).toHaveLength(1);
    expect(offenders("const m = `Bind it in YouTube Studio. ${STREAM_TAB_WARNING}`;")).toEqual([]);
    expect(offenders("const m = `Bind it in Studio. ` +\n  `${STREAM_TAB_WARNING_RIDING} Or not.`;")).toEqual([]);
    expect(offenders(`const m = "Delete it in YouTube Studio under Content.";`)).toEqual([]);
    expect(offenders(`// Close it in Studio, says this comment.\nconst m = 1;`)).toEqual([]);
    // Where something was done is not an instruction to go there.
    expect(offenders(`const m = "This may be YouTube's default rather than the one set in Studio.";`)).toEqual([]);
    expect(offenders(`const m = "It follows a broadcast made in YouTube Studio.";`)).toEqual([]);
  });

  it("does not let a warning or a Content page in another string or sentence excuse the phrase", () => {
    // The old 600-character window let a neighbouring message's warning cover this one.
    expect(offenders(`const a = "Bind it in YouTube Studio.";\nconst b = \`\${STREAM_TAB_WARNING}\`;`)).toHaveLength(1);
    expect(offenders(`const m = "Bind it in YouTube Studio. Delete the old one under Content.";`)).toHaveLength(1);
    // A nested template's strings are read too.
    expect(offenders("const m = `Not going live. ${riding ? \"Fix it in Studio\" : \"Fix it here\"}`;")).toHaveLength(1);
  });
});
