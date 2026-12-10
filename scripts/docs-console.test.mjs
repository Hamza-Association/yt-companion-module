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
    // One constant in the shared contract, used by the server and by the dashboard's notice.
    const src = read(path.resolve(publicDir, "../../shared/src/contract.ts"));
    const ms = Number(String(src.match(/export const FILL_REQUEST_TTL_MS = ([\d_]+);/)?.[1]).replace(/_/g, ""));
    const s = ms / 1000;
    expect(s).toBeGreaterThan(0);
    const buses = read(path.join(publicDir, "docs/assets/buses.js"));
    const fill = String(buses.match(/desc:"Raise a fill request[^"]*"/)?.[0]);
    expect(fill).toContain(`expires after ${s}s`);
    expect(read(path.join(publicDir, "guide/fill-flow.html"))).toMatch(new RegExp(`expires after <strong>${s}(\\s|&nbsp;)seconds`));
  });

  it("sends an admin to Settings → Companion address, where every fill refusal points, and keeps the API route", () => {
    const { doc } = render("guide/fill-flow.html");
    const text = (/** @type {Element | null | undefined} */ el) => (el?.textContent ?? "").replace(/\s+/g, " ");
    const heading = doc.getElementById("companion-address");
    /** The section: everything from its heading to the next one. */
    let section = "";
    for (let el = heading?.nextElementSibling; el && !/^H[1-4]$/.test(el.tagName); el = el.nextElementSibling) {
      section += ` ${text(el)}`;
    }
    expect(section).toContain("the fill page names the address it refused and points to Settings → Companion address");
    expect(section).not.toContain("points to this section");
    const upgrading = [...doc.querySelectorAll(".callout")].find((c) => text(c).includes("Upgrading?"));
    expect(text(upgrading)).toContain("until an admin saves that address in Settings → Companion address");
    expect(text(upgrading)).toContain("The preset still applies");
    const tailscale = [...doc.querySelectorAll("p")].find((p) => text(p).includes("Over Tailscale by name?"));
    expect(text(tailscale)).toContain("save it in Settings → Companion address");
    expect(tailscale?.innerHTML).toMatch(/<strong>Settings → Companion\s+address<\/strong>/);
    expect(section).toContain("PUT /api/dashboard/companion-address");
    expect(section).toContain("API console");

    const buses = read(path.join(publicDir, "docs/assets/buses.js"));
    const put = String(buses.match(/desc:"Set \(or clear\) the Companion address[^"]*"/)?.[0]);
    expect(put).toContain("Settings → Companion address");
  });
});

describe("sending a request that changes something", () => {
  const MUTATING = ["POST", "PUT", "PATCH", "DELETE"];
  /** Renders a bus page whose network records every request but the Status poll. */
  const page = (/** @type {string} */ bus) => {
    /** @type {{ url: string, method: string, body?: string }[]} */
    const sent = [];
    const view = render(`docs/${bus}.html`, {
      fetch: async (url, init = {}) => {
        if (!String(url).endsWith("/api/dashboard/state")) sent.push({ url: String(url), method: init.method || "GET", body: init.body });
        return { ok: true, status: 200, statusText: "OK", text: async () => "{}", json: async () => ({}) };
      },
    });
    return { ...view, sent };
  };
  const take = (/** @type {Element} */ strip) => /** @type {HTMLButtonElement} */ (strip.querySelector(".take")).click();

  it("tells you, for every one, what it changes", () => {
    const { window } = render("docs/index.html");
    /** @type {{ endpoints: { m: string, path: string, changes?: string }[] }[]} */
    const buses = /** @type {any} */ (window).BUSES;
    const missing = buses
      .flatMap((b) => b.endpoints)
      .filter((ep) => MUTATING.includes(ep.m) && !ep.changes)
      .map((ep) => ep.m + " " + ep.path);
    expect(missing).toEqual([]);
  });

  it("sends nothing from a form left as it loaded, on any page, when asked first is answered Cancel", async () => {
    for (const bus of ["feedback", "action", "presets", "config"]) {
      const { doc, sent } = page(bus);
      for (const strip of doc.querySelectorAll(".strip")) {
        if (!MUTATING.includes(strip.querySelector(".jack")?.textContent ?? "")) continue;
        take(strip);
        const cancel = /** @type {HTMLButtonElement | null} */ (strip.querySelector(".confirm__cancel"));
        if (cancel) cancel.click();
      }
      await flush();
      expect([bus, sent]).toEqual([bus, []]);
    }
  });

  it("starts a JSON body empty, with its shape shown beside it, and will not send it empty", async () => {
    const { doc, sent } = page("config");
    for (const id of ["put-api-dashboard-notify", "put-api-dashboard-webhook", "put-api-dashboard-companion-address", "put-api-dashboard-service"]) {
      const strip = /** @type {HTMLElement} */ (doc.getElementById(id));
      expect([id, /** @type {HTMLTextAreaElement} */ (strip.querySelector(".raw-body")).value]).toEqual([id, ""]);
      expect([id, Boolean(strip.querySelector(".param__shape")?.textContent?.includes("{"))]).toEqual([id, true]);
      take(strip);
      await flush();
      expect([id, strip.querySelector(".confirm"), strip.querySelector(".monitor .status")?.textContent]).toEqual([id, null, "Not sent"]);
    }
    expect(sent).toEqual([]);
  });

  it("makes you choose a privacy rather than toggling it from the form's first look", () => {
    const { doc } = page("action");
    const select = /** @type {HTMLSelectElement} */ (doc.querySelector('#post-api-action-privacy [data-k="status"]'));
    expect(select.value).toBe("");
  });

  it("asks in one line, with Cancel as the default, and sends only on yes", async () => {
    const { doc, sent } = page("action");
    const strip = /** @type {HTMLElement} */ (doc.getElementById("post-api-action-undo"));
    take(strip);
    expect(strip.querySelector(".confirm__text")?.textContent).toMatch(/^This changes the live app: .+\. Send it\?$/);
    expect(doc.activeElement?.classList.contains("confirm__cancel")).toBe(true);
    expect(sent).toEqual([]);

    /** @type {HTMLButtonElement} */ (strip.querySelector(".confirm__cancel")).click();
    await flush();
    expect(strip.querySelector(".confirm")).toBeNull();
    expect(sent).toEqual([]);
    expect(doc.activeElement).toBe(strip.querySelector(".take"));

    take(strip);
    /** @type {HTMLButtonElement} */ (strip.querySelector(".confirm__send")).click();
    await flush();
    expect(sent.map((r) => r.method + " " + new URL(r.url).pathname)).toEqual(["POST /api/action/undo"]);
  });

  it("cancels on Escape", async () => {
    const { doc, window, sent } = page("action");
    const strip = /** @type {HTMLElement} */ (doc.getElementById("post-api-action-undo"));
    take(strip);
    strip.querySelector(".confirm__cancel")?.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flush();
    expect(strip.querySelector(".confirm")).toBeNull();
    expect(sent).toEqual([]);
  });

  it("asks nothing before a read", async () => {
    const { doc, sent } = page("config");
    take(/** @type {HTMLElement} */ (doc.getElementById("get-api-dashboard-notify")));
    await flush();
    expect(doc.querySelector(".confirm")).toBeNull();
    expect(sent.map((r) => r.method)).toEqual(["GET"]);
  });
});

describe("the console's LIVE/IDLE badge", () => {
  it("is rewritten only when what it says changes, so it is not re-announced on every poll", async () => {
    const { doc, window } = render("docs/action.html", { fetch: async () => state() });
    await flush();
    await flush();
    const tally = /** @type {HTMLElement} */ (doc.getElementById("tally"));
    expect(tally.textContent).toBe("LIVE");
    let writes = 0;
    new window.MutationObserver((m) => (writes += m.length)).observe(tally, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
    /** @type {HTMLButtonElement} */ (doc.getElementById("ping")).click();
    await flush();
    await flush();
    expect(writes).toBe(0);
  });
});

/**
 * Review of #104: the console must not be the easy way to move a broadcast to the default key or to
 * make a test stream public. Ad-hoc keeps the key unless one is chosen; privacy is never a default;
 * and the question asked before a write names the key it binds and says "public" when it is.
 */
describe("the console's safe defaults for broadcast writes", () => {
  /** @returns {{ doc: Document, sent: { url: string, body: any }[] }} */
  const page = (/** @type {string} */ bus) => {
    /** @type {{ url: string, body: any }[]} */
    const sent = [];
    const view = render(`docs/${bus}.html`, {
      fetch: async (url, init = {}) => {
        if (!String(url).endsWith("/api/dashboard/state")) sent.push({ url: String(url), body: init.body ? JSON.parse(String(init.body)) : undefined });
        return { ok: true, status: 200, statusText: "OK", text: async () => "{}", json: async () => ({}) };
      },
    });
    return { doc: view.doc, sent };
  };
  const strip = (/** @type {Document} */ doc, /** @type {string} */ id) => /** @type {HTMLElement} */ (doc.getElementById(id));
  const field = (/** @type {HTMLElement} */ s, /** @type {string} */ k) =>
    /** @type {HTMLInputElement & HTMLSelectElement} */ (s.querySelector(`[data-k="${k}"]`));
  const take = (/** @type {HTMLElement} */ s) => /** @type {HTMLButtonElement} */ (s.querySelector(".take")).click();
  const question = (/** @type {HTMLElement} */ s) => s.querySelector(".confirm__text")?.textContent ?? "";
  const send = async (/** @type {HTMLElement} */ s) => {
    /** @type {HTMLButtonElement} */ (s.querySelector(".confirm__send")).click();
    await flush();
  };

  it("keeps the broadcast's key on an ad-hoc update unless one is chosen", async () => {
    const { doc, sent } = page("broadcasts");
    const s = strip(doc, "post-api-dashboard-action-update");
    expect(field(s, "keepStream").selectedOptions[0]?.textContent).toMatch(/^Keep current key/);
    field(s, "title").value = "Lesson 4";
    take(s);
    expect(question(s)).not.toMatch(/key/);
    await send(s);
    expect(sent.at(-1)?.body).toEqual({ title: "Lesson 4", keepStream: true });
  });

  it("says so when the update binds the default key, or a key named here", async () => {
    const { doc, sent } = page("broadcasts");
    const s = strip(doc, "post-api-dashboard-action-update");
    field(s, "title").value = "Lesson 4";
    field(s, "keepStream").value = "";
    take(s);
    expect(question(s)).toMatch(/binds it to the default key from Settings/);
    await send(s);
    expect(sent.at(-1)?.body).toEqual({ title: "Lesson 4" });

    field(s, "keepStream").value = "true";
    field(s, "streamBoundId").value = "stream-2";
    take(s);
    expect(question(s)).toMatch(/binds it to the key stream-2/);
    await send(s);
    expect(sent.at(-1)?.body).toEqual({ title: "Lesson 4", streamBoundId: "stream-2" });
  });

  it("says “public” when an update makes the broadcast public", () => {
    for (const [bus, id] of [["broadcasts", "post-api-dashboard-action-update"], ["action", "post-api-action-update"]]) {
      const { doc } = page(bus);
      const s = strip(doc, id);
      field(s, "title").value = "Lesson 4";
      field(s, "privacyStatus").value = "public";
      take(s);
      expect([id, question(s)]).toEqual([id, expect.stringMatching(/makes it public/)]);
    }
  });

  it("makes privacy a choice, and says “public” for public and for a toggle", () => {
    for (const [bus, id] of [["broadcasts", "post-api-dashboard-action-privacy"], ["action", "post-api-action-privacy"]]) {
      const { doc } = page(bus);
      const s = strip(doc, id);
      expect([id, field(s, "status").value]).toEqual([id, ""]);
      field(s, "status").value = "public";
      take(s);
      expect([id, question(s)]).toEqual([id, expect.stringMatching(/public/)]);
      /** @type {HTMLButtonElement} */ (s.querySelector(".confirm__cancel")).click();
      field(s, "status").value = "(toggle)";
      take(s);
      expect([id, question(s)]).toEqual([id, expect.stringMatching(/private one becomes public/)]);
      field(s, "status").value = "private";
      /** @type {HTMLButtonElement} */ (s.querySelector(".confirm__cancel")).click();
      take(s);
      expect([id, question(s)]).toEqual([id, expect.not.stringMatching(/public/)]);
    }
  });

  it("will not prepare a broadcast until a privacy is chosen, and says “public” for public", async () => {
    const { doc, sent } = page("broadcasts");
    const s = strip(doc, "post-api-dashboard-broadcasts-prepare");
    field(s, "title").value = "Test";
    field(s, "scheduledStartTime").value = "2026-12-11T18:00:00Z";
    expect(field(s, "privacyStatus").value).toBe("");
    take(s);
    await flush();
    expect([s.querySelector(".confirm"), s.querySelector(".monitor .status")?.textContent]).toEqual([null, "Not sent"]);
    field(s, "privacyStatus").value = "public";
    take(s);
    expect(question(s)).toMatch(/public/);
    field(s, "privacyStatus").value = "private";
    /** @type {HTMLButtonElement} */ (s.querySelector(".confirm__cancel")).click();
    take(s);
    expect(question(s)).not.toMatch(/public/);
    expect(sent).toEqual([]);
  });

  it("says “public” when an edit makes the broadcast public", () => {
    const { doc } = page("broadcasts");
    const s = strip(doc, "patch-api-dashboard-broadcasts-id");
    /** @type {HTMLInputElement} */ (s.querySelector('[data-p="id"]')).value = "b1";
    /** @type {HTMLTextAreaElement} */ (s.querySelector(".raw-body")).value = '{"privacyStatus":"public"}';
    take(s);
    expect(question(s)).toMatch(/makes it public/);
  });
});
