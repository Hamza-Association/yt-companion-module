// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api, type FillRequest, type Preset } from "../../api.js";
import { fakeDashboard, fakeState, WithDashboard } from "../../app/dashboard-fixture.js";
import { setFillPopups } from "../../lib/fillPopups.js";
import { closeFill, getFillSession, openFill, resetFill } from "../../lib/presetFill.js";
import { resetPresets, setPresets } from "../../lib/presetStore.js";
import { PresetFillHost } from "./PresetFillHost.js";
import { isolate } from "@app/shared";
import { templateLabel } from "../../lib/template.js";

/**
 * Fill requests from Companion (spec 4.12, 6.1): every open dashboard opens the step once per
 * request; an unknown preset is re-read first, and a replaced request never opens; a step Companion
 * opened closes when its request ends, but never under someone typing; one the operator opened
 * never closes by itself. And the dashboard's rule: going public is always asked first.
 */

const lesson: Preset = {
  id: "fiqh",
  title: "درس الفقه — الدرس {lesson}",
  slug: "Fiqh",
  description: "",
  privacyStatus: "unlisted",
  category: null,
  streamBoundId: null,
  keepStream: false,
  titleFallback: null,
  descriptionFallback: null,
};
const jumuah: Preset = { ...lesson, id: "jumuah", title: "خطبة الجمعة: {topic}", slug: "Jumuah" };

const request = (id: string, presetId = "fiqh"): FillRequest => ({ id, presetId, requestedAt: "2026-12-07T10:00:00Z" });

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

/** The host as the shell mounts it; `push` delivers the next state, as the live channel would. */
function host(first: FillRequest | null, status: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  const ui = (fillRequest: FillRequest | null) => (
    <WithDashboard value={fakeDashboard({ state: fakeState({ fillRequest, status, ...extra }) })}>
      <PresetFillHost />
    </WithDashboard>
  );
  const view = render(ui(first));
  return { push: (next: FillRequest | null) => view.rerender(ui(next)) };
}

function library(presets: Preset[]) {
  setPresets(presets);
  return vi.spyOn(api.presets, "list").mockResolvedValue(presets);
}

describe("a fill request", () => {
  it("opens the step for the requested preset, once per request", async () => {
    library([lesson]);
    const { push } = host(request("r1"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("From a Companion key")).toBeTruthy();
    expect(within(dialog).getByLabelText("lesson")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // The same request rides the next push: it does not open again.
    push(request("r1"));
    await act(async () => {});
    expect(screen.queryByRole("dialog")).toBeNull();
    push(request("r2"));
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("re-reads the presets when it names one this dashboard does not know", async () => {
    setPresets([]);
    const list = vi.spyOn(api.presets, "list").mockResolvedValue([lesson]);
    host(request("r1"));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("reports a preset still unknown after the re-read, naming it", async () => {
    setPresets([]);
    vi.spyOn(api.presets, "list").mockResolvedValue([]);
    const err = vi.spyOn(toast, "error");
    host(request("r1", "gone"));
    await waitFor(() => expect(err).toHaveBeenCalledWith("Companion asked to fill unknown preset “⁨gone⁩”", expect.anything()));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not open when a newer press replaced it while the presets were read", async () => {
    setPresets([jumuah]);
    let resolve!: (v: Preset[]) => void;
    vi.spyOn(api.presets, "list").mockReturnValue(new Promise((r) => (resolve = r)));
    const { push } = host(request("r1", "fiqh"));
    push(request("r2", "jumuah"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("topic")).toBeTruthy();
    await act(async () => resolve([lesson, jumuah]));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(within(screen.getByRole("dialog")).queryByLabelText("lesson")).toBeNull();
  });
});

describe("closing a step Companion opened", () => {
  it("closes an untouched step when its request expires", async () => {
    library([lesson]);
    const { push } = host(request("r1"));
    await screen.findByRole("dialog");
    push(null);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("swaps an untouched step for the newer request that replaced it", async () => {
    library([lesson, jumuah]);
    const { push } = host(request("r1", "fiqh"));
    await screen.findByLabelText("lesson");
    push(request("r2", "jumuah"));
    expect(await screen.findByLabelText("topic")).toBeTruthy();
    expect(screen.queryByLabelText("lesson")).toBeNull();
  });

  it("never closes a step somebody has typed in", async () => {
    library([lesson]);
    const { push } = host(request("r1"));
    fireEvent.change(await screen.findByLabelText("lesson"), { target: { value: "12" } });
    push(null);
    await act(async () => {});
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect((screen.getByLabelText("lesson") as HTMLInputElement).value).toBe("12");
  });

  it("never closes a step the operator opened, and a request waits for it to close", async () => {
    library([lesson, jumuah]);
    const { push } = host(null);
    act(() => openFill(lesson));
    await screen.findByLabelText("lesson");
    push(request("r1", "jumuah"));
    await act(async () => {});
    expect(screen.getByLabelText("lesson")).toBeTruthy();
    push(null);
    await act(async () => {});
    expect(screen.getByLabelText("lesson")).toBeTruthy();

    // A request still pending when the operator's step closes opens then.
    push(request("r2", "jumuah"));
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByLabelText("topic")).toBeTruthy();
  });
});

describe("with fill pop-ups off on this device", () => {
  it("lets Companion's request pass without opening the step", async () => {
    setFillPopups(false);
    library([lesson]);
    host(request("r1"));
    await act(async () => {});
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  // Off must not mean nobody hears it (review of #114): a toast says so, without taking the
  // screen, and Open still opens the step for this request.
  it("says the request came, without opening anything, and Open opens it", async () => {
    setFillPopups(false);
    library([lesson]);
    const info = vi.spyOn(toast, "info");
    host(request("r1"));
    await waitFor(() => expect(info).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).toBeNull();
    const [message, options] = info.mock.calls[0]!;
    expect(message).toBe(`Companion asked to fill “${isolate(templateLabel(lesson.title))}”. Pop-ups are off here.`);
    const action = (options as { action: { label: string; onClick: (e: unknown) => void } }).action;
    expect(action.label).toBe("Open");
    act(() => action.onClick({ preventDefault() {} }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("takes the toast away when the request ends", async () => {
    setFillPopups(false);
    library([lesson]);
    vi.spyOn(toast, "info");
    const dismiss = vi.spyOn(toast, "dismiss");
    const { push } = host(request("r1"));
    await waitFor(() => expect(toast.info).toHaveBeenCalled());
    push(null);
    await waitFor(() => expect(dismiss).toHaveBeenCalledWith("fill-request-r1"));
  });

  it("lasts as long as the request, counted from the press, not from when it shows", async () => {
    setFillPopups(false);
    library([lesson]);
    const info = vi.spyOn(toast, "info");
    const pressed = new Date(Date.now() - 10_000).toISOString();
    host({ ...request("r1"), requestedAt: pressed });
    await waitFor(() => expect(info).toHaveBeenCalled());
    const duration = (info.mock.calls[0]![1] as { duration: number }).duration;
    expect(duration).toBeGreaterThan(18_000);
    expect(duration).toBeLessThanOrEqual(20_000);
  });

  it("says the request has ended when Open is pressed after it, and opens nothing", async () => {
    setFillPopups(false);
    library([lesson]);
    const info = vi.spyOn(toast, "info");
    const said = vi.spyOn(toast, "success");
    const { push } = host(request("r1"));
    await waitFor(() => expect(info).toHaveBeenCalled());
    const action = (info.mock.calls[0]![1] as { action: { onClick: (e: unknown) => void } }).action;
    push(null);
    await act(async () => {});
    act(() => action.onClick({ preventDefault() {} }));
    expect(said).toHaveBeenCalledWith("That request has ended", expect.anything());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("never replaces a fill the operator is typing in: Open waits, as the pop-up does", async () => {
    setFillPopups(false);
    library([lesson]);
    const info = vi.spyOn(toast, "info");
    const said = vi.spyOn(toast, "success");
    host(request("r1"));
    await waitFor(() => expect(info).toHaveBeenCalled());
    act(() => openFill(lesson));
    const field = await screen.findByLabelText("lesson");
    fireEvent.change(field, { target: { value: "12" } });
    const action = (info.mock.calls[0]![1] as { action: { onClick: (e: unknown) => void } }).action;
    act(() => action.onClick({ preventDefault() {} }));
    expect((screen.getByLabelText("lesson") as HTMLInputElement).value).toBe("12");
    expect(said).toHaveBeenCalledWith(expect.stringMatching(/It opens when you close this one\./), expect.anything());
    // Chosen with Open, it opens when that step closes, even with pop-ups off.
    act(() => closeFill());
    await waitFor(() => expect(getFillSession()?.origin).toEqual({ kind: "request", requestId: "r1" }));
  });

  it("still opens the step the operator opens", async () => {
    setFillPopups(false);
    library([lesson]);
    host(null);
    act(() => openFill(lesson));
    expect(await screen.findByLabelText("lesson")).toBeTruthy();
  });

  it("opens the next request once they are turned back on", async () => {
    setFillPopups(false);
    library([lesson]);
    const { push } = host(request("r1"));
    await act(async () => {});
    expect(screen.queryByRole("dialog")).toBeNull();
    setFillPopups(true);
    push(request("r2"));
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });
});

describe("applying from the step", () => {
  it("sends only what was typed, closes, and says the preset was applied", async () => {
    library([lesson]);
    const run = vi.spyOn(api.action, "preset").mockResolvedValue({ success: true });
    const ok = vi.spyOn(toast, "success");
    host(request("r1"));
    fireEvent.change(await screen.findByLabelText("lesson"), { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply now" }));
    await waitFor(() => expect(run).toHaveBeenCalledWith("fiqh", { lesson: "12" }, "b1"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(ok).toHaveBeenCalledWith("Preset applied to YouTube", expect.anything());
  });

  it("asks before a public preset makes the target public, and sends nothing on Keep it as it is", async () => {
    library([{ ...lesson, privacyStatus: "public" }]);
    const run = vi.spyOn(api.action, "preset").mockResolvedValue({ success: true });
    host(request("r1"), { privacyStatus: "private" });
    fireEvent.change(await screen.findByLabelText("lesson"), { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply now" }));
    const question = await screen.findByRole("alertdialog");
    expect(document.activeElement).toBe(within(question).getByRole("button", { name: "Keep it as it is" }));
    fireEvent.click(within(question).getByRole("button", { name: "Keep it as it is" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(run).not.toHaveBeenCalled();
    // The step is still there, values intact, and Apply is offered again.
    expect((screen.getByLabelText("lesson") as HTMLInputElement).value).toBe("12");

    fireEvent.click(screen.getByRole("button", { name: "Apply now" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Make public" }));
    await waitFor(() => expect(run).toHaveBeenCalledWith("fiqh", { lesson: "12" }, "b1"));
  });

  it("asks before a public preset creates beside a public show on air (eighth review of #121)", async () => {
    library([{ ...lesson, privacyStatus: "public" }]);
    const run = vi.spyOn(api.action, "preset").mockResolvedValue({ success: true });
    host(
      request("r1"),
      { privacyStatus: "public", isLive: true },
      {
        target: { state: "live", label: "On air", title: "Jumuah" },
        presetPress: { fiqh: { action: "create", id: null, title: null, why: null, reason: null } },
      },
    );
    fireEvent.change(await screen.findByLabelText("lesson"), { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: /Apply now|Create broadcast/ }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
  });

  it("does not ask when its press updates the public show on air", async () => {
    library([{ ...lesson, privacyStatus: "public" }]);
    const run = vi.spyOn(api.action, "preset").mockResolvedValue({ success: true });
    host(request("r1"), { privacyStatus: "public", isLive: true }, { target: { state: "live", label: "On air", title: "Jumuah" } });
    fireEvent.change(await screen.findByLabelText("lesson"), { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply now" }));
    await waitFor(() => expect(run).toHaveBeenCalledWith("fiqh", { lesson: "12" }, "b1"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("says plainly, as a warning, when the broadcast it made is not on the OBS key (tenth review of #121)", async () => {
    library([lesson]);
    vi.spyOn(api.action, "preset").mockResolvedValue({
      success: true,
      press: { action: "created", id: "new1", title: "Tonight", url: "https://www.youtube.com/watch?v=new1" },
      warning: "“Tonight” was created, but it isn't on the OBS key yet, so it won't air when OBS starts. Press the preset again to retry the bind.",
    } as never);
    const ok = vi.spyOn(toast, "success");
    const warn = vi.spyOn(toast, "warning");
    host(request("r1"));
    fireEvent.change(await screen.findByLabelText("lesson"), { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: /Apply now|Create broadcast/ }));
    await waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining("“Tonight” was created, but it isn't on the OBS key yet, so it won't air when OBS starts. Press the preset again to retry the bind."), expect.anything()));
    expect(ok).not.toHaveBeenCalled();
  });

  it("is unavailable while the API is paused, and says why", async () => {
    library([lesson]);
    render(
      <WithDashboard value={fakeDashboard({ apiEnabled: false, state: fakeState({ fillRequest: request("r1") }) })}>
        <PresetFillHost />
      </WithDashboard>,
    );
    await screen.findByRole("dialog");
    const apply = screen.getByRole("button", { name: "Apply now" }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    expect(document.getElementById(apply.getAttribute("aria-describedby")!)?.textContent).toBe("YouTube API is paused");
  });
});
