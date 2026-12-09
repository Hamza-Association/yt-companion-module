// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { reloadForNewBuild } from "../lib/newBuild.js";
import { PageDidNotLoad } from "./RouteError.js";
import { router } from "./routes.js";

/**
 * Review of #85, item 8: a page's chunk that no longer exists (the app was updated while the tab
 * stayed open) used to leave a blank page. The tab reloads once to get the new build; if that does
 * not help, the page says so and offers Reload.
 */

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("a page that did not load", () => {
  it("says so and offers Reload, instead of a blank page", async () => {
    const reload = vi.fn();
    const error = new TypeError("Failed to fetch dynamically imported module: /assets/SettingsPage-old.js");
    render(<PageDidNotLoad error={error} reload={reload} />);
    expect(screen.getByRole("heading", { name: "This page did not load" })).toBeTruthy();
    expect(screen.getByText(/Nothing on YouTube or in the app was changed/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  // React Router sends a lazy route's load failure to the nearest errorElement (reactrouter.com,
  // "Lazy loading"); a data router cannot run under jsdom here, so the wiring is checked instead.
  it("is what the root route shows, so every page is covered", () => {
    expect(router.routes[0]!.errorElement).toBeTruthy();
  });
});

describe("reloadForNewBuild", () => {
  const memory = () => {
    const data = new Map<string, string>();
    return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  };

  it("reloads once and keeps the error from being thrown", () => {
    const reload = vi.fn();
    const preventDefault = vi.fn();
    expect(reloadForNewBuild({ storage: memory(), now: 1_000, reload, preventDefault })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });

  it("does not reload again straight after a reload, so a chunk that is truly missing cannot loop", () => {
    const storage = memory();
    reloadForNewBuild({ storage, now: 1_000, reload: vi.fn(), preventDefault: vi.fn() });
    const reload = vi.fn();
    const preventDefault = vi.fn();
    expect(reloadForNewBuild({ storage, now: 5_000, reload, preventDefault })).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    // The error goes on to the page's own message, with its Reload button.
    expect(preventDefault).not.toHaveBeenCalled();
    expect(reloadForNewBuild({ storage, now: 60_000, reload, preventDefault })).toBe(true);
  });
});
