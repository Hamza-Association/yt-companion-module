// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, type Preset } from "../../api.js";
import { fakeDashboard, WithDashboard } from "../../app/dashboard-fixture.js";
import { resetPresets, setPresets } from "../../lib/presetStore.js";
import { PresetLibrary } from "./PresetLibrary.js";

/**
 * A tester's report: the Edit preset dialog read "New preset" for a moment as it closed. The
 * library cleared the preset it was editing the moment the dialog was told to close, so the
 * dialog's title, worked out from that preset, flipped while the close animation still showed it.
 * jsdom runs no animations, so the dialog itself is swapped for one that records what it was given:
 * a closing dialog must still be given the preset it was showing.
 */

const seen: Array<{ open: boolean; preset: Preset | null; onOpenChange: (open: boolean) => void }> = [];

vi.mock("./PresetEditor.js", () => ({
  PresetEditor: (props: { open: boolean; preset: Preset | null; onOpenChange: (open: boolean) => void }) => {
    seen.push(props);
    return null;
  },
}));

const isha: Preset = {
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
};

beforeEach(() => {
  seen.length = 0;
  resetPresets();
  vi.spyOn(api.presets, "list").mockResolvedValue([isha]);
  setPresets([isha]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const last = () => seen[seen.length - 1]!;

describe("the preset editor as it closes", () => {
  it("keeps the preset it was editing, so it does not turn into “New preset” on the way out", () => {
    render(
      <WithDashboard value={fakeDashboard()}>
        <PresetLibrary />
      </WithDashboard>,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Edit: / }));
    expect(last()).toMatchObject({ open: true, preset: isha });
    act(() => last().onOpenChange(false));
    expect(last()).toMatchObject({ open: false, preset: isha });
  });

  it("opens a new preset with none, after an edit", () => {
    render(
      <WithDashboard value={fakeDashboard()}>
        <PresetLibrary />
      </WithDashboard>,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Edit: / }));
    act(() => last().onOpenChange(false));
    fireEvent.click(screen.getAllByRole("button", { name: /New preset/ })[0]!);
    expect(last()).toMatchObject({ open: true, preset: null });
  });
});
