// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isolate } from "@app/shared";
import { fakeDashboard, fakeState, WithDashboard } from "../../app/dashboard-fixture.js";
import type { Dashboard } from "../../app/dashboard.js";
import { AdHocDialog, adHocLanding } from "./AdHocDialog.js";

/**
 * A tester's report: a title-only push on a private broadcast asked "Make public?", because the
 * privacy control opened on Public, and it moved the broadcast to the encoder's key, because the key
 * control opened on the default key. An ad-hoc update now changes only what the operator changes,
 * and says which broadcast it will change.
 */

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const streams = [
  { id: "s-obs", title: "OBS laptop", keyHint: null },
  { id: "s-2", title: "Backup", keyHint: null },
] as unknown as Dashboard["streams"];

function show(
  over: {
    status?: Record<string, unknown>;
    target?: Record<string, unknown>;
    liveness?: Dashboard["liveness"];
    admin?: boolean;
    defaultStreamBoundId?: string;
  } = {},
) {
  const d = fakeDashboard({
    ...(over.liveness ? { liveness: over.liveness } : {}),
    ...(over.admin === undefined ? {} : { admin: over.admin }),
    state: fakeState({
      status: { title: "Friday khutbah", privacyStatus: "private", ...over.status },
      target: { state: "pinned", label: "Pinned", title: "Friday khutbah", ...over.target },
    }),
    settings: { defaultCategory: null, defaultStreamBoundId: over.defaultStreamBoundId ?? "s-obs", defaultPrivacy: "public", tieWindowMinutes: 30, sharedKeyPolicy: "soonest", latencyPreference: null, reuseWindowMinutes: 120 },
    streams,
  });
  render(
    <WithDashboard value={d}>
      <AdHocDialog open onOpenChange={vi.fn()} />
    </WithDashboard>,
  );
  return d;
}

const select = (label: string) => screen.getByLabelText(label) as HTMLSelectElement;
const optionText = (el: HTMLSelectElement) => el.options[el.selectedIndex]?.textContent;

async function pushTitle(title = "Tonight") {
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: title } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Push update" }));
  });
}

describe("Ad-hoc privacy starts on the broadcast's own", () => {
  it("opens on “Keep as it is”, naming the privacy the broadcast has", () => {
    show();
    expect(optionText(select("Privacy"))).toBe("Keep as it is (Private)");
  });

  it("pushes a title-only change on a private broadcast without asking about public, and sends no privacy", async () => {
    const d = show();
    await pushTitle();
    expect(screen.queryByRole("button", { name: "Make public" })).toBeNull();
    expect(d.pushAdHoc).toHaveBeenCalledTimes(1);
    const [payload] = (d.pushAdHoc as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(payload).not.toHaveProperty("privacyStatus");
  });

  it("sends a privacy the operator chose", async () => {
    const d = show();
    fireEvent.change(select("Privacy"), { target: { value: "unlisted" } });
    await pushTitle();
    const [payload] = (d.pushAdHoc as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(payload.privacyStatus).toBe("unlisted");
  });

  it("still asks before a push the operator set to public", async () => {
    const d = show();
    fireEvent.change(select("Privacy"), { target: { value: "public" } });
    await pushTitle();
    expect(screen.getByRole("button", { name: "Make public" })).toBeTruthy();
    expect(d.pushAdHoc).not.toHaveBeenCalled();
  });

  it("says “Keep as it is” on its own when the privacy is not known", () => {
    show({ status: { privacyStatus: null } });
    expect(optionText(select("Privacy"))).toBe("Keep as it is");
  });
});

describe("Ad-hoc privacy while the connection is not live", () => {
  // Review of #103: the cached privacy may be stale then, so the option does not name it.
  it("says “Keep as it is” without naming a privacy it may have wrong", () => {
    show({ liveness: { kind: "lost", receivedAt: Date.now() } });
    expect(optionText(select("Privacy"))).toBe("Keep as it is");
  });
});

describe("Ad-hoc opens fresh every time", () => {
  it("starts on Keep again after a push that chose another privacy and key", async () => {
    const d = fakeDashboard({
      state: fakeState({ status: { title: "Friday khutbah", privacyStatus: "private" } }),
      settings: { defaultCategory: null, defaultStreamBoundId: "s-obs", defaultPrivacy: "public", tieWindowMinutes: 30, sharedKeyPolicy: "soonest", latencyPreference: null, reuseWindowMinutes: 120 },
      streams,
    });
    const view = render(
      <WithDashboard value={d}>
        <AdHocDialog open onOpenChange={vi.fn()} />
      </WithDashboard>,
    );
    fireEvent.change(select("Privacy"), { target: { value: "unlisted" } });
    fireEvent.change(select("Stream key"), { target: { value: "s-2" } });
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Tonight" } });
    const closed = (
      <WithDashboard value={d}>
        <AdHocDialog open={false} onOpenChange={vi.fn()} />
      </WithDashboard>
    );
    view.rerender(closed);
    view.rerender(
      <WithDashboard value={d}>
        <AdHocDialog open onOpenChange={vi.fn()} />
      </WithDashboard>,
    );
    expect(optionText(select("Privacy"))).toBe("Keep as it is (Private)");
    expect(optionText(select("Stream key"))).toBe("Keep current key");
    // Opens on the broadcast's current title (tester report 4, item 19), not on what was typed last.
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Friday khutbah");
    await pushTitle();
    const [payload] = (d.pushAdHoc as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(payload).toEqual({ title: "Tonight", keepStream: true });
  });
});

// Review of #118, item 10: the title prefilled for A must not go to B when the target moves while
// the dialog is open. Untouched, the field follows the target; typed, it keeps what was typed.
describe("Ad-hoc prefill follows the target until it is edited", () => {
  const dash = (id: string, title: string) =>
    fakeDashboard({
      state: fakeState({ status: { broadcastId: id, title, privacyStatus: "private" }, target: { state: "pinned", label: "Pinned", title } }),
      settings: { defaultCategory: null, defaultStreamBoundId: "s-obs", defaultPrivacy: "public", tieWindowMinutes: 30, sharedKeyPolicy: "soonest", latencyPreference: null, reuseWindowMinutes: 120 },
      streams,
    });
  const at = (d: Dashboard) => (
    <WithDashboard value={d}>
      <AdHocDialog open onOpenChange={vi.fn()} />
    </WithDashboard>
  );
  const field = () => screen.getByLabelText("Title") as HTMLInputElement;

  it("re-prefills with the new target's title while untouched", () => {
    const view = render(at(dash("a", "Friday khutbah")));
    expect(field().value).toBe("Friday khutbah");
    view.rerender(at(dash("b", "Quran class")));
    expect(field().value).toBe("Quran class");
  });

  it("keeps what was typed when the target moves", () => {
    const view = render(at(dash("a", "Friday khutbah")));
    fireEvent.change(field(), { target: { value: "Friday khutbah, part 2" } });
    view.rerender(at(dash("b", "Quran class")));
    expect(field().value).toBe("Friday khutbah, part 2");
  });
});

describe("Ad-hoc key starts on the broadcast's own", () => {
  it("opens on “Keep current key” and sends keepStream, never the default key", async () => {
    const d = show();
    expect(optionText(select("Stream key"))).toBe("Keep current key");
    await pushTitle();
    const [payload] = (d.pushAdHoc as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(payload.keepStream).toBe(true);
    expect(payload).not.toHaveProperty("streamBoundId");
  });

  it("can still move the broadcast to the default key", async () => {
    const d = show();
    const key = select("Stream key");
    const def = [...key.options].find((o) => o.textContent?.startsWith("Default"));
    expect(def?.textContent).toBe("Default (OBS laptop)");
    fireEvent.change(key, { target: { value: def!.value } });
    await pushTitle();
    const [payload] = (d.pushAdHoc as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(payload).not.toHaveProperty("keepStream");
    expect(payload).not.toHaveProperty("streamBoundId");
  });

  it("can move the broadcast to a key chosen here", async () => {
    const d = show();
    fireEvent.change(select("Stream key"), { target: { value: "s-2" } });
    await pushTitle();
    const [payload] = (d.pushAdHoc as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(payload.streamBoundId).toBe("s-2");
    expect(payload).not.toHaveProperty("keepStream");
  });
});

describe("Ad-hoc names the broadcast it will update", () => {
  const state = (status: Record<string, unknown>, target: Record<string, unknown>) =>
    fakeState({ status: { title: "Friday khutbah", ...status }, target: { title: "Friday khutbah", ...target } });
  const named = `“${isolate("Friday khutbah")}”`;

  it("names a pinned broadcast as pinned", () => {
    expect(adHocLanding(state({}, { state: "pinned" }))).toBe(`Will update ${named} (pinned)`);
  });

  it("names a guessed broadcast as the app's guess, and says how to be sure", () => {
    expect(adHocLanding(state({}, { state: "guessed" }))).toBe(
      `Will update ${named} (the app's best guess: pin it on Broadcasts to be sure)`,
    );
  });

  it("names the broadcast on air", () => {
    expect(adHocLanding(state({ isLive: true }, { state: "live" }))).toBe(`Will update ${named} (the broadcast on air)`);
  });

  it("shows the line in the dialog", () => {
    show({ target: { state: "guessed" } });
    expect(screen.getByText(/^Will update .*Friday khutbah.*best guess/)).toBeTruthy();
  });
});

describe("a default key that is not on the channel", () => {
  // Only an admin changes Settings (owner's decision, 2026-12-10), so a user is not told to.
  it.each([
    [true, "Pick one here, or fix the default in Settings."],
    [false, "Pick one here, or ask an admin to fix the default in Settings."],
  ])("admin %s: says what this person can do about it", (admin, advice) => {
    show({ admin, defaultStreamBoundId: "s-gone" });
    fireEvent.change(select("Stream key"), { target: { value: "__inherit__" } });
    expect(screen.getByText(/isn't on this channel/).textContent).toContain(advice);
  });
});
