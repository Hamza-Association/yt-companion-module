// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACTION_GLOSSARY } from "@app/shared";
import { api } from "../api.js";
import { fakeDashboard, fakeState, WithDashboard } from "../app/dashboard-fixture.js";
import { DashboardProvider, useDashboard } from "../app/dashboard.js";
import { AdHocDialog } from "./live/AdHocDialog.js";
import { ConfirmPublic } from "./live/ConfirmPublic.js";
import { OnAirActions } from "./live/OnAirActions.js";
import { ConfirmGoingPublic } from "./schedule/ConfirmGoingPublic.js";

/**
 * Review of PR #85, safety items 1 and 3: the privacy toggle sends the privacy it asked about, and
 * nothing that writes runs twice from a double press. Two presses inside one act() land before
 * React re-renders, as a fast double click does in a browser.
 */

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** A promise and the function that settles it. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe("Toggle privacy sends the privacy it asked about", () => {
  const show = (privacyStatus: "public" | "unlisted" | "private" | null) => {
    const d = fakeDashboard({ state: fakeState({ status: { privacyStatus, title: "Jumuah" } }) });
    render(
      <WithDashboard value={d}>
        <OnAirActions />
      </WithDashboard>,
    );
    return d;
  };

  it("asks before making an unlisted broadcast public, and sends public", async () => {
    const d = show("unlisted");
    fireEvent.click(screen.getByRole("button", { name: "Toggle privacy" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(d.setPrivacy).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Make public" }));
    await waitFor(() => expect(d.setPrivacy).toHaveBeenCalledWith("public", "b1"));
  });

  it("asks when the privacy is not known, and sends public", async () => {
    const d = show(null);
    fireEvent.click(screen.getByRole("button", { name: "Toggle privacy" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Make public" }));
    await waitFor(() => expect(d.setPrivacy).toHaveBeenCalledWith("public", "b1"));
  });

  it("makes a public broadcast private in one press, and sends private", () => {
    const d = show("public");
    fireEvent.click(screen.getByRole("button", { name: "Toggle privacy" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(d.setPrivacy).toHaveBeenCalledWith("private", "b1");
  });

  it("says which way it will go", () => {
    show("unlisted");
    const button = screen.getByRole("button", { name: "Toggle privacy" });
    const hint = document.getElementById(button.getAttribute("aria-describedby")!.split(" ").pop()!)?.textContent ?? "";
    expect(hint).toMatch(/Makes it public\. Asks first\./);
    expect(hint).not.toMatch(/between private and public/);
  });
});

describe("the dashboard's writes", () => {
  /** The dashboard with every read it makes on load held open, so only the writes are seen. */
  function mountProvider(broadcastId: string) {
    const never = () => new Promise<never>(() => {});
    vi.spyOn(api.app, "info").mockImplementation(never);
    vi.spyOn(api.categories, "list").mockImplementation(never);
    vi.spyOn(api.streams, "list").mockImplementation(never);
    vi.spyOn(api.settings, "get").mockImplementation(never);
    vi.spyOn(api.notify, "get").mockImplementation(never);
    vi.spyOn(api.webhook, "get").mockImplementation(never);
    vi.spyOn(api, "baseUrl").mockImplementation(never);
    vi.spyOn(api, "state").mockResolvedValue(fakeState({ status: { broadcastId, privacyStatus: "unlisted", title: "Jumuah" } }));
    vi.spyOn(api, "streamState").mockReturnValue(() => {});
    let d!: ReturnType<typeof useDashboard>;
    function Grab() {
      d = useDashboard();
      return null;
    }
    render(
      <DashboardProvider session={{ authenticated: true } as never} setup={null}>
        <Grab />
      </DashboardProvider>,
    );
    return () => d;
  }

  it("sends an explicit privacy with the target it was decided on, once while in flight", async () => {
    const dash = mountProvider("b-7");
    await waitFor(() => expect(dash().state?.status.broadcastId).toBe("b-7"));
    const pending = deferred<{ success: boolean }>();
    const privacy = vi.spyOn(api.action, "privacy").mockReturnValue(pending.promise as never);
    await act(async () => {
      void dash().setPrivacy("public");
      void dash().setPrivacy("public");
    });
    expect(privacy).toHaveBeenCalledTimes(1);
    expect(privacy).toHaveBeenCalledWith("public", "b-7");
    await act(async () => pending.resolve({ success: true }));
  });

  it("pushes an ad-hoc update once while in flight, with the target it was decided on", async () => {
    const dash = mountProvider("b-9");
    await waitFor(() => expect(dash().state?.status.broadcastId).toBe("b-9"));
    const pending = deferred<{ success: boolean }>();
    const update = vi.spyOn(api.action, "update").mockReturnValue(pending.promise as never);
    await act(async () => {
      void dash().pushAdHoc({ title: "Tonight" });
      void dash().pushAdHoc({ title: "Tonight" });
    });
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({ title: "Tonight", expectTargetId: "b-9" });
    await act(async () => pending.resolve({ success: true }));
  });

  it("undoes once while in flight", async () => {
    const dash = mountProvider("b-1");
    await waitFor(() => expect(dash().state).not.toBeNull());
    const pending = deferred<{ success: boolean }>();
    const undo = vi.spyOn(api.action, "undo").mockReturnValue(pending.promise as never);
    const point = { targetId: "b-1", undoAt: "2026-12-07T10:00:00.000Z" };
    await act(async () => {
      void dash().undo(point);
      void dash().undo(point);
    });
    expect(undo).toHaveBeenCalledTimes(1);
    expect(undo).toHaveBeenCalledWith("b-1", "2026-12-07T10:00:00.000Z");
    await act(async () => pending.resolve({ success: true }));
  });
});

describe("a public question answered twice acts once", () => {
  it("ConfirmPublic stays open and disabled until the action settles, then closes", async () => {
    const pending = deferred<void>();
    const onConfirm = vi.fn(() => pending.promise);
    const onOpenChange = vi.fn();
    render(<ConfirmPublic open onOpenChange={onOpenChange} title="Jumuah" onConfirm={onConfirm} />);
    const make = screen.getByRole("button", { name: "Make public" });
    act(() => {
      make.click();
      make.click();
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect((screen.getByRole("button", { name: /Make public/ }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => pending.resolve());
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("ConfirmGoingPublic stays open and disabled until the action settles, then closes", async () => {
    const pending = deferred<void>();
    const onConfirm = vi.fn(() => pending.promise);
    const onOpenChange = vi.fn();
    render(
      <ConfirmGoingPublic
        open
        onOpenChange={onOpenChange}
        heading="Create it public?"
        consequence="Anyone can find it."
        keepLabel="Keep editing"
        confirmLabel="Create public broadcast"
        onConfirm={onConfirm}
      />,
    );
    const create = screen.getByRole("button", { name: "Create public broadcast" });
    act(() => {
      create.click();
      create.click();
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    await act(async () => pending.resolve());
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("a double press sends once", () => {
  it("Ad-hoc: Push update twice pushes once", async () => {
    const pending = deferred<boolean>();
    const d = fakeDashboard();
    (d.pushAdHoc as ReturnType<typeof vi.fn>).mockReturnValue(pending.promise);
    render(
      <WithDashboard value={d}>
        <AdHocDialog open onOpenChange={vi.fn()} />
      </WithDashboard>,
    );
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Tonight" } });
    fireEvent.change(screen.getByLabelText("Privacy"), { target: { value: "unlisted" } });
    const push = screen.getByRole("button", { name: "Push update" });
    act(() => {
      push.click();
      push.click();
    });
    expect(d.pushAdHoc).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(true));
  });
});

describe("Undo that would make the target public asks first", () => {
  const show = (
    privacy: "public" | "private" | "unlisted" | null,
    over: { status?: Record<string, unknown>; target?: Record<string, unknown> } = {},
  ) => {
    const d = fakeDashboard({
      state: fakeState({
        status: { privacyStatus: "private", title: "Jumuah", ...over.status },
        ...(over.target ? { target: over.target } : {}),
        undo: { label: "Jumuah (draft)", capturedAt: "2026-12-07T10:00:00.000Z", privacy },
      }),
    });
    const view = render(
      <WithDashboard value={d}>
        <OnAirActions />
      </WithDashboard>,
    );
    return Object.assign(d, { view });
  };
  const undoButton = () => screen.getByRole("button", { name: ACTION_GLOSSARY.undo.label });
  const hintOf = (el: HTMLElement) => document.getElementById(el.getAttribute("aria-describedby")!)?.textContent ?? "";

  it("asks, and undoes only once Make public is pressed", async () => {
    const d = show("public");
    expect(hintOf(undoButton())).toMatch(/makes it public again, so it asks first/);
    fireEvent.click(undoButton());
    const dialog = await screen.findByRole("alertdialog");
    expect(d.undo).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep it as it is" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(d.undo).not.toHaveBeenCalled();

    fireEvent.click(undoButton());
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Make public" }));
    await waitFor(() => expect(d.undo).toHaveBeenCalledTimes(1));
    expect(d.undo).toHaveBeenCalledWith({ targetId: "b1", undoAt: "2026-12-07T10:00:00.000Z" });
  });

  it("asks even when the cached privacy already says public: the cache can be stale", async () => {
    // The undo point writes public; the dashboard last heard "public", but nothing is on air to
    // vouch for that, so it may already be private on YouTube.
    const d = show("public", { status: { privacyStatus: "public" } });
    expect(hintOf(undoButton())).toMatch(/so it asks first/);
    fireEvent.click(undoButton());
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(d.undo).not.toHaveBeenCalled();
  });

  it("does not ask when the target is on air and public, as Apply now does not", () => {
    const d = show("public", {
      status: { privacyStatus: "public", isLive: true },
      target: { state: "live", label: "Live", title: "Jumuah" },
    });
    fireEvent.click(undoButton());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(d.undo).toHaveBeenCalledWith({ targetId: "b1", undoAt: "2026-12-07T10:00:00.000Z" });
  });

  it("undoes the broadcast the question named, even if the target moved while it was open", async () => {
    const d = show("public");
    fireEvent.click(undoButton());
    await screen.findByRole("alertdialog");
    const moved = {
      ...d,
      state: fakeState({
        status: { broadcastId: "b2", privacyStatus: "private", title: "Stray" },
        target: { state: "pinned", label: "Pinned", title: "Stray" },
        undo: { label: "Jumuah (draft)", capturedAt: "2026-12-07T10:00:00.000Z", privacy: "public" },
      }),
    };
    d.view.rerender(
      <WithDashboard value={moved}>
        <OnAirActions />
      </WithDashboard>,
    );
    const open = await screen.findByRole("alertdialog");
    expect(within(open).getByRole("heading").textContent).not.toContain("Stray");
    fireEvent.click(within(open).getByRole("button", { name: "Make public" }));
    await waitFor(() => expect(d.undo).toHaveBeenCalledWith({ targetId: "b1", undoAt: "2026-12-07T10:00:00.000Z" }));
  });

  it("undoes the undo point the question named, even if a newer one replaced it while it was open", async () => {
    // A Companion press lands while the question is open: the point it names is no longer the
    // latest. The undo carries the one the operator was asked about, so the server refuses it
    // (UNDO_CHANGED) rather than undoing the newer change (recheck of #85, item 1).
    const d = show("public");
    fireEvent.click(undoButton());
    await screen.findByRole("alertdialog");
    const newer = {
      ...d,
      state: fakeState({
        status: { privacyStatus: "private", title: "Jumuah" },
        undo: { label: "Jumuah", capturedAt: "2026-12-07T10:05:00.000Z", privacy: "public" },
      }),
    };
    d.view.rerender(
      <WithDashboard value={newer}>
        <OnAirActions />
      </WithDashboard>,
    );
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Make public" }));
    await waitFor(() => expect(d.undo).toHaveBeenCalledWith({ targetId: "b1", undoAt: "2026-12-07T10:00:00.000Z" }));
  });

  it("undoes in one press when it puts back a privacy that is not public, and says which", () => {
    const d = show("unlisted");
    expect(hintOf(undoButton())).toMatch(/Privacy goes back to unlisted/);
    fireEvent.click(undoButton());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(d.undo).toHaveBeenCalledWith({ targetId: "b1", undoAt: "2026-12-07T10:00:00.000Z" });
  });

  it("after a preset press created a broadcast, says to delete it on the Broadcasts page (QA of #121, UX 7)", () => {
    render(
      <WithDashboard value={fakeDashboard({ state: fakeState({ undo: null, lastPressCreated: { id: "n1", title: "Fajr lesson" } }) })}>
        <OnAirActions />
      </WithDashboard>,
    );
    expect((undoButton() as HTMLButtonElement).disabled).toBe(true);
    expect(hintOf(undoButton())).toBe("Nothing to undo. A preset press created “\u2068Fajr lesson\u2069”: to undo that, delete it on the Broadcasts page.");
  });

  it("says there is nothing to undo on this broadcast when the server offers no undo", () => {
    // The server offers none both before any change and once the last change was made to a
    // broadcast that is no longer the target (#87): "yet" would be wrong for the second.
    render(
      <WithDashboard value={fakeDashboard({ state: fakeState({ undo: null }) })}>
        <OnAirActions />
      </WithDashboard>,
    );
    expect((undoButton() as HTMLButtonElement).disabled).toBe(true);
    expect(hintOf(undoButton())).toBe("Nothing to undo on this broadcast");
  });

  it("undoes in one press when it leaves privacy as it is", () => {
    const d = show(null);
    fireEvent.click(undoButton());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(d.undo).toHaveBeenCalledTimes(1);
  });
});
