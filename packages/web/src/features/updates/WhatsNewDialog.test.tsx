// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppInfo } from "../../api.js";
import { api } from "../../api.js";
import * as flashModule from "../../lib/flash.js";
import { WhatsNewDialog } from "./WhatsNewDialog.js";

const info = (over: Partial<AppInfo> = {}): AppInfo =>
  ({
    version: "2.1.0",
    notes: { version: "2.1.0", date: "2026-12-01", sections: [{ title: "Fixes", items: ["**fill:** never blocks"] }] },
    update: { status: "idle" },
    updateNotes: null,
    ...over,
  }) as AppInfo;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("What's New", () => {
  it("for the running build: its heading, stamp, notes by section, and Check for updates where supported", () => {
    render(<WhatsNewDialog open onOpenChange={() => {}} appInfo={info()} mode="running" />);
    expect(screen.getByRole("dialog", { name: "What's new" })).toBeTruthy();
    expect(screen.getByText("v2.1.0 · 2026-12-01")).toBeTruthy();
    expect(screen.getByText("fill:")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Check for updates" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
  });

  it("offers no check where the host does not update itself, and says when there are no notes", () => {
    render(<WhatsNewDialog open onOpenChange={() => {}} appInfo={info({ notes: null, update: { status: "unsupported" } })} mode="running" />);
    expect(screen.queryByRole("button", { name: "Check for updates" })).toBeNull();
    expect(screen.getByText("No release notes shipped with this version.")).toBeTruthy();
  });

  it("for the offered update: In the update, the feed's notes in paragraphs, and no check", () => {
    const offered = info({ update: { status: "downloaded", version: "2.2.0" }, updateNotes: "First\n\nSecond" });
    render(<WhatsNewDialog open onOpenChange={() => {}} appInfo={offered} mode="offered" />);
    expect(screen.getByRole("dialog", { name: "In the update" })).toBeTruthy();
    expect(screen.getByText("First")).toBeTruthy();
    expect(screen.getByText("Second")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check for updates" })).toBeNull();
  });

  it("reports the check's outcome in words", async () => {
    vi.spyOn(api.app, "check").mockResolvedValue({ checked: true, update: { status: "downloading", version: "2.2.0" } });
    const flash = vi.spyOn(flashModule, "flash").mockImplementation(() => {});
    render(<WhatsNewDialog open onOpenChange={() => {}} appInfo={info()} mode="running" />);
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    await waitFor(() => expect(flash).toHaveBeenCalledWith("Update v2.2.0 found — downloading in the background", "ok"));
  });
});
