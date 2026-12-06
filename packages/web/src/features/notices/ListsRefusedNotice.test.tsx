// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { fakeDashboard, WithDashboard } from "../../app/dashboard-fixture.js";
import { Notices } from "./Notices.js";

const REFUSED =
  "Refused: this request came from another website, not from this app's own pages. If this request should have worked: on a hosted install set PUBLIC_ORIGIN to the address the dashboard is opened at; an admin can turn cross-site protection off in Settings; and if Settings itself is refused, start the server with CROSS_SITE_GUARD=off.";

afterEach(cleanup);

describe("a refused read of the category and stream-key lists (#71)", () => {
  it("shows the server's sentence word for word, and reads them again on request", () => {
    const value = fakeDashboard({ listsRefused: REFUSED });
    render(
      <WithDashboard value={value}>
        <Notices />
      </WithDashboard>,
    );
    expect(screen.getByText("The app refused to read the category and stream-key lists")).toBeTruthy();
    expect(screen.getByText(REFUSED)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Read them again" }));
    expect(value.rereadLists).toHaveBeenCalledOnce();
  });

  it("is absent when nothing was refused", () => {
    render(
      <WithDashboard value={fakeDashboard()}>
        <Notices />
      </WithDashboard>,
    );
    expect(screen.queryByText(/refused to read/)).toBeNull();
  });
});
