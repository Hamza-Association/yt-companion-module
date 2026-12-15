// @ts-check
import { describe, it, expect } from "vitest";
import { render } from "./docs-dom.mjs";

/**
 * The doc sites are the only browser code with no framework and no build step behind it: a typo in
 * `nav.js` or `console.js` is invisible to typecheck, invisible to the static page tests, and shows
 * up as an empty sidebar in front of an operator. So run the pages for real, in a DOM (see
 * `docs-dom.mjs`), and assert the two shared scripts render what the split depends on.
 */

describe("guide pages render", () => {
  it("builds the shared sidebar on every page, with the current page expanded into sections", () => {
    const { doc, errors } = render("guide/companion.html");
    expect(errors).toEqual([]);

    const links = [...doc.querySelectorAll("nav.toc a")].map((a) => a.textContent);
    // Other pages appear as one entry each…
    expect(links).toContain("How it works");
    expect(links).toContain("Redirect / fill flow");
    // …and the page you are on expands into its own sections.
    expect(links).toContain("Every action");
    expect(links).toContain("State on the keys");

    // Every section link on the current page points at an element that exists on it.
    for (const a of doc.querySelectorAll("nav.toc a[data-section]")) {
      const id = a.getAttribute("data-section");
      expect([id, Boolean(doc.getElementById(String(id)))]).toEqual([id, true]);
    }
  });

  it("adds a pager so the split reads as one document", () => {
    const { doc } = render("guide/setup.html");
    const pager = [...doc.querySelectorAll("nav.pager a")].map((a) => a.getAttribute("href"));
    expect(pager).toEqual(["./index.html", "./how-youtube-live-works.html"]);
  });

  it("lists every section of the YouTube explainer, and each one exists on it", () => {
    const { doc, errors } = render("guide/how-youtube-live-works.html");
    expect(errors).toEqual([]);
    const sections = [...doc.querySelectorAll("nav.toc a[data-section]")].map((a) => a.getAttribute("data-section"));
    expect(sections.length).toBeGreaterThan(5);
    for (const id of sections) expect([id, Boolean(doc.getElementById(String(id)))]).toEqual([id, true]);
    // Every section on the page is in the sidebar, so none is left unreachable from the nav.
    const onPage = [...doc.querySelectorAll("main section[id]")].map((s) => s.id);
    expect(onPage).toEqual(sections);
  });
});

describe("the Things to know page", () => {
  // Caveats audit, 2026-12-15: every surprise an operator should know before the show, grouped by
  // situation. Reachable from the sidebar and the index, and every section is in the sidebar.
  it("lists each of its sections in the sidebar, and the index links to it", () => {
    const { doc, errors } = render("guide/things-to-know.html");
    expect(errors).toEqual([]);
    const sections = [...doc.querySelectorAll("nav.toc a[data-section]")].map((a) => a.getAttribute("data-section"));
    const onPage = [...doc.querySelectorAll("main section[id]")].map((s) => s.id);
    expect(onPage).toEqual(sections);
    expect(sections).toEqual(["tk-presets", "tk-privacy", "tk-which", "tk-golive", "tk-companion", "tk-limits"]);
    const index = render("guide/index.html").doc;
    expect([...index.querySelectorAll("main a")].some((a) => a.getAttribute("href") === "./things-to-know.html")).toBe(true);
    expect([...index.querySelectorAll("nav.toc a")].map((a) => a.textContent)).toContain("Things to know");
  });
});

describe("docs console pages render", () => {
  it("draws only its own bus, as testable endpoint strips", () => {
    const { doc, errors } = render("docs/action.html");
    expect(errors).toEqual([]);

    const buses = [...doc.querySelectorAll("#buses section.bus")].map((s) => s.id);
    expect(buses).toEqual(["action"]);

    // One strip per endpoint in the bus, each with the method jack and a send button.
    const strips = [...doc.querySelectorAll("#buses .strip")].map((s) => s.id);
    expect(strips).toContain("post-api-action-preset");
    expect(strips).toContain("post-api-action-undo");
    expect(doc.querySelectorAll("#buses .strip .jack").length).toBe(strips.length);
  });

  it("keeps the rail a full index — the other buses link to their own pages", () => {
    const { doc } = render("docs/action.html");
    const railBuses = [...doc.querySelectorAll(".rail__bus")].map((a) => a.getAttribute("href"));
    expect(railBuses).toEqual([
      "./feedback.html",
      "./action.html",
      "./presets.html",
      "./config.html",
      "./broadcasts.html",
    ]);
    expect(doc.querySelector(".rail__bus.is-on")?.getAttribute("href")).toBe("./action.html");
  });

  it("opens an endpoint from a real button that says whether it is open", () => {
    const { doc } = render("docs/action.html");
    const strip = /** @type {HTMLElement} */ (doc.getElementById("post-api-action-undo"));
    const head = /** @type {HTMLButtonElement} */ (strip.querySelector("button.strip__head"));
    expect(head.getAttribute("aria-expanded")).toBe("false");
    expect(doc.getElementById(String(head.getAttribute("aria-controls")))).not.toBeNull();
    head.click();
    expect(head.getAttribute("aria-expanded")).toBe("true");
    expect(strip.classList.contains("is-open")).toBe(true);
    // Every form control has a label tied to it.
    for (const input of strip.querySelectorAll("input, textarea, select")) {
      expect(doc.querySelector(`label[for="${input.id}"]`)).not.toBeNull();
    }
  });

  it("offers expectTargetId on every action that takes it, and expectUndoAt on undo", () => {
    const { doc } = render("docs/action.html");
    for (const id of ["preset", "update", "privacy", "undo"]) {
      expect([id, Boolean(doc.querySelector(`#post-api-action-${id} [data-k="expectTargetId"]`))]).toEqual([id, true]);
    }
    expect(doc.querySelector('#post-api-action-undo [data-k="expectUndoAt"]')).not.toBeNull();
  });

  it("sends a JSON field as the value it spells, and refuses one that does not parse", async () => {
    const { doc, window } = render("docs/action.html");
    /** @type {{ url: string, body: unknown }[]} */
    const sent = [];
    // @ts-expect-error — a stand-in that records what the form sends.
    window.fetch = async (url, init) => {
      if (init && init.body) sent.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return { ok: true, status: 200, statusText: "OK", text: async () => "{}", json: async () => ({}) };
    };
    const strip = /** @type {HTMLElement} */ (doc.getElementById("post-api-action-preset"));
    const field = (/** @type {string} */ k) => /** @type {HTMLInputElement} */ (strip.querySelector(`[data-k="${k}"]`));
    field("presetId").value = "p1";
    field("vars").value = "{bad";
    /** @type {HTMLButtonElement} */ (strip.querySelector(".take")).click();
    await new Promise((r) => setTimeout(r, 0));
    expect(strip.querySelector(".monitor .status")?.textContent).toBe("Not sent");
    field("vars").value = '{"lesson":"41"}';
    /** @type {HTMLButtonElement} */ (strip.querySelector(".take")).click();
    // It changes the broadcast, so it asks first.
    /** @type {HTMLButtonElement} */ (strip.querySelector(".confirm__send")).click();
    await new Promise((r) => setTimeout(r, 10));
    expect(sent.at(-1)?.body).toEqual({ presetId: "p1", vars: { lesson: "41" } });
  });

  it("draws the Broadcasts page, with the dashboard's action base and the routes that were missing", () => {
    const { doc, errors } = render("docs/broadcasts.html");
    expect(errors).toEqual([]);
    expect([...doc.querySelectorAll("#buses section.bus")].map((s) => s.id)).toEqual(["broadcasts"]);
    const strips = [...doc.querySelectorAll("#buses .strip")].map((s) => s.id);
    for (const id of [
      "get-api-dashboard-broadcasts",
      "patch-api-dashboard-broadcasts-id",
      "delete-api-dashboard-broadcasts-id",
      "put-api-dashboard-target",
      "get-api-dashboard-ingestion",
      "get-api-dashboard-logs",
      "post-api-dashboard-action-update",
    ]) {
      expect([id, strips.includes(id)]).toEqual([id, true]);
    }
    expect(new Set(strips).size).toBe(strips.length);
  });

  it("makes the index a router: one card per bus", () => {
    const { doc, errors } = render("docs/index.html");
    expect(errors).toEqual([]);
    const cards = [...doc.querySelectorAll(".buscard")].map((a) => a.getAttribute("href"));
    expect(cards).toEqual([
      "./feedback.html",
      "./action.html",
      "./presets.html",
      "./config.html",
      "./broadcasts.html",
    ]);
    expect(doc.querySelectorAll("#buses section.bus").length).toBe(0);
  });
});
