// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { COMPANION_ADDRESS_HELP } from "@app/shared";
import type { Preset } from "./api.js";
import { FillPage } from "./FillPage.js";

/**
 * The fill page's return trip (owner's decision, 2026-12-07). A redirect is followed only when
 * the rule in `checkFillRedirect` allows it; a refused one is named, with where to fix it — and
 * the preset is applied either way, because a bad return address must never stop a title change
 * mid-show.
 */

const preset: Preset = {
  id: "jumuah",
  title: "Jumu'ah",
  slug: "",
  description: "",
  privacyStatus: "public",
  category: null,
  streamBoundId: null,
  titleFallback: null,
  descriptionFallback: null,
};

const list = vi.fn<() => Promise<Preset[]>>();
const apply = vi.fn<(id: string) => Promise<{ success: boolean }>>();
const readAddress = vi.fn<() => Promise<{ companionAddress: string | null }>>();

vi.mock("./api.js", () => ({
  api: {
    presets: { list: () => list() },
    action: { preset: (id: string) => apply(id) },
    companionAddress: { get: () => readAddress() },
  },
}));

beforeEach(() => {
  list.mockReset().mockResolvedValue([preset]);
  apply.mockReset().mockResolvedValue({ success: true });
  readAddress.mockReset().mockResolvedValue({ companionAddress: "http://companion.hamzacami.org:8000" });
});
afterEach(cleanup);

describe("FillPage — where it returns after applying", () => {
  it("applies the preset but does not follow a redirect the rule refuses, and says why", async () => {
    const navigate = vi.fn();
    render(<FillPage route={{ presetId: "jumuah", redirect: "https://evil.example/" }} navigate={navigate} />);

    expect(await screen.findByText("Applied “Jumu'ah”")).toBeTruthy();
    expect(apply).toHaveBeenCalledTimes(1);
    // The verdict is judged beside the apply, so the refusal can land a moment after it.
    await waitFor(() => {
      const status = screen.getByRole("status").textContent ?? "";
      expect(status).toContain("https://evil.example/");
      expect(status).toContain(COMPANION_ADDRESS_HELP);
    });
    expect(navigate).not.toHaveBeenCalled();
  });

  it("returns to the saved Companion address on redirect=companion", async () => {
    const navigate = vi.fn();
    render(<FillPage route={{ presetId: "jumuah", redirect: "companion" }} navigate={navigate} />);

    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://companion.hamzacami.org:8000/"));
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("still applies when the saved address cannot be read, and refuses the return it needed", async () => {
    readAddress.mockRejectedValue(new Error("Request failed (500)"));
    const navigate = vi.fn();
    render(<FillPage route={{ presetId: "jumuah", redirect: "companion" }} navigate={navigate} />);

    expect(await screen.findByText("Applied “Jumu'ah”")).toBeTruthy();
    expect(apply).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toMatch(/could not read the saved Companion address/i),
    );
    expect(screen.getByRole("status").textContent).toContain(COMPANION_ADDRESS_HELP);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("says it is checking where to return while the verdict is pending, not just that it applied", async () => {
    readAddress.mockReturnValue(new Promise(() => {}));
    render(
      <FillPage
        route={{ presetId: "jumuah", redirect: "https://elsewhere.example/" }}
        navigate={vi.fn()}
        redirectTimeoutMs={60_000}
      />,
    );

    expect(await screen.findByText("Applied “Jumu'ah”")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("Checking where to return…");
  });

  it("does not leave for the return after the page has gone, on the fill path", async () => {
    let answer!: (v: { companionAddress: string | null }) => void;
    readAddress.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    list.mockResolvedValue([{ ...preset, title: "Friday — {topic}" }]);
    const navigate = vi.fn();
    const { unmount } = render(
      <FillPage route={{ presetId: "jumuah", redirect: "companion" }} navigate={navigate} />,
    );
    fireEvent.change(await screen.findByLabelText(/topic/, { selector: "input" }), { target: { value: "Patience" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply now" }));
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));

    unmount();
    answer({ companionAddress: "http://companion.hamzacami.org:8000" });
    await new Promise((r) => setTimeout(r, 20));

    expect(navigate).not.toHaveBeenCalled();
  });

  it("applies at once while the address request hangs, then refuses the return when it times out", async () => {
    // A return address can never stop a title change: the request for the saved address never
    // answers, and the preset must not wait on it.
    readAddress.mockReturnValue(new Promise(() => {}));
    const navigate = vi.fn();
    render(
      <FillPage
        route={{ presetId: "jumuah", redirect: "companion" }}
        navigate={navigate}
        redirectTimeoutMs={200}
      />,
    );

    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1), { timeout: 150 });
    expect(await screen.findByText("Applied “Jumu'ah”")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toMatch(/could not read the saved Companion address/i),
    );
    expect(navigate).not.toHaveBeenCalled();
  });

  it("follows a local return address without waiting for the saved address at all", async () => {
    readAddress.mockReturnValue(new Promise(() => {}));
    const navigate = vi.fn();
    render(
      <FillPage route={{ presetId: "jumuah", redirect: "http://192.168.1.20:8000/tablet" }} navigate={navigate} />,
    );

    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://192.168.1.20:8000/tablet"));
    expect(readAddress).not.toHaveBeenCalled();
  });

  it("says it is returning to Companion only for Companion's own address", async () => {
    render(<FillPage route={{ presetId: "jumuah", redirect: "companion" }} navigate={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Returning to Companion…"));
    cleanup();

    render(<FillPage route={{ presetId: "jumuah", redirect: "http://192.168.1.20:8000/tablet" }} navigate={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Returning to 192.168.1.20:8000…"));
    expect(screen.getByRole("status").textContent).not.toContain("Companion…");
  });

  it("points at the setting on a failed read only when the link asked for Companion by name", async () => {
    readAddress.mockRejectedValue(new Error("Request failed (500)"));
    render(<FillPage route={{ presetId: "jumuah", redirect: "https://elsewhere.example/" }} navigate={vi.fn()} />);

    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("https://elsewhere.example/"));
    const status = screen.getByRole("status").textContent ?? "";
    expect(status).toMatch(/not a local address/i);
    expect(status).not.toContain(COMPANION_ADDRESS_HELP);
  });

  it("still finishes when the page is re-rendered with a new navigate while the preset applies", async () => {
    // A parent that passes an inline navigate re-renders with a new function each time. That
    // must not restart the page and strand it on "Applying…" with the preset already fired.
    let finish!: (r: { success: boolean }) => void;
    apply.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const first = vi.fn();
    const second = vi.fn();
    const route = { presetId: "jumuah", redirect: "http://192.168.1.20:8000/tablet" };
    const { rerender } = render(<FillPage route={route} navigate={first} />);
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));

    rerender(<FillPage route={route} navigate={second} />);
    finish({ success: true });

    expect(await screen.findByText("Applied “Jumu'ah”")).toBeTruthy();
    await waitFor(() => expect(second).toHaveBeenCalledWith("http://192.168.1.20:8000/tablet"));
    expect(first).not.toHaveBeenCalled();
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("does not read the address at all when the link has no redirect", async () => {
    render(<FillPage route={{ presetId: "jumuah", redirect: null }} />);

    expect(await screen.findByText("Live target updated on YouTube.")).toBeTruthy();
    expect(readAddress).not.toHaveBeenCalled();
  });
});
