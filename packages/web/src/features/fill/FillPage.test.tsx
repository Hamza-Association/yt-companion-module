// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { COMPANION_ADDRESS_HELP, PRESS_NOT_KNOWN } from "@app/shared";
import type { DashboardState, Preset, PresetActionResult } from "../../api.js";
import { Announcer } from "../../lib/announcer.js";
import { fillOnceKey } from "../../lib/fillOnce.js";
import type { FillRoute } from "../../lib/fillRoute.js";
import { COMPANION_ADDRESS_SETTING_URL, FillPage, type FillPageProps } from "./FillPage.js";

/**
 * The fill page (spec 6.2), and its return trip (owner's decision, 2026-12-07; PR #79). A redirect
 * is followed only when `checkFillRedirect` allows it; a refused one is named, with where to fix it,
 * and the preset is applied either way, because a bad return address must never stop a title
 * change mid-show.
 *
 * The first six cases are ported from PR #79's FillPage test, assertion for assertion. Their
 * preset is unlisted: they are about the return trip, and a public preset now always asks first
 * (recheck of #85, item 3; see the last describe).
 */

const preset: Preset = {
  id: "jumuah",
  title: "Jumu'ah",
  slug: "",
  description: "",
  privacyStatus: "unlisted",
  category: null,
  streamBoundId: null,
  keepStream: false,
  titleFallback: null,
  descriptionFallback: null,
};

const arabic: Preset = { ...preset, id: "khutbah", title: "خطبة الجمعة: الصبر عند البلاء" };
const lesson: Preset = { ...preset, id: "lesson", title: "درس {topic}", description: "With {speaker|the imam}" };

const list = vi.fn<() => Promise<Preset[]>>();
const apply = vi.fn<(id: string, vars?: Record<string, string>, expectTargetId?: string | null) => Promise<PresetActionResult>>();
const readAddress = vi.fn<() => Promise<{ companionAddress: string | null }>>();
const readState = vi.fn<() => Promise<DashboardState>>();

vi.mock("../../api.js", () => ({
  api: {
    presets: { list: () => list() },
    state: () => readState(),
    action: {
      preset: (id: string, vars?: Record<string, string>, expectTargetId?: string | null) => apply(id, vars, expectTargetId),
    },
    companionAddress: { get: () => readAddress() },
    auth: { logout: vi.fn() },
  },
}));

/**
 * The state the page reads: just what it uses, what a preset press does and when the cache was
 * last refreshed. With no broadcast a press creates one, unless `none` gives why it cannot.
 */
const stateWith = (
  broadcastId: string | null,
  title: string | null = "Friday khutbah",
  at = "2026-12-07T18:00:00.000Z",
  none: string | null = null,
) =>
  ({
    lastRefreshedAt: at,
    status: { broadcastId, title, privacyStatus: "private", isLive: false, noTarget: broadcastId === null },
    target: { state: broadcastId ? "pinned" : "none", label: "Pinned", title },
    nextPress: broadcastId
      ? { action: "update", id: broadcastId, title, why: "pinned", reason: null }
      : none
        ? { action: "none", id: null, title: null, why: null, reason: none }
        : { action: "create", id: null, title: null, why: null, reason: null },
  }) as unknown as DashboardState;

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
  list.mockReset().mockResolvedValue([preset, arabic, lesson]);
  apply.mockReset().mockResolvedValue({ success: true });
  readAddress.mockReset().mockResolvedValue({ companionAddress: "http://companion.hamzacami.org:8000" });
  readState.mockReset().mockResolvedValue(stateWith("b1"));
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("sessionStorage", memoryStorage());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ORIGIN = "http://192.168.1.9:8080";

function show(route: FillRoute | null, over: Partial<FillPageProps> = {}) {
  return render(
    <>
      <FillPage route={route} origin={ORIGIN} {...over} />
      <Announcer />
    </>,
  );
}

// The announcer reads sentences at least 1.5 s apart (lib/announcer.tsx), so the phase after
// "Opening fill…" reaches the polite region about 1.5 s in: past waitFor's 1 s default.
beforeAll(() => configure({ asyncUtilTimeout: 4_000 }));
afterAll(() => configure({ asyncUtilTimeout: 1_000 }));

/** The polite live region: the phase is announced as status. */
const status = () => screen.getByRole("status").textContent ?? "";
const applied = (title: string) => screen.findByRole("heading", { name: `Applied ${title}` });

describe("FillPage — where it returns after applying (ported from PR #79)", () => {
  it("applies the preset but does not follow a redirect the rule refuses, and says why", async () => {
    const navigate = vi.fn();
    show({ presetId: "jumuah", redirect: "https://evil.example/" }, { navigate });

    expect(await applied("Jumu'ah")).toBeTruthy();
    expect(apply).toHaveBeenCalledTimes(1);
    // The verdict is judged beside the apply, so the refusal can land a moment after it.
    await waitFor(() => {
      expect(status()).toContain("https://evil.example/");
      expect(status()).toContain("Settings → Companion address");
    });
    expect(navigate).not.toHaveBeenCalled();
  });

  it("returns to the saved Companion address on redirect=companion", async () => {
    const navigate = vi.fn();
    show({ presetId: "jumuah", redirect: "companion" }, { navigate });

    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://companion.hamzacami.org:8000/"));
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("still applies when the saved address cannot be read, and refuses the return it needed", async () => {
    readAddress.mockRejectedValue(new Error("Request failed (500)"));
    const navigate = vi.fn();
    show({ presetId: "jumuah", redirect: "companion" }, { navigate });

    expect(await applied("Jumu'ah")).toBeTruthy();
    expect(apply).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(status()).toMatch(/couldn't read the saved Companion address/i));
    expect(navigate).not.toHaveBeenCalled();
  });

  it("applies at once while the address request hangs, then refuses the return when it times out", async () => {
    // A return address can never stop a title change: the request for the saved address never
    // answers, and the preset must not wait on it.
    readAddress.mockReturnValue(new Promise(() => {}));
    const navigate = vi.fn();
    show({ presetId: "jumuah", redirect: "companion" }, { navigate, redirectTimeoutMs: 200 });

    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1), { timeout: 150 });
    expect(await applied("Jumu'ah")).toBeTruthy();
    await waitFor(() => expect(status()).toMatch(/couldn't read the saved Companion address/i));
    expect(navigate).not.toHaveBeenCalled();
  });

  it("follows a local return address without waiting for the saved address at all", async () => {
    readAddress.mockReturnValue(new Promise(() => {}));
    const navigate = vi.fn();
    show({ presetId: "jumuah", redirect: "http://192.168.1.20:8000/tablet" }, { navigate });

    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://192.168.1.20:8000/tablet"));
    expect(readAddress).not.toHaveBeenCalled();
  });

  it("stays on the page when the press landed with a warning, so it is read before OBS starts (tenth review of #121)", async () => {
    apply.mockResolvedValue({ success: true, press: { action: "updated", id: "b1", title: "x", url: "" }, warning: "NOT ON KEY" } as PresetActionResult);
    const navigate = vi.fn();
    show({ presetId: "jumuah", redirect: "http://192.168.1.20:8000/tablet" }, { navigate });
    expect(await screen.findByText("NOT ON KEY")).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("opened while what a press does is not known, it applies once it is known (twelfth review of #121)", async () => {
    readState.mockResolvedValueOnce(stateWith(null, null, undefined, PRESS_NOT_KNOWN)).mockResolvedValue(stateWith("b1"));
    show({ presetId: "jumuah", redirect: null }, { knownPollMs: 20 });
    await waitFor(() => expect(apply).toHaveBeenCalledWith("jumuah", {}, "b1"));
  });

  it("a fill opened while it is not known releases Apply once it is known (twelfth review of #121)", async () => {
    readState.mockResolvedValueOnce(stateWith(null, null, undefined, PRESS_NOT_KNOWN)).mockResolvedValue(stateWith("b1"));
    show({ presetId: "lesson", redirect: null }, { knownPollMs: 20 });
    const button = await screen.findByRole("button", { name: /Apply now|Create broadcast/ });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    expect(await screen.findByText(/Will update/)).toBeTruthy();
  });

  it("heads a create with Created, and names the broadcast an update retitled (QA of #121, UX 6)", async () => {
    readState.mockResolvedValue(stateWith(null, null));
    apply.mockResolvedValue({ success: true, press: { action: "created", id: "n1", title: "x", url: "" } } as PresetActionResult);
    show({ presetId: "khutbah", redirect: null });
    fireEvent.click(await screen.findByRole("button", { name: "Create broadcast" }));
    expect(await screen.findByRole("heading", { name: /^Created/ })).toBeTruthy();
    cleanup();
    readState.mockResolvedValue(stateWith("b1"));
    apply.mockResolvedValue({
      success: true,
      press: { action: "updated", id: "b1", title: "Jumu'ah", url: "", was: "Friday khutbah", movedStart: true },
    } as PresetActionResult);
    show({ presetId: "jumuah", redirect: null });
    expect(await screen.findByText(/Updated “.?Friday khutbah.?” on YouTube\. Its start moved to now\./)).toBeTruthy();
  });

  it("does not read the address at all when the link has no redirect", async () => {
    show({ presetId: "jumuah", redirect: null });

    expect(await screen.findByText("Updated on YouTube.")).toBeTruthy();
    expect(readAddress).not.toHaveBeenCalled();
  });
});

describe("FillPage — a refused return, on screen", () => {
  it("names the refused address and links to Settings → Companion address", async () => {
    show({ presetId: "jumuah", redirect: "https://evil.example/" }, { navigate: vi.fn() });
    expect(await screen.findByText("Not returning to Companion")).toBeTruthy();
    expect(screen.getByText("https://evil.example/")).toBeTruthy();
    const link = screen.getByRole("link", { name: "Settings → Companion address" });
    expect(link.getAttribute("href")).toBe(COMPANION_ADDRESS_SETTING_URL);
    expect(COMPANION_ADDRESS_SETTING_URL).toBe("/settings#companion-address");
    // Only an admin changes it (#113): anyone else is told who can (review of #114).
    expect(screen.getByText("Only an admin can set it. If you aren't one, ask an admin.")).toBeTruthy();
  });

  it("refuses redirect=companion with no address saved, after applying", async () => {
    readAddress.mockResolvedValue({ companionAddress: null });
    const navigate = vi.fn();
    show({ presetId: "jumuah", redirect: "companion" }, { navigate });
    expect(await applied("Jumu'ah")).toBeTruthy();
    expect(await screen.findByText(/no Companion address is saved/)).toBeTruthy();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("never follows another scheme, and still applies", async () => {
    const navigate = vi.fn();
    show({ presetId: "jumuah", redirect: "javascript:alert(1)" }, { navigate });
    expect(await screen.findByText("Not returning to Companion")).toBeTruthy();
    expect(screen.getByText("javascript:alert(1)")).toBeTruthy();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("follows a same-origin relative path", async () => {
    const navigate = vi.fn();
    show({ presetId: "jumuah", redirect: "/presets" }, { navigate });
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(`${ORIGIN}/presets`));
  });

  it("says where it is returning while it goes", async () => {
    show({ presetId: "jumuah", redirect: "http://192.168.1.20:8000/tablet" }, { navigate: vi.fn() });
    expect(await screen.findByText("Returning to 192.168.1.20:8000…")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Applied Jumu'ah" })).toBeTruthy();
  });
});

describe("FillPage — the return, as PR #79 finally has it (ported)", () => {
  it("names the setting through the one shared constant", async () => {
    show({ presetId: "jumuah", redirect: "https://evil.example/" }, { navigate: vi.fn() });
    await waitFor(() => expect(status()).toContain(COMPANION_ADDRESS_HELP));
  });

  it("says it is checking where to return while the verdict is pending, not just that it applied", async () => {
    readAddress.mockReturnValue(new Promise(() => {}));
    show({ presetId: "jumuah", redirect: "https://elsewhere.example/" }, { navigate: vi.fn(), redirectTimeoutMs: 60_000 });
    expect(await applied("Jumu'ah")).toBeTruthy();
    await waitFor(() => expect(status()).toContain("Checking where to return…"));
  });

  it("does not leave for the return after the page has gone, on the fill path", async () => {
    let answer!: (v: { companionAddress: string | null }) => void;
    readAddress.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const navigate = vi.fn();
    const { unmount } = show({ presetId: "lesson", redirect: "companion" }, { navigate });
    fireEvent.change(await screen.findByLabelText("topic"), { target: { value: "Patience" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply now" }));
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));

    unmount();
    answer({ companionAddress: "http://companion.hamzacami.org:8000" });
    await new Promise((r) => setTimeout(r, 20));
    expect(navigate).not.toHaveBeenCalled();
  });

  it("says it is returning to Companion only for Companion's own address", async () => {
    show({ presetId: "jumuah", redirect: "companion" }, { navigate: vi.fn() });
    await waitFor(() => expect(status()).toContain("Returning to Companion…"));
    cleanup();

    show({ presetId: "jumuah", redirect: "http://192.168.1.20:8000/tablet" }, { navigate: vi.fn() });
    await waitFor(() => expect(status()).toContain("Returning to 192.168.1.20:8000…"));
    expect(status()).not.toContain("Companion…");
  });

  it("follows a one-word local host name, but not a fully qualified one like ai.", async () => {
    const navigate = vi.fn();
    show({ presetId: "jumuah", redirect: "http://stream-pc:8000/" }, { navigate });
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://stream-pc:8000/"));
    cleanup();

    readAddress.mockResolvedValue({ companionAddress: null });
    const elsewhere = vi.fn();
    show({ presetId: "jumuah", redirect: "http://ai./" }, { navigate: elsewhere });
    await waitFor(() => expect(status()).toMatch(/not a local address/i));
    expect(elsewhere).not.toHaveBeenCalled();
  });

  it("points at the setting on a failed read only when the link asked for Companion by name", async () => {
    readAddress.mockRejectedValue(new Error("Request failed (500)"));
    show({ presetId: "jumuah", redirect: "https://elsewhere.example/" }, { navigate: vi.fn() });
    await waitFor(() => expect(status()).toContain("https://elsewhere.example/"));
    expect(status()).toMatch(/not a local address/i);
    expect(status()).not.toContain(COMPANION_ADDRESS_HELP);
  });

  it("still finishes when the page is re-rendered with a new navigate while the preset applies", async () => {
    let finish!: (r: PresetActionResult) => void;
    apply.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const first = vi.fn();
    const second = vi.fn();
    const route = { presetId: "jumuah", redirect: "http://192.168.1.20:8000/tablet" };
    const { rerender } = show(route, { navigate: first });
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));

    rerender(
      <>
        <FillPage route={route} origin={ORIGIN} navigate={second} />
        <Announcer />
      </>,
    );
    finish({ success: true });

    expect(await applied("Jumu'ah")).toBeTruthy();
    await waitFor(() => expect(second).toHaveBeenCalledWith("http://192.168.1.20:8000/tablet"));
    expect(first).not.toHaveBeenCalled();
    expect(apply).toHaveBeenCalledTimes(1);
  });
});

describe("FillPage — the rest of the flow (spec 6.2)", () => {
  it("says Opening fill… while it loads presets", () => {
    list.mockReturnValue(new Promise(() => {}));
    show({ presetId: "jumuah", redirect: null });
    expect(screen.getByText("Opening fill…")).toBeTruthy();
  });

  it("names an unknown preset id", async () => {
    show({ presetId: "nope", redirect: null });
    expect(await screen.findByRole("heading", { name: /No preset matches “nope”\./ })).toBeTruthy();
    expect(screen.getByText("Check the button’s preset id.")).toBeTruthy();
    expect(apply).not.toHaveBeenCalled();
  });

  it("says when the link names no preset at all", () => {
    show(null);
    expect(screen.getByRole("heading", { name: /This link names no preset/ })).toBeTruthy();
    expect(list).not.toHaveBeenCalled();
  });

  it("applies a preset without variables once, with no variables sent", async () => {
    show({ presetId: "khutbah", redirect: null });
    expect(await applied("خطبة الجمعة: الصبر عند البلاء")).toBeTruthy();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith("khutbah", {}, "b1");
  });

  it("does not apply again when the tab reloads", async () => {
    const route = { presetId: "jumuah", redirect: null };
    sessionStorage.setItem(fillOnceKey(route), "1");
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ type: "reload" } as PerformanceNavigationTiming]);
    show(route);
    expect(await applied("Jumu'ah")).toBeTruthy();
    // On screen, not the announcer's copy of the same sentence.
    expect(screen.getAllByText(/Reloading didn't apply it again/).filter((el) => !el.closest('[data-testid^="announce-"]'))).toHaveLength(1);
    expect(apply).not.toHaveBeenCalled();
  });

  it("uses the fill step for a preset with variables, and Cancel goes to the dashboard", async () => {
    const navigate = vi.fn();
    show({ presetId: "lesson", redirect: null }, { navigate });
    expect(await screen.findByRole("heading", { name: "Fill درس topic" })).toBeTruthy();
    expect(apply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(navigate).toHaveBeenCalledWith("/");
  });

  it("applies the fill step's values, then shows the applied state", async () => {
    show({ presetId: "lesson", redirect: null });
    fireEvent.change(await screen.findByLabelText("topic"), { target: { value: "الصبر" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply now" }));
    expect(await applied("درس الصبر")).toBeTruthy();
    expect(apply).toHaveBeenCalledWith("lesson", { topic: "الصبر" }, "b1");
  });

  it("returns after the fill step too, when the rule allows", async () => {
    const navigate = vi.fn();
    show({ presetId: "lesson", redirect: "companion" }, { navigate });
    fireEvent.change(await screen.findByLabelText("topic"), { target: { value: "الصبر" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply now" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://companion.hamzacami.org:8000/"));
  });

  it("stays on a failure, with Can’t apply, the error and Open dashboard, and never redirects", async () => {
    apply.mockResolvedValue({ success: false, error: { code: "NO_TARGET", message: "There is no broadcast to update." } });
    const navigate = vi.fn();
    show({ presetId: "jumuah", redirect: "http://192.168.1.20:8000/tablet" }, { navigate });
    expect(await screen.findByRole("heading", { name: /Can’t apply/ })).toBeTruthy();
    expect(screen.getByText("There is no broadcast to update.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open dashboard" }).getAttribute("href")).toBe("/");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("lets a reload retry after a failure", async () => {
    apply.mockRejectedValue(new Error("Could not reach the app."));
    const route = { presetId: "jumuah", redirect: null };
    show(route);
    expect(await screen.findByText("Could not reach the app.")).toBeTruthy();
    expect(sessionStorage.getItem(fillOnceKey(route))).toBeNull();
  });

  it("says Can’t apply when the presets cannot be read", async () => {
    list.mockRejectedValue(new Error("Could not reach the app."));
    show({ presetId: "jumuah", redirect: null });
    expect(await screen.findByRole("heading", { name: /Can’t apply/ })).toBeTruthy();
    expect(screen.getByText("Could not reach the app.")).toBeTruthy();
  });

  it("announces the phase as status", async () => {
    apply.mockReturnValue(new Promise(() => {}));
    show({ presetId: "jumuah", redirect: null });
    await waitFor(() => expect(status()).toMatch(/Applying “.*Jumu'ah.*”…/));
  });
});

describe("FillPage — which broadcast it writes to (recheck of #85, item 3)", () => {
  /** The broadcast named under "Will update": its own line, its direction from its content. */
  const landingTitle = async () => {
    const lead = await screen.findByText("Will update");
    const title = lead.parentElement!.querySelector("bdi");
    expect(title?.getAttribute("dir")).toBe("auto");
    return title!.textContent;
  };
  const isha: Preset = { ...preset, id: "isha", title: "صلاة العشاء", privacyStatus: "public" };
  const fiqh: Preset = { ...lesson, id: "fiqh", privacyStatus: "public" };
  beforeEach(() => list.mockResolvedValue([preset, arabic, lesson, isha, fiqh]));
  /** Pull-to-refresh: the page goes, the tab's storage stays, and the next load is a reload. */
  const reload = () => {
    cleanup();
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ type: "reload" } as PerformanceNavigationTiming]);
  };
  /** Text on the page itself, not the announcer's copy of it. */
  const onScreen = (text: RegExp) =>
    waitFor(() => {
      const found = screen.getAllByText(text).filter((el) => !el.closest('[data-testid^="announce-"]'));
      expect(found).toHaveLength(1);
      return found[0]!;
    });

  it("names the broadcast before the fill step applies, isolated, and sends its id", async () => {
    show({ presetId: "lesson", redirect: null });
    expect(await landingTitle()).toBe("Friday khutbah");
    fireEvent.change(await screen.findByLabelText("topic"), { target: { value: "الصبر" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply now" }));
    await waitFor(() => expect(apply).toHaveBeenCalledWith("lesson", { topic: "الصبر" }, "b1"));
  });

  it("sends the id it read on open for a preset applied at once", async () => {
    show({ presetId: "khutbah", redirect: null });
    expect(await applied("خطبة الجمعة: الصبر عند البلاء")).toBeTruthy();
    expect(apply).toHaveBeenCalledWith("khutbah", {}, "b1");
  });

  it("always asks before a public preset, naming the broadcast, and applies only on Make public", async () => {
    show({ presetId: "isha", redirect: null });
    const question = await screen.findByRole("alertdialog");
    expect(within(question).getByRole("heading").textContent).toContain("Friday khutbah");
    expect(apply).not.toHaveBeenCalled();
    fireEvent.click(within(question).getByRole("button", { name: "Make public" }));
    expect(await applied("صلاة العشاء")).toBeTruthy();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith("isha", {}, "b1");
  });

  it("marks the link once a public preset is applied, so a reload does not apply it again", async () => {
    const route = { presetId: "isha", redirect: null };
    show(route);
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Make public" }));
    expect(await applied("صلاة العشاء")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    reload();
    show(route);
    expect(await onScreen(/Reloading didn't apply it again/)).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("marks the link before sending, so a reload while the apply is out does not send it again", async () => {
    apply.mockReturnValue(new Promise(() => {}));
    const route = { presetId: "khutbah", redirect: null };
    show(route);
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));

    reload();
    show(route);
    expect(await onScreen(/Reloading didn't apply it again/)).toBeTruthy();
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["with no earlier fill", false],
    ["with a mark left by an earlier fill in this tab", true],
  ])("asks again after a reload with the question open, and claims no success (%s)", async (_, earlier) => {
    const route = { presetId: "isha", redirect: null };
    if (earlier) sessionStorage.setItem(fillOnceKey(route), "1");
    show(route);
    await screen.findByRole("alertdialog");

    reload();
    show(route);
    const question = await screen.findByRole("alertdialog");
    expect(screen.queryByText(/Reloading didn't apply it again/)).toBeNull();
    expect(apply).not.toHaveBeenCalled();
    fireEvent.click(within(question).getByRole("button", { name: "Make public" }));
    expect(await applied("صلاة العشاء")).toBeTruthy();
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("closes the question without waiting for the return trip to be decided", async () => {
    readAddress.mockReturnValue(new Promise(() => {}));
    show({ presetId: "isha", redirect: "companion" }, { redirectTimeoutMs: 60_000 });
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Make public" }));
    expect(await applied("صلاة العشاء")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("applies nothing on Keep it as it is, and offers to ask again", async () => {
    show({ presetId: "isha", redirect: null });
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Keep it as it is" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(apply).not.toHaveBeenCalled();
    expect(screen.getByText(/Nothing has been applied/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Apply now" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Make public" }));
    await waitFor(() => expect(apply).toHaveBeenCalledWith("isha", {}, "b1"));
  });

  it("always asks before a public preset with values, after they are filled in", async () => {
    show({ presetId: "fiqh", redirect: null });
    fireEvent.change(await screen.findByLabelText("topic"), { target: { value: "الصبر" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply now" }));
    const question = await screen.findByRole("alertdialog");
    expect(apply).not.toHaveBeenCalled();
    fireEvent.click(within(question).getByRole("button", { name: "Make public" }));
    await waitFor(() => expect(apply).toHaveBeenCalledWith("fiqh", { topic: "الصبر" }, "b1"));
  });

  it.each(["khutbah", "isha"])(
    "says a new broadcast will be created, starting now, and creates it only on Create broadcast (%s)",
    async (presetId) => {
      readState.mockResolvedValue(stateWith(null, null));
      apply.mockResolvedValue({
        success: true,
        press: { action: "created", id: "new1", title: "x", url: "https://www.youtube.com/watch?v=new1" },
      } as PresetActionResult);
      show({ presetId, redirect: null });
      expect(await screen.findByRole("heading", { name: /Nothing waits to air/ })).toBeTruthy();
      expect(await onScreen(/^Will create a new broadcast, starting now$/)).toBeTruthy();
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(apply).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("button", { name: "Create broadcast" }));
      if (presetId === "isha") {
        const question = await screen.findByRole("alertdialog");
        expect(within(question).getByRole("heading").textContent).toBe("Create a public broadcast?");
        fireEvent.click(within(question).getByRole("button", { name: "Create public broadcast" }));
      }
      await waitFor(() => expect(apply).toHaveBeenCalledWith(presetId, {}, null));
      expect(await onScreen(/Created on YouTube, starting now/)).toBeTruthy();
    },
  );

  it("says plainly when the broadcast it created is not on the OBS key, instead of that it goes live (tenth review of #121)", async () => {
    readState.mockResolvedValue(stateWith(null, null));
    apply.mockResolvedValue({
      success: true,
      press: { action: "created", id: "new1", title: "x", url: "https://www.youtube.com/watch?v=new1" },
      warning: "“Tonight” was created, but it isn't on the OBS key yet, so it won't air when OBS starts. Press the preset again to retry the bind.",
    } as PresetActionResult);
    show({ presetId: "khutbah", redirect: null });
    fireEvent.click(await screen.findByRole("button", { name: "Create broadcast" }));
    const said = await screen.findByText("“Tonight” was created, but it isn't on the OBS key yet, so it won't air when OBS starts. Press the preset again to retry the bind.");
    expect(said.closest('[role="alert"]')).toBeTruthy();
    expect(screen.queryByText(/It goes live when OBS starts streaming/)).toBeNull();
  });

  it("fills a preset with blanks, then creates on Create broadcast, sending no broadcast's id", async () => {
    readState.mockResolvedValue(stateWith(null, null));
    show({ presetId: "lesson", redirect: null });
    fireEvent.change(await screen.findByLabelText("topic"), { target: { value: "الصبر" } });
    expect(screen.getByText("Will create a new broadcast, starting now")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Create broadcast" }));
    await waitFor(() => expect(apply).toHaveBeenCalledWith("lesson", { topic: "الصبر" }, null));
  });

  // Second review of #121, item A: the page reads this preset's own readout, so a preset with its
  // own key is offered its create even while the default key's press would update "X".
  it("reads what this preset's press does, not the default key's", async () => {
    readState.mockResolvedValue({
      ...stateWith("x", "X"),
      presetPress: { khutbah: { action: "create", id: null, title: null, why: null, reason: null } },
    } as DashboardState);
    apply.mockResolvedValue({
      success: true,
      press: { action: "created", id: "new1", title: "x", url: "https://www.youtube.com/watch?v=new1" },
    } as PresetActionResult);
    show({ presetId: "khutbah", redirect: null });
    expect(await screen.findByRole("heading", { name: /Nothing waits to air/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Create broadcast" }));
    await waitFor(() => expect(apply).toHaveBeenCalledWith("khutbah", {}, null));
  });

  it("applies nothing when a press could do nothing, and says why", async () => {
    readState.mockResolvedValue(stateWith(null, null, undefined, "No key to create with."));
    show({ presetId: "khutbah", redirect: null });
    expect(await screen.findByRole("heading", { name: /Can’t apply/ })).toBeTruthy();
    expect(await onScreen(/No key to create with/)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Apply now" }).disabled).toBe(true);
    expect(apply).not.toHaveBeenCalled();
  });

  it("applies nothing when it cannot read which broadcast it would change", async () => {
    readState.mockRejectedValue(new Error("The app could not be reached."));
    show({ presetId: "khutbah", redirect: null });
    expect(await screen.findByRole("heading", { name: /Can’t apply/ })).toBeTruthy();
    expect(screen.getByText(/could not be reached/)).toBeTruthy();
    expect(apply).not.toHaveBeenCalled();
  });

  describe("after a TARGET_CHANGED refusal (recheck of round 4)", () => {
    const REFUSED = {
      success: false,
      error: { code: "TARGET_CHANGED", message: "The target changed — check and press again." },
    } as PresetActionResult;
    const LATER = "2026-12-07T18:00:30.000Z";
    const applyButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Apply now" });
    const fillIn = async () => {
      fireEvent.change(await screen.findByLabelText("topic"), { target: { value: "الصبر" } });
      fireEvent.click(applyButton());
    };
    beforeEach(() => void apply.mockResolvedValueOnce(REFUSED));

    it("holds Apply while the cache is still the old one, then names the new broadcast and sends its id once", async () => {
      show({ presetId: "lesson", redirect: null });
      await fillIn();
      expect(await onScreen(/The target changed/)).toBeTruthy();
      // The server's refresh has not landed: the state still says b1.
      await waitFor(() => expect(readState.mock.calls.length).toBeGreaterThan(3));
      expect(applyButton().disabled).toBe(true);
      expect(screen.queryByText("Will update")).toBeNull();

      readState.mockResolvedValue(stateWith("b2", "Stray", LATER));
      expect(await landingTitle()).toBe("Stray");
      expect(applyButton().disabled).toBe(false);
      fireEvent.click(applyButton());
      expect(await applied("درس الصبر")).toBeTruthy();
      expect(apply.mock.calls.map((c) => c[2])).toEqual(["b1", "b2"]);
    });

    it.each([
      ["with values", "fiqh"],
      ["without variables", "isha"],
    ])("the public question keeps the broadcast it opened with, and sends that id (%s)", async (_, presetId) => {
      show({ presetId, redirect: null }, { targetTimeoutMs: 100 });
      if (presetId === "fiqh") await fillIn();
      const first = await screen.findByRole("alertdialog");
      let land!: (s: DashboardState) => void;
      readState.mockReturnValue(new Promise((resolve) => (land = resolve)));
      fireEvent.click(within(first).getByRole("button", { name: "Make public" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

      // The re-read hangs past its limit, Apply comes back, and the read lands under the question.
      await waitFor(() => expect(applyButton().disabled).toBe(false));
      fireEvent.click(applyButton());
      const question = await screen.findByRole("alertdialog");
      land(stateWith("b2", "Private test", LATER));
      await new Promise((r) => setTimeout(r, 50));
      expect(within(question).getByRole("heading").textContent).toContain("Friday khutbah");
      fireEvent.click(within(question).getByRole("button", { name: "Make public" }));
      await waitFor(() => expect(apply).toHaveBeenCalledTimes(2));
      expect(apply.mock.calls.map((c) => c[2])).toEqual(["b1", "b1"]);
    });

    it("a preset without variables gets an Apply button, for the broadcast now named", async () => {
      show({ presetId: "khutbah", redirect: null });
      expect(await screen.findByRole("heading", { name: /Can’t apply/ })).toBeTruthy();
      expect(applyButton().disabled).toBe(true);
      readState.mockResolvedValue(stateWith("b2", "Stray", LATER));
      expect(await landingTitle()).toBe("Stray");
      fireEvent.click(applyButton());
      expect(await applied("خطبة الجمعة: الصبر عند البلاء")).toBeTruthy();
      expect(apply.mock.calls.map((c) => c[2])).toEqual(["b1", "b2"]);
    });

    it("a public one asks again before that button sends anything, naming the new broadcast", async () => {
      show({ presetId: "isha", redirect: null });
      fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Make public" }));
      await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
      readState.mockResolvedValue(stateWith("b2", "Stray", LATER));
      expect(await landingTitle()).toBe("Stray");
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      fireEvent.click(applyButton());
      const question = await screen.findByRole("alertdialog");
      expect(within(question).getByRole("heading").textContent).toContain("Stray");
      fireEvent.click(within(question).getByRole("button", { name: "Keep it as it is" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      expect(apply).toHaveBeenCalledTimes(1);

      fireEvent.click(applyButton());
      fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Make public" }));
      expect(await applied("صلاة العشاء")).toBeTruthy();
      expect(apply.mock.calls.map((c) => c[2])).toEqual(["b1", "b2"]);
    });

    it("offers Create broadcast when there is no broadcast any more, and sends no id with it", async () => {
      // On open, and beside the apply; then the refresh lands.
      readState.mockResolvedValueOnce(stateWith("b1")).mockResolvedValueOnce(stateWith("b1"));
      readState.mockResolvedValue(stateWith(null, null, LATER));
      show({ presetId: "khutbah", redirect: null });
      const create = await screen.findByRole<HTMLButtonElement>("button", { name: "Create broadcast" });
      expect(await onScreen(/^Will create a new broadcast, starting now$/)).toBeTruthy();
      expect(create.disabled).toBe(false);
      fireEvent.click(create);
      await waitFor(() => expect(apply.mock.calls.map((c) => c[2])).toEqual(["b1", null]));
    });

    it("offers no Apply when a press could do nothing any more", async () => {
      readState.mockResolvedValueOnce(stateWith("b1")).mockResolvedValueOnce(stateWith("b1"));
      readState.mockResolvedValue(stateWith(null, null, LATER, "No key to create with."));
      show({ presetId: "khutbah", redirect: null });
      expect(await onScreen(/No key to create with/)).toBeTruthy();
      expect(applyButton().disabled).toBe(true);
    });
  });

  it("offers Apply again at once after any other failure, for the same broadcast", async () => {
    apply.mockRejectedValueOnce(new Error("Could not reach the app."));
    show({ presetId: "khutbah", redirect: null });
    fireEvent.click(await screen.findByRole("button", { name: "Apply now" }));
    expect(await applied("خطبة الجمعة: الصبر عند البلاء")).toBeTruthy();
    expect(apply.mock.calls.map((c) => c[2])).toEqual(["b1", "b1"]);
  });

  it("sends once when Apply now is pressed twice before the page has redrawn", async () => {
    apply.mockRejectedValueOnce(new Error("Could not reach the app."));
    show({ presetId: "khutbah", redirect: null });
    const button = await screen.findByRole("button", { name: "Apply now" });
    act(() => {
      button.click();
      button.click();
    });
    expect(await applied("خطبة الجمعة: الصبر عند البلاء")).toBeTruthy();
    // The one that failed, and one more.
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it("stops reading the target once the page has gone", async () => {
    apply.mockResolvedValueOnce({ success: false, error: { code: "TARGET_CHANGED", message: "The target changed." } } as PresetActionResult);
    const { unmount } = show({ presetId: "khutbah", redirect: null });
    await waitFor(() => expect(readState.mock.calls.length).toBeGreaterThan(2));
    unmount();
    const reads = readState.mock.calls.length;
    await new Promise((r) => setTimeout(r, 1_200));
    expect(readState.mock.calls.length).toBe(reads);
  });

  it("puts no quote marks round the preset's name in the heading: they part from a right-to-left title", async () => {
    show({ presetId: "khutbah", redirect: null });
    const heading = await applied("خطبة الجمعة: الصبر عند البلاء");
    expect(heading.textContent).not.toMatch(/[“”]/);
    expect(heading.querySelector("bdi")?.getAttribute("dir")).toBe("auto");
  });
});

// Tester report 4, item 24: with the API paused, /fill said nothing until Apply was pressed, and
// then failed. It reads the switch with the state and says so up front, with Apply held.
describe("FillPage — the API paused", () => {
  const paused = () => ({ ...stateWith("b1"), apiEnabled: false }) as unknown as DashboardState;

  it("does not apply a preset with no values, and says the API is paused", async () => {
    readState.mockResolvedValue(paused());
    show({ presetId: "jumuah", redirect: null });
    expect(await screen.findByRole("heading", { name: /paused/i })).toBeTruthy();
    expect(screen.getByText(/Nothing is sent to YouTube while it is paused/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Apply now" }) as HTMLButtonElement).disabled).toBe(true);
    expect(apply).not.toHaveBeenCalled();
  });

  it("warns above the boxes of a preset with values, and holds Apply with the same words", async () => {
    readState.mockResolvedValue(paused());
    show({ presetId: "lesson", redirect: null });
    const button = (await screen.findByRole("button", { name: "Apply now" })) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getAllByText(/Nothing is sent to YouTube while it is paused/).length).toBeGreaterThan(0);
    expect(apply).not.toHaveBeenCalled();
  });
});
