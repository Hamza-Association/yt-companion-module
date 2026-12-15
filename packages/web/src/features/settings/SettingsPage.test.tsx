// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CrossSiteReadout, DefaultSettings } from "@app/shared";
import { ApiError } from "../../api.js";
import { NO_COMPANION_ADDRESS, NO_REACHABLE_ADDRESS, noReachableAddress } from "../../lib/settings.js";
import { SettingsPage } from "../../pages/SettingsPage.js";
import { AtSettings, settingsDashboard, stubSettingsApi } from "./settings-fixture.js";

/**
 * The page as a whole: which cards each kind of session gets (and that nothing is said about the
 * others), the jump list, arriving at /settings#id, and the cards whose rules live in the page
 * wiring: the default binding's question, the Companion address check, and the setup addresses.
 */

let api: ReturnType<typeof stubSettingsApi>;
beforeEach(() => {
  api = stubSettingsApi();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const page = (kind: "no-accounts" | "admin" | "user", at = "/settings", over = {}) =>
  render(
    <AtSettings value={settingsDashboard(kind, over)} at={at}>
      <SettingsPage />
    </AtSettings>,
  );

/** The page, returning the dashboard it was given so a test can see what reached it. */
const pageOf = (kind: "no-accounts" | "admin" | "user", over = {}) => {
  const d = settingsDashboard(kind, over);
  render(
    <AtSettings value={d}>
      <SettingsPage />
    </AtSettings>,
  );
  return d;
};

const headings = () => screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
const jumpLinks = () =>
  within(screen.getByRole("navigation", { name: "Settings sections" }))
    .getAllByRole("link")
    .map((a) => a.textContent);

const blockHeadings = () => screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);

describe("what each session sees", () => {
  it("gives an admin on an install with accounts every section, in order, and a link to each", async () => {
    page("admin");
    await screen.findByRole("heading", { name: "Cross-site protection" });
    expect(headings()).toEqual([
      "YouTube",
      "Stream key",
      "New broadcasts",
      "Targeting",
      "Going live",
      "Companion & phones",
      "Notifications",
      "People & access",
      "Records",
      "Advanced",
    ]);
    expect(jumpLinks()).toEqual([
      "YouTube",
      "Stream key",
      "New broadcasts",
      "Targeting",
      "Going live",
      "Companion & phones",
      "Notifications",
      "People & access",
      "Records",
      "Advanced",
    ]);
    // The parts other screens link to, each under its section.
    for (const [block, section] of [
      ["companion-address", "companion"],
      ["phone-push", "notifications"],
      ["people", "access"],
      ["machines", "access"],
      ["cross-site", "access"],
      ["audit-log", "records"],
      ["state-webhook", "advanced"],
    ]) {
      expect(document.getElementById(block)?.parentElement?.closest("[role=region]")?.id, block).toBe(section);
    }
  });

  it("says the save rule once, at the top, and nowhere else", async () => {
    page("admin");
    await screen.findByRole("heading", { name: "Cross-site protection" });
    expect(screen.getAllByText(/save when you leave/i).map((p) => p.textContent)).toEqual([
      "Changes save when you leave a field. The stream key asks first.",
    ]);
    expect(screen.queryByText(/Saves when you leave the field/)).toBeNull();
    expect(screen.queryByText(/Each field saves when you leave it/)).toBeNull();
  });

  it("gives an install with no accounts no people, machines or records, and does not read them", async () => {
    page("no-accounts");
    await screen.findByRole("heading", { name: "Cross-site protection" });
    expect(headings()).toEqual([
      "YouTube",
      "Stream key",
      "New broadcasts",
      "Targeting",
      "Going live",
      "Companion & phones",
      "Notifications",
      "People & access",
      "Advanced",
    ]);
    expect(blockHeadings()).toEqual(
      expect.arrayContaining(["Companion address", "Phone push", "Cross-site protection", "State webhook"]),
    );
    expect(blockHeadings()).not.toContain("People");
    expect(api.people).not.toHaveBeenCalled();
    expect(api.machines).not.toHaveBeenCalled();
    expect(api.audit).not.toHaveBeenCalled();
    expect(screen.getByText(/Leave the module's “Device token” blank/)).toBeTruthy();
  });

  it("gives a user no admin sections or blocks and says nothing about them", async () => {
    page("user");
    await screen.findByText("Only an admin can change the YouTube connection.");
    expect(headings()).toEqual([
      "YouTube",
      "Stream key",
      "New broadcasts",
      "Targeting",
      "Going live",
      "Companion & phones",
      "Notifications",
      "Advanced",
    ]);
    expect(api.crossSite).not.toHaveBeenCalled();
    expect(api.companionAddress).not.toHaveBeenCalled();
    expect(screen.queryByText(/people|audit|cross-site/i)).toBeNull();
    expect(screen.getByText(/An admin creates them\./)).toBeTruthy();
  });

  // Presets are an admin's to create (owner's decision, 2026-12-10, PR #116): a user with none is
  // not sent to a Presets page that has no New button.
  it("tells a user with no presets to ask an admin, and an admin where to create one", async () => {
    const openList = async () =>
      fireEvent.click(await screen.findByRole("button", { name: /Fill URLs and API bodies for each preset/ }));
    page("user");
    await openList();
    expect(await screen.findByText("No presets yet. Ask an admin to create one.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Create one on Presets" })).toBeNull();
    cleanup();
    page("admin");
    await openList();
    expect(await screen.findByRole("link", { name: "Create one on Presets" })).toBeTruthy();
    expect(screen.queryByText(/Ask an admin to create one/)).toBeNull();
  });
});

/**
 * The app's settings are an admin's to change (owner's decision, 2026-12-10, PR #113), and the
 * server refuses anyone else's save. A user still sees the values, in the same sections, read-only,
 * with one line that says why. This device's own fill pop-ups stay theirs to change.
 */
describe("the app's settings, read-only for a user", () => {
  const PARTS = ["Stream key", "New broadcasts", "Targeting", "Going live", "Phone push", "State webhook"];
  const saved: DefaultSettings = {
    defaultCategory: null,
    defaultStreamBoundId: "s1",
    defaultPrivacy: "unlisted",
    tieWindowMinutes: 45,
    sharedKeyPolicy: "refuse",
    latencyPreference: "low",
    reuseWindowMinutes: 120,
  };
  const streams = [{ id: "s1", title: "Main", keyHint: "…mnop" }];
  const region = (name: string) => screen.getByRole("region", { name });
  const fields = (name: string) =>
    [...region(name).querySelectorAll("input, select")] as Array<HTMLInputElement | HTMLSelectElement>;

  beforeEach(() => {
    api.settings.mockResolvedValue(saved);
    api.webhook.mockResolvedValue({ url: "https://hooks.example.test/state" });
    api.notify.mockResolvedValue({ ntfyServer: "https://ntfy.sh", ntfyTopic: "masjid-fill", publicBaseUrl: "https://stream.example.test" });
  });

  it("shows a user the saved values in the new sections, every field disabled, and says only an admin can change them", async () => {
    page("user", "/settings", { streams, settings: saved });
    await waitFor(() => expect((screen.getByLabelText("Webhook URL") as HTMLInputElement).value).toBe("https://hooks.example.test/state"));
    await waitFor(() => expect((screen.getByLabelText("Topic") as HTMLInputElement).value).toBe("masjid-fill"));
    for (const name of PARTS) {
      expect(within(region(name)).getByText("Only an admin can change this."), name).toBeTruthy();
      expect(fields(name).length, name).toBeGreaterThan(0);
      for (const f of fields(name)) expect(f.disabled, `${name}: ${f.id}`).toBe(true);
    }
    expect((screen.getByLabelText("Default stream key") as HTMLInputElement).value).toBe("s1");
    expect((screen.getByLabelText("Same-slot window") as HTMLSelectElement).value).toBe("45");
    expect((screen.getByLabelText("Privacy for new broadcasts") as HTMLSelectElement).value).toBe("unlisted");
    expect((screen.getByLabelText("Latency") as HTMLSelectElement).value).toBe("low");
    const base = screen.getByLabelText("Public base URL") as HTMLInputElement;
    await waitFor(() => expect(base.value).toBe("https://stream.example.test"));
    expect(base.disabled).toBe(true);
    // Nothing offers a change: no key picker, and no promise that a field saves.
    expect(screen.queryByLabelText("Choose from this channel's stream keys")).toBeNull();
    expect(screen.queryByText(/save when you leave/i)).toBeNull();
    // The (i) still opens for them: reading is what the page is for.
    expect(screen.getByRole("button", { name: "About Same-slot window" })).toBeTruthy();
    // This device's pop-ups are theirs.
    expect((screen.getByRole("switch", { name: "Fill pop-ups on this device" }) as HTMLButtonElement).disabled).toBe(false);
    expect(api.patchSettings).not.toHaveBeenCalled();
    expect(api.patchNotify).not.toHaveBeenCalled();
    expect(api.saveWebhook).not.toHaveBeenCalled();
  });

  it("sends nothing when a user's browser changes a field anyway", async () => {
    page("user", "/settings", { streams, settings: saved });
    await waitFor(() => expect((screen.getByLabelText("Topic") as HTMLInputElement).value).toBe("masjid-fill"));
    // A disabled control takes no input from a person, but script, an extension or a stale
    // render can still fire the events. Each one is a change followed by leaving the field, which
    // is what saves on these sections.
    for (const label of ["Same-slot window", "Default category", "Latency", "Privacy for new broadcasts", "Two or more prepared broadcasts on one key"]) {
      const select = screen.getByLabelText(label) as HTMLSelectElement;
      fireEvent.change(select, { target: { value: "" } });
      fireEvent.blur(select);
    }
    const reuse = screen.getByLabelText("Preset presses reuse a broadcast starting within (minutes)") as HTMLInputElement;
    expect(reuse.disabled).toBe(true);
    fireEvent.change(reuse, { target: { value: "10" } });
    fireEvent.blur(reuse);
    const key = screen.getByLabelText("Default stream key") as HTMLInputElement;
    fireEvent.change(key, { target: { value: "s-other" } });
    fireEvent.keyDown(key, { key: "Enter" });
    for (const label of ["Webhook URL", "Topic", "ntfy server", "Public base URL"]) {
      const field = screen.getByLabelText(label) as HTMLInputElement;
      fireEvent.change(field, { target: { value: "https://changed.example" } });
      fireEvent.keyDown(field, { key: "Enter" });
    }
    await act(async () => {});
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(api.patchSettings).not.toHaveBeenCalled();
    expect(api.saveSettings).not.toHaveBeenCalled();
    expect(api.patchNotify).not.toHaveBeenCalled();
    expect(api.saveNotify).not.toHaveBeenCalled();
    expect(api.saveWebhook).not.toHaveBeenCalled();
  });

  it("shows a user the masked topic and webhook the server sends, and says they are hidden", async () => {
    api.notify.mockResolvedValue({ ntfyServer: "https://ntfy.sh", ntfyTopic: "ma•••", publicBaseUrl: "" });
    api.webhook.mockResolvedValue({ url: "https://hooks.example.test/•••" });
    page("user");
    await waitFor(() => expect((screen.getByLabelText("Topic") as HTMLInputElement).value).toBe("ma•••"));
    expect(within(region("Phone push")).getByText("Hidden. Only an admin sees the topic.")).toBeTruthy();
    await waitFor(() => expect((screen.getByLabelText("Webhook URL") as HTMLInputElement).value).toBe("https://hooks.example.test/•••"));
    expect(within(region("State webhook")).getByText("Only an admin sees the full address.")).toBeTruthy();
  });

  it.each(["admin", "no-accounts"] as const)("leaves them editable for %s, with no such line", async (kind) => {
    page(kind, "/settings", { streams, settings: saved });
    await screen.findByRole("heading", { name: "New broadcasts" });
    expect(screen.queryByText("Only an admin can change this.")).toBeNull();
    for (const name of PARTS) {
      for (const f of fields(name)) expect(f.disabled, `${name}: ${f.id}`).toBe(false);
    }
    expect(screen.getByLabelText("Choose from this channel's stream keys")).toBeTruthy();
  });
});

describe("getting to a section", () => {
  it("focuses the block's heading when the page is opened at its anchor", async () => {
    page("no-accounts", "/settings#companion-address");
    const heading = await screen.findByRole("heading", { name: "Companion address" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(heading.closest("[id]")?.id).toBe("companion-address-heading");
    expect(document.getElementById("companion-address")).toBeTruthy();
  });

  // Every anchor written into another screen, a guide or the Companion module before the page was
  // grouped into sections still lands: on its block, or on the section its card became.
  it.each([
    ["people", "admin", "People"],
    ["machines", "admin", "Machines and the key requirement"],
    ["cross-site", "admin", "Cross-site protection"],
    ["audit-log", "admin", "Audit log"],
    ["phone-push", "no-accounts", "Phone push"],
    ["state-webhook", "no-accounts", "State webhook"],
    ["youtube-connection", "no-accounts", "YouTube"],
    ["app-defaults", "no-accounts", "New broadcasts"],
    ["companion-setup", "no-accounts", "Companion & phones"],
    ["stream-key", "user", "Stream key"],
    ["advanced", "user", "Advanced"],
    // A part only an admin sees lands on the section it lives in (review of #114): the fill page
    // sends people to #companion-address whatever their role.
    ["companion-address", "user", "Companion & phones"],
  ] as const)("lands #%s (as %s) on “%s”", async (hash, kind, heading) => {
    page(kind, `/settings#${hash}`);
    const target = await screen.findByRole("heading", { name: heading });
    await waitFor(() => expect(document.activeElement).toBe(target));
  });

  it("waits for a part that appears late, like cross-site protection", async () => {
    let answer!: (v: CrossSiteReadout) => void;
    api.crossSite.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    page("no-accounts", "/settings#cross-site");
    await screen.findByRole("heading", { name: "YouTube" });
    await act(async () => {
      answer({ enforcing: true, disabledByOperator: false, refusedCount: 0, letThroughCount: 0, lastRefused: null });
    });
    const heading = await screen.findByRole("heading", { name: "Cross-site protection" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it("moves focus to a section from the jump list", async () => {
    page("no-accounts");
    const link = await screen.findByRole("link", { name: "Advanced" });
    expect(link.getAttribute("href")).toBe("#advanced");
    fireEvent.click(link);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Advanced" }));
  });
});

describe("the (i) beside each setting", () => {
  it("is a named button beside every setting on the page, never inside a label", async () => {
    page("admin");
    await screen.findByRole("heading", { name: "Cross-site protection" });
    const names = screen.getAllByRole("button", { name: /^About / }).map((b) => b.getAttribute("aria-label"));
    expect(names).toEqual(
      expect.arrayContaining([
        "About YouTube connection",
        "About Default stream key",
        "About Privacy for new broadcasts",
        "About Default category",
        "About Same-slot window",
        "About Two or more prepared broadcasts on one key",
        "About This app's address",
        "About Public base URL",
        "About Companion address",
        "About Phone push topic",
        "About ntfy server",
        "About Fill pop-ups on this device",
        "About Machines and the key requirement",
        "About Cross-site protection",
        "About State webhook",
        "About Set on the server",
      ]),
    );
    for (const b of screen.getAllByRole("button", { name: /^About / })) expect(b.closest("label")).toBeNull();
  });

  it("opens on a press with the setting's text and default", async () => {
    page("no-accounts");
    fireEvent.click(await screen.findByRole("button", { name: "About Same-slot window" }));
    const dialog = await screen.findByRole("dialog", { name: "Same-slot window" });
    expect(dialog.textContent).toContain("Default: 30 minutes.");
  });
});

describe("the default stream binding", () => {
  const streams = [
    { id: "s1", title: "Main", keyHint: "…mnop" },
    { id: "s2", title: "Backup", keyHint: null },
  ];
  beforeEach(() => {
    api.settings.mockResolvedValue({ defaultCategory: null, defaultStreamBoundId: "s1", defaultPrivacy: "public", tieWindowMinutes: 30, sharedKeyPolicy: "soonest", latencyPreference: null, reuseWindowMinutes: 120 });
  });

  it("asks before changing it, naming From and To, and Cancel puts the saved value back", async () => {
    page("no-accounts", "/settings", { streams, settings: { defaultCategory: null, defaultStreamBoundId: "s1", defaultPrivacy: "public", tieWindowMinutes: 30, sharedKeyPolicy: "soonest", latencyPreference: null, reuseWindowMinutes: 120 } });
    const input = (await screen.findByLabelText("Default stream key")) as HTMLInputElement;
    expect(input.value).toBe("s1");
    fireEvent.change(input, { target: { value: "s2" } });
    fireEvent.blur(input);
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Main — …mnop")).toBeTruthy();
    expect(within(dialog).getByText("Backup")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(input.value).toBe("s1");
    expect(api.saveSettings).not.toHaveBeenCalled();
  });

  it("saves once confirmed, and warns when the change clears it", async () => {
    page("no-accounts", "/settings", { streams, settings: { defaultCategory: null, defaultStreamBoundId: "s1", defaultPrivacy: "public", tieWindowMinutes: 30, sharedKeyPolicy: "soonest", latencyPreference: null, reuseWindowMinutes: 120 } });
    const input = (await screen.findByLabelText("Default stream key")) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("not set")).toBeTruthy();
    expect(within(dialog).getByText(/no key to fall back on/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Change the binding" }));
    // Only the field edited: another tab's category is never written over with this tab's copy.
    await waitFor(() => expect(api.patchSettings).toHaveBeenCalledWith({ defaultStreamBoundId: null }));
    expect(api.saveSettings).not.toHaveBeenCalled();
  });
});

describe("the preset-press reuse window", () => {
  const LABEL = "Preset presses reuse a broadcast starting within (minutes)";

  it("shows 120 by default and saves whole minutes when left, sending only the window", async () => {
    pageOf("no-accounts");
    const field = (await screen.findByLabelText(LABEL)) as HTMLInputElement;
    expect(field.value).toBe("120");
    fireEvent.change(field, { target: { value: "45" } });
    expect(api.patchSettings).not.toHaveBeenCalled();
    fireEvent.blur(field);
    await waitFor(() => expect(api.patchSettings).toHaveBeenCalledWith({ reuseWindowMinutes: 45 }));
  });

  it.each(["1441", "-1", "30.5", ""])("says what it takes and saves nothing for %j", async (typed) => {
    pageOf("no-accounts");
    const field = (await screen.findByLabelText(LABEL)) as HTMLInputElement;
    fireEvent.change(field, { target: { value: typed } });
    fireEvent.blur(field);
    expect(await screen.findByText(/Whole minutes from 0 to 1440\. Nothing was saved\./)).toBeTruthy();
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(api.patchSettings).not.toHaveBeenCalled();
  });
});

describe("the default category", () => {
  const categories = [
    { id: "22", title: "People & Blogs" },
    { id: "27", title: "Education" },
  ];

  it("saves when the field is left, sending only the category, and the rest of the dashboard takes it", async () => {
    const d = pageOf("no-accounts", { categories });
    const select = (await screen.findByLabelText("Default category")) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "22" } });
    fireEvent.change(select, { target: { value: "27" } });
    expect(api.patchSettings).not.toHaveBeenCalled();
    fireEvent.blur(select);
    await waitFor(() => expect(api.patchSettings).toHaveBeenCalledTimes(1));
    expect(api.patchSettings).toHaveBeenCalledWith({ defaultCategory: "27" });
    expect(api.saveSettings).not.toHaveBeenCalled();
    await waitFor(() => expect(d.applySettings).toHaveBeenCalledWith({ defaultCategory: "27", defaultStreamBoundId: null, defaultPrivacy: "public", tieWindowMinutes: 30, sharedKeyPolicy: "soonest", latencyPreference: null, reuseWindowMinutes: 120 }));
  });

  it("hands the saved category on even when the page is left before the save answers", async () => {
    // Leaving the field by clicking another page's link saves it and unmounts this card at once.
    let answer!: (v: DefaultSettings) => void;
    api.patchSettings.mockReturnValue(new Promise((r) => (answer = r)));
    const d = settingsDashboard("no-accounts", { categories });
    const view = render(
      <AtSettings value={d}>
        <SettingsPage />
      </AtSettings>,
    );
    const select = (await screen.findByLabelText("Default category")) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "27" } });
    fireEvent.blur(select);
    await waitFor(() => expect(api.patchSettings).toHaveBeenCalledTimes(1));
    view.unmount();
    await act(async () => answer({ defaultCategory: "27", defaultStreamBoundId: null, defaultPrivacy: "public", tieWindowMinutes: 30, sharedKeyPolicy: "soonest", latencyPreference: null, reuseWindowMinutes: 120 }));
    expect(d.applySettings).toHaveBeenCalledWith({ defaultCategory: "27", defaultStreamBoundId: null, defaultPrivacy: "public", tieWindowMinutes: 30, sharedKeyPolicy: "soonest", latencyPreference: null, reuseWindowMinutes: 120 });
  });

  it("sends nothing when it is left unchanged", async () => {
    page("no-accounts", "/settings", { categories });
    const select = (await screen.findByLabelText("Default category")) as HTMLSelectElement;
    fireEvent.focus(select);
    fireEvent.blur(select);
    await new Promise((r) => setTimeout(r, 20));
    expect(api.patchSettings).not.toHaveBeenCalled();
  });

  it("hands a change read from another tab to the rest of the dashboard", async () => {
    api.settings.mockResolvedValue({ defaultCategory: "27", defaultStreamBoundId: null, defaultPrivacy: "public", tieWindowMinutes: 30, sharedKeyPolicy: "soonest", latencyPreference: null, reuseWindowMinutes: 120 });
    const d = pageOf("no-accounts", { categories });
    await waitFor(() => expect(d.applySettings).toHaveBeenCalledWith({ defaultCategory: "27", defaultStreamBoundId: null, defaultPrivacy: "public", tieWindowMinutes: 30, sharedKeyPolicy: "soonest", latencyPreference: null, reuseWindowMinutes: 120 }));
  });
});

/** The text an element is described by (aria-describedby), joined. */
const reasonOf = (el: HTMLElement) =>
  (el.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");

describe("privacy for new broadcasts and the same-slot window", () => {
  it("offers Public, Unlisted and Private, starts on Public, and saves only the privacy when left", async () => {
    const d = pageOf("no-accounts", {});
    const select = (await screen.findByLabelText("Privacy for new broadcasts")) as HTMLSelectElement;
    expect(select.value).toBe("public");
    expect([...select.options].map((o) => o.text)).toEqual(["Public", "Unlisted", "Private"]);
    // Says exactly what happens (review of #114): the form asks, and a Companion press that names
    // no privacy is refused rather than made public by this setting alone.
    expect(reasonOf(select)).toBe(
      "Where the Schedule form starts, and it asks before Public. A Companion button whose own privacy and preset's are blank uses it too, but is refused rather than made public by this setting alone. It never changes a broadcast that already exists.",
    );
    fireEvent.change(select, { target: { value: "unlisted" } });
    expect(api.patchSettings).not.toHaveBeenCalled();
    fireEvent.blur(select);
    await waitFor(() => expect(api.patchSettings).toHaveBeenCalledWith({ defaultPrivacy: "unlisted" }));
    await waitFor(() =>
      expect(d.applySettings).toHaveBeenCalledWith({
        defaultCategory: null,
        defaultStreamBoundId: null,
        defaultPrivacy: "unlisted",
        tieWindowMinutes: 30,
        sharedKeyPolicy: "soonest", latencyPreference: null, reuseWindowMinutes: 120,
      }),
    );
  });

  it("offers 15, 30, 45 and 60 minutes, starts on 30, says what it does, and saves only the window", async () => {
    pageOf("no-accounts", {});
    const select = (await screen.findByLabelText("Same-slot window")) as HTMLSelectElement;
    expect(select.value).toBe("30");
    expect([...select.options].map((o) => o.value)).toEqual(["15", "30", "45", "60"]);
    expect(select.selectedOptions[0]!.text).toBe("30 minutes (default)");
    expect(reasonOf(select)).toBe("A broadcast pinned on the Broadcasts page wins, unless something is already live. Go to Broadcasts");
    fireEvent.change(select, { target: { value: "45" } });
    fireEvent.blur(select);
    await waitFor(() => expect(api.patchSettings).toHaveBeenCalledWith({ tieWindowMinutes: 45 }));
  });

  it("offers Use the soonest and Refuse for two or more prepared on one key, starts on the soonest, and saves only it", async () => {
    pageOf("no-accounts", {});
    const select = (await screen.findByLabelText("Two or more prepared broadcasts on one key")) as HTMLSelectElement;
    expect(select.value).toBe("soonest");
    expect([...select.options].map((o) => o.text)).toEqual(["Use the soonest (default)", "Refuse"]);
    expect(reasonOf(select)).toBe(
      "Anything public nobody chose is still refused. It also decides which of them Companion's buttons change. Use the soonest still refuses if the first is more than 90 minutes past its start.",
    );
    fireEvent.change(select, { target: { value: "refuse" } });
    fireEvent.blur(select);
    await waitFor(() => expect(api.patchSettings).toHaveBeenCalledWith({ sharedKeyPolicy: "refuse" }));
  });

  it("shows what another tab saved", async () => {
    api.settings.mockResolvedValue({ defaultCategory: null, defaultStreamBoundId: null, defaultPrivacy: "private", tieWindowMinutes: 60, sharedKeyPolicy: "refuse", latencyPreference: null, reuseWindowMinutes: 120 });
    const d = pageOf("no-accounts", {});
    await waitFor(() => expect((screen.getByLabelText("Privacy for new broadcasts") as HTMLSelectElement).value).toBe("private"));
    expect((screen.getByLabelText("Same-slot window") as HTMLSelectElement).value).toBe("60");
    expect((screen.getByLabelText("Two or more prepared broadcasts on one key") as HTMLSelectElement).value).toBe("refuse");
    await waitFor(() => expect(d.applySettings).toHaveBeenCalledWith(expect.objectContaining({ defaultPrivacy: "private", tieWindowMinutes: 60 })));
  });
});

describe("the latency for new broadcasts", () => {
  // A hard load starts with no settings; the saved latency arrives with the read. The option it
  // sets must not hide behind a closed "More YouTube options" (review of #114).
  it("opens More YouTube options once a saved latency arrives, and stays shut while none is set", async () => {
    let answer!: (v: DefaultSettings) => void;
    api.settings.mockReturnValue(new Promise<DefaultSettings>((r) => (answer = r)));
    pageOf("no-accounts", { settings: null });
    await screen.findByRole("button", { name: "More YouTube options" });
    expect(screen.queryByLabelText("Latency")).toBeNull();
    await act(async () =>
      answer({ defaultCategory: null, defaultStreamBoundId: null, defaultPrivacy: "public", tieWindowMinutes: 30, sharedKeyPolicy: "soonest", latencyPreference: "low", reuseWindowMinutes: 120 }),
    );
    expect(((await screen.findByLabelText("Latency")) as HTMLSelectElement).value).toBe("low");
  });

  it("stays shut on a load with no latency saved", async () => {
    pageOf("no-accounts");
    await screen.findByRole("button", { name: "More YouTube options" });
    await act(async () => {});
    expect(screen.queryByLabelText("Latency")).toBeNull();
  });
});

describe("fill pop-ups on this device", () => {
  // Off on every screen with phone push off means a Request fill press reaches nobody: said where
  // the switch is turned off (review of #114).
  it("says what it changes, and when a Request fill press would reach nobody", async () => {
    pageOf("no-accounts");
    const toggle = await screen.findByRole("switch", { name: "Fill pop-ups on this device" });
    expect(reasonOf(toggle)).toBe(
      "This browser only: other screens and phone push are not affected. With it off, if no other screen is open and phone push is off, a Request fill press reaches nobody.",
    );
  });
});

describe("phone push", () => {
  it("sends only the field that was left, and the dashboard takes the saved record", async () => {
    const d = pageOf("no-accounts");
    const topic = (await screen.findByLabelText("Topic")) as HTMLInputElement;
    fireEvent.change(topic, { target: { value: "masjid-fill-8k2j" } });
    fireEvent.blur(topic);
    await waitFor(() => expect(api.patchNotify).toHaveBeenCalledWith({ ntfyTopic: "masjid-fill-8k2j" }));
    expect(api.saveNotify).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(d.applyNotify).toHaveBeenCalledWith({ ntfyServer: "https://ntfy.sh", ntfyTopic: "masjid-fill-8k2j", publicBaseUrl: "" }),
    );
  });
});

// Tester report 4: a guessable topic on public ntfy.sh, accepted silently.
describe("phone push: a guessable topic", () => {
  it("warns under the topic, and does not refuse it", async () => {
    api.notify.mockResolvedValue({ ntfyServer: "https://ntfy.sh", ntfyTopic: "companion", publicBaseUrl: "" });
    pageOf("no-accounts");
    expect(await screen.findByText(/easy to guess/)).toBeTruthy();
  });

  it("generates and saves a random topic on request", async () => {
    pageOf("no-accounts");
    fireEvent.click(await screen.findByRole("button", { name: "Generate a random topic" }));
    await waitFor(() => expect(api.patchNotify).toHaveBeenCalledWith({ ntfyTopic: expect.stringMatching(/^yt-fill-[a-z0-9]{16}$/) }));
  });

  // Review of #118: replacing a topic cuts off every phone subscribed to the old one.
  it("asks before replacing a topic that is set, and Keep it changes nothing", async () => {
    api.notify.mockResolvedValue({ ntfyServer: "https://ntfy.sh", ntfyTopic: "masjid-fill-8k2j7q4m", publicBaseUrl: "" });
    pageOf("no-accounts");
    await waitFor(() => expect((screen.getByLabelText("Topic") as HTMLInputElement).value).toBe("masjid-fill-8k2j7q4m"));
    fireEvent.click(screen.getByRole("button", { name: "Generate a random topic" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toMatch(/stop getting fill links/);
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(api.patchNotify).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Generate a random topic" }));
    fireEvent.click(await screen.findByRole("button", { name: "Replace the topic" }));
    await waitFor(() => expect(api.patchNotify).toHaveBeenCalledWith({ ntfyTopic: expect.stringMatching(/^yt-fill-/) }));
  });
});

describe("the Companion address", () => {
  const field = async () => {
    const input = (await screen.findByRole("textbox", { name: "Companion address" })) as HTMLInputElement;
    await waitFor(() => expect(input.disabled).toBe(false));
    return input;
  };
  const card = () => screen.findByRole("region", { name: "Companion address" });

  it("shows the saved address once it has read it", async () => {
    api.companionAddress.mockResolvedValue({ companionAddress: "http://companion.local:8000" });
    page("no-accounts");
    const input = await field();
    expect(input.value).toBe("http://companion.local:8000");
    expect(within(await card()).getByText("http://companion.local:8000", { selector: "span" })).toBeTruthy();
  });

  it("says Not set when no address is saved", async () => {
    page("no-accounts");
    await field();
    expect(within(await card()).getByText(/Not set/)).toBeTruthy();
  });

  it("says when it is needed, and that it is Companion's address, not this app's", async () => {
    page("no-accounts");
    const region = await card();
    expect(region.textContent).toContain(
      "Only needed if you open Companion by a domain name, like http://companion.example.org:8000. Local and LAN addresses work without it.",
    );
    await waitFor(() =>
      expect(region.textContent).toContain("Enter Companion's address, not this app's (http://192.168.1.20:8080)."),
    );
    expect(region.textContent).not.toMatch(/hamzacami|Phones return here/);
  });

  it("leaves this app's address out of the hint when it is not known", async () => {
    const none = { url: null, source: null, companion: { url: null, source: null } };
    api.baseUrl.mockResolvedValue(none);
    page("no-accounts", "/settings", { baseUrl: none });
    const region = await card();
    await field();
    expect(region.textContent).toContain("Enter Companion's address, not this app's.");
    expect(region.textContent).not.toContain("not this app's (");
  });

  it("refuses this app's own address before sending it, and keeps the saved one", async () => {
    api.companionAddress.mockResolvedValue({ companionAddress: "http://companion.local:8000" });
    page("no-accounts");
    const input = await field();
    await waitFor(() => expect(input.value).toBe("http://companion.local:8000"));
    fireEvent.change(input, { target: { value: "HTTP://192.168.1.20:8080/" } });
    fireEvent.blur(input);
    expect(await screen.findByText("That's this app's address. Enter Companion's.")).toBeTruthy();
    expect(api.saveCompanionAddress).not.toHaveBeenCalled();
    expect(within(await card()).getByText("http://companion.local:8000", { selector: "span" })).toBeTruthy();
  });

  it("is where /settings#companion-address lands for an admin: its heading takes focus", async () => {
    page("admin", "/settings#companion-address");
    const heading = await screen.findByRole("heading", { name: "Companion address" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(heading.closest("section")?.id).toBe("companion-address");
  });

  it("saves the normalised origin when the field is left", async () => {
    page("no-accounts");
    const input = await field();
    fireEvent.change(input, { target: { value: "  HTTP://Companion.Local:8000/ " } });
    fireEvent.blur(input);
    await waitFor(() => expect(api.saveCompanionAddress).toHaveBeenCalledWith("http://companion.local:8000"));
    expect(api.saveCompanionAddress).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(input.value).toBe("http://companion.local:8000"));
    expect(within(await card()).getByText("http://companion.local:8000", { selector: "span" })).toBeTruthy();
  });

  it("clears it with null when the field is emptied and left", async () => {
    api.companionAddress.mockResolvedValue({ companionAddress: "http://companion.local:8000" });
    page("no-accounts");
    const input = await field();
    await waitFor(() => expect(input.value).toBe("http://companion.local:8000"));
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    await waitFor(() => expect(api.saveCompanionAddress).toHaveBeenCalledWith(null));
    expect(await within(await card()).findByText(/Not set/)).toBeTruthy();
  });

  it("refuses an address with a path before sending it, with the reason, and keeps the saved one", async () => {
    api.companionAddress.mockResolvedValue({ companionAddress: "http://companion.local:8000" });
    page("no-accounts");
    const input = await field();
    await waitFor(() => expect(input.value).toBe("http://companion.local:8000"));
    fireEvent.change(input, { target: { value: "http://companion.local:8000/buttons" } });
    fireEvent.blur(input);
    expect(await screen.findByText(/path/i)).toBeTruthy();
    expect(api.saveCompanionAddress).not.toHaveBeenCalled();
    expect(screen.getByText("http://companion.local:8000", { selector: "span" })).toBeTruthy();
  });

  it("shows the server's refusal word for word, and keeps the saved address", async () => {
    api.companionAddress.mockResolvedValue({ companionAddress: "http://companion.local:8000" });
    api.saveCompanionAddress.mockRejectedValue(new ApiError("companionAddress must be an http(s) origin", null));
    page("no-accounts");
    const input = await field();
    await waitFor(() => expect(input.value).toBe("http://companion.local:8000"));
    fireEvent.change(input, { target: { value: "http://stream-pc.example.org:8000" } });
    fireEvent.blur(input);
    expect(await screen.findByText("companionAddress must be an http(s) origin")).toBeTruthy();
    expect(api.saveCompanionAddress).toHaveBeenCalledWith("http://stream-pc.example.org:8000");
    expect(within(await card()).getByText("http://companion.local:8000", { selector: "span" })).toBeTruthy();
    expect(within(await card()).queryByText(/Not set/)).toBeNull();
  });

  it("is an admin card: a signed-in user gets no field and nothing is read", async () => {
    page("user");
    await screen.findByRole("heading", { name: "Companion & phones" });
    expect(screen.queryByRole("textbox", { name: "Companion address" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Companion address" })).toBeNull();
    expect(api.companionAddress).not.toHaveBeenCalled();
    expect(api.saveCompanionAddress).not.toHaveBeenCalled();
  });

  it("is there for an admin on an install with accounts", async () => {
    page("admin");
    expect(await field()).toBeTruthy();
  });
});

describe("Companion & phones", () => {
  it("shows the address the server says is reachable, never the page's own", async () => {
    page("no-accounts");
    const card = await screen.findByRole("region", { name: "This app's address" });
    await waitFor(() => expect(within(card).getByText("http://192.168.1.20:8080")).toBeTruthy());
    expect(within(card).getByText("This computer's address on the local network.")).toBeTruthy();
  });

  it("says plainly when there is no address another device can reach", async () => {
    api.baseUrl.mockResolvedValue({ url: null, source: null, companion: { url: null, source: null } });
    page("no-accounts", "/settings", { baseUrl: { url: null, source: null, companion: { url: null, source: null } } });
    const card = await screen.findByRole("region", { name: "Companion & phones" });
    expect(await within(card).findByText(NO_REACHABLE_ADDRESS)).toBeTruthy();
  });

  it("tells a user to ask an admin for the Public base URL", async () => {
    api.baseUrl.mockResolvedValue({ url: null, source: null, companion: { url: null, source: null } });
    page("user", "/settings", { baseUrl: { url: null, source: null, companion: { url: null, source: null } } });
    const card = await screen.findByRole("region", { name: "Companion & phones" });
    expect(await within(card).findByText(noReachableAddress(false), { exact: false })).toBeTruthy();
    expect(within(card).queryByText(NO_REACHABLE_ADDRESS, { exact: false })).toBeNull();
  });

  it("gives Companion its own address, and the Public base URL to phones only", async () => {
    const split = {
      url: "https://masjid.tail1234.ts.net",
      source: "public-base-url",
      companion: { url: "http://192.168.1.20:8080", source: "lan-address" },
    } as const;
    api.baseUrl.mockResolvedValue(split);
    page("no-accounts", "/settings", { baseUrl: split });
    const card = await screen.findByRole("region", { name: "This app's address" });
    await waitFor(() => expect(within(card).getByRole("button", { name: "Copy this app's address for Companion" })).toBeTruthy());
    expect(within(card).getByText("http://192.168.1.20:8080")).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Copy this app's address for phones" })).toBeTruthy();
    expect(within(card).getByText("https://masjid.tail1234.ts.net")).toBeTruthy();
  });

  it("says when only phones have an address, without offering the phones' one to Companion", async () => {
    const phonesOnly = {
      url: "https://masjid.tail1234.ts.net",
      source: "public-base-url",
      companion: { url: null, source: null },
    } as const;
    api.baseUrl.mockResolvedValue(phonesOnly);
    page("no-accounts", "/settings", { baseUrl: phonesOnly });
    const card = await screen.findByRole("region", { name: "Companion & phones" });
    expect(await within(card).findByText(NO_COMPANION_ADDRESS)).toBeTruthy();
    expect(within(card).queryByRole("button", { name: "Copy this app's address for Companion" })).toBeNull();
    expect(within(card).getByRole("button", { name: "Copy this app's address for phones" })).toBeTruthy();
  });

  it("gives each preset its fill URL and API body when opened", async () => {
    api.presets.mockResolvedValue([{ id: "jumuah", title: "خطبة الجمعة", slug: "JUMUAH" } as never]);
    page("no-accounts");
    fireEvent.click(await screen.findByRole("button", { name: "Fill URLs and API bodies for each preset" }));
    expect(await screen.findByText("خطبة الجمعة")).toBeTruthy();
    expect(screen.getByText("http://192.168.1.20:8080/fill?preset=jumuah")).toBeTruthy();
    expect(screen.getByText('{ "presetId": "jumuah" }')).toBeTruthy();
  });
});
