// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SidebarInset } from "./sidebar";

afterEach(cleanup);

// Tester report 4, item 21: every page scrolled sideways at 800 px. The inset is a flex item
// beside the sidebar, and a flex item's min-width defaults to its content's, so a wide row inside
// (a table, a long title) pushed the page past the window. min-w-0 lets it shrink to the window.
describe("SidebarInset", () => {
  it("can shrink below its content's width", () => {
    const { container } = render(<SidebarInset>page</SidebarInset>);
    const inset = container.querySelector('[data-slot="sidebar-inset"]');
    expect(inset?.className).toMatch(/(^|\s)min-w-0(\s|$)/);
  });
});
