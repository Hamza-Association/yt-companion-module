// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { api, type Preset } from "../api.js";
import { fakeDashboard, fakeState, WithDashboard } from "../app/dashboard-fixture.js";
import { DashboardProvider, useDashboard, type Dashboard } from "../app/dashboard.js";
import { setPresets } from "../lib/presetStore.js";
import { openFill } from "../lib/presetFill.js";
import { AdHocDialog } from "./live/AdHocDialog.js";
import { OnAirActions } from "./live/OnAirActions.js";
import { PresetFillHost } from "./presets/PresetFillHost.js";
import { PresetsPage } from "../pages/PresetsPage.js";

/**
 * Second review of #85, item A: a public question names a broadcast, and its answer goes to that
 * broadcast or nowhere. The target can move while the question is open (an auto-start broadcast is
 * minted, a stray appears); the title must not change in place, and the write must carry the id
 * the operator was asked about, so the server refuses it (TARGET_CHANGED) rather than making the
 * new target public.
 */

beforeAll(() => {
  Element.prototype.scrollIntoView ??= function () {};
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const at = (broadcastId: string, title: string, over: Record<string, unknown> = {}) =>
  fakeState({ status: { broadcastId, title, privacyStatus: "private" }, target: { state: "pinned", label: "Pinned", title }, ...over });

/** Renders `ui` against a dashboard, and lets the test move the target under it. */
function withTarget(ui: React.ReactNode, first: Dashboard) {
  const view = render(<WithDashboard value={first}>{ui}</WithDashboard>);
  return {
    moveTo: (next: Dashboard) => view.rerender(<WithDashboard value={next}>{ui}</WithDashboard>),
  };
}

const question = () => screen.findByRole("alertdialog");

describe("the public question keeps the broadcast it named", () => {
  it("Toggle privacy: the title stays, and the write carries the id asked about", async () => {
    const d = fakeDashboard({ state: at("b-A", "Jumuah") });
    const view = withTarget(<OnAirActions />, d);
    fireEvent.click(screen.getByRole("button", { name: "Toggle privacy" }));
    expect(within(await question()).getByRole("heading").textContent).toContain("Jumuah");

    // A stray becomes the target while the question is open.
    const moved = { ...d, state: at("b-B", "Stray from Studio") };
    view.moveTo(moved);
    const open = await question();
    expect(within(open).getByRole("heading").textContent).toContain("Jumuah");
    expect(within(open).getByRole("heading").textContent).not.toContain("Stray");
    fireEvent.click(within(open).getByRole("button", { name: "Make public" }));
    await waitFor(() => expect(d.setPrivacy).toHaveBeenCalledWith("public", "b-A"));
  });

  it("Ad-hoc: the push carries the id the question named", async () => {
    const d = fakeDashboard({ state: at("b-A", "Jumuah") });
    const view = withTarget(<AdHocDialog open onOpenChange={vi.fn()} />, d);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Tonight" } });
    fireEvent.change(screen.getByLabelText("Privacy"), { target: { value: "public" } });
    fireEvent.click(screen.getByRole("button", { name: "Push update" }));
    expect(within(await question()).getByRole("heading").textContent).toContain("Jumuah");
    view.moveTo({ ...d, state: at("b-B", "Stray from Studio") });
    const open = await question();
    expect(within(open).getByRole("heading").textContent).toContain("Jumuah");
    fireEvent.click(within(open).getByRole("button", { name: "Make public" }));
    await waitFor(() => expect(d.pushAdHoc).toHaveBeenCalledWith(expect.objectContaining({ title: "Tonight", privacyStatus: "public" }), "b-A"));
  });

  it("Apply now: the preset is sent with the id the question named", async () => {
    const isha = { id: "isha", title: "صلاة العشاء", slug: "ISHA", description: "", privacyStatus: "public" } as Preset;
    setPresets([isha]);
    vi.spyOn(api.presets, "list").mockResolvedValue([isha]);
    const run = vi.spyOn(api.action, "preset").mockResolvedValue({ success: true });
    const d = fakeDashboard({ state: at("b-A", "Jumuah") });
    const ui = (
      <>
        <PresetsPage />
        <PresetFillHost />
      </>
    );
    const view = withTarget(ui, d);
    fireEvent.click(screen.getByRole("button", { name: /^Apply now/ }));
    expect(within(await question()).getByRole("heading").textContent).toContain("Jumuah");
    view.moveTo({ ...d, state: at("b-B", "Stray from Studio") });
    const open = await question();
    expect(within(open).getByRole("heading").textContent).toContain("Jumuah");
    fireEvent.click(within(open).getByRole("button", { name: "Make public" }));
    await waitFor(() => expect(run).toHaveBeenCalledWith("isha", undefined, "b-A"));
  });

  it("the fill dialog: the values are sent with the id the question named", async () => {
    const fiqh = {
      id: "fiqh",
      title: "درس الفقه — الدرس {lesson}",
      slug: "FIQH",
      description: "",
      privacyStatus: "public",
    } as Preset;
    setPresets([fiqh]);
    vi.spyOn(api.presets, "list").mockResolvedValue([fiqh]);
    const run = vi.spyOn(api.action, "preset").mockResolvedValue({ success: true });
    const d = fakeDashboard({ state: at("b-A", "Jumuah") });
    const view = withTarget(<PresetFillHost />, d);
    act(() => openFill(fiqh));
    fireEvent.change(await screen.findByLabelText("lesson"), { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply now" }));
    expect(within(await question()).getByRole("heading").textContent).toContain("Jumuah");
    view.moveTo({ ...d, state: at("b-B", "Stray from Studio") });
    const open = await question();
    expect(within(open).getByRole("heading").textContent).toContain("Jumuah");
    fireEvent.click(within(open).getByRole("button", { name: "Make public" }));
    await waitFor(() => expect(run).toHaveBeenCalledWith("fiqh", { lesson: "12" }, "b-A"));
  });
});

describe("the dashboard sends the id it is given, and says the server's refusal", () => {
  /** The real provider, with the target already moved to b-B and every other read left pending. */
  async function movedProvider() {
    const never = () => new Promise<never>(() => {});
    vi.spyOn(api.app, "info").mockImplementation(never);
    vi.spyOn(api.categories, "list").mockImplementation(never);
    vi.spyOn(api.streams, "list").mockImplementation(never);
    vi.spyOn(api.settings, "get").mockImplementation(never);
    vi.spyOn(api.notify, "get").mockImplementation(never);
    vi.spyOn(api.webhook, "get").mockImplementation(never);
    vi.spyOn(api, "baseUrl").mockImplementation(never);
    vi.spyOn(api, "state").mockResolvedValue(at("b-B", "Stray from Studio"));
    vi.spyOn(api, "streamState").mockReturnValue(() => {});
    let dash!: ReturnType<typeof useDashboard>;
    function Grab() {
      dash = useDashboard();
      return null;
    }
    render(
      <DashboardProvider session={{ authenticated: true } as never} setup={null}>
        <Grab />
      </DashboardProvider>,
    );
    await waitFor(() => expect(dash.state?.status.broadcastId).toBe("b-B"));
    return () => dash;
  }

  it.each([
    ["TARGET_CHANGED", "The target changed — check and press again."],
    ["UNDO_TARGET_CHANGED", "Undo was for a broadcast that is no longer the target — nothing changed"],
    ["UNDO_CHANGED", "Undo now points at a newer change — check what it would undo and press again."],
  ])("Undo sends the decided id and undo point, and shows %s in the server's words", async (code, message) => {
    const undo = vi.spyOn(api.action, "undo").mockResolvedValue({ success: false, error: { code, message } });
    const ok = vi.spyOn(toast, "success");
    const err = vi.spyOn(toast, "error");
    const dash = await movedProvider();
    await act(async () => {
      await dash().undo({ targetId: "b-A", undoAt: "2026-12-07T10:00:00.000Z" });
    });
    expect(undo).toHaveBeenCalledWith("b-A", "2026-12-07T10:00:00.000Z");
    expect(err).toHaveBeenCalledWith(message, expect.anything());
    expect(ok).not.toHaveBeenCalled();
    expect(dash().undoing).toBe(false);
  });

  it("setPrivacy sends the decided id even after the target moved, and shows TARGET_CHANGED's sentence", async () => {
    const privacy = vi.spyOn(api.action, "privacy").mockResolvedValue({
      success: false,
      error: { code: "TARGET_CHANGED", message: "The target changed — check and press again." },
    } as never);
    const err = vi.spyOn(toast, "error");
    const dash = await movedProvider();
    let ok: boolean | undefined;
    await act(async () => {
      ok = await dash().setPrivacy("public", "b-A");
    });
    expect(privacy).toHaveBeenCalledWith("public", "b-A");
    expect(ok).toBe(false);
    expect(err).toHaveBeenCalledWith("The target changed — check and press again.", expect.anything());
  });
});
