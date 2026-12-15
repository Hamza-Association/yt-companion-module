// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api, type Preset } from "../../api.js";
import { fakeDashboard, WithDashboard } from "../../app/dashboard-fixture.js";
import type { Dashboard } from "../../app/dashboard.js";
import { getPresets, resetPresets } from "../../lib/presetStore.js";
import { KEY_HINTS, PresetEditor, PRIVACY_HINTS, STALE_KEY_WARNING } from "./PresetEditor.js";

/** The preset editor (spec 4.11): a named dialog, title first, every field saved as the server takes it. */

const existing: Preset = {
  id: "taraweeh",
  title: "صلاة التراويح — الليلة {night}",
  slug: "",
  description: "",
  privacyStatus: "unlisted",
  category: null,
  streamBoundId: "stream-gone",
  keepStream: false,
  titleFallback: null,
  descriptionFallback: null,
};

const streams = [{ id: "stream-main", title: "Main hall", keyHint: null }];

beforeEach(() => resetPresets());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function show(preset: Preset | null, d: Dashboard = fakeDashboard({ streams })) {
  const onOpenChange = vi.fn();
  render(
    <WithDashboard value={d}>
      <PresetEditor open onOpenChange={onOpenChange} preset={preset} />
    </WithDashboard>,
  );
  return onOpenChange;
}

describe("a new preset", () => {
  it("is a named dialog with the title focused, and cannot be saved without a title", () => {
    show(null);
    expect(screen.getByRole("dialog", { name: "New preset" })).toBeTruthy();
    const title = screen.getByLabelText("Title");
    expect(document.activeElement).toBe(title);
    expect(title.getAttribute("dir")).toBe("auto");
    expect((screen.getByRole("button", { name: "Save preset" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("lists the variables the title holds, with their defaults, as they are typed", () => {
    show(null);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "درس {book|عمدة الفقه} — {lesson}" } });
    const list = document.getElementById(screen.getByLabelText("Title").getAttribute("aria-describedby")!)!;
    expect(list.textContent).toContain("book = عمدة الفقه");
    expect(list.textContent).toContain("lesson (no default)");
  });

  it("opens on Keep the broadcast's key, first in the list, and says what that does", () => {
    show(null);
    const key = screen.getByLabelText("Stream key") as HTMLSelectElement;
    expect(key.selectedOptions[0]?.textContent).toBe("Keep the broadcast's key");
    expect(key.options[0]?.textContent).toBe("Keep the broadcast's key");
    expect(key.options[1]?.textContent).toMatch(/^Default/);
    expect(screen.getByText(KEY_HINTS.keep)).toBeTruthy();
    // What a press of a Keep preset does, and that a key keeps it to one room (QA of #121, UX 3).
    expect(KEY_HINTS.keep).toMatch(/whichever broadcast is next on any key/);
    expect(KEY_HINTS.keep).toMatch(/default key/);
    expect(KEY_HINTS.keep).toMatch(/keeps the preset to that room/);
    fireEvent.change(key, { target: { value: key.options[1]!.value } });
    expect(screen.getByText(KEY_HINTS.inherit)).toBeTruthy();
  });

  // What a privacy does when pressed, where it is chosen: a public preset can be refused from
  // Companion, or create a public broadcast at once (caveats audit, 2026-12-15).
  it("says under Privacy what a press of that privacy does", () => {
    show(existing);
    const privacy = screen.getByLabelText("Privacy") as HTMLSelectElement;
    expect(screen.getByText(PRIVACY_HINTS.unlisted)).toBeTruthy();
    expect(privacy.getAttribute("aria-describedby")).toBeTruthy();
    fireEvent.change(privacy, { target: { value: "public" } });
    expect(screen.getByText(PRIVACY_HINTS.public)).toBeTruthy();
    expect(PRIVACY_HINTS.public).toMatch(/public at once/);
    expect(PRIVACY_HINTS.public).toMatch(/pinned or prepared/);
    expect(PRIVACY_HINTS.public).toMatch(/refused/);
    expect(PRIVACY_HINTS.unlisted).toMatch(/Privacy: set/);
    fireEvent.change(privacy, { target: { value: "private" } });
    expect(screen.getByText(PRIVACY_HINTS.private)).toBeTruthy();
  });

  it("opens on private, keeps the broadcast's key, and sends a blank fallback as none", async () => {
    const create = vi.spyOn(api.presets, "create").mockImplementation(async (input) => ({ ...input, id: "new1" }));
    const ok = vi.spyOn(toast, "success");
    const onOpenChange = show(null);
    expect((screen.getByLabelText("Privacy") as HTMLSelectElement).value).toBe("private");
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "  درس {lesson}  " } });
    fireEvent.change(screen.getByLabelText("Title fallback"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Save preset" }));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith({
        title: "درس {lesson}",
        slug: "",
        description: "",
        privacyStatus: "private",
        category: null,
        streamBoundId: null,
        keepStream: true,
        titleFallback: null,
        descriptionFallback: null,
      }),
    );
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(ok).toHaveBeenCalledWith("Preset saved", expect.anything());
    expect(getPresets().presets?.[0]?.id).toBe("new1");
  });
});

describe("editing a preset", () => {
  it("warns about a key no live stream carries, and still saves it", async () => {
    const update = vi.spyOn(api.presets, "update").mockImplementation(async (id, input) => ({ ...input, id }));
    show(existing);
    expect(screen.getByRole("dialog", { name: "Edit preset" })).toBeTruthy();
    expect(screen.getByText(STALE_KEY_WARNING)).toBeTruthy();
    expect((screen.getByLabelText("Stream key") as HTMLSelectElement).value).toBe("stream-gone");
    fireEvent.click(screen.getByRole("button", { name: "Save preset" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith("taraweeh", expect.objectContaining({ streamBoundId: "stream-gone" })),
    );
  });

  it("opens a preset saved on Default on Default, and saves it unchanged", async () => {
    const update = vi.spyOn(api.presets, "update").mockImplementation(async (id, input) => ({ ...input, id }));
    show({ ...existing, streamBoundId: null });
    expect((screen.getByLabelText("Stream key") as HTMLSelectElement).selectedOptions[0]?.textContent).toMatch(/^Default/);
    fireEvent.click(screen.getByRole("button", { name: "Save preset" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith("taraweeh", expect.objectContaining({ streamBoundId: null, keepStream: false })),
    );
  });

  it("drops the warning once a live stream is picked", () => {
    show(existing);
    fireEvent.change(screen.getByLabelText("Stream key"), { target: { value: "stream-main" } });
    expect(screen.queryByText(STALE_KEY_WARNING)).toBeNull();
  });

  it("stays open with the server's reason when the save is refused", async () => {
    vi.spyOn(api.presets, "update").mockRejectedValue(new Error("Preset not found"));
    const onOpenChange = show(existing);
    fireEvent.click(screen.getByRole("button", { name: "Save preset" }));
    expect(await screen.findByText("Preset not found")).toBeTruthy();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("cancels on Escape without saving", () => {
    const update = vi.spyOn(api.presets, "update");
    const onOpenChange = show(existing);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(update).not.toHaveBeenCalled();
  });
});
