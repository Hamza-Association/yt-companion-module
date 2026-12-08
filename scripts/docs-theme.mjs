// @ts-check
/**
 * Carries the dashboard's look over to the two static doc sites (the manual at /guide and the API
 * console at /docs), which have no build step and cannot import the dashboard's Tailwind CSS.
 *
 * Reads `packages/web/src/index.css`, the dashboard's one source of design tokens, and writes
 * `packages/server/public/theme/`:
 *
 *   tokens.css   the dashboard's light and dark colour tokens, radius scale and font stack, and
 *                the @font-face rules for its fonts
 *   fonts/       the font files those rules load, copied from the dashboard's @fontsource
 *                packages, with their licences. Served locally: the LAN may be offline.
 *
 * Fonts are three custom properties: --font-latin, --font-arabic and --font-sans (the two, then
 * the system fallbacks). They come from the dashboard's own --font-sans, so a font change is made
 * once, in the dashboard (its @fontsource imports and --font-sans), and carried here by running
 * `npm run docs:theme`. scripts/docs-theme.test.mjs fails while the two disagree.
 *
 *   node scripts/docs-theme.mjs          write the files
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webDir = path.join(root, "packages", "web");
export const sourceCss = path.join(webDir, "src", "index.css");
export const themeDir = path.join(root, "packages", "server", "public", "theme");

/** The body of the first `selector { … }` block, braces balanced. */
function block(/** @type {string} */ css, /** @type {string} */ selector) {
  const start = css.indexOf(`${selector} {`);
  if (start === -1) throw new Error(`index.css has no "${selector} {" block`);
  let depth = 0;
  for (let i = css.indexOf("{", start); i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(css.indexOf("{", start) + 1, i);
  }
  throw new Error(`unbalanced "${selector}" block in index.css`);
}

/** `--name: value;` declarations of a block, in order, comments dropped. */
function declarations(/** @type {string} */ body) {
  return [...body.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(
    (m) => /** @type {[string, string]} */ ([m[1], m[2].trim().replace(/\s+/g, " ")]),
  );
}

/** The code face when the dashboard names none: the system monospace, as Tailwind's default. */
const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace";

/** Splits a font-family list on its top-level commas. */
function families(/** @type {string} */ stack) {
  return stack.split(",").map((f) => f.trim()).filter(Boolean);
}

/**
 * Everything the theme folder should hold, computed from the dashboard without writing anything.
 * `opts.source` stands in for index.css's text (tests).
 * @param {{ source?: string }} [opts]
 * @returns {{ css: string, files: { name: string, from: string }[] }}
 */
export function renderTheme(opts = {}) {
  const css = opts.source ?? fs.readFileSync(sourceCss, "utf8");
  const theme = Object.fromEntries(declarations(block(css, "@theme inline")));

  const sans = theme["--font-sans"];
  if (!sans) throw new Error("index.css defines no --font-sans");
  const [latin, arabic, ...fallback] = families(sans);
  if (!latin || !arabic) throw new Error("--font-sans must name a Latin face, then an Arabic face");

  // The radius scale, as Tailwind derives it from --radius in the dashboard's @theme.
  const radii = Object.entries(theme).filter(([k]) => k.startsWith("--radius-"));

  // The fonts: each @fontsource import the dashboard makes, its @font-face rules pointed at a
  // local copy of the file they load.
  const require = createRequire(path.join(webDir, "package.json"));
  /** @type {{ name: string, from: string }[]} */
  const files = [];
  const faces = [];
  /** Adds a file once: two imports from one package share its licence, and may share files. */
  const add = (/** @type {string} */ name, /** @type {string} */ from) => {
    if (!files.some((f) => f.name === name)) files.push({ name, from });
  };
  for (const [, spec] of css.matchAll(/@import\s+"(@fontsource[^"]+)"/g)) {
    const entry = require.resolve(spec.endsWith(".css") ? spec : `${spec}/index.css`);
    // The full scoped name: @fontsource/x and @fontsource-variable/x are different packages.
    const pkg = spec.split("/").slice(0, 2).join("/");
    const pkgDir = path.dirname(require.resolve(`${pkg}/package.json`));
    add(`${pkg.replace(/^@/, "").replace("/", "-")}.LICENSE.txt`, path.join(pkgDir, "LICENSE"));
    const rules = fs.readFileSync(entry, "utf8").replace(/url\(\.\/files\/([^)]+)\)/g, (_m, file) => {
      add(file, path.join(pkgDir, "files", file));
      return `url(./fonts/${file})`;
    });
    faces.push(`/* ${spec} */\n${rules.trim()}`);
  }

  const lines = (/** @type {[string, string][]} */ decls) => decls.map(([k, v]) => `  ${k}: ${v};`).join("\n");

  const out = `/*
 * GENERATED by scripts/docs-theme.mjs from packages/web/src/index.css. Do not edit by hand:
 * change the dashboard, then run \`npm run docs:theme\`.
 *
 * The dashboard's design tokens for the static doc sites (/guide and /docs), light and dark,
 * and its fonts, served from ./fonts (never from a font host: the LAN may be offline).
 */

${faces.join("\n\n")}

:root {
  /* Fonts. One property per script, so either can change in one place. */
  --font-latin: ${latin};
  --font-arabic: ${arabic};
  --font-sans: ${["var(--font-latin)", "var(--font-arabic)", ...fallback].join(", ")};
  --font-heading: var(--font-sans);
  --font-mono: ${theme["--font-mono"] ?? MONO};

${lines(declarations(block(css, ":root")))}

${lines(radii)}
}

.dark {
${lines(declarations(block(css, ".dark")))}
}
`;
  return { css: out, files };
}

function main() {
  const { css, files } = renderTheme();
  const fontsDir = path.join(themeDir, "fonts");
  fs.rmSync(fontsDir, { recursive: true, force: true });
  fs.mkdirSync(fontsDir, { recursive: true });
  for (const f of files) fs.copyFileSync(f.from, path.join(fontsDir, f.name));
  fs.writeFileSync(path.join(themeDir, "tokens.css"), css);
  console.log(`[docs-theme] wrote theme/tokens.css and ${files.length} font files`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
