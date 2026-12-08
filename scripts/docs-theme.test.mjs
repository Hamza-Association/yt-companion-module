// @ts-check
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { renderTheme, themeDir } from "./docs-theme.mjs";
import { publicDir, render } from "./docs-dom.mjs";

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

  it("names its fonts once, as custom properties, Latin then Arabic", () => {
    expect(tokens).toMatch(/--font-latin:\s*'Inter Variable';/);
    expect(tokens).toMatch(/--font-arabic:\s*'Noto Sans Arabic Variable';/);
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
    for (const u of urls) expect(u).toMatch(/^\.\/fonts\/[\w.-]+\.woff2$/);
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
