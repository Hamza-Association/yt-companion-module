// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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
    expect(navigate).not.toHaveBeenCalled();
    const status = screen.getByRole("status").textContent ?? "";
    expect(status).toContain("https://evil.example/");
    expect(status).toContain("Settings → Companion address");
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
    expect(navigate).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toMatch(/could not read the saved Companion address/i);
  });

  it("does not read the address at all when the link has no redirect", async () => {
    render(<FillPage route={{ presetId: "jumuah", redirect: null }} />);

    expect(await screen.findByText("Live target updated on YouTube.")).toBeTruthy();
    expect(readAddress).not.toHaveBeenCalled();
  });
});
