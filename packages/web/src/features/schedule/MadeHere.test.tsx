// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDashboard, fakeState, WithDashboard } from "../../app/dashboard-fixture.js";
import type { Dashboard } from "../../app/dashboard.js";
import { api, type PreparedBroadcast } from "../../api.js";
import { MADE_HERE_SETTLE_MS, MadeHere, useMadeHere, type MadeHereRecord } from "./MadeHere.js";
import { ShareThis } from "./ShareThis.js";
import { pinGoneLine, resetPinGone } from "../../lib/pinGone.js";

/**
 * Share this and Made here (spec 4.6.1, 4.7; parity 153–168): the link is the point of preparing,
 * so it is shown and copied first; a delete is asked with Keep it focused; a removed broadcast has
 * no link to copy and nothing left to delete.
 */

beforeAll(() => {
  Element.prototype.scrollIntoView ??= function () {};
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 8, 4, 12, 0));
  vi.spyOn(api.broadcasts, "list").mockResolvedValue({ broadcasts: [] } as never);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetPinGone();
});

function record(over: Partial<PreparedBroadcast> = {}): PreparedBroadcast {
  return {
    id: "yt1",
    title: "خطبة الجمعة: الصبر — الشيخ",
    privacyStatus: "unlisted",
    scheduledStartTime: new Date(2026, 8, 5, 19, 30).toISOString(),
    streamId: "stream-main",
    watchUrl: "https://www.youtube.com/watch?v=yt1",
    createdAt: "2026-09-04T09:00:00.000Z",
    presetId: "p1",
    airedAt: null,
    retiredAt: null,
    retiredReason: null,
    intendedStreamId: null,
    ...over,
  } as PreparedBroadcast;
}

const made = (over: Partial<MadeHereRecord> = {}): MadeHereRecord => ({
  records: [],
  error: null,
  reading: false,
  reread: vi.fn().mockResolvedValue(undefined),
  ...over,
});

const show = (ui: React.ReactNode, over: Partial<Dashboard> = {}) => {
  const d = fakeDashboard(over);
  render(<WithDashboard value={d}>{ui}</WithDashboard>);
  return d;
};

describe("Share this", () => {
  it("shows the link first, with the title, start, privacy and key, and takes the reader to it", () => {
    show(<ShareThis outcome={{ prepared: record(), warning: null }} />, {
      streams: [{ id: "stream-main", title: "Main hall", cdn: null } as never],
    });
    const heading = screen.getByRole("heading", { name: "Share this" });
    expect(document.activeElement).toBe(heading);
    expect(screen.getByRole("link", { name: "https://www.youtube.com/watch?v=yt1" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy link" })).toBeTruthy();
    expect(screen.getByText(/Unlisted/)).toBeTruthy();
    expect(screen.getByText(/Main hall/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Broadcasts" }).getAttribute("href")).toBe("/broadcasts");
  });

  it("says what did not land in place of the details when the create came back with a warning", () => {
    show(<ShareThis outcome={{ prepared: record({ streamId: null }), warning: "Bound to no key: the bind failed." }} />);
    expect(screen.getByText("Bound to no key: the bind failed.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "https://www.youtube.com/watch?v=yt1" })).toBeTruthy();
  });

  // A refused latency (review of #114): the broadcast is whole, so this is information beside the
  // details, never "not everything was saved".
  it("shows a notice as information beside the details, and still says the link works", () => {
    const notice = "YouTube would not take the latency set in Settings (Ultra-low), so this broadcast uses YouTube's own.";
    show(<ShareThis outcome={{ prepared: record(), warning: null, notice }} />, {
      streams: [{ id: "stream-main", title: "Main hall", cdn: null } as never],
    });
    expect(screen.getByText("Created on YouTube. Its link works now.")).toBeTruthy();
    expect(screen.queryByText(/not everything was saved/)).toBeNull();
    expect(screen.getByText(/Main hall/)).toBeTruthy();
    const box = screen.getByText(notice).closest('[data-slot="alert"]');
    expect(box).toBeTruthy();
    expect(box!.className).not.toMatch(/warning/);
    // Not an interruption: read in place, not announced over the heading that took focus.
    expect(box!.getAttribute("role")).toBeNull();
  });

  it("offers the link to copy by hand when the clipboard cannot be reached", async () => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: vi.fn().mockRejectedValue(new Error("no")) }, configurable: true });
    show(<ShareThis outcome={{ prepared: record(), warning: null }} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    expect(await screen.findByText(/Select the link above and copy it by hand\./)).toBeTruthy();
  });
});

describe("Made here", () => {
  it("is not shown while the app has made nothing", () => {
    const { container } = render(
      <WithDashboard value={fakeDashboard()}>
        <MadeHere made={made()} />
      </WithDashboard>,
    );
    expect(container.querySelector("h2")).toBeNull();
  });

  it("says it is reading on the first read, and what failed when the record cannot be read", async () => {
    show(<MadeHere made={made({ records: null, reading: true })} />);
    expect(screen.getByTestId("made-here-skeleton").getAttribute("aria-hidden")).toBe("true");
    expect(await screen.findByText("Reading what this app has made…")).toBeTruthy();
    cleanup();
    show(<MadeHere made={made({ records: null, error: "offline" })} />);
    expect(screen.getByText(/Could not read what this app has made\./)).toBeTruthy();
  });

  it("marks a removed broadcast, with no link to copy and nothing to delete", () => {
    show(
      <MadeHere
        made={made({
          records: [record({ id: "gone", retiredAt: "2026-09-04T10:00:00.000Z", retiredReason: "Deleted by hand from the dashboard." })],
        })}
      />,
    );
    expect(screen.getByText("Removed")).toBeTruthy();
    expect(screen.getByText("Deleted by hand from the dashboard.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Copy link/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Delete/ })).toBeNull();
  });

  it("asks before deleting, with Keep it focused, and deletes only when confirmed", async () => {
    const remove = vi
      .spyOn(api.broadcasts, "remove")
      .mockResolvedValue({ retired: record(), appCreated: true, pinCleared: false, quotaUnits: 50 });
    const m = made({ records: [record()] });
    show(<MadeHere made={m} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete: خطبة الجمعة: الصبر — الشيخ" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Keep it" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep it" }));
    expect(remove).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Delete: خطبة الجمعة: الصبر — الشيخ" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete from YouTube" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("yt1"));
    await waitFor(() => expect(m.reread).toHaveBeenCalled());
    expect(api.broadcasts.list).toHaveBeenCalled();
  });

  // Review of #107: once deleted the row has no buttons, so focus goes to the heading.
  it("puts focus on the Made here heading once the broadcast is deleted", async () => {
    const gone = record({ retiredAt: "2026-09-04T10:00:00.000Z", retiredReason: "Deleted by hand from the dashboard." });
    vi.spyOn(api.broadcasts, "remove").mockResolvedValue({ retired: gone, appCreated: true, pinCleared: false, quotaUnits: 50 });
    function Live() {
      const [records, setRecords] = useState([record()]);
      // The re-read lands after the question has closed, as it does over the network.
      const m = made({ records, reread: vi.fn(async () => void setTimeout(() => setRecords([gone]), 100)) });
      return <MadeHere made={m} />;
    }
    show(<Live />);
    const del = screen.getByRole("button", { name: "Delete: خطبة الجمعة: الصبر — الشيخ" });
    del.focus();
    fireEvent.click(del);
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete from YouTube" }));
    await screen.findByText("Removed");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Made here" })));
  });

  it("shows the server's warning when YouTube deleted it but the app could not record that", async () => {
    const warning =
      "Deleted “خطبة الجمعة: الصبر — الشيخ” from YouTube, but the app could not record it as removed (ENOSPC), so “Made here” may still list it. Nothing more needs deleting.";
    vi.spyOn(api.broadcasts, "remove").mockResolvedValue({ retired: null, appCreated: true, pinCleared: false, quotaUnits: 50, warning });
    show(<MadeHere made={made({ records: [record()] })} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete: خطبة الجمعة: الصبر — الشيخ" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete from YouTube" }));
    expect(await screen.findByText(warning)).toBeTruthy();
  });

  // Review of #107: the tab marks a pinned delete as said beside the list before it asks. A delete
  // that fails, or one that could not clear the pin, said nothing, so the mark must go again.
  it.each([
    ["fails", () => vi.spyOn(api.broadcasts, "remove").mockRejectedValue(new Error("YouTube said no"))],
    ["could not clear the pin", () =>
      vi.spyOn(api.broadcasts, "remove").mockResolvedValue({ retired: null, appCreated: true, pinCleared: false, quotaUnits: 50 })],
  ])("leaves the pinned-deleted notice to say it when the Delete %s", async (_, stub) => {
    const remove = stub();
    show(<MadeHere made={made({ records: [record()] })} />, {
      state: fakeState({ targetPin: { id: "yt1", label: "x", pinnedAt: "2026-12-10T10:00:00Z" } }),
    });
    fireEvent.click(screen.getByRole("button", { name: "Delete: خطبة الجمعة: الصبر — الشيخ" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete from YouTube" }));
    await waitFor(() => expect(remove).toHaveBeenCalled());
    await waitFor(() => expect(pinGoneLine({ id: "yt1", title: "x", at: "2026-12-10T10:01:00Z" }, null)).not.toBeNull());
  });

  it("will not delete while the API is paused, and says why beside the button", () => {
    show(<MadeHere made={made({ records: [record()] })} />, { apiEnabled: false });
    const del = screen.getByRole("button", { name: /^Delete:/ }) as HTMLButtonElement;
    expect(del.disabled).toBe(true);
    expect(document.getElementById(del.getAttribute("aria-describedby")!)?.textContent).toMatch(/paused/);
  });
});

describe("Made here follows the state push", () => {
  // A tester's report: after an ad-hoc update renamed a broadcast made here, the list kept the
  // old title until the page was reloaded. The record is read again when the push says the target
  // or the prepared broadcast changed.
  function Probe() {
    const m = useMadeHere();
    return <p data-testid="titles">{(m.records ?? []).map((r) => r.title).join("|")}</p>;
  }
  const mount = (title: string, over: Record<string, unknown> = {}) => {
    const state = fakeState({ status: { broadcastId: "yt1", title }, prepared: { title }, ...over });
    return <WithDashboard value={fakeDashboard({ state })}><Probe /></WithDashboard>;
  };

  it("re-reads the record when the pushed title changes, and not on a push that changes nothing it shows", async () => {
    const prepared = vi
      .spyOn(api.broadcasts, "prepared")
      .mockResolvedValueOnce([record({ title: "Before" })])
      .mockResolvedValue([record({ title: "After" })]);
    const view = render(mount("Before"));
    await waitFor(() => expect(screen.getByTestId("titles").textContent).toBe("Before"));
    view.rerender(mount("Before"));
    expect(prepared).toHaveBeenCalledTimes(1);
    view.rerender(mount("After"));
    await waitFor(() => expect(screen.getByTestId("titles").textContent).toBe("After"));
    expect(prepared).toHaveBeenCalledTimes(2);
  });

  it("does not re-read on a push that changes only what the record cannot show", async () => {
    const prepared = vi.spyOn(api.broadcasts, "prepared").mockResolvedValue([record({ title: "Before" })]);
    const view = render(mount("Before", { lastRefreshedAt: "2026-09-04T12:00:00.000Z" }));
    await waitFor(() => expect(screen.getByTestId("titles").textContent).toBe("Before"));
    view.rerender(mount("Before", { lastRefreshedAt: "2026-09-04T12:01:00.000Z", busy: true }));
    view.rerender(mount("Before", { lastRefreshedAt: "2026-09-04T12:02:00.000Z", busy: false }));
    await new Promise((r) => setTimeout(r, MADE_HERE_SETTLE_MS + 50));
    expect(prepared).toHaveBeenCalledTimes(1);
  });

  // One write pushes twice: the record lands (the prepared readout changes), then the cache (the
  // title changes). They are read once.
  it("reads once for the two pushes of one write", async () => {
    const prepared = vi
      .spyOn(api.broadcasts, "prepared")
      .mockResolvedValueOnce([record({ title: "Before" })])
      .mockResolvedValue([record({ title: "After" })]);
    const view = render(mount("Before"));
    await waitFor(() => expect(screen.getByTestId("titles").textContent).toBe("Before"));
    view.rerender(mount("Before", { prepared: { title: "After" } }));
    view.rerender(mount("After"));
    await waitFor(() => expect(screen.getByTestId("titles").textContent).toBe("After"));
    await new Promise((r) => setTimeout(r, MADE_HERE_SETTLE_MS + 50));
    expect(prepared).toHaveBeenCalledTimes(2);
  });
});
