// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AppInfo } from "../api.js";
import { api } from "../api.js";
import { UpdateBanner } from "./UpdateBanner.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const staged: AppInfo = {
  version: "2.4.1",
  notes: null,
  update: { status: "downloaded", version: "2.5.0" },
  updateNotes: null,
};

function mount(canAdminister: boolean | null) {
  const flash = vi.fn();
  render(
    <UpdateBanner
      info={staged}
      onShowNotes={() => {}}
      onRetry={() => {}}
      retrying={false}
      canAdminister={canAdminister}
      flash={flash}
    />,
  );
  return flash;
}

function show() {
  const flash = mount(true);
  return { flash, button: screen.getByRole("button", { name: /install & restart/i }) };
}

// The server lets only an admin install (it restarts the app). A user still learns an update is
// waiting, but is not handed a button whose only answer is a 403.
describe("UpdateBanner for a user account", () => {
  it("says an update is ready and that an admin installs it, with no install button", () => {
    mount(false);
    expect(screen.getByText(/an admin can install it/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /install & restart/i })).toBeNull();
  });

  // Before "who am I" has answered, nobody knows which of the two this is. Guessing "user"
  // told an admin, for a moment on every page load, that only an admin could install.
  it("shows neither the button nor the note until the role is known", () => {
    mount(null);
    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /install & restart/i })).toBeNull();
    expect(screen.queryByText(/an admin can install it/i)).toBeNull();
  });

  it("keeps the button, and adds no such note, for an admin", () => {
    mount(true);
    expect(screen.getByRole("button", { name: /install & restart/i })).toBeTruthy();
    expect(screen.queryByText(/an admin can install it/i)).toBeNull();
  });
});

/**
 * Installing restarts the app, and a restart mid-stream is the one thing the updater must never
 * cause. The button used to do it on one click; now the click has to be confirmed, and only then
 * is the request sent.
 */
describe("UpdateBanner install", () => {
  it("asks first, and sends nothing when the operator backs out", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const install = vi.spyOn(api.app, "install").mockResolvedValue({ installing: true });
    const { button } = show();

    fireEvent.click(button);

    expect(confirm).toHaveBeenCalledOnce();
    expect(String(confirm.mock.calls[0]?.[0])).toMatch(/mid-stream/);
    expect(install).not.toHaveBeenCalled();
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });

  it("installs once confirmed", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const install = vi.spyOn(api.app, "install").mockResolvedValue({ installing: true });
    const { button, flash } = show();

    fireEvent.click(button);

    await waitFor(() => expect(install).toHaveBeenCalledOnce());
    await waitFor(() => expect(flash).toHaveBeenCalledWith("Installing update — the app will restart"));
  });
});
