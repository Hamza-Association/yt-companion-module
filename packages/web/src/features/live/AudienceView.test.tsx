// @vitest-environment jsdom
// Ported from the old WatchPanel.test.tsx (spec checklist 181–189, issue 065): the same
// assertions, against the redesigned Audience view card.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { fakeDashboard, fakeState, WithDashboard } from "../../app/dashboard-fixture.js";
import { AudienceView } from "./AudienceView.js";

const onAir = (status: Record<string, unknown> = {}) =>
  fakeDashboard({
    state: fakeState({
      status: { broadcastId: "bc1", title: "Tonight", privacyStatus: "public", isLive: true, noTarget: false, ...status },
    }),
  });

function show(status: Record<string, unknown> = {}) {
  return render(
    <WithDashboard value={onAir(status)}>
      <AudienceView />
    </WithDashboard>,
  );
}

const frame = () => document.querySelector("iframe");
const play = () => screen.getByRole("button", { name: /play/i });

afterEach(cleanup);

describe("Audience view (ported)", () => {
  it("loads the player only when the operator asks for it", () => {
    show();
    expect(frame()).toBeNull();
    fireEvent.click(play());
    expect(frame()?.getAttribute("src")).toBe("https://www.youtube.com/embed/bc1?autoplay=1");
  });

  it("starts the frame playing off the operator's press", () => {
    show();
    fireEvent.click(play());
    expect(frame()?.getAttribute("src")).toContain("autoplay=1");
    expect(frame()?.getAttribute("allow")).toContain("autoplay");
  });

  it("states the delay and the encoder-machine cost next to the play control", () => {
    show();
    expect(screen.getByText(/behind/i)).toBeTruthy();
    expect(screen.getByText(/encoder machine/i)).toBeTruthy();
  });

  it("keeps the delay stated while the player is running, and offers Open on YouTube and Stop playing", () => {
    show();
    fireEvent.click(play());
    expect(screen.getByText(/behind/i)).toBeTruthy();
    expect(screen.getByRole("link", { name: /Open on YouTube/ }).getAttribute("href")).toContain("bc1");
    fireEvent.click(screen.getByRole("button", { name: /Stop playing/ }));
    expect(frame()).toBeNull();
  });

  it("sends a private broadcast to Studio, and says who is refusing the embed", () => {
    show({ privacyStatus: "private" });
    expect(frame()).toBeNull();
    expect(screen.getByText(/YouTube does not allow private video to be embedded/i)).toBeTruthy();
    expect(screen.getByRole("link", { name: /studio/i }).getAttribute("href")).toBe(
      "https://studio.youtube.com/video/bc1/livestreaming",
    );
  });

  it("keeps the frame's caveats off the Studio branch", () => {
    show({ privacyStatus: "private" });
    expect(screen.queryByText(/encoder machine/i)).toBeNull();
    expect(screen.queryByText(/behind/i)).toBeNull();
  });

  it("does not call the channel idle while the show is up but unnamed", () => {
    show({ broadcastId: null });
    expect(frame()).toBeNull();
    expect(screen.getByText(/on air/i)).toBeTruthy();
    expect(screen.queryByText(/Nothing is on air/i)).toBeNull();
  });

  it("offers no player at all while nothing is on air", () => {
    show({ isLive: false });
    expect(frame()).toBeNull();
    expect(screen.queryByRole("button", { name: /play/i })).toBeNull();
  });

  it("drops the player when the broadcast ends", () => {
    const { rerender } = show();
    fireEvent.click(play());
    expect(frame()).not.toBeNull();
    rerender(
      <WithDashboard value={onAir({ isLive: false, broadcastId: null })}>
        <AudienceView />
      </WithDashboard>,
    );
    expect(frame()).toBeNull();
  });
});
