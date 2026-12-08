// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { BroadcastListEntry } from "@app/shared";
import { fakeDashboard, WithDashboard } from "../../app/dashboard-fixture.js";
import { api, type BroadcastEditView } from "../../api.js";
import { EditBroadcastDialog, START_HINT } from "./EditBroadcastDialog.js";

/**
 * Edit a broadcast (spec 4.4, parity 104–116): it reads the broadcast first, sends only what
 * changed, will not save nothing, asks before anything goes public, and says why the setup is
 * locked on every locked control.
 */

beforeAll(async () => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  // The dialog loads the date and time input lazily; load it once here so no test waits on it.
  await import("@/components/date-time-field");
}, 30_000);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 8, 4, 12, 0));
  vi.spyOn(api.broadcasts, "list").mockResolvedValue({ broadcasts: [] } as never);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const ENTRY = {
  id: "b1",
  title: "درس الفقه: أحكام الصيام",
  scheduledStartTime: "2026-09-05T16:30:00.000Z",
  privacyStatus: "unlisted",
  lifeCycleStatus: "ready",
  boundStreamId: null,
  boundStreamTitle: null,
  autoStart: true,
  isLive: false,
  willAir: false,
  reason: "",
  appCreated: false,
  leftover: false,
} as unknown as BroadcastListEntry;

function view(over: Partial<BroadcastEditView> = {}): BroadcastEditView {
  return {
    id: "b1",
    title: "درس الفقه: أحكام الصيام",
    description: "الدرس الأسبوعي\nWeekly lesson",
    scheduledStartTime: "2026-09-05T16:30:00.000Z",
    scheduledEndTime: null,
    privacyStatus: "unlisted",
    lifeCycleStatus: "ready",
    boundStreamId: null,
    category: null,
    categoryNote: null,
    enableAutoStart: true,
    enableAutoStop: true,
    enableDvr: true,
    enableClosedCaptions: false,
    enableEmbed: false,
    recordFromStart: false,
    enableMonitorStream: true,
    quotaUnits: 2,
    ...over,
  };
}

function show() {
  const onOpenChange = vi.fn();
  render(
    <WithDashboard value={fakeDashboard()}>
      <EditBroadcastDialog open onOpenChange={onOpenChange} entry={ENTRY} />
    </WithDashboard>,
  );
  return { onOpenChange };
}

const saveButton = () => screen.getByRole("button", { name: /Save changes|Saving…/ }) as HTMLButtonElement;
const describedText = (el: HTMLElement) =>
  (el.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
const titleInput = async () => (await screen.findByLabelText("Title")) as HTMLInputElement;

describe("opening", () => {
  it("says it is reading, then shows the broadcast as YouTube has it", async () => {
    vi.spyOn(api.broadcasts, "editable").mockResolvedValue(view());
    show();
    expect(screen.getAllByText("Reading this broadcast…").length).toBeGreaterThan(0);
    expect((await titleInput()).value).toBe("درس الفقه: أحكام الصيام");
    expect((await titleInput()).getAttribute("dir")).toBe("auto");
    const description = screen.getByLabelText("Description");
    expect(description.getAttribute("dir")).toBe("auto");
    expect(description.className).toContain("bidi-lines");
    expect(screen.getByText(START_HINT)).toBeTruthy();
  });

  // #80: a failed video read still opens the form, on the broadcast's own category, which may be
  // YouTube's default. The server says so, and the Category field carries it for every reader.
  it("says beside Category when the category may be YouTube's default, and only then", async () => {
    const note = "YouTube did not answer for this video's category.";
    vi.spyOn(api.broadcasts, "editable").mockResolvedValue(view({ category: "22", categoryNote: note }));
    show();
    const category = await screen.findByLabelText("Category");
    expect(screen.getByText(note)).toBeTruthy();
    expect(describedText(category)).toContain(note);
  });

  it("shows no category note when the category was read off the video", async () => {
    vi.spyOn(api.broadcasts, "editable").mockResolvedValue(view({ category: "22" }));
    show();
    const category = await screen.findByLabelText("Category");
    expect(category.getAttribute("aria-describedby")).toBeNull();
  });

  it("replaces the form with the error when the read fails, and can try again", async () => {
    const editable = vi
      .spyOn(api.broadcasts, "editable")
      .mockRejectedValueOnce(new Error("YouTube did not answer."))
      .mockResolvedValueOnce(view());
    show();
    expect(await screen.findByText(/Could not read this broadcast: YouTube did not answer\./)).toBeTruthy();
    expect(screen.queryByLabelText("Title")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect((await titleInput()).value).toBe("درس الفقه: أحكام الصيام");
    expect(editable).toHaveBeenCalledTimes(2);
  });
});

describe("saving", () => {
  it("will not save nothing, and says so as the button's description", async () => {
    vi.spyOn(api.broadcasts, "editable").mockResolvedValue(view());
    show();
    await titleInput();
    expect(saveButton().disabled).toBe(true);
    expect(describedText(saveButton())).toContain("Nothing has changed yet.");
  });

  it("sends only what changed, states the cost first, then closes and re-reads the list", async () => {
    vi.spyOn(api.broadcasts, "editable").mockResolvedValue(view());
    const edit = vi.spyOn(api.broadcasts, "edit").mockResolvedValue({} as never);
    const { onOpenChange } = show();
    fireEvent.change(await titleInput(), { target: { value: "درس الفقه: أحكام الزكاة" } });
    expect(saveButton().disabled).toBe(false);
    expect(describedText(saveButton())).toMatch(/quota/i);
    fireEvent.click(saveButton());
    await waitFor(() => expect(edit).toHaveBeenCalledWith("b1", { title: "درس الفقه: أحكام الزكاة" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(api.broadcasts.list).toHaveBeenCalled();
  });

  it("saves once from a double press", async () => {
    vi.spyOn(api.broadcasts, "editable").mockResolvedValue(view());
    const edit = vi.spyOn(api.broadcasts, "edit").mockReturnValue(new Promise(() => {}) as never);
    show();
    fireEvent.change(await titleInput(), { target: { value: "درس الفقه: أحكام الزكاة" } });
    const save = saveButton();
    act(() => {
      save.click();
      save.click();
    });
    expect(edit).toHaveBeenCalledTimes(1);
  });

  it("will not save a broadcast without a title", async () => {
    vi.spyOn(api.broadcasts, "editable").mockResolvedValue(view());
    show();
    fireEvent.change(await titleInput(), { target: { value: "  " } });
    expect(saveButton().disabled).toBe(true);
    expect(describedText(saveButton())).toContain("A broadcast needs a title.");
  });

  it("asks before making it public, with Keep it as it is focused, and sends nothing until confirmed", async () => {
    vi.spyOn(api.broadcasts, "editable").mockResolvedValue(view());
    const edit = vi.spyOn(api.broadcasts, "edit").mockResolvedValue({} as never);
    show();
    await titleInput();
    fireEvent.change(screen.getByLabelText("Privacy"), { target: { value: "public" } });
    fireEvent.click(saveButton());
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/Make .* public\?/)).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Keep it as it is" }));
    expect(edit).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save and make public" }));
    await waitFor(() => expect(edit).toHaveBeenCalledWith("b1", { privacyStatus: "public" }));
  });

  it("does not ask when the change makes it less public", async () => {
    vi.spyOn(api.broadcasts, "editable").mockResolvedValue(view());
    const edit = vi.spyOn(api.broadcasts, "edit").mockResolvedValue({} as never);
    show();
    await titleInput();
    fireEvent.change(screen.getByLabelText("Privacy"), { target: { value: "private" } });
    fireEvent.click(saveButton());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(edit).toHaveBeenCalledWith("b1", { privacyStatus: "private" }));
  });

  it("on a failure, says what happened, reads the broadcast again and keeps what was typed", async () => {
    const editable = vi
      .spyOn(api.broadcasts, "editable")
      .mockResolvedValueOnce(view())
      .mockResolvedValueOnce(view({ description: "Saved already" }));
    vi.spyOn(api.broadcasts, "edit").mockRejectedValue(new Error("The description was saved; the title was not."));
    const { onOpenChange } = show();
    fireEvent.change(await titleInput(), { target: { value: "New title" } });
    fireEvent.click(saveButton());
    expect(await screen.findByText(/the title was not\./)).toBeTruthy();
    await waitFor(() => expect(editable).toHaveBeenCalledTimes(2));
    expect((await titleInput()).value).toBe("New title");
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(api.broadcasts.list).toHaveBeenCalled();
  });
});

describe("the setup lock", () => {
  it("locks how it runs once it is on air, and reads the reason with every locked control", async () => {
    vi.spyOn(api.broadcasts, "editable").mockResolvedValue(view({ lifeCycleStatus: "live" }));
    show();
    await titleInput();
    const reason = "It is on air. YouTube will not change how a broadcast is set up while it is airing.";
    expect(screen.getByText(reason)).toBeTruthy();
    for (const name of ["Start when the encoder starts", "Let viewers rewind (DVR)", "Preview in Studio before it airs"]) {
      const box = screen.getByRole("checkbox", { name });
      expect((box as HTMLButtonElement).disabled).toBe(true);
      expect(describedText(box)).toBe(reason);
    }
    const key = screen.getByLabelText("Ingestion key") as HTMLSelectElement;
    expect(key.disabled).toBe(true);
    expect(describedText(key)).toBe(reason);
    // What viewers see stays editable.
    expect((await titleInput()).disabled).toBe(false);
  });

  it("leaves the setup open before an encoder has bound", async () => {
    vi.spyOn(api.broadcasts, "editable").mockResolvedValue(view());
    show();
    await titleInput();
    expect((screen.getByRole("checkbox", { name: "Record from the start" }) as HTMLButtonElement).disabled).toBe(false);
  });
});
