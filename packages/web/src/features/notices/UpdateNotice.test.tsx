// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeDashboard, WithDashboard } from "../../app/dashboard-fixture.js";
import type { Dashboard } from "../../app/dashboard.js";
import { api } from "../../api.js";
import * as flashModule from "../../lib/flash.js";
import { Notices } from "./Notices.js";

/**
 * The update notice (spec 5.9), ported from the assertions PR #71 made of the old banner: only an
 * admin may install (the server refuses anyone else), and installing restarts the app, so it asks
 * first and sends nothing until the operator says yes.
 */

const staged = {
  version: "2.1.0",
  notes: [],
  update: { status: "downloaded", version: "2.2.0" },
} as unknown as Dashboard["appInfo"];

function mount(admin: boolean) {
  const value = fakeDashboard({
    appInfo: staged,
    admin,
    session: { authRequired: true, role: admin ? "admin" : "user" } as unknown as Dashboard["session"],
  });
  render(
    <WithDashboard value={value}>
      <Notices />
    </WithDashboard>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the update notice for a user account", () => {
  it("says an update is ready and that an admin installs it, with no install button", () => {
    mount(false);
    expect(screen.getByText(/an admin can install it/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /install & restart/i })).toBeNull();
  });

  it("keeps the button, and adds no such note, for an admin", () => {
    mount(true);
    expect(screen.getByRole("button", { name: /install & restart/i })).toBeTruthy();
    expect(screen.queryByText(/an admin can install it/i)).toBeNull();
  });
});

describe("installing", () => {
  it("asks first, says not to do it mid-stream, and sends nothing when the operator backs out", async () => {
    const install = vi.spyOn(api.app, "install").mockResolvedValue({ installing: true });
    mount(true);
    fireEvent.click(screen.getByRole("button", { name: /install & restart/i }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toMatch(/Don't do this during a stream/);
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Not now" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Not now" }));
    expect(install).not.toHaveBeenCalled();
  });

  it("installs once confirmed, and says the app will restart", async () => {
    const install = vi.spyOn(api.app, "install").mockResolvedValue({ installing: true });
    const flash = vi.spyOn(flashModule, "flash").mockImplementation(() => {});
    mount(true);
    fireEvent.click(screen.getByRole("button", { name: /install & restart/i }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /install & restart/i }));
    await waitFor(() => expect(install).toHaveBeenCalledOnce());
    await waitFor(() => expect(flash).toHaveBeenCalledWith("Installing update — the app will restart"));
  });
});
