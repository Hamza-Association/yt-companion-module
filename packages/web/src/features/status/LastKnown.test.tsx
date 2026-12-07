// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BroadcastListing } from "@app/shared";
import { api } from "../../api.js";
import { fakeDashboard, fakeState, WithDashboard } from "../../app/dashboard-fixture.js";
import type { Dashboard } from "../../app/dashboard.js";
import { resetBroadcasts } from "../../lib/broadcastStore.js";
import { clockTime } from "../../lib/liveness.js";
import { WhatWillAir } from "../broadcasts/BroadcastList.js";
import { SignalIn } from "../live/SignalIn.js";
import { AirGlance, OnAirTally, TargetGlance } from "./readouts.js";
import { StatusPanel } from "./StatusPanel.js";

/**
 * While the dashboard cannot vouch for the state, the at-a-glance readouts keep their words but
 * not their colour, and say as of when they were true. When contact returns, they are current again.
 */

const AT = Date.parse("2026-12-07T03:34:47Z");
const lost = { kind: "lost", receivedAt: AT } as const;

const onAir = (over: Record<string, unknown> = {}) =>
  fakeState({
    status: { broadcastId: "b1", title: "Friday khutbah", privacyStatus: "public", isLive: true, noTarget: false },
    health: "ok",
    healthMessage: null,
    quota: { date: "2026-12-07", used: 4, limit: 10000, remaining: 9996 },
    air: { state: "on-air", label: "On air", meaning: "m", title: "Friday khutbah", leftovers: [] },
    target: { state: "live", label: "On air", meaning: "m", title: "Friday khutbah" },
    prepared: { label: "Nothing prepared", meaning: "m", remedy: "r", title: null, scheduledStartTime: null, watchUrl: null },
    ...over,
  });

function show(ui: React.ReactNode, value: Dashboard) {
  return render(<WithDashboard value={value}>{ui}</WithDashboard>);
}

const asOf = `as of ${clockTime(AT)}`;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetBroadcasts();
});

describe("the top bar's readouts, last known", () => {
  it("keeps LIVE but drops the live colour, and says as of when", () => {
    const { container } = render(<OnAirTally state={onAir()} asOf={AT} />);
    const badge = container.firstElementChild as HTMLElement;
    expect(badge.className).not.toContain("bg-live");
    expect(badge.textContent).toContain("LIVE");
    expect(badge.textContent).toContain(asOf);
    expect(badge.getAttribute("aria-label")).toContain(`last known ${asOf}`);
  });

  it("is the live colour again once contact returns", () => {
    const { container } = render(<OnAirTally state={onAir()} />);
    expect((container.firstElementChild as HTMLElement).className).toContain("bg-live");
  });

  it("shows the chips' words with a neutral icon and the time, never green", () => {
    const { container } = render(
      <>
        <AirGlance state={onAir()} now={AT} asOf={AT} />
        <TargetGlance state={onAir()} asOf={AT} />
      </>,
    );
    expect(screen.getAllByText("On air")).toHaveLength(2);
    expect(screen.getAllByText(`· ${asOf}`)).toHaveLength(2);
    expect(container.querySelector(".text-success")).toBeNull();
    expect(container.querySelectorAll("svg.lucide-history")).toHaveLength(2);
  });

  it("raises no red alarm on a reading it cannot vouch for", () => {
    const nothing = onAir({
      status: { broadcastId: null, title: null, privacyStatus: null, isLive: false, noTarget: true },
      air: { state: "nothing", label: "Nothing will air", meaning: "m", title: null, leftovers: [] },
      ingestion: { state: "receiving", checkedAt: new Date(AT).toISOString() },
    });
    const { container } = render(<AirGlance state={nothing} now={AT} asOf={AT} />);
    expect((container.firstElementChild as HTMLElement).className).not.toContain("bg-urgent");
    expect(screen.getByText("Nothing will air")).toBeTruthy();
  });
});

describe("the Status panel, last known", () => {
  it("says the time once, in the banner, marks each readout last known, with no green or red icon", () => {
    const { container } = show(<StatusPanel />, fakeDashboard({ state: onAir(), liveness: lost }));
    expect(screen.getByText(new RegExp(`Last known values, ${asOf}`))).toBeTruthy();
    expect(screen.getAllByText("· last known").length).toBeGreaterThanOrEqual(5);
    expect(screen.queryByText(new RegExp(`· last known, ${asOf}`))).toBeNull();
    expect(container.querySelector("svg.text-success, svg.text-destructive")).toBeNull();
  });

  it("dates “If OBS starts” to the channel's last read while health is not ok (PR #80's refreshedAt)", () => {
    const read = Date.parse("2026-12-07T03:20:11Z");
    const state = onAir({
      health: "offline",
      air: { state: "will-air", label: "Will air", meaning: "m", title: "Friday khutbah", leftovers: [], refreshedAt: new Date(read).toISOString() },
    });
    show(<StatusPanel />, fakeDashboard({ state }));
    expect(screen.getByText(`· last known, as of ${clockTime(read)}`)).toBeTruthy();
    expect(screen.queryByText(/Last known values/)).toBeNull();
  });
});

describe("the verdict, last known", () => {
  it("keeps its words, loses its green check, and says when it was read", async () => {
    vi.spyOn(api.broadcasts, "list").mockResolvedValue({
      entries: [
        { id: "b1", title: "Friday khutbah", isLive: true, willAir: false, reason: "", lifeCycleStatus: "live", privacyStatus: "public",
          scheduledStartTime: null, boundStreamId: "s1", boundStreamTitle: "Main hall", autoStart: true, appCreated: true, leftover: false },
      ],
      verdict: "On air now: “Friday khutbah”, which viewers are watching.",
      contested: false,
      air: { state: "on-air" },
      quotaUnits: 3,
    } as unknown as BroadcastListing);
    const { container, rerender } = show(<WhatWillAir />, fakeDashboard({ state: onAir() }));
    await screen.findByText(/which viewers are watching/);
    expect(container.querySelector("svg.lucide-circle-check")).toBeTruthy();
    rerender(
      <WithDashboard value={fakeDashboard({ state: onAir(), liveness: lost })}>
        <WhatWillAir />
      </WithDashboard>,
    );
    expect(screen.getByText(/which viewers are watching/)).toBeTruthy();
    expect(container.querySelector("svg.lucide-circle-check")).toBeNull();
    expect(screen.getByText(/^Last known, as of \d{2}:\d{2}:\d{2}\.$/)).toBeTruthy();
  });
});

describe("Signal in, last known", () => {
  const read = Date.parse("2026-12-07T03:34:40Z");
  const ingestion = {
    streamId: "S1",
    streamTitle: "OBS key",
    streamStatus: "active",
    healthStatus: "good",
    issues: [],
    checkedAt: new Date(read).toISOString(),
    state: "receiving",
    label: "Receiving video",
    meaning: "YouTube is getting the encoder's video on this key right now.",
    remedy: "Nothing to do — the encoder is through.",
  } as const;

  it("keeps the words of the reading pushed before contact was lost, not its green, and says when it was read", () => {
    const { container } = show(<SignalIn />, fakeDashboard({ state: onAir({ ingestion }), liveness: lost }));
    expect(screen.getByText("Receiving video")).toBeTruthy();
    expect(container.querySelector(".text-success")).toBeNull();
    expect(container.querySelector("svg.lucide-history")).toBeTruthy();
    expect(screen.getByText(`· last known, as of ${clockTime(read)}`)).toBeTruthy();
  });

  it("is green again when contact returns", () => {
    const { container } = show(<SignalIn />, fakeDashboard({ state: onAir({ ingestion }) }));
    expect(container.querySelector(".text-success")).toBeTruthy();
    expect(screen.queryByText(/last known/)).toBeNull();
  });
});

describe("“If OBS starts” before the app has an answer", () => {
  it("says Not known in the top bar instead of leaving the readout out", () => {
    render(<AirGlance state={onAir({ air: null })} now={AT} />);
    expect(screen.getByText("If OBS starts")).toBeTruthy();
    expect(screen.getByText("Not known")).toBeTruthy();
  });

  it("says Not known in the Status panel too", () => {
    show(<StatusPanel />, fakeDashboard({ state: onAir({ air: null }) }));
    expect(screen.getByText("If OBS starts")).toBeTruthy();
    expect(screen.getByText("Not known")).toBeTruthy();
  });
});

