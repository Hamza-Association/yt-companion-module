// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDashboard, WithDashboard } from "../../app/dashboard-fixture.js";
import type { Dashboard } from "../../app/dashboard.js";
import { api, type PreparedBroadcast } from "../../api.js";
import { MadeHere, type MadeHereRecord } from "./MadeHere.js";
import { ShareThis } from "./ShareThis.js";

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

  it("will not delete while the API is paused, and says why beside the button", () => {
    show(<MadeHere made={made({ records: [record()] })} />, { apiEnabled: false });
    const del = screen.getByRole("button", { name: /^Delete:/ }) as HTMLButtonElement;
    expect(del.disabled).toBe(true);
    expect(document.getElementById(del.getAttribute("aria-describedby")!)?.textContent).toMatch(/paused/);
  });
});
