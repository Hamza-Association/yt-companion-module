// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeDashboard, WithDashboard } from "../../app/dashboard-fixture.js";
import { api, type LogEntry } from "../../api.js";
import { FEED_TEXT } from "../../lib/logFeed.js";
import { ActivityFeed } from "./ActivityFeed.js";

/**
 * Activity (spec 4.15, parity 235–239): honest states, a filter that says which choice is on, the
 * level said in words as well as colour, and a way to the guide for the events it can help with.
 */

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const show = () =>
  render(
    <WithDashboard value={fakeDashboard()}>
      <ActivityFeed />
    </WithDashboard>,
  );

const ENTRIES: LogEntry[] = [
  { ts: "2026-09-04T09:02:00.000Z", level: "error", category: "auth", code: "AUTH", message: "YouTube refused the sign-in." },
  { ts: "2026-09-04T09:01:00.000Z", level: "info", category: "action", code: null, message: "Prepared “درس الفقه”" },
  { ts: "2026-09-04T09:00:00.000Z", level: "warn", category: "quota", code: null, message: "Quota is 80% used." },
];

describe("the feed's states", () => {
  it("says it is reading on the first read, with a skeleton hidden from screen readers", async () => {
    vi.spyOn(api, "logs").mockReturnValue(new Promise(() => {}));
    show();
    expect(screen.getByTestId("activity-skeleton").getAttribute("aria-hidden")).toBe("true");
    expect(await screen.findByText(FEED_TEXT["first-read"])).toBeTruthy();
  });

  it("says nothing has happened yet when the feed is empty", async () => {
    vi.spyOn(api, "logs").mockResolvedValue([]);
    show();
    expect(await screen.findByText(FEED_TEXT.empty)).toBeTruthy();
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  it("says it could not reach the feed when the first read fails", async () => {
    vi.spyOn(api, "logs").mockRejectedValue(new Error("offline"));
    show();
    expect(await screen.findByText(FEED_TEXT.failed)).toBeTruthy();
  });

  it("keeps the events it has when a later read fails, and says these are the last ones read", async () => {
    const logs = vi.spyOn(api, "logs").mockResolvedValueOnce(ENTRIES).mockRejectedValue(new Error("offline"));
    show();
    expect(await screen.findByText("YouTube refused the sign-in.")).toBeTruthy();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(await screen.findByText(/These are the last events read\./)).toBeTruthy();
    expect(screen.getByText("YouTube refused the sign-in.")).toBeTruthy();
    expect(logs).toHaveBeenCalledTimes(2);
  });
});

describe("the events", () => {
  it("says each level in words beside its icon, with the category and the message", async () => {
    vi.spyOn(api, "logs").mockResolvedValue(ENTRIES);
    show();
    const rows = within(await screen.findByRole("list")).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(within(rows[0]!).getByText("Error")).toBeTruthy();
    expect(within(rows[0]!).getByText("Auth")).toBeTruthy();
    expect(within(rows[2]!).getByText("Warning")).toBeTruthy();
    expect(within(rows[1]!).getByText("Info")).toBeTruthy();
    expect(within(rows[1]!).getByText("Prepared “درس الفقه”").getAttribute("dir")).toBe("auto");
  });

  it("links auth and network events to the guide, in a new tab, and no others", async () => {
    vi.spyOn(api, "logs").mockResolvedValue(ENTRIES);
    show();
    const links = await screen.findAllByRole("link", { name: /How to fix/ });
    expect(links).toHaveLength(1);
    expect(links[0]!.getAttribute("href")).toBe("/guide");
    expect(links[0]!.getAttribute("target")).toBe("_blank");
  });

  it("filters by category, offering only the ones present, and says which is on", async () => {
    vi.spyOn(api, "logs").mockResolvedValue(ENTRIES);
    show();
    const group = await screen.findByRole("radiogroup", { name: "Show events" });
    const choices = within(group).getAllByRole("radio");
    expect(choices.map((c) => c.textContent)).toEqual(["All", "Auth", "Quota", "Action"]);
    expect(within(group).getByRole("radio", { name: "All" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(within(group).getByRole("radio", { name: /Quota/ }));
    expect(within(group).getByRole("radio", { name: /Quota/ }).getAttribute("aria-checked")).toBe("true");
    expect(within(screen.getByRole("list")).getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByText("Quota is 80% used.")).toBeTruthy();
  });
});
