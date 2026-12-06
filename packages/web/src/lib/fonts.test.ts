import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The dashboard runs on a LAN that may have no internet, so its type ships inside the bundle and
 * nothing is fetched from a font host. Arabic titles need a face with Arabic glyphs; the Latin
 * face has none, so both are bundled and the Arabic one follows it in the stack.
 */
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const css = read("../index.css");
const html = read("../../index.html");

describe("the dashboard's fonts", () => {
  it("bundles a Latin face and an Arabic face from local packages", () => {
    expect(css).toMatch(/@import "@fontsource-variable\/inter"/);
    expect(css).toMatch(/@import "@fontsource-variable\/noto-sans-arabic"/);
  });

  it("puts the Arabic face in the stack behind the Latin one", () => {
    expect(css).toMatch(/--font-sans:\s*'Inter Variable',\s*'Noto Sans Arabic Variable'/);
  });

  it("fetches nothing from a font host or any other server", () => {
    for (const source of [css, html]) {
      expect(source).not.toMatch(/fonts\.googleapis|fonts\.gstatic|use\.typekit|cdn\./i);
      expect(source).not.toMatch(/url\(\s*["']?https?:/i);
      expect(source).not.toMatch(/<link[^>]+href=["']https?:/i);
    }
  });
});
