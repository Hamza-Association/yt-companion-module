// @ts-check
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { publicDir, render } from "./docs-dom.mjs";

/**
 * The API console's behaviour beyond "it renders" (docs-render.test.mjs): the Status panel, the
 * endpoint strips and the sidebar, run in a DOM against a stand-in network.
 */
const flush = () => new Promise((r) => setTimeout(r, 0));
const read = (/** @type {string} */ p) => fs.readFileSync(p, "utf8");

/** A response from /api/dashboard/state, as the console reads it. */
const state = (/** @type {Record<string, unknown>} */ over = {}) => ({
  ok: true,
  status: 200,
  statusText: "OK",
  json: async () => ({
    status: { isLive: true, title: "Lesson 41", noTarget: false },
    health: "ok",
    busy: false,
    quota: { used: 12, limit: 10000 },
    ...over,
  }),
});

describe("the console's Status panel", () => {
  it("has a class of its own, which no response label shares", () => {
    const { doc } = render("docs/action.html");
    const panel = doc.getElementById("status");
    expect(panel?.classList.contains("status-panel")).toBe(true);
    // Every label that reports a response is a `.status` too: the panel's rules must not reach it.
    const css = read(path.join(publicDir, "docs/assets/console.css")).replace(/\/\*[\s\S]*?\*\//g, "");
    const selectors = [...css.matchAll(/([^{}]+)\{/g)].flatMap((m) => m[1].split(",").map((s) => s.trim()));
    const bare = selectors.filter((s) => /(^|[\s>+~(])\.status(?![\w-])/.test(s) && !/\.monitor/.test(s));
    expect(bare).toEqual([]);
  });

  it("stops showing On air once contact with the server is lost", async () => {
    let fail = false;
    const { doc } = render("docs/action.html", {
      fetch: async () => {
        if (fail) throw new TypeError("Failed to fetch");
        return state();
      },
    });
    await flush();
    await flush();
    const lamp = /** @type {HTMLElement} */ (doc.getElementById("lamp-air"));
    const air = /** @type {HTMLElement} */ (doc.getElementById("v-air"));
    expect([lamp.classList.contains("is-on"), air.classList.contains("is-live"), air.textContent]).toEqual([true, true, "LIVE"]);

    fail = true;
    /** @type {HTMLButtonElement} */ (doc.getElementById("ping")).click();
    await flush();
    await flush();
    expect([lamp.classList.contains("is-on"), air.classList.contains("is-live"), air.textContent]).toEqual([false, false, "—"]);
    expect(doc.getElementById("tally")?.classList.contains("badge--live")).toBe(false);
  });
});

describe("the console's endpoint strips", () => {
  it("opens the endpoint a link goes to, not only scrolls to it", async () => {
    const { doc, window } = render("docs/action.html");
    const strip = /** @type {HTMLElement} */ (doc.getElementById("post-api-action-undo"));
    expect(strip.classList.contains("is-open")).toBe(false);
    window.location.hash = "#post-api-action-undo";
    await new Promise((r) => window.addEventListener("hashchange", r, { once: true }));
    expect(strip.classList.contains("is-open")).toBe(true);
    expect(strip.querySelector(".strip__head")?.getAttribute("aria-expanded")).toBe("true");
  });

  it("announces the response's status line, not every frame of its body", () => {
    const { doc } = render("docs/action.html");
    const mon = /** @type {HTMLElement} */ (doc.querySelector("#post-api-action-undo .monitor"));
    expect(mon.hasAttribute("aria-live")).toBe(false);
    expect(mon.querySelector(".status")?.getAttribute("aria-live")).toBe("polite");
    expect(mon.querySelector("pre")?.closest("[aria-live]")).toBeNull();
  });
});

describe("the console's sidebar", () => {
  it("lists every endpoint on the index, each linking to its place on its bus page", () => {
    const { doc, window } = render("docs/index.html");
    /** @type {{ id: string, endpoints: { m: string, path: string }[] }[]} */
    const buses = /** @type {any} */ (window).BUSES;
    const slug = (/** @type {{ m: string, path: string }} */ ep) =>
      (ep.m + ep.path).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
    const want = buses.flatMap((b) => b.endpoints.map((ep) => `./${b.id}.html#${slug(ep)}`));
    const got = [...doc.querySelectorAll("#rail a.rail__ep")].map((a) => a.getAttribute("href"));
    expect(got).toEqual(want);
  });

  it("keeps a bus page's endpoint links on the page", () => {
    const { doc } = render("docs/action.html");
    const hrefs = [...doc.querySelectorAll("#rail a.rail__ep")].map((a) => a.getAttribute("href"));
    expect(hrefs.length).toBeGreaterThan(0);
    for (const h of hrefs) expect(h).toMatch(/^#post-api-action-/);
  });
});

describe("the frame's Appearance menu", () => {
  it("closes when another button in the top bar is pressed", async () => {
    const { doc, window } = render("docs/action.html");
    await new Promise((r) => (doc.readyState === "loading" ? window.addEventListener("DOMContentLoaded", r) : r(null)));
    /** @type {HTMLButtonElement} */ (doc.querySelector("[data-theme-toggle]")).click();
    expect(doc.getElementById("appearance-menu")?.hidden).toBe(false);
    /** @type {HTMLButtonElement} */ (doc.querySelector("[data-status-toggle]")).click();
    expect(doc.getElementById("appearance-menu")?.hidden).toBe(true);
  });
});

describe("what the doc sites say about fill requests", () => {
  it("gives the expiry the server uses", () => {
    const src = read(path.resolve(publicDir, "../src/core/fillRequests.ts"));
    const ms = Number(String(src.match(/const TTL_MS = ([\d_]+);/)?.[1]).replace(/_/g, ""));
    const s = ms / 1000;
    expect(s).toBeGreaterThan(0);
    const buses = read(path.join(publicDir, "docs/assets/buses.js"));
    const fill = String(buses.match(/desc:"Raise a fill request[^"]*"/)?.[0]);
    expect(fill).toContain(`expires after ${s}s`);
    expect(read(path.join(publicDir, "guide/fill-flow.html"))).toMatch(new RegExp(`expires after <strong>${s}(\\s|&nbsp;)seconds`));
  });
});
