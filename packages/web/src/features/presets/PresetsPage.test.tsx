// @vitest-environment jsdom
import { PRESS_NO_KEY } from "@app/shared";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api, type Preset } from "../../api.js";
import { fakeDashboard, fakeState, WithDashboard } from "../../app/dashboard-fixture.js";
import type { Dashboard } from "../../app/dashboard.js";
import * as clipboard from "../../lib/clipboard.js";
import { resetFill } from "../../lib/presetFill.js";
import { resetPresets, setPresets } from "../../lib/presetStore.js";
import { PresetsPage } from "../../pages/PresetsPage.js";
import { CLIPBOARD_FAILED } from "./CopyField.js";
import { NO_REACHABLE_ADDRESS, noReachableAddress } from "../../lib/settings.js";
import { PRESETS_ADMIN_ONLY } from "../../lib/presetLibrary.js";
import { PresetFillHost } from "./PresetFillHost.js";

/**
 * The Presets page (spec 4.10–4.12) at the surface an operator presses: the library's states,
 * Apply now (and its public question), Duplicate, Delete (and its question), what Companion is
 * given, and Import's three answers.
 */

const preset = (over: Partial<Preset> = {}): Preset => ({
  id: "isha",
  title: "صلاة العشاء",
  slug: "Isha",
  description: "",
  privacyStatus: "unlisted",
  category: null,
  streamBoundId: null,
  keepStream: false,
  titleFallback: null,
  descriptionFallback: null,
  ...over,
});

const lesson = preset({
  id: "fiqh",
  title: "درس الفقه — الدرس {lesson}",
  slug: "Fiqh",
  privacyStatus: "public",
});

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, String(v)),
  };
}

beforeEach(() => {
  resetPresets();
  resetFill();
  vi.stubGlobal("localStorage", memoryStorage());
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The page as the shell shows it: with the one fill step host beside it. */
function show(d: Dashboard = fakeDashboard()) {
  return render(
    <WithDashboard value={d}>
      <PresetsPage />
      <PresetFillHost />
    </WithDashboard>,
  );
}

function withLibrary(presets: Preset[], d?: Dashboard) {
  vi.spyOn(api.presets, "list").mockResolvedValue(presets);
  setPresets(presets);
  return show(d);
}

describe("the library's states", () => {
  it("stands skeletons in while the library is first read, and says so once", async () => {
    vi.spyOn(api.presets, "list").mockReturnValue(new Promise(() => {}));
    show();
    expect(screen.getByTestId("preset-skeleton").getAttribute("aria-hidden")).toBe("true");
    await waitFor(() => expect(screen.getByTestId("announce-polite").textContent).toBe("Reading the presets…"));
  });

  it("invites the first preset once the library is known to be empty", async () => {
    vi.spyOn(api.presets, "list").mockResolvedValue([]);
    show();
    expect(await screen.findByText("No presets yet")).toBeTruthy();
    expect(screen.getByText("Create one to map it to a Stream Deck button.")).toBeTruthy();
    expect(screen.queryByTestId("preset-skeleton")).toBeNull();
    expect((screen.getByRole("button", { name: "Export" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("says the read failed rather than animating forever", async () => {
    vi.spyOn(api.presets, "list").mockRejectedValue(new Error("Could not reach the app."));
    show();
    expect(
      await screen.findByText("Couldn't read the presets. Reload the page. Nothing is lost."),
    ).toBeTruthy();
    expect(screen.queryByTestId("preset-skeleton")).toBeNull();
  });

  it("shows each preset with its privacy and where its category and key come from", () => {
    withLibrary([preset({ category: "27" })], fakeDashboard({ categories: [{ id: "27", title: "Education" }] }));
    const row = screen.getByRole("listitem");
    expect(within(row).getByText("صلاة العشاء")).toBeTruthy();
    expect(within(row).getByText("Unlisted")).toBeTruthy();
    expect(within(row).getByText("Education")).toBeTruthy();
    expect(within(row).getByText(/this preset's/)).toBeTruthy();
    expect(within(row).getByText(/no default set/)).toBeTruthy();
    expect(screen.queryByTestId("preset-skeleton")).toBeNull();
  });

  it("takes each description line's direction from its own content", () => {
    withLibrary([preset({ description: "مواعيد الدروس\nThis week's classes" })]);
    const text = screen.getByText(/This week's classes/);
    expect(text.closest("[dir=auto]")?.className).toContain("bidi-lines");
  });
});

describe("Apply now", () => {
  it("applies a preset without variables at once, when it does not make anything public", async () => {
    const run = vi.spyOn(api.action, "preset").mockResolvedValue({ success: true });
    const ok = vi.spyOn(toast, "success");
    withLibrary([preset()]);
    fireEvent.click(screen.getByRole("button", { name: /^Apply now/ }));
    // With the broadcast it was decided on, so the server refuses if the target moved.
    await waitFor(() => expect(run).toHaveBeenCalledWith("isha", undefined, "b1"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(ok).toHaveBeenCalledWith("Applied “⁨صلاة العشاء⁩” to YouTube", expect.anything()));
  });

  it("asks before a public preset makes the target public, with Keep it as it is focused", async () => {
    const run = vi.spyOn(api.action, "preset").mockResolvedValue({ success: true });
    withLibrary([preset({ privacyStatus: "public" })], fakeDashboard({ state: fakeState({ status: { privacyStatus: "private" } }) }));
    fireEvent.click(screen.getByRole("button", { name: /^Apply now/ }));
    const dialog = await screen.findByRole("alertdialog");
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Keep it as it is" }));
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep it as it is" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(run).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /^Apply now/ }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Make public" }));
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  });

  it("names the broadcast a public preset updates on another key, without claiming it is the target (QA of #121, bug 2)", async () => {
    const run = vi.spyOn(api.action, "preset").mockResolvedValue({ success: true });
    const state = fakeState({
      status: { broadcastId: "main", title: "Main hall live", privacyStatus: "public", isLive: true },
      presetPress: { isha: { action: "update", id: "w", title: "Women circle", why: "waiting", reason: null } },
    });
    withLibrary([preset({ privacyStatus: "public", streamBoundId: "s-women" })], fakeDashboard({ state }));
    fireEvent.click(screen.getByRole("button", { name: /^Apply now/ }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("heading").textContent).toContain("Women circle");
    expect(dialog.textContent).not.toMatch(/It is the target shown in Status/);
    expect(dialog.textContent).toMatch(/not the target shown in Status/);
    expect(run).not.toHaveBeenCalled();
  });

  it("names the broadcast it retitled, and a start moved to now (QA of #121, UX 6)", async () => {
    vi.spyOn(api.action, "preset").mockResolvedValue({
      success: true,
      press: { action: "updated", id: "x", title: "Isha talk", url: "", was: "Dhuhr", movedStart: true },
    } as never);
    const ok = vi.spyOn(toast, "success");
    withLibrary([preset()]);
    fireEvent.click(screen.getByRole("button", { name: /^Apply now/ }));
    await waitFor(() =>
      expect(ok).toHaveBeenCalledWith("Updated “⁨Dhuhr⁩” on YouTube: now “⁨Isha talk⁩”, its start moved to now", expect.anything()),
    );
  });

  it("says what a public create makes, on which key, with Cancel (QA of #121, UX 5)", async () => {
    const run = vi.spyOn(api.action, "preset").mockResolvedValue({ success: true });
    const state = fakeState({
      status: { broadcastId: "main", title: "Main hall live", privacyStatus: "public", isLive: true },
      presetPress: { isha: { action: "create", id: null, title: null, why: null, reason: null } },
    });
    withLibrary(
      [preset({ privacyStatus: "public", streamBoundId: "s-women" })],
      fakeDashboard({ state, streams: [{ id: "s-women", title: "Women's section" } as never] }),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Apply now/ }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).not.toMatch(/Nothing waits to air/);
    expect(dialog.textContent).toMatch(/Women's section/);
    expect(dialog.textContent).toMatch(/public as soon as it is created/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(run).not.toHaveBeenCalled();
  });

  it("does not ask when the public broadcast on air is the target, read over live contact", async () => {
    const run = vi.spyOn(api.action, "preset").mockResolvedValue({ success: true });
    const onAir = fakeState({ status: { privacyStatus: "public", isLive: true }, target: { state: "live", label: "On air", title: "Jumuah" } as never });
    withLibrary([preset({ privacyStatus: "public" })], fakeDashboard({ state: onAir }));
    fireEvent.click(screen.getByRole("button", { name: /^Apply now/ }));
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("asks when the public show is on air but this preset's press creates or lands elsewhere (eighth review of #121)", async () => {
    const run = vi.spyOn(api.action, "preset").mockResolvedValue({ success: true });
    const onAir = (press: Record<string, unknown>) =>
      fakeState({
        status: { privacyStatus: "public", isLive: true },
        target: { state: "live", label: "On air", title: "Jumuah" } as never,
        presetPress: { isha: press },
      });
    // The Women preset, on its own key: its press makes a new broadcast beside the live show.
    const view = withLibrary(
      [preset({ privacyStatus: "public" })],
      fakeDashboard({ state: onAir({ action: "create", id: null, title: null, why: null, reason: null }) }),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Apply now/ }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
    view.unmount();

    // Or updates the one waiting on its key, which is not the show on air.
    withLibrary(
      [preset({ privacyStatus: "public" })],
      fakeDashboard({ state: onAir({ action: "update", id: "y", title: "Women", why: "waiting", reason: null }) }),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Apply now/ }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
  });

  it("asks when a cached public target is not the one on air: the server resolves it at write time", async () => {
    const run = vi.spyOn(api.action, "preset").mockResolvedValue({ success: true });
    withLibrary([preset({ privacyStatus: "public" })], fakeDashboard({ state: fakeState({ status: { privacyStatus: "public" } }) }));
    fireEvent.click(screen.getByRole("button", { name: /^Apply now/ }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
  });

  it("says plainly, as a warning, when the broadcast it made is not on the OBS key (tenth review of #121)", async () => {
    vi.spyOn(api.action, "preset").mockResolvedValue({
      success: true,
      press: { action: "created", id: "new1", title: "Tonight", url: "https://www.youtube.com/watch?v=new1" },
      warning: "“Tonight” was created, but it isn't on the OBS key yet, so it won't air when OBS starts. Press the preset again to retry the bind.",
    } as never);
    const ok = vi.spyOn(toast, "success");
    const warn = vi.spyOn(toast, "warning");
    withLibrary([preset()]);
    fireEvent.click(screen.getByRole("button", { name: /^Apply now/ }));
    await waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining("“Tonight” was created, but it isn't on the OBS key yet, so it won't air when OBS starts. Press the preset again to retry the bind."), expect.anything()));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Created “⁨Tonight⁩” on YouTube"), expect.anything());
    expect(ok).not.toHaveBeenCalled();
  });

  it("reports a refusal in the server's words", async () => {
    vi.spyOn(api.action, "preset").mockResolvedValue({
      success: false,
      error: { code: "NO_TARGET_FOUND", message: "Nothing to edit." },
    });
    const err = vi.spyOn(toast, "error");
    withLibrary([preset()]);
    fireEvent.click(screen.getByRole("button", { name: /^Apply now/ }));
    await waitFor(() => expect(err).toHaveBeenCalledWith("Nothing to edit.", expect.anything()));
  });

  it("opens the fill step for a preset with variables, and sends nothing yet", async () => {
    const run = vi.spyOn(api.action, "preset").mockResolvedValue({ success: true });
    withLibrary([lesson]);
    fireEvent.click(screen.getByRole("button", { name: /^Apply now/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: /Fill/ }).textContent).toContain("درس الفقه");
    expect(within(dialog).getByLabelText("lesson")).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
  });

  it("is unavailable while paused, and says why next to the list", () => {
    withLibrary([preset()], fakeDashboard({ apiEnabled: false }));
    const button = screen.getByRole("button", { name: /^Apply now/ }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent).toMatch(/YouTube API is paused/);
  });

  it("is unavailable while a change is being processed", () => {
    withLibrary([preset()], fakeDashboard({ state: fakeState({ busy: true }) }));
    const button = screen.getByRole("button", { name: /^Apply now/ }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent).toMatch(/Busy with a change/);
  });

  it("stays on with no broadcast when a press would create one, and says what the next press does", () => {
    const creates = fakeState({
      status: { broadcastId: null, noTarget: true },
      nextPress: { action: "create", id: null, title: null, why: null, reason: null },
    });
    withLibrary([preset()], fakeDashboard({ state: creates }));
    expect((screen.getByRole("button", { name: /^Apply now/ }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByText("Next preset press creates a new broadcast, starting now")).toBeTruthy();
  });

  it("names the broadcast the next press updates", () => {
    withLibrary([preset()]);
    expect(screen.getByText(/^Next preset press updates “\u2068?Friday khutbah\u2069?” \(pinned\)$/)).toBeTruthy();
  });

  // PRE-06 (QA 2026-12-10): "…or go live.. Editing still works." The reason already ends a sentence.
  it.each([
    [
      "on an empty channel with no key to create with",
      fakeState({ status: { broadcastId: null, noTarget: true }, nextPress: { action: "none", id: null, title: null, why: null, reason: PRESS_NO_KEY } }),
      `Can't apply now: ${PRESS_NO_KEY} Editing still works.`,
    ],
    ["while busy", fakeState({ busy: true }), "Can't apply now: Busy with a change. Wait a moment. Editing still works."],
    ["while waiting", null, "Can't apply now: Waiting for the connection… Editing still works."],
  ])("says why Apply is off in one clean sentence %s", (_, state, sentence) => {
    withLibrary([preset()], fakeDashboard({ state }));
    const button = screen.getByRole("button", { name: /^Apply now/ });
    expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent).toBe(sentence);
  });

  const maghrib = preset({ id: "maghrib", title: "صلاة المغرب", slug: "Maghrib" });

  // Second review of #121, item A: each preset is pressed with what the server decides for it.
  describe("a preset with its own key", () => {
    const CREATE = { action: "create", id: null, title: null, why: null, reason: null };
    const own = preset({ id: "women", title: "مصلى النساء", slug: "Women", streamBoundId: "stream-women" });

    it("expects a create when the default key's press would update X, so it is not refused every time", async () => {
      const run = vi.spyOn(api.action, "preset").mockResolvedValue({ success: true } as never);
      const state = fakeState({ presetPress: { women: CREATE, isha: { action: "update", id: "b1", title: "Friday khutbah", why: "pinned", reason: null } } });
      withLibrary([preset(), own], fakeDashboard({ state }));
      expect(screen.getByText("This preset's press creates a new broadcast, starting now")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: /^Apply now: مصلى النساء/ }));
      await waitFor(() => expect(run).toHaveBeenCalledWith("women", undefined, null));
    });

    it("can be applied with no default key, while the others are held with the reason", () => {
      const NO_KEY = { action: "none", id: null, title: null, why: null, reason: PRESS_NO_KEY };
      const state = fakeState({ status: { broadcastId: null, noTarget: true }, nextPress: NO_KEY, presetPress: { women: CREATE, isha: NO_KEY } });
      withLibrary([preset(), own], fakeDashboard({ state }));
      const [isha, women] = screen.getAllByRole("button", { name: /^Apply now/ }) as HTMLButtonElement[];
      expect(isha.disabled).toBe(true);
      expect(women.disabled).toBe(false);
      expect(screen.getByText(/A preset that says otherwise below still can\./)).toBeTruthy();
    });
  });

  it("offers no other Apply while one preset is being applied, and says why", async () => {
    let done!: (v: { success: boolean }) => void;
    vi.spyOn(api.action, "preset").mockReturnValue(new Promise((r) => (done = r)));
    withLibrary([preset(), maghrib]);
    const [isha, other] = screen.getAllByRole("button", { name: /^Apply now/ }) as HTMLButtonElement[];
    fireEvent.click(isha);
    await waitFor(() => expect(other.disabled).toBe(true));
    expect(document.getElementById(other.getAttribute("aria-describedby")!)?.textContent).toMatch(/Another preset is still being applied/);
    await act(async () => done({ success: true }));
    await waitFor(() => expect(other.disabled).toBe(false));
  });

  it("says so when a second preset is pressed before the first has gone, rather than dropping it in silence", async () => {
    let done!: (v: { success: boolean }) => void;
    const run = vi.spyOn(api.action, "preset").mockReturnValue(new Promise((r) => (done = r)));
    const err = vi.spyOn(toast, "error");
    withLibrary([preset(), maghrib]);
    const [isha, other] = screen.getAllByRole("button", { name: /^Apply now/ });
    act(() => {
      isha.click();
      other.click();
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(err).toHaveBeenCalledWith(expect.stringMatching(/Another preset is still being applied/), expect.anything());
    await act(async () => done({ success: true }));
  });
});

/** Radix opens a menu from the keyboard in jsdom; a click alone needs pointer events it lacks. */
function openMore(name: RegExp) {
  fireEvent.keyDown(screen.getByRole("button", { name }), { key: "Enter" });
}

describe("Duplicate and Delete", () => {
  it("duplicates as “{title} (copy)”", async () => {
    const create = vi.spyOn(api.presets, "create").mockImplementation(async (input) => ({ ...input, id: "new1" }));
    withLibrary([preset()]);
    openMore(/^More for/);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Duplicate" }));
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ title: "صلاة العشاء (copy)" })));
    expect(await screen.findByText("صلاة العشاء (copy)")).toBeTruthy();
  });

  it("deletes nothing until confirmed, and Keep it has the focus", async () => {
    const remove = vi.spyOn(api.presets, "remove").mockResolvedValue({ success: true });
    withLibrary([preset()]);
    openMore(/^More for/);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete…" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("heading", { name: /Delete preset/ }).textContent).toContain("صلاة العشاء");
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Keep it" })));
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep it" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(remove).not.toHaveBeenCalled();
    expect(screen.getByText("صلاة العشاء")).toBeTruthy();
  });

  it("deletes once confirmed, and re-reads state when it was the active preset", async () => {
    vi.spyOn(api.presets, "remove").mockResolvedValue({ success: true });
    const fresh = fakeState({ activePresetId: null });
    vi.spyOn(api, "state").mockResolvedValue(fresh);
    const d = fakeDashboard({ state: fakeState({ activePresetId: "isha" }) });
    withLibrary([preset()], d);
    openMore(/^More for/);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete…" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete preset" }));
    await waitFor(() => expect(screen.queryByRole("listitem")).toBeNull());
    await waitFor(() => expect(d.applyState).toHaveBeenCalledWith(fresh));
  });

  // Review of #107: the row whose "More" button asked is gone, so focus goes to the heading.
  it("puts focus on the Presets heading once the preset is deleted", async () => {
    vi.spyOn(api.presets, "remove").mockResolvedValue({ success: true });
    withLibrary([preset()]);
    openMore(/^More for/);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete…" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete preset" }));
    await waitFor(() => expect(screen.queryByRole("listitem")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Presets" })));
  });

  it("does not call a delete that worked a failure when the state read after it fails", async () => {
    vi.spyOn(api.presets, "remove").mockResolvedValue({ success: true });
    const state = vi.spyOn(api, "state").mockRejectedValue(new Error("Could not reach the app."));
    const ok = vi.spyOn(toast, "success");
    const err = vi.spyOn(toast, "error");
    withLibrary([preset()], fakeDashboard({ state: fakeState({ activePresetId: "isha" }) }));
    openMore(/^More for/);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete…" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete preset" }));
    await waitFor(() => expect(state).toHaveBeenCalled());
    await waitFor(() => expect(ok).toHaveBeenCalledWith("Preset deleted", expect.anything()));
    await new Promise((r) => setTimeout(r, 20));
    expect(err).not.toHaveBeenCalled();
  });
});

describe("what Companion is given", () => {
  it("builds the fill link from the app's reachable address, never from this page's", async () => {
    withLibrary([preset()], fakeDashboard({ baseUrl: { url: "http://192.168.1.37:8080", source: "lan-address", companion: { url: "http://192.168.1.37:8080", source: "lan-address" } } }));
    fireEvent.click(screen.getByRole("button", { name: /^Companion setup/ }));
    expect((screen.getByLabelText("Fill link") as HTMLInputElement).value).toBe("http://192.168.1.37:8080/fill?preset=isha");
    expect((screen.getByLabelText("API body") as HTMLInputElement).value).toBe('{ "presetId": "isha" }');
    expect(location.origin).not.toBe("http://192.168.1.37:8080");
  });

  it("names Companion's address apart from the phones' when a Public base URL is set", () => {
    const split = {
      url: "https://masjid.tail1234.ts.net",
      source: "public-base-url",
      companion: { url: "http://192.168.1.37:8080", source: "lan-address" },
    } as const;
    withLibrary([preset()], fakeDashboard({ baseUrl: split }));
    expect((screen.getByLabelText("Companion's “Middleware base URL”") as HTMLInputElement).value).toBe("http://192.168.1.37:8080");
    expect((screen.getByLabelText("This app's address for phones") as HTMLInputElement).value).toBe("https://masjid.tail1234.ts.net");
    // Fill links are opened on phones, so they stay on the phones' address.
    fireEvent.click(screen.getByRole("button", { name: /^Companion setup/ }));
    expect((screen.getByLabelText("Fill link") as HTMLInputElement).value).toBe("https://masjid.tail1234.ts.net/fill?preset=isha");
  });

  it("leaves no empty hint under the address when it is not known where the address came from", () => {
    withLibrary([preset()], fakeDashboard({ baseUrl: { url: "http://192.168.1.37:8080", source: null, companion: { url: "http://192.168.1.37:8080", source: null } } }));
    const field = screen.getByLabelText("This app's address, for Companion and phones");
    expect(field.getAttribute("aria-describedby")).toBeNull();
  });

  it("tells a user to ask an admin for the Public base URL, which they cannot set", () => {
    withLibrary([preset()], fakeDashboard({ admin: false, baseUrl: { url: null, source: null, companion: { url: null, source: null } } }));
    expect(screen.getByText(noReachableAddress(false))).toBeTruthy();
    expect(screen.queryByText(NO_REACHABLE_ADDRESS)).toBeNull();
  });

  it("offers no fill link when no other machine can reach the app, and says what to do", () => {
    withLibrary([preset()], fakeDashboard({ baseUrl: { url: null, source: null, companion: { url: null, source: null } } }));
    expect(screen.getByText(NO_REACHABLE_ADDRESS)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Companion setup/ }));
    expect(screen.queryByLabelText("Fill link")).toBeNull();
    expect(screen.getByLabelText("API body")).toBeTruthy();
  });

  it("says it copied, naming what", async () => {
    vi.spyOn(clipboard, "copyText").mockResolvedValue(true);
    const ok = vi.spyOn(toast, "success");
    withLibrary([preset()], fakeDashboard({ baseUrl: { url: "http://10.0.0.5:8080", source: "lan-address", companion: { url: "http://10.0.0.5:8080", source: "lan-address" } } }));
    fireEvent.click(screen.getByRole("button", { name: /^Companion setup/ }));
    fireEvent.click(screen.getByRole("button", { name: "Copy URL" }));
    await waitFor(() => expect(ok).toHaveBeenCalledWith("Fill URL copied", expect.anything()));
    expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
  });

  it("leaves the text on screen to copy by hand when the clipboard cannot be reached", async () => {
    vi.spyOn(clipboard, "copyText").mockResolvedValue(false);
    withLibrary([preset()]);
    fireEvent.click(screen.getByRole("button", { name: /^Companion setup/ }));
    fireEvent.click(screen.getByRole("button", { name: "Copy JSON" }));
    expect(await screen.findByText(CLIPBOARD_FAILED)).toBeTruthy();
    expect((screen.getByLabelText("API body") as HTMLInputElement).value).toBe('{ "presetId": "isha" }');
  });
});

/** Chooses a file in the hidden picker, as the Import button's click would. */
function choose(text: string, name = "presets-2026-12-01.json") {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File([text], name, { type: "application/json" });
  fireEvent.change(input, { target: { files: [file] } });
}

describe("Import", () => {
  const backup = JSON.stringify({ version: 2, presets: [{ title: "A" }, { title: "B" }] });

  it("names the hidden file picker, so an audit or a screen reader that reaches it can say what it is for", () => {
    withLibrary([preset()]);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.getAttribute("aria-label")).toBe("Preset backup file to import");
  });

  it("refuses a file with no presets in it", async () => {
    const send = vi.spyOn(api.presets, "import");
    const err = vi.spyOn(toast, "error");
    withLibrary([preset()]);
    choose(JSON.stringify({ items: [] }));
    await waitFor(() => expect(err).toHaveBeenCalledWith("File has no presets array", expect.anything()));
    expect(send).not.toHaveBeenCalled();
  });

  it("asks Replace, Merge or Cancel when presets exist, with Cancel focused, and sends nothing yet", async () => {
    const send = vi.spyOn(api.presets, "import");
    withLibrary([preset()]);
    choose(backup);
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("button", { name: "Replace all 1 with these 2" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Merge: add 2 as copies" })).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(send).not.toHaveBeenCalled();
  });

  it("imports nothing on Cancel", async () => {
    const send = vi.spyOn(api.presets, "import");
    withLibrary([preset()]);
    choose(backup);
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(send).not.toHaveBeenCalled();
  });

  it("imports nothing on Escape — dismissing is Cancel, never Merge", async () => {
    const send = vi.spyOn(api.presets, "import");
    withLibrary([preset()]);
    choose(backup);
    fireEvent.keyDown(await screen.findByRole("alertdialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(send).not.toHaveBeenCalled();
  });

  it("sends the chosen way, and takes the server's library", async () => {
    const after = [preset(), preset({ id: "a", title: "A" }), preset({ id: "b", title: "B" })];
    const send = vi.spyOn(api.presets, "import").mockResolvedValue({ success: true, count: 2, presets: after });
    const ok = vi.spyOn(toast, "success");
    withLibrary([preset()]);
    choose(backup);
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Merge: add 2 as copies" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith([{ title: "A" }, { title: "B" }], "merge"));
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(3));
    expect(ok).toHaveBeenCalledWith("Imported 2 presets (added as copies)", expect.anything());
  });

  it("restores straight away into an empty library, keeping the file's ids", async () => {
    const send = vi.spyOn(api.presets, "import").mockResolvedValue({ success: true, count: 1, presets: [preset()] });
    withLibrary([]);
    choose(JSON.stringify([{ id: "isha", title: "صلاة العشاء" }]));
    await waitFor(() => expect(send).toHaveBeenCalledWith([{ id: "isha", title: "صلاة العشاء" }], "replace"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("reads the library again before deciding: one filled since the page loaded is asked about, never replaced", async () => {
    const send = vi.spyOn(api.presets, "import");
    withLibrary([]);
    // Another tab added a preset after this page read the library.
    vi.mocked(api.presets.list).mockResolvedValue([preset()]);
    choose(backup);
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("button", { name: "Replace all 1 with these 2" })).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
  });

  it("adds the presets as copies when the library cannot be read, so nothing can be replaced unseen", async () => {
    const send = vi.spyOn(api.presets, "import").mockResolvedValue({ success: true, count: 2, presets: [preset()] });
    withLibrary([]);
    vi.mocked(api.presets.list).mockRejectedValue(new Error("Could not reach the app."));
    choose(backup);
    await waitFor(() => expect(send).toHaveBeenCalledWith([{ title: "A" }, { title: "B" }], "merge"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

describe("Export", () => {
  it("downloads presets-YYYY-MM-DD.json and says how many", async () => {
    vi.spyOn(api.presets, "export").mockResolvedValue({ version: 2, exportedAt: "x", presets: [preset()] });
    const ok = vi.spyOn(toast, "success");
    const created = vi.fn(() => "blob:x");
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() }));
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toMatch(/^presets-\d{4}-\d{2}-\d{2}\.json$/);
    });
    withLibrary([preset()]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Export" }));
    });
    await waitFor(() => expect(ok).toHaveBeenCalledWith("Exported 1 preset", expect.anything()));
    expect(clicked).toHaveBeenCalledTimes(1);
  });
});

/**
 * Changing presets is an admin's (owner's decision, 2026-12-10). A user on an install with
 * accounts still sees every preset and runs the show with them: Apply now, the fill step,
 * Companion setup and Export. New, Edit, Duplicate, Delete and Import are not offered, and the page
 * says why. The server refuses those writes too.
 */
describe("for a user, who applies presets but cannot change them", () => {
  const user = () =>
    fakeDashboard({
      admin: false,
      session: { authenticated: true, authRequired: true, account: { role: "user" } } as unknown as Dashboard["session"],
    });

  it("shows the library read-only, and says only an admin can change it", () => {
    withLibrary([preset(), lesson], user());
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    // Once on the library, once under Import.
    const library = screen.getByRole("heading", { name: "Presets" }).closest("[data-slot=card]") as HTMLElement;
    expect(within(library).getByText(PRESETS_ADMIN_ONLY)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New preset" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Edit: / })).toBeNull();
    expect(screen.queryByRole("button", { name: /^More for / })).toBeNull();
    expect(screen.getAllByRole("button", { name: /^Apply now/ })).toHaveLength(2);
  });

  it("applies a preset without variables, as an admin would", async () => {
    const run = vi.spyOn(api.action, "preset").mockResolvedValue({ success: true });
    withLibrary([preset()], user());
    fireEvent.click(screen.getByRole("button", { name: /^Apply now/ }));
    await waitFor(() => expect(run).toHaveBeenCalledWith("isha", undefined, "b1"));
  });

  it("still opens the fill step for a preset with variables", async () => {
    withLibrary([lesson], user());
    fireEvent.click(screen.getByRole("button", { name: /^Apply now/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("lesson")).toBeTruthy();
  });

  it("still opens Companion setup, with the API body to copy", () => {
    withLibrary([preset()], user());
    fireEvent.click(screen.getByRole("button", { name: /^Companion setup/ }));
    expect(screen.getByRole("button", { name: "Copy JSON" })).toBeTruthy();
    expect(screen.getByText("Preset id").nextElementSibling?.textContent).toBe("isha");
  });

  it("offers no New preset in an empty library, and says who can add one", async () => {
    vi.spyOn(api.presets, "list").mockResolvedValue([]);
    show(user());
    expect(await screen.findByText("No presets yet")).toBeTruthy();
    expect(screen.getByText("Ask an admin to create one.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New preset" })).toBeNull();
  });

  it("does not offer editing as the way round a paused API", () => {
    withLibrary([preset()], fakeDashboard({ ...user(), apiEnabled: false }));
    const button = screen.getByRole("button", { name: /^Apply now/ }) as HTMLButtonElement;
    const why = document.getElementById(button.getAttribute("aria-describedby")!)?.textContent ?? "";
    expect(why).toMatch(/YouTube API is paused/);
    expect(why).not.toMatch(/Editing still works/);
  });

  it("disables Import with the reason, and a file chosen anyway is not sent", async () => {
    const send = vi.spyOn(api.presets, "import");
    withLibrary([preset()], user());
    const button = screen.getByRole("button", { name: /^Import/ }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent).toBe(PRESETS_ADMIN_ONLY);
    choose(JSON.stringify([{ title: "A" }]));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("still exports: a backup is a read", () => {
    withLibrary([preset()], user());
    expect((screen.getByRole("button", { name: "Export" }) as HTMLButtonElement).disabled).toBe(false);
  });
});
