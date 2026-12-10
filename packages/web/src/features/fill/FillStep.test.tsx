// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Preset } from "../../api.js";
import { Announcer } from "../../lib/announcer.js";
import { FILL_MEMORY_PREFIX } from "../../lib/fillMemory.js";
import { FillStep, type FillApplyOutcome, type FillStepProps } from "./FillStep.js";

/** Spec 4.12, the fill step, as the fill page and the dashboard's dialog both use it. */

const lesson: Preset = {
  id: "lesson",
  title: "درس {topic} — {speaker}",
  slug: "",
  description: "With {speaker|the imam}",
  privacyStatus: "unlisted",
  category: null,
  streamBoundId: null,
  keepStream: false,
  titleFallback: null,
  descriptionFallback: null,
};

/** Every value has a default in each field it is in, so Apply sends with nothing typed. */
const ready: Preset = { ...lesson, id: "ready", title: "درس {topic|الصبر} — {speaker|the imam}" };

// Node's own `localStorage` global (present but unusable without --localstorage-file) shadows
// jsdom's, so each test gets a plain in-memory one.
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
  vi.stubGlobal("localStorage", memoryStorage());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show(over: Partial<FillStepProps> = {}) {
  const props: FillStepProps = {
    preset: lesson,
    apply: vi.fn<(v: Record<string, string>) => Promise<FillApplyOutcome>>().mockResolvedValue("applied"),
    onCancel: vi.fn(),
    ...over,
  };
  render(
    <>
      <FillStep {...props} />
      <Announcer />
    </>,
  );
  return props;
}

describe("FillStep", () => {
  it("focuses the first input and selects its text on focus", () => {
    localStorage.setItem(`${FILL_MEMORY_PREFIX}lesson`, JSON.stringify({ topic: "الصبر" }));
    show();
    const first = screen.getByLabelText("topic") as HTMLInputElement;
    expect(document.activeElement).toBe(first);
    fireEvent.focus(first);
    expect(first.selectionStart).toBe(0);
    expect(first.selectionEnd).toBe("الصبر".length);
  });

  it("prefills from this preset's last successful fill", () => {
    localStorage.setItem(`${FILL_MEMORY_PREFIX}lesson`, JSON.stringify({ topic: "الصبر", speaker: "Yusuf" }));
    localStorage.setItem(`${FILL_MEMORY_PREFIX}other`, JSON.stringify({ topic: "Not this one" }));
    show();
    expect((screen.getByLabelText("topic") as HTMLInputElement).value).toBe("الصبر");
    expect((screen.getByLabelText("speaker") as HTMLInputElement).value).toBe("Yusuf");
  });

  it("takes each input's direction from its content", () => {
    show();
    expect(screen.getByLabelText("topic").getAttribute("dir")).toBe("auto");
  });

  it("says Required once under a required box, and marks it invalid once it is left empty", () => {
    show();
    // Not before the operator has had a chance to type: the step opens calm.
    const topic = screen.getByLabelText("topic");
    expect(topic.getAttribute("aria-invalid")).toBeNull();
    expect(topic.getAttribute("placeholder")).toBe("");
    expect(document.getElementById(topic.getAttribute("aria-describedby")!)?.textContent).toBe("Required");
    fireEvent.blur(topic);
    expect(topic.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByLabelText("speaker").getAttribute("aria-invalid")).toBeNull();
    // The per-box mark says it; no summary until Apply is pressed.
    expect(screen.queryByText(/Nothing was applied/)).toBeNull();
    fireEvent.change(topic, { target: { value: "الصبر" } });
    expect(topic.getAttribute("aria-invalid")).toBeNull();
  });

  it("sends nothing when Apply is pressed with a value missing: it marks the box and says so once", async () => {
    const props = show();
    fireEvent.click(screen.getByRole("button", { name: "Apply now" }));
    await waitFor(() => expect(screen.getByLabelText("topic").getAttribute("aria-invalid")).toBe("true"));
    // speaker's default is in the description only; the title has none, so it is needed too.
    expect(screen.getByLabelText("speaker").getAttribute("aria-invalid")).toBe("true");
    const summary = () =>
      screen.queryAllByText(/need a value\. Nothing was applied\./).filter((el) => !el.closest('[data-testid^="announce-"]'));
    expect(summary()).toHaveLength(1);
    expect(props.apply).not.toHaveBeenCalled();
    // Answered, the summary goes, and Apply sends.
    fireEvent.change(screen.getByLabelText("topic"), { target: { value: "الصبر" } });
    fireEvent.change(screen.getByLabelText("speaker"), { target: { value: "Yusuf" } });
    expect(summary()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Apply now" }));
    await waitFor(() => expect(props.apply).toHaveBeenCalledWith({ topic: "الصبر", speaker: "Yusuf" }));
  });

  it("previews the resolved title and description as the operator types", () => {
    show();
    fireEvent.change(screen.getByLabelText("topic"), { target: { value: "الصبر" } });
    fireEvent.change(screen.getByLabelText("speaker"), { target: { value: "Yusuf" } });
    expect(screen.getByText("درس الصبر — Yusuf")).toBeTruthy();
    expect(screen.getByText("With Yusuf")).toBeTruthy();
  });

  it("sends only the values actually typed, and remembers them on success", async () => {
    const props = show({ preset: ready });
    fireEvent.change(screen.getByLabelText("topic"), { target: { value: "الصبر" } });
    fireEvent.change(screen.getByLabelText("speaker"), { target: { value: "  " } });
    fireEvent.click(screen.getByRole("button", { name: "Apply now" }));
    await waitFor(() => expect(props.apply).toHaveBeenCalledWith({ topic: "الصبر" }));
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem(`${FILL_MEMORY_PREFIX}ready`) ?? "{}")).toEqual({ topic: "الصبر" }),
    );
  });

  it("stays open with the values intact after a failure, shows the error and allows a retry", async () => {
    const apply = vi
      .fn<(v: Record<string, string>) => Promise<FillApplyOutcome>>()
      .mockResolvedValueOnce({ error: "Could not reach the app." })
      .mockResolvedValueOnce("applied");
    show({ apply, preset: ready });
    fireEvent.change(screen.getByLabelText("topic"), { target: { value: "الصبر" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply now" }));
    expect(await screen.findByText("Could not reach the app.")).toBeTruthy();
    expect((screen.getByLabelText("topic") as HTMLInputElement).value).toBe("الصبر");
    expect(localStorage.getItem(`${FILL_MEMORY_PREFIX}ready`)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Apply now" }));
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(2));
  });

  it("reads a thrown error as a failure too", async () => {
    show({ apply: vi.fn().mockRejectedValue(new Error("Request failed")), preset: ready });
    fireEvent.click(screen.getByRole("button", { name: "Apply now" }));
    expect(await screen.findByText("Request failed")).toBeTruthy();
  });

  it("asks confirmApply first, and sends nothing when it says no", async () => {
    const confirmApply = vi.fn().mockResolvedValue(false);
    const props = show({ confirmApply, preset: ready });
    fireEvent.click(screen.getByRole("button", { name: "Apply now" }));
    await waitFor(() => expect(confirmApply).toHaveBeenCalledTimes(1));
    await waitFor(() => expect((screen.getByRole("button", { name: "Apply now" }) as HTMLButtonElement).disabled).toBe(false));
    expect(props.apply).not.toHaveBeenCalled();
    expect(screen.queryByText("The preset was not applied.")).toBeNull();
  });

  it("shows no error for a cancelled apply, and offers Apply again", async () => {
    show({ apply: vi.fn().mockResolvedValue("cancelled"), preset: ready });
    fireEvent.click(screen.getByRole("button", { name: "Apply now" }));
    await waitFor(() => expect((screen.getByRole("button", { name: "Apply now" }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByText("The preset was not applied.")).toBeNull();
  });

  it("says why Apply is unavailable, as the button's description, and keeps Cancel", () => {
    const props = show({ unavailable: "YouTube API is paused" });
    const apply = screen.getByRole("button", { name: "Apply now" }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    expect(document.getElementById(apply.getAttribute("aria-describedby")!)?.textContent).toBe("YouTube API is paused");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(props.onCancel).toHaveBeenCalledTimes(1);
  });

  it("reports every edit, so a step Companion opened is not closed under someone typing", () => {
    const onDirty = vi.fn();
    show({ onDirty });
    fireEvent.change(screen.getByLabelText("topic"), { target: { value: "a" } });
    fireEvent.change(screen.getByLabelText("topic"), { target: { value: "ab" } });
    expect(onDirty).toHaveBeenCalledTimes(2);
  });

  it("states where the write lands first, when told", () => {
    show({ landing: "Will update the broadcast on air" });
    expect(screen.getByText("Will update the broadcast on air")).toBeTruthy();
  });
});
