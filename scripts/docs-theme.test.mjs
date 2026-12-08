// @ts-check
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { renderTheme, sourceCss, themeDir } from "./docs-theme.mjs";
import { publicDir, render } from "./docs-dom.mjs";
import { JSDOM } from "jsdom";

/**
 * The manual and the API console wear the dashboard's look through public/theme/, generated from
 * the dashboard's own stylesheet. These tests keep the two from drifting apart, and keep the doc
 * sites' fonts on this machine: the LAN may be offline, so nothing may come from a font host.
 */
const read = (/** @type {string} */ p) => fs.readFileSync(p, "utf8");
const tokens = read(path.join(themeDir, "tokens.css"));

describe("the doc sites' theme", () => {
  it("is the dashboard's current tokens: run `npm run docs:theme` after changing them", () => {
    const { css, files } = renderTheme();
    expect(tokens).toBe(css);
    for (const f of files) {
      const copy = path.join(themeDir, "fonts", f.name);
      expect([f.name, fs.existsSync(copy)]).toEqual([f.name, true]);
      expect([f.name, fs.readFileSync(copy).equals(fs.readFileSync(f.from))]).toEqual([f.name, true]);
    }
    // No stale font left behind from an earlier choice.
    expect(fs.readdirSync(path.join(themeDir, "fonts")).sort()).toEqual(files.map((f) => f.name).sort());
  });

  it("copies each font package's licence once, named by the package's full scoped name", () => {
    // Two imports from one package (the dashboard importing it twice, as a weights-only font
    // does once per weight) still mean one licence.
    const real = read(sourceCss);
    const first = String(real.match(/@import\s+"@fontsource[^"]+";/)?.[0]);
    const { files } = renderTheme({ source: real.replace(first, `${first}\n${first}`) });
    const names = files.map((f) => f.name);
    expect(names.length).toBe(new Set(names).size);
    const pkgs = new Set([...real.matchAll(/@import\s+"(@fontsource[^/]*\/[^/"]+)/g)].map((m) => m[1]));
    // Named by the full scoped name: @fontsource/x and @fontsource-variable/x would otherwise clash.
    expect(names.filter((n) => n.endsWith(".LICENSE.txt")).sort()).toEqual(
      [...pkgs].map((p) => `${p.slice(1).replace("/", "-")}.LICENSE.txt`).sort(),
    );
  });

  it("writes CSS that parses, whatever the dashboard's font stack leaves out", () => {
    const real = read(sourceCss);
    const sans = String(real.match(/--font-sans:\s*([^;]+);/)?.[1]);
    const [latin, arabic] = sans.split(",").map((f) => f.trim());
    const variants = {
      "as it is": real,
      "no fallbacks": real.replace(sans, `${latin}, ${arabic}`),
      "no --font-mono": real.replace(/\n\s*--font-mono:[^;]+;/, ""),
    };
    for (const [name, source] of Object.entries(variants)) {
      expect([name, source !== real || name === "as it is"]).toEqual([name, true]);
      const { css } = renderTheme({ source });
      const dom = new JSDOM(`<style>${css}</style>`);
      const sheet = /** @type {CSSStyleSheet} */ (dom.window.document.querySelector("style")?.sheet);
      const root = /** @type {CSSStyleRule} */ ([...sheet.cssRules].find((r) => /** @type {CSSStyleRule} */ (r).selectorText === ":root"));
      expect([name, Boolean(root), [...sheet.cssRules].some((r) => r.constructor.name === "CSSFontFaceRule")]).toEqual([name, true, true]);
      for (const prop of ["--font-latin", "--font-arabic", "--font-sans", "--font-mono"]) {
        const value = root.style.getPropertyValue(prop).trim();
        const items = value.split(",").map((f) => f.trim());
        // A family list with no empty item and nothing JavaScript spelled into it.
        expect([name, prop, items.every((f) => f !== "" && f !== "undefined" && f !== "null")]).toEqual([name, prop, true]);
      }
    }
  });

  it("names its fonts once, as custom properties, Latin then Arabic", () => {
    // Whatever the dashboard names first and second in its --font-sans, so a font change there
    // needs no change here.
    const stack = String(read(sourceCss).match(/--font-sans:\s*([^;]+);/)?.[1]).split(",").map((f) => f.trim());
    expect(tokens).toContain(`--font-latin: ${stack[0]};`);
    expect(tokens).toContain(`--font-arabic: ${stack[1]};`);
    expect(tokens).toMatch(/--font-sans:\s*var\(--font-latin\),\s*var\(--font-arabic\),/);
    // Everything else uses the properties, never a family name of its own.
    for (const file of ["theme/shell.css", "guide/assets/guide.css", "docs/assets/console.css"]) {
      const src = read(path.join(publicDir, file));
      const families = [...src.matchAll(/font-family:\s*([^;]+);/g)].map((m) => m[1].trim());
      for (const f of families) expect([file, f]).toEqual([file, expect.stringMatching(/^(var\(--font-[a-z]+\)(,\s*)?)+$|^inherit$/)]);
    }
  });

  it("loads its fonts from this server, never from a font host", () => {
    const urls = [...tokens.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]);
    expect(urls.length).toBeGreaterThan(0);
    // woff2, and the woff fallback that static @fontsource packages also list.
    for (const u of urls) expect(u).toMatch(/^\.\/fonts\/[\w.-]+\.woff2?$/);
    for (const file of fs.readdirSync(themeDir).filter((f) => /\.(css|js)$/.test(f))) {
      expect([file, /fonts\.googleapis|fonts\.gstatic|use\.typekit|url\(\s*["']?https?:/i.test(read(path.join(themeDir, file)))]).toEqual([file, false]);
    }
  });

  it("is loaded by every page of both sites, before the site's own stylesheet", () => {
    for (const site of ["guide", "docs"]) {
      for (const page of fs.readdirSync(path.join(publicDir, site)).filter((f) => f.endsWith(".html"))) {
        const html = read(path.join(publicDir, site, page));
        const at = (/** @type {string} */ s) => html.indexOf(s);
        expect([page, at('<script src="../theme/shell.js"></script>') > -1]).toEqual([page, true]);
        expect([page, at('href="../theme/tokens.css"') > -1 && at('href="../theme/tokens.css"') < at('href="../theme/shell.css"')]).toEqual([page, true]);
        expect([page, at('href="../theme/shell.css"') < at(site === "guide" ? "guide.css" : "console.css")]).toEqual([page, true]);
      }
    }
  });
});

describe("the frame's controls", () => {
  // The frame wires itself on DOMContentLoaded, which jsdom fires after the parse returns.
  const loaded = (/** @type {Window} */ w) => new Promise((r) => (w.document.readyState === "loading" ? w.addEventListener("DOMContentLoaded", r) : r(null)));

  it("keeps the dashboard's appearance choice: same storage key, applied to <html>", async () => {
    const { doc, window, errors } = render("guide/index.html");
    await loaded(window);
    expect(errors).toEqual([]);
    const button = /** @type {HTMLButtonElement} */ (doc.querySelector("[data-theme-toggle]"));
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    button.click();
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const items = [...doc.querySelectorAll('#appearance-menu [role="menuitemradio"]')];
    expect(items.map((i) => i.textContent)).toEqual(["Light", "Dark", "Same as this device"]);
    /** @type {HTMLButtonElement} */ (items[1]).click();
    expect(window.localStorage.getItem("ytc.theme")).toBe("dark");
    expect(doc.documentElement.classList.contains("dark")).toBe(true);
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  it("names the sidebar toggle and says whether the sidebar is shown", async () => {
    const { doc, window } = render("docs/index.html");
    await loaded(window);
    const toggle = /** @type {HTMLButtonElement} */ (doc.querySelector("[data-sidebar-toggle]"));
    expect(toggle.getAttribute("aria-controls")).toBe("sidebar");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    toggle.click();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(doc.documentElement.dataset.sidebar).toBe("collapsed");
  });
});
