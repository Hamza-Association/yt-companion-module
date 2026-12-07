import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STREAM_TAB_WARNING } from "./glossary.js";

/**
 * A grep guard on copy that sends an operator into YouTube Studio (PRD-18).
 *
 * Opening Studio's Stream tab creates a public, auto-start broadcast on the encoder's key (Test 4
 * round 2). So copy that sends someone into Studio either names a page that is not the Stream tab
 * (Content: deleting, privacy and category all live there, per YouTube's help) or carries
 * `STREAM_TAB_WARNING`. Whatever this app can do itself points at the app instead, which this
 * guard cannot check but the review can.
 *
 * It scans the source of every server message builder and the shared glossary, comments removed,
 * rather than a list of known strings: a new message is caught the day it is written. A sentence
 * may be split across concatenated literals, so the warning or the page is looked for in the text
 * that follows the phrase, not on its line.
 */
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SOURCES = ["packages/server/src", "packages/shared/src"];

/** "in Studio", "into YouTube Studio", "open Studio", "Make the change in YouTube Studio", … */
const SENDS = /\b(?:in|into|open|opening|from|via|using|through)\s+(?:YouTube\s+)?Studio\b/gi;
/** How far after the phrase the warning or the page may be: the rest of a long sentence. */
const WINDOW = 600;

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

function offenders(text: string): string[] {
  const code = withoutComments(text);
  const found: string[] = [];
  for (const m of code.matchAll(SENDS)) {
    const after = code.slice(m.index, m.index + WINDOW);
    const safe = after.includes("STREAM_TAB_WARNING") || after.includes(STREAM_TAB_WARNING) || /under Content/.test(after);
    if (!safe) found.push(code.slice(Math.max(0, m.index - 80), m.index + 120).replace(/\s+/g, " "));
  }
  return found;
}

describe("copy that sends the operator into YouTube Studio", () => {
  const files = SOURCES.flatMap(filesUnder).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));

  it("carries the Stream-tab warning, or names a page that is not the Stream tab, every time", () => {
    // The message builders the review named are in the scan, and the scan does find phrases there.
    for (const name of ["youtube/willAir.ts", "routes/broadcasts.ts", "core/stateCache.ts", "youtube/prepare.ts", "glossary.ts"]) {
      expect(files.some((f) => f.endsWith(name)), name).toBe(true);
    }
    const phrases = files.flatMap((f) => [...withoutComments(readFileSync(f, "utf8")).matchAll(SENDS)]);
    expect(phrases.length).toBeGreaterThan(3);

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
    expect(offenders(`const m = "Delete it in YouTube Studio under Content.";`)).toEqual([]);
    expect(offenders(`// Close it in Studio, says this comment.\nconst m = 1;`)).toEqual([]);
  });
});
