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
 *   - `slug`  — the short label (preset slug, preset id, or "Custom"), up to 2 lines.
 *   - `title` — the full broadcast title, up to 4 lines.
 * Both are drawn at the deck's text size and shrink only when they don't fit (see layoutText).
 * A Companion button binds one or the other (or toggles between them) as its image.
 */

// The fonts the PNGs are drawn in; each character takes the first font that has it. English in
// Readex Pro, the dashboard's font (its Latin and Latin Extended subsets, the same files the web
// theme serves, so the Arabic falls through), and Arabic in IBM Plex Sans Arabic. Both OFL 1.1,
// licences next to the files.
const FONTS = [
  { file: "readex-pro-latin-wght-normal.woff2", family: "TitleLatin" },
  { file: "readex-pro-latin-ext-wght-normal.woff2", family: "TitleLatinExt" },
  { file: "IBMPlexSansArabic-Regular.ttf", family: "TitleArabic" },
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
// Arabic needs 15 to look the same. Text never shrinks: what doesn't fit ends in an ellipsis.
const LATIN_SIZE = 13;
const RTL_SIZE = 15;
const LINE_HEIGHT = 1.2;

// Register the bundled fonts once. Resolved relative to this module so it works both from src
// (tsx dev) and dist (compiled) — the repo's `assets/` sits two levels up from `core/`. Failure
// is non-fatal: rendering degrades to null and callers omit the PNG.
let fontReady = false;
try {
  for (const font of FONTS) {
    // In the packaged Electron app this resolves inside app.asar, which Skia's native file
    // reader cannot open — the fonts are asar-unpacked (electron-builder.yml), so point at the
    // real file in app.asar.unpacked instead. No-op outside Electron.
    const fontPath = fileURLToPath(new URL(`../../assets/fonts/${font.file}`, import.meta.url)).replace(
      `${path.sep}app.asar${path.sep}`,
      `${path.sep}app.asar.unpacked${path.sep}`,
    );
    if (!GlobalFonts.registerFromPath(fontPath, font.family)) throw new Error(`${font.file} did not register`);
  }
  fontReady = true;
} catch (err) {
  console.warn(`[titleImage] canvas/font init failed; PNGs disabled: ${(err as Error).message}`);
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
 * Lays `text` out in the variant's box at its script's size: wrapped at spaces into at most MAX_LINES[kind]
 * lines, and no more than fit the key's height. Words are never split across lines (a split Arabic
 * word loses its joined letter forms). Text that doesn't fit keeps its first lines and ends in "…",
 * and a single word wider than the key is cut short the same way.
 */
export function layoutText(text: string, kind: "slug" | "title", measure: Measure): Layout {
  const rtl = startsRtl(text);
  const size = rtl ? RTL_SIZE : LATIN_SIZE;
  const inner = SIZE - PADDING * 2;
  const fits = (t: string) => measure(t, size) <= inner;
  const room = Math.min(MAX_LINES[kind], Math.floor(inner / (size * LINE_HEIGHT)));
  const all = wrap(text, inner, (t) => measure(t, size));
  const lines = all.slice(0, room).map((l) => (fits(l) ? l : ellipsize(l, fits)));
  if (all.length > room) lines[room - 1] = ellipsize(`${lines[room - 1]}…`, fits);
  return { size, lines, rtl };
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

/** True when the first letter is Arabic (or another right-to-left script). */
export function startsRtl(text: string): boolean {
  const first = text.match(/[\p{L}]/u)?.[0] ?? "";
  return /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/.test(first);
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

/**
 * Shortens a line until it fits, ending it with an ellipsis: whole words go first ("الصبر…", not
 * "الصبر ع…"), and only a single word too wide on its own is cut mid-word.
 */
function ellipsize(line: string, fits: (t: string) => boolean): string {
  const ell = "…";
  const words = line.replace(/…$/, "").split(" ");
  while (words.length > 1 && !fits(`${words.join(" ")}${ell}`)) words.pop();
  let s = words.join(" ");
  while (s && !fits(s + ell)) s = s.slice(0, -1).trimEnd();
  return s + ell;
}
