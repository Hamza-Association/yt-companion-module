// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { api, type DashboardState, type Preset } from "../api.js";
import { fakeDashboard, fakeState, WithDashboard } from "../app/dashboard-fixture.js";
import { DashboardProvider, useDashboard, type Dashboard } from "../app/dashboard.js";
import { PRESS_NO_KEY, PRESS_NOT_KNOWN } from "@app/shared";
import { NO_BROADCAST } from "../lib/decidedTarget.js";
import { setPresets } from "../lib/presetStore.js";
import { PresetsPage } from "../pages/PresetsPage.js";
import { applyPresetVars } from "./fill/FillStep.js";
import { AdHocDialog } from "./live/AdHocDialog.js";
import { OnAirActions } from "./live/OnAirActions.js";

/**
 * Recheck of #85, item 2: a write decided with no broadcast went out with no `expectTargetId`, so
 * the server picked whatever resolved by then. A write with no decided broadcast is now never
 * sent: it says there is no broadcast. And nothing that writes is offered while the dashboard
 * knows no broadcast, including before the cache's first refresh.
 */

beforeAll(() => {
  Element.prototype.scrollIntoView ??= function () {};
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** No broadcast, and not yet known to be none: the cache before its first refresh. */
const unread = () => fakeState({ status: { broadcastId: null, title: null, privacyStatus: null, isLive: false, noTarget: false } });
/** Known to be none. */
const none = () => fakeState({ status: { broadcastId: null, title: null, privacyStatus: null, isLive: false, noTarget: true } });

/** The real provider on `state`, every other read left pending. */
async function provider(state: DashboardState) {
  const never = () => new Promise<never>(() => {});
  vi.spyOn(api.app, "info").mockImplementation(never);
  vi.spyOn(api.categories, "list").mockImplementation(never);
  vi.spyOn(api.streams, "list").mockImplementation(never);
  vi.spyOn(api.settings, "get").mockImplementation(never);
  vi.spyOn(api.notify, "get").mockImplementation(never);
  vi.spyOn(api.webhook, "get").mockImplementation(never);
  vi.spyOn(api, "baseUrl").mockImplementation(never);
  vi.spyOn(api, "state").mockResolvedValue(state);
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
  await waitFor(() => expect(dash.state).not.toBeNull());
  return () => dash;
}

describe("a write with no decided broadcast is never sent", () => {
  it("setPrivacy, pushAdHoc and undo say there is no broadcast and send nothing", async () => {
    const privacy = vi.spyOn(api.action, "privacy");
    const update = vi.spyOn(api.action, "update");
    const undo = vi.spyOn(api.action, "undo");
    const err = vi.spyOn(toast, "error");
    const dash = await provider(fakeState());
    let results: unknown[] = [];
    await act(async () => {
      results = [
        await dash().setPrivacy("public", null),
        await dash().pushAdHoc({ title: "Tonight", privacyStatus: "public" }, null),
        await dash().undo({ targetId: null, undoAt: "2026-12-07T10:00:00.000Z" }),
      ];
    });
    expect(results.slice(0, 2)).toEqual([false, false]);
    expect(privacy).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(undo).not.toHaveBeenCalled();
    expect(err).toHaveBeenCalledWith(NO_BROADCAST, expect.anything());
  });

  it("reads none from the state when no id is given, and sends nothing", async () => {
    const privacy = vi.spyOn(api.action, "privacy");
    const dash = await provider(unread());
    await act(async () => {
      await dash().setPrivacy("private");
    });
    expect(privacy).not.toHaveBeenCalled();
  });

  it("the fill dialog's apply sends nothing when a press would do nothing, and says why", async () => {
    const preset = vi.spyOn(api.action, "preset");
    const none = { action: "none" as const, id: null, title: null, reason: PRESS_NO_KEY };
    expect(await applyPresetVars("fiqh", { lesson: "12" }, none)).toEqual({ error: PRESS_NO_KEY });
    expect(preset).not.toHaveBeenCalled();
  });

  it("the fill dialog's apply sends a create as an expectation of no broadcast", async () => {
    const preset = vi.spyOn(api.action, "preset").mockResolvedValue({
      success: true,
      press: { action: "created", id: "new1", title: "Fiqh 12", url: "https://www.youtube.com/watch?v=new1" },
    } as never);
    const heard = vi.fn();
    const create = { action: "create" as const, id: null, title: null, reason: null };
    expect(await applyPresetVars("fiqh", { lesson: "12" }, create, heard)).toBe("applied");
    expect(preset).toHaveBeenCalledWith("fiqh", { lesson: "12" }, null);
    expect(heard).toHaveBeenCalledWith(expect.objectContaining({ action: "created", id: "new1" }), null);
  });
});

describe("nothing that writes is offered while no broadcast is known", () => {
  const show = (ui: React.ReactNode, d: Dashboard) => render(<WithDashboard value={d}>{ui}</WithDashboard>);
  const reasonOf = (el: HTMLElement) => document.getElementById(el.getAttribute("aria-describedby")!)?.textContent ?? "";

  it.each([
    ["before the first refresh", unread],
    ["with none", none],
  ])("Toggle privacy and Ad-hoc are off %s, and say why", (_when, state) => {
    show(<OnAirActions />, fakeDashboard({ state: state() }));
    const toggle = screen.getByRole("button", { name: "Toggle privacy" }) as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    expect(reasonOf(toggle)).toMatch(/No broadcast\. Prepare one on Schedule, or go live/);
    const adHoc = screen.getByRole("button", { name: /Ad-hoc update/ }) as HTMLButtonElement;
    expect(adHoc.disabled).toBe(true);
  });

  it("Apply now is off before the first refresh, and says why", async () => {
    const isha = { id: "isha", title: "صلاة العشاء", slug: "ISHA", description: "", privacyStatus: "unlisted" } as Preset;
    setPresets([isha]);
    vi.spyOn(api.presets, "list").mockResolvedValue([isha]);
    show(<PresetsPage />, fakeDashboard({ state: unread() }));
    const apply = screen.getByRole("button", { name: /^Apply now/ }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    expect(reasonOf(apply)).toContain(PRESS_NOT_KNOWN);
  });

  it("Apply now stays on with no broadcast, when a press would create one, and says so", async () => {
    const isha = { id: "isha", title: "صلاة العشاء", slug: "ISHA", description: "", privacyStatus: "unlisted" } as Preset;
    setPresets([isha]);
    vi.spyOn(api.presets, "list").mockResolvedValue([isha]);
    const creates = fakeState({
      status: { broadcastId: null, title: null, privacyStatus: null, isLive: false, noTarget: true },
      nextPress: { action: "create", id: null, title: null, why: null, reason: null },
    });
    show(<PresetsPage />, fakeDashboard({ state: creates }));
    const apply = screen.getByRole("button", { name: /^Apply now/ }) as HTMLButtonElement;
    expect(apply.disabled).toBe(false);
    expect(screen.getByText("Next preset press creates a new broadcast, starting now")).toBeTruthy();
  });

  it("the open Ad-hoc dialog stops offering Push once the target goes away", () => {
    const d = fakeDashboard();
    const view = show(<AdHocDialog open onOpenChange={vi.fn()} />, d);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Tonight" } });
    expect((screen.getByRole("button", { name: "Push update" }) as HTMLButtonElement).disabled).toBe(false);
    view.rerender(
      <WithDashboard value={{ ...d, state: none() }}>
        <AdHocDialog open onOpenChange={vi.fn()} />
      </WithDashboard>,
    );
    const push = screen.getByRole("button", { name: "Push update" }) as HTMLButtonElement;
    expect(push.disabled).toBe(true);
    expect(reasonOf(push)).toMatch(/No broadcast\. Prepare one on Schedule, or go live/);
  });
});
