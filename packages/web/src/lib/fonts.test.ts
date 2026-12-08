import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The dashboard runs on a LAN that may have no internet, so its type ships inside the bundle and
 * nothing is fetched from a font host. Arabic titles need Arabic glyphs: Readex Pro is one family
 * drawn for both Latin and Arabic, so a single bundled face covers the app's wording and the titles.
 */
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const css = read("../index.css");
const html = read("../../index.html");

describe("the dashboard's fonts", () => {
  it("bundles Readex Pro, which covers Latin and Arabic, from a local package", () => {
    expect(css).toMatch(/@import "@fontsource-variable\/readex-pro(\/wght\.css)?"/);
  });

  it("puts Readex Pro first in the stack, ahead of the system fallbacks", () => {
    expect(css).toMatch(/--font-sans:\s*'Readex Pro Variable',\s*ui-sans-serif/);
  });

  it("ships the Arabic subset of Readex Pro", () => {
    const pkg = readFileSync(createRequire(import.meta.url).resolve("@fontsource-variable/readex-pro/wght.css"), "utf8");
    expect(pkg).toMatch(/readex-pro-arabic-wght-normal\.woff2/);
  });

  it("fetches nothing from a font host or any other server", () => {
    for (const source of [css, html]) {
      expect(source).not.toMatch(/fonts\.googleapis|fonts\.gstatic|use\.typekit|cdn\./i);
      expect(source).not.toMatch(/url\(\s*["']?https?:/i);
      expect(source).not.toMatch(/<link[^>]+href=["']https?:/i);
    }
  });
});
