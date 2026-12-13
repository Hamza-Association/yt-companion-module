// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDashboard, fakeState, WithDashboard } from "../../app/dashboard-fixture.js";
import type { Dashboard } from "../../app/dashboard.js";
import { ApiError, api, type PreparedBroadcast, type Preset } from "../../api.js";
import { NOTHING_OLD_ENOUGH, OPENING, RIDING_REASON } from "../../lib/prepareForm.js";
import { PrepareForm } from "./PrepareForm.js";

/**
 * Prepare a broadcast (spec 4.6, parity 124–152): creation is one explicit press, a public one is
 * asked first with the safe answer focused, and riding or a paused API leaves every control shown
 * but unusable, each one read with the reason.
 */

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 8, 4, 12, 0));
  vi.spyOn(api.broadcasts, "list").mockResolvedValue({ broadcasts: [] } as never);
  vi.spyOn(api, "state").mockResolvedValue(fakeState());
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const KHUTBAH: Preset = {
  id: "p1",
  title: "خطبة الجمعة: {topic} — {speaker}",
  slug: "",
  description: "",
  privacyStatus: "unlisted",
  category: "29",
  streamBoundId: "stream-main",
  keepStream: false,
  titleFallback: null,
  descriptionFallback: null,
};
const LESSON: Preset = { ...KHUTBAH, id: "p2", title: "درس التفسير — الحلقة {episode|1}", privacyStatus: "private" };

function record(over: Partial<PreparedBroadcast> = {}): PreparedBroadcast {
  return {
    id: "yt1",
    title: "Friday service",
    privacyStatus: "private",
    scheduledStartTime: "2026-09-05T16:30:00.000Z",
    streamId: null,
    watchUrl: "https://www.youtube.com/watch?v=yt1",
    createdAt: "2026-09-04T09:00:00.000Z",
    presetId: null,
    airedAt: null,
    retiredAt: null,
    retiredReason: null,
    intendedStreamId: null,
    ...over,
  } as PreparedBroadcast;
}

function show(over: Partial<Dashboard> = {}, presets: Preset[] = [KHUTBAH, LESSON]) {
  const onCreated = vi.fn();
  const onRecordChanged = vi.fn();
  const d = fakeDashboard(over);
  render(
    <WithDashboard value={d}>
      <PrepareForm presets={presets} presetsError={null} onCreated={onCreated} onRecordChanged={onRecordChanged} />
    </WithDashboard>,
  );
  return { d, onCreated, onRecordChanged };
}

const createButton = () => screen.getByRole("button", { name: /Create broadcast|Creating…/ }) as HTMLButtonElement;
const reasonOf = (el: HTMLElement) =>
  (el.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
const presetSelect = () => screen.getByLabelText("From preset") as HTMLSelectElement;
const privacySelect = () => screen.getByLabelText("Privacy") as HTMLSelectElement;
const titleInput = () => screen.getByLabelText("Title") as HTMLInputElement;

/** Tomorrow at 19:30, by the calendar and the typed time, as an operator would. */
function chooseStart() {
  fireEvent.click(screen.getByRole("button", { name: /^Starts / }));
  fireEvent.click(within(screen.getByRole("grid")).getByRole("button", { name: /Saturday, 5 September 2026/ }));
  const time = screen.getByRole("textbox", { name: "Starts — time of day" });
  fireEvent.change(time, { target: { value: "1930" } });
  fireEvent.blur(time);
}

describe("what may be created, and why not", () => {
  it("shows every control in riding mode, unavailable, each read with the reason", () => {
    show({ state: fakeState({ liveEligibility: { mode: "riding", reason: null, message: null, checkedAt: null } }) });
    expect(screen.getAllByText(RIDING_REASON).length).toBeGreaterThan(0);
    // What to do instead is said once, in the opening: the Manage tab, and the Stream tab warning.
    expect(screen.getByText(/Manage tab, Schedule stream/)).toBeTruthy();
    for (const control of [presetSelect(), titleInput(), privacySelect(), screen.getByRole("button", { name: /^Starts / })]) {
      expect((control as HTMLInputElement).disabled).toBe(true);
      expect(reasonOf(control)).toContain(RIDING_REASON);
    }
    expect(createButton().disabled).toBe(true);
    expect(reasonOf(createButton())).toContain(RIDING_REASON);
  });

  it("will not create while the API is paused, and says so beside the button", () => {
    show({ apiEnabled: false });
    fireEvent.change(titleInput(), { target: { value: "Friday service" } });
    chooseStart();
    expect(createButton().disabled).toBe(true);
    expect(reasonOf(createButton())).toBe(OPENING.paused);
  });

  it("asks for a title and a start before it can create", () => {
    show();
    expect(reasonOf(createButton())).toBe("Add a title, or choose a preset.");
    fireEvent.change(titleInput(), { target: { value: "Friday service" } });
    expect(reasonOf(createButton())).toBe("Add the day and time it starts.");
    chooseStart();
    expect(createButton().disabled).toBe(false);
    expect(reasonOf(createButton())).toContain("Creates “");
  });
});

describe("from a preset", () => {
  it("shows the title as it will be created, and names the variables it still needs", () => {
    show();
    fireEvent.change(presetSelect(), { target: { value: "p1" } });
    expect(titleInput().readOnly).toBe(true);
    chooseStart();
    expect(reasonOf(createButton())).toBe("Fill in topic and speaker.");
    fireEvent.change(screen.getByLabelText("topic"), { target: { value: "الصبر" } });
    fireEvent.change(screen.getByLabelText("speaker"), { target: { value: "الشيخ" } });
    expect(titleInput().value).toBe("خطبة الجمعة: الصبر — الشيخ");
    expect(createButton().disabled).toBe(false);
  });

  it("follows the preset's privacy, and starts the variables afresh when the preset changes", () => {
    show();
    fireEvent.change(presetSelect(), { target: { value: "p1" } });
    expect(privacySelect().value).toBe("unlisted");
    fireEvent.change(screen.getByLabelText("topic"), { target: { value: "الصبر" } });
    fireEvent.change(presetSelect(), { target: { value: "p2" } });
    expect(privacySelect().value).toBe("private");
    expect(screen.queryByLabelText("topic")).toBeNull();
    expect(titleInput().value).toBe("درس التفسير — الحلقة 1");
    fireEvent.change(presetSelect(), { target: { value: "__one_off__" } });
    expect(privacySelect().value).toBe("public");
  });
});

describe("privacy and key follow the operator", () => {
  const PUBLIC_PRESET: Preset = { ...KHUTBAH, id: "p3", title: "Public talk", privacyStatus: "public" };
  const hintOf = (el: HTMLElement) => reasonOf(el);

  it("keeps Private when a public preset is chosen after it, and says it was chosen here", () => {
    show({}, [KHUTBAH, LESSON, PUBLIC_PRESET]);
    expect(hintOf(privacySelect())).toContain("Public by default (Settings).");
    fireEvent.change(privacySelect(), { target: { value: "private" } });
    expect(hintOf(privacySelect())).toContain("Chosen for this broadcast.");
    fireEvent.change(presetSelect(), { target: { value: "p3" } });
    expect(privacySelect().value).toBe("private");
    expect(hintOf(privacySelect())).toContain("Chosen for this broadcast.");
    fireEvent.change(presetSelect(), { target: { value: "__one_off__" } });
    expect(presetSelect().value).toBe("__one_off__");
    expect(privacySelect().value).toBe("private");
  });

  it("takes the preset's privacy while untouched, and says where it came from", () => {
    show();
    fireEvent.change(presetSelect(), { target: { value: "p1" } });
    expect(privacySelect().value).toBe("unlisted");
    expect(hintOf(privacySelect())).toContain("From the preset.");
    expect(hintOf(privacySelect())).not.toContain("by default");
  });

  // Review of #103: the hint says only what is true of the preset as it is now.
  it("follows a preset edited after it was chosen, and says when it was deleted", () => {
    const d = fakeDashboard({});
    const form = (presets: Preset[]) => (
      <WithDashboard value={d}>
        <PrepareForm presets={presets} presetsError={null} onCreated={vi.fn()} onRecordChanged={vi.fn()} />
      </WithDashboard>
    );
    const view = render(form([KHUTBAH, LESSON]));
    fireEvent.change(presetSelect(), { target: { value: "p1" } });
    expect(privacySelect().value).toBe("unlisted");
    view.rerender(form([{ ...KHUTBAH, privacyStatus: "private" }, LESSON]));
    expect(privacySelect().value).toBe("private");
    expect(hintOf(privacySelect())).toContain("From the preset.");
    view.rerender(form([LESSON]));
    expect(privacySelect().value).toBe("private");
    expect(hintOf(privacySelect())).toContain("From a preset that was deleted. Choose a privacy here.");
  });

  it("does not call a key that is not on the channel the one OBS uses", () => {
    const streams = [{ id: "stream-main", title: "Main", keyHint: null }] as unknown as Dashboard["streams"];
    show({ settings: { defaultCategory: null, defaultStreamBoundId: "stream-gone", defaultPrivacy: "public", tieWindowMinutes: 30, sharedKeyPolicy: "soonest", latencyPreference: null, reuseWindowMinutes: 120 }, streams });
    const key = screen.getByLabelText("Stream key") as HTMLSelectElement;
    expect(hintOf(key)).not.toContain("The key OBS uses.");
  });

  it("calls the key the one OBS uses only when it is the app default", () => {
    const streams = [
      { id: "stream-obs", title: "OBS laptop", keyHint: null },
      { id: "stream-main", title: "Main", keyHint: null },
    ] as unknown as Dashboard["streams"];
    show({ settings: { defaultCategory: null, defaultStreamBoundId: "stream-obs", defaultPrivacy: "public", tieWindowMinutes: 30, sharedKeyPolicy: "soonest", latencyPreference: null, reuseWindowMinutes: 120 }, streams });
    const key = screen.getByLabelText("Stream key") as HTMLSelectElement;
    expect(hintOf(key)).toContain("The key OBS uses.");
    fireEvent.change(key, { target: { value: "stream-main" } });
    expect(hintOf(key)).toContain("Chosen for this broadcast.");
    expect(hintOf(key)).not.toContain("The key OBS uses.");
    fireEvent.change(key, { target: { value: "stream-obs" } });
    expect(hintOf(key)).toContain("The key OBS uses.");
  });
});

describe("creating", () => {
  it("creates once from a double press", async () => {
    let settle!: (v: unknown) => void;
    const prepare = vi.spyOn(api.broadcasts, "prepare").mockReturnValue(new Promise((r) => (settle = r)) as never);
    show();
    fireEvent.change(titleInput(), { target: { value: "Friday service" } });
    fireEvent.change(privacySelect(), { target: { value: "unlisted" } });
    chooseStart();
    const button = createButton();
    act(() => {
      button.click();
      button.click();
    });
    expect(prepare).toHaveBeenCalledTimes(1);
    await act(async () => settle({ prepared: record(), quotaUnits: 2, warning: null }));
  });

  it("asks before creating a public broadcast, with Keep editing focused, and sends nothing until confirmed", async () => {
    const prepare = vi.spyOn(api.broadcasts, "prepare").mockResolvedValue({ prepared: record(), quotaUnits: 2, warning: null });
    show();
    fireEvent.change(titleInput(), { target: { value: "Friday service" } });
    chooseStart();
    fireEvent.click(createButton());
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/as a public broadcast\?/)).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(prepare).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(prepare).not.toHaveBeenCalled();

    fireEvent.click(createButton());
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Create public broadcast" }));
    await waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
    expect(prepare.mock.calls[0]![0]).toEqual({
      title: "Friday service",
      privacyStatus: "public",
      scheduledStartTime: new Date(2026, 8, 5, 19, 30).toISOString(),
    });
  });

  // The default privacy in Settings is only where the form starts: it is sent like any other value,
  // and Public still asks first whether it came from Settings or from the operator.
  it("starts on the default privacy in Settings, creates with it, and still asks before Public", async () => {
    const prepare = vi.spyOn(api.broadcasts, "prepare").mockResolvedValue({ prepared: record(), quotaUnits: 2, warning: null });
    show({ settings: { defaultCategory: null, defaultStreamBoundId: null, defaultPrivacy: "unlisted", tieWindowMinutes: 30, sharedKeyPolicy: "soonest", latencyPreference: null, reuseWindowMinutes: 120 } });
    expect(privacySelect().value).toBe("unlisted");
    expect(reasonOf(privacySelect())).toContain("Unlisted by default (Settings).");
    fireEvent.change(titleInput(), { target: { value: "Friday service" } });
    chooseStart();
    fireEvent.click(createButton());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
    expect(prepare.mock.calls[0]![0]).toMatchObject({ privacyStatus: "unlisted" });
  });

  it("asks before Public when Settings default to Public", async () => {
    const prepare = vi.spyOn(api.broadcasts, "prepare").mockResolvedValue({ prepared: record(), quotaUnits: 2, warning: null });
    show({ settings: { defaultCategory: null, defaultStreamBoundId: null, defaultPrivacy: "public", tieWindowMinutes: 30, sharedKeyPolicy: "soonest", latencyPreference: null, reuseWindowMinutes: 120 } });
    fireEvent.change(titleInput(), { target: { value: "Friday service" } });
    chooseStart();
    fireEvent.click(createButton());
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(prepare).not.toHaveBeenCalled();
  });

  it("follows Settings read after the form opened, but not past a privacy the operator chose", () => {
    const form = (d: Dashboard) => (
      <WithDashboard value={d}>
        <PrepareForm presets={[KHUTBAH, LESSON]} presetsError={null} onCreated={vi.fn()} onRecordChanged={vi.fn()} />
      </WithDashboard>
    );
    const settings = (defaultPrivacy: "public" | "unlisted" | "private") => ({
      defaultCategory: null,
      defaultStreamBoundId: null,
      defaultPrivacy,
      tieWindowMinutes: 30 as const,
      sharedKeyPolicy: "soonest" as const,
      latencyPreference: null,
      reuseWindowMinutes: 120,
    });
    const view = render(form(fakeDashboard({ settings: null })));
    expect(privacySelect().value).toBe("public");
    view.rerender(form(fakeDashboard({ settings: settings("private") })));
    expect(privacySelect().value).toBe("private");
    expect(reasonOf(privacySelect())).toContain("Private by default (Settings).");
    fireEvent.change(privacySelect(), { target: { value: "unlisted" } });
    view.rerender(form(fakeDashboard({ settings: settings("public") })));
    expect(privacySelect().value).toBe("unlisted");
    expect(reasonOf(privacySelect())).toContain("Chosen for this broadcast.");
  });

  it("creates an unlisted one from a preset in one press, sends only what was chosen, then empties the form", async () => {
    const made = record({ title: "خطبة الجمعة: الصبر — الشيخ", privacyStatus: "unlisted" });
    const prepare = vi.spyOn(api.broadcasts, "prepare").mockResolvedValue({ prepared: made, quotaUnits: 2, warning: null });
    const { onCreated, onRecordChanged } = show();
    fireEvent.change(presetSelect(), { target: { value: "p1" } });
    fireEvent.change(screen.getByLabelText("topic"), { target: { value: "الصبر" } });
    fireEvent.change(screen.getByLabelText("speaker"), { target: { value: "الشيخ" } });
    chooseStart();
    fireEvent.click(createButton());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith({ prepared: made, warning: null, notice: null }));
    expect(prepare.mock.calls[0]![0]).toEqual({
      presetId: "p1",
      vars: { topic: "الصبر", speaker: "الشيخ" },
      privacyStatus: "unlisted",
      scheduledStartTime: new Date(2026, 8, 5, 19, 30).toISOString(),
    });
    expect(onRecordChanged).toHaveBeenCalled();
    expect(api.broadcasts.list).toHaveBeenCalled();
    // The form is spent: the same press cannot make a second copy by accident.
    await waitFor(() => expect(createButton().disabled).toBe(true));
    expect((screen.getByLabelText("topic") as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("textbox", { name: "Starts — time of day" })).toHaveProperty("value", "");
  });

  it("offers to clear old broadcasts when the channel is full, and says when nothing was old enough", async () => {
    vi.spyOn(api.broadcasts, "prepare").mockRejectedValue(
      new ApiError("YouTube refused: this channel has too many upcoming broadcasts.", "BROADCAST_LIMIT_REACHED"),
    );
    const retire = vi.spyOn(api.broadcasts, "retire").mockResolvedValue({ retired: [], aired: [], gone: [], failed: [], quotaUnits: 0 });
    show();
    fireEvent.change(titleInput(), { target: { value: "Friday service" } });
    fireEvent.change(privacySelect(), { target: { value: "private" } });
    chooseStart();
    fireEvent.click(createButton());
    expect(await screen.findByText(/too many upcoming broadcasts/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear old broadcasts" }));
    expect(await screen.findByText(NOTHING_OLD_ENOUGH)).toBeTruthy();
    expect(retire).toHaveBeenCalledTimes(1);
    expect(NOTHING_OLD_ENOUGH).not.toMatch(/Studio/);
  });

  it("does not offer a cleanup for any other refusal", async () => {
    vi.spyOn(api.broadcasts, "prepare").mockRejectedValue(new ApiError("Quota is used up for today.", "QUOTA_EXCEEDED"));
    show();
    fireEvent.change(titleInput(), { target: { value: "Friday service" } });
    fireEvent.change(privacySelect(), { target: { value: "private" } });
    chooseStart();
    fireEvent.click(createButton());
    expect(await screen.findByText("Quota is used up for today.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clear old broadcasts" })).toBeNull();
  });
});
