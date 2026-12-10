import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import { fileURLToPath } from "node:url";
import path from "node:path";

/**
 * Renders button text to a PNG so Companion can show scripts its bundled fonts cannot draw —
 * Arabic in particular, which renders as tofu boxes when passed as a plain text string (its
 * font set has no Arabic glyphs and no RTL shaping). @napi-rs/canvas draws through Skia +
 * HarfBuzz, so a registered Arabic font shapes and joins correctly.
 *
 * Two variants are produced from the live state (see buildDashboardState):
 *   - `slug`  — the short label (preset slug, else its title, else its id, or "Custom"), up to 2 lines.
 *   - `title` — the full broadcast title, up to 4 lines.
 * Both are drawn at a fixed size per script and never shrink: what doesn't fit ends in "…" after
 * the last whole word that fits (see layoutText).
 * A Companion button binds one or the other (or toggles between them) as its image.
 */

// The fonts the PNGs are drawn in; each character takes the first font that has it. English in
// Readex Pro, the dashboard's font (its Latin and Latin Extended subsets, the same files the web
// theme serves, so the Arabic falls through), and Arabic in IBM Plex Sans Arabic. Both OFL 1.1,
// licences next to the files.
const FONTS = [
  { file: "readex-pro-latin-wght-normal.woff2", family: "TitleLatin", required: false },
  { file: "readex-pro-latin-ext-wght-normal.woff2", family: "TitleLatinExt", required: false },
  // The one the PNGs can't do without; it has Latin letters of its own for a Readex file that fails
  { file: "IBMPlexSansArabic-Regular.ttf", family: "TitleArabic", required: true },
];
const FONT_STACK = FONTS.map((f) => `"${f.family}"`).join(", ");
const SIZE = 72; // Logical button face; layout math stays in these units.
// Companion already insets the image below the key's top bar, so the PNG keeps only a hairline margin
// and its text gets as much of the key's width as Companion's own text does.
const PADDING = 2;
// Supersample: draw at SIZE*SCALE so Companion downscales (crisp) on larger surfaces
// (Stream Deck +, XL, web) instead of upscaling a 72px bitmap (blurry). ctx.scale keeps
// all drawing below in logical 72px coordinates.
const SCALE = 4;
// One size per script, so image keys read as the same size as the text Companion draws on the
// deck's other keys (PRESET_TEXT_SIZE 10 in the module). Measured in Companion 5.1.4: Latin in
// Readex at 13 here is as wide and tall as that text; Arabic letters sit smaller in their font, so
// Arabic needs 15 to look the same. Text never shrinks: what doesn't fit ends in an ellipsis. A
// key takes the size of its first letter's script, so the Arabic in "Hz. Hamza Cami | جامع حمزة"
// is drawn at 13: one size on a key reads better than two sizes on one line.
const LATIN_SIZE = 13;
const RTL_SIZE = 15;
const LINE_HEIGHT = 1.2;

// Register the bundled fonts once, each on its own. Resolved relative to this module so it works
// both from src (tsx dev) and dist (compiled) — the repo's `assets/` sits two levels up from
// `core/`. Failure is non-fatal: a Readex file that fails leaves Latin to the Arabic font's own
// letters; only the Arabic font failing disables the PNGs (callers then omit them).
let fontReady = false;
for (const font of FONTS) {
  try {
    // In the packaged Electron app this resolves inside app.asar, which Skia's native file
    // reader cannot open — the fonts are asar-unpacked (electron-builder.yml), so point at the
    // real file in app.asar.unpacked instead. No-op outside Electron.
    const fontPath = fileURLToPath(new URL(`../../assets/fonts/${font.file}`, import.meta.url)).replace(
      `${path.sep}app.asar${path.sep}`,
      `${path.sep}app.asar.unpacked${path.sep}`,
    );
    if (!GlobalFonts.registerFromPath(fontPath, font.family)) throw new Error("did not register");
    if (font.required) fontReady = true;
  } catch (err) {
    const effect = font.required ? "PNGs disabled" : "Latin falls back to the Arabic font";
    console.warn(`[titleImage] ${font.file}: ${(err as Error).message}; ${effect}`);
  }
}

// The two variants differ only in how many lines they may take (as many as fit the key's height).
const MAX_LINES: Record<"slug" | "title", number> = { slug: 2, title: 4 };

// Memoize by text so a PNG is drawn only when its text actually changes — the title moves
// rarely while Companion polls/streams constantly. Bounded, oldest-evicted, so an operator
// churning through presets can't grow it without limit.
const CACHE_MAX = 64;
const cache = new Map<string, string | null>();

/**
 * Returns a base64 PNG (no data-URI prefix, ready for Companion's base64 image input) of
 * `text` drawn in the given variant, or null when the text is empty or rendering is
 * unavailable. Memoized on `kind:text`.
 */
export function renderTextPng(text: string, kind: "slug" | "title"): string | null {
  const trimmed = text.trim();
  if (!trimmed || !fontReady) return null;
  const key = `${kind}:${trimmed}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;

  const png = draw(trimmed, kind);
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, png);
  return png;
}

/** Measures a line at a font size, in logical px. */
export type Measure = (text: string, size: number) => number;

export interface Layout {
  size: number;
  lines: string[];
  rtl: boolean;
}

/**
 * Lays `text` out in the variant's box at its script's size: wrapped at spaces into at most
 * MAX_LINES[kind] lines, and no more than fit the key's height. Words are never split across lines
 * (a split Arabic word loses its joined letter forms). Text that doesn't fit keeps as many whole
 * words as fit with "…" after the last; only a word wider than the key on its own is cut short.
 */
export function layoutText(text: string, kind: "slug" | "title", measure: Measure): Layout {
  const rtl = startsRtl(text);
  const size = rtl ? RTL_SIZE : LATIN_SIZE;
  const inner = SIZE - PADDING * 2;
  const width = (t: string) => measure(t, size);
  const fits = (t: string) => width(t) <= inner;
  const room = Math.min(MAX_LINES[kind], Math.floor(inner / (size * LINE_HEIGHT)));
  const done = (lines: string[]) => ({ size, lines: lines.map((l) => markEllipsis(l, rtl)), rtl });

  const all = wrap(text, inner, width);
  // A line that doesn't fit is a single word wider than the key: the one case a word is cut
  if (all.length <= room) return done(all.map((l) => (fits(l) ? l : cut(l, fits))));
  const words = text.split(/\s+/).filter(Boolean);
  for (let n = words.length - 1; n >= 1; n--) {
    const lines = wrap(`${words.slice(0, n).join(" ")}…`, inner, width);
    if (lines.length <= room && lines.every(fits)) return done(lines);
  }
  return done([cut(words[0], fits)]);
}

/** Measures a line in the bundled fonts, in logical px. */
export const measureLine: Measure = (text, size) => {
  const ctx = createCanvas(1, 1).getContext("2d");
  ctx.font = `${size}px ${FONT_STACK}`;
  return ctx.measureText(text).width;
};

function draw(text: string, kind: "slug" | "title"): string | null {
  try {
    const canvas = createCanvas(SIZE * SCALE, SIZE * SCALE);
    const ctx = canvas.getContext("2d");
    ctx.scale(SCALE, SCALE); // work in logical 72px units; output is 4× denser.
    const { size, lines, rtl } = layoutText(text, kind, measureLine);

    ctx.font = `${size}px ${FONT_STACK}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    // The paragraph's direction follows its first letter, as dir="auto" does, so an Arabic title
    // reads right to left and "Hz. Hamza Cami | جامع حمزة" keeps its English first.
    ctx.direction = rtl ? "rtl" : "ltr";
    // Plain white text, as Companion draws the deck's other keys: no outline.
    ctx.fillStyle = "#ffffff";
    const lineHeight = size * LINE_HEIGHT;
    let y = SIZE / 2 - (lineHeight * lines.length) / 2 + lineHeight / 2;
    for (const line of lines) {
      ctx.fillText(line, SIZE / 2, y);
      y += lineHeight;
    }
    return canvas.toBuffer("image/png").toString("base64");
  } catch (err) {
    console.warn(`[titleImage] render failed: ${(err as Error).message}`);
    return null;
  }
}

/** A letter of Arabic (or another right-to-left script). */
const RTL_LETTER = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

/** True when the first letter is Arabic (or another right-to-left script). */
export function startsRtl(text: string): boolean {
  const first = text.match(/[\p{L}]/u)?.[0] ?? "";
  return RTL_LETTER.test(first);
}

/** Greedy word wrap at spaces; a word wider than the box gets a line of its own. */
function wrap(text: string, max: number, width: (t: string) => number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const candidate = line ? `${line} ${word}` : word;
    if (!line || width(candidate) <= max) line = candidate;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** Cuts a word wider than the key short, ending it in "…". */
function cut(word: string, fits: (t: string) => boolean): string {
  let chars = [...word.replace(/…$/, "")];
  while (chars.length && !fits(`${chars.join("")}…`)) chars = chars.slice(0, -1);
  return `${chars.join("").trimEnd()}…`;
}

/**
 * Keeps a line's "…" at the cut end of the word before it when that word is written the other way
 * from the line. The "…" takes the line's direction otherwise, which in an English line puts it on
 * the right of an Arabic word, beside its first letter. A right-to-left mark after it (or a
 * left-to-right one, for an English word in an Arabic line) joins it to the word's run.
 */
function markEllipsis(line: string, rtl: boolean): string {
  if (!line.endsWith("…")) return line;
  const last = line.match(/\p{L}(?=[^\p{L}]*$)/u)?.[0] ?? "";
  const wordRtl = RTL_LETTER.test(last);
  if (!last || wordRtl === rtl) return line;
  return `${line}${wordRtl ? "\u200F" : "\u200E"}`;
}
