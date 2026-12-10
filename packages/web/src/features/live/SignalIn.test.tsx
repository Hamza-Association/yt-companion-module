// @vitest-environment jsdom
// Ported from the old IngestionReadout.test.tsx (spec checklist 169–180): the same assertions,
// against the redesigned Signal in card.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, type IngestionReadout, type IngestionReport } from "../../api.js";
import { fakeDashboard, fakeState, WithDashboard } from "../../app/dashboard-fixture.js";
import type { Dashboard } from "../../app/dashboard.js";
import { SIGNAL_COST_NOTE } from "../../lib/signal.js";
import { SignalIn } from "./SignalIn.js";

const readout = (over: Partial<IngestionReadout> = {}): IngestionReadout => ({
  streamId: "S1",
  streamTitle: "OBS key",
  streamStatus: "active",
  healthStatus: "good",
  issues: [],
  checkedAt: new Date().toISOString(),
  state: "receiving",
  label: "Receiving video",
  meaning: "YouTube is getting the encoder's video on this key right now.",
  remedy: "Nothing to do — the encoder is through.",
  ...over,
});

const read = vi.fn<() => Promise<IngestionReport>>();

beforeEach(() => {
  read.mockReset();
  read.mockResolvedValue({ readout: readout(), unavailable: null, quotaUnits: 1 });
  vi.spyOn(api.ingestion, "read").mockImplementation(() => read());
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const withPush = (ingestion: IngestionReadout | null, over: Partial<Dashboard> = {}) =>
  fakeDashboard({ state: fakeState({ ingestion }), ...over });

function show(value: Dashboard) {
  return render(
    <WithDashboard value={value}>
      <SignalIn />
    </WithDashboard>,
  );
}

const checkNow = () => screen.getByRole("button", { name: /check now/i });

describe("Signal in (ported)", () => {
  it("states what YouTube is seeing, and on which key", () => {
    show(withPush(readout()));
    expect(screen.getByText("Receiving video")).toBeTruthy();
    expect(screen.getByText("OBS key")).toBeTruthy();
  });

  it("gives the three states different icons and colours, so they read apart at a glance", () => {
    const lookOf = (state: IngestionReadout["state"]) => {
      cleanup();
      const { container } = show(withPush(readout({ state, label: `state ${state}` })));
      return container.querySelector("svg.size-5")?.getAttribute("class") ?? "";
    };
    const looks = [lookOf("receiving"), lookOf("problems"), lookOf("no-data")];
    expect(looks.every(Boolean)).toBe(true);
    expect(new Set(looks).size).toBe(3);
  });

  it("shows YouTube's own complaint when video is arriving badly", () => {
    show(
      withPush(
        readout({
          state: "problems",
          label: "Arriving with problems",
          issues: [{ severity: "warning", reason: "variableBitrate", description: "Your bitrate varies." }],
        }),
      ),
    );
    expect(screen.getByText("Your bitrate varies.")).toBeTruthy();
  });

  it("says when the reading was taken, because an old answer is not a current one", () => {
    show(withPush(readout({ checkedAt: new Date(Date.now() - 20 * 60_000).toISOString() })));
    expect(screen.getByText(/read 20 minutes ago/)).toBeTruthy();
  });

  it("invites a check when nothing has been read yet, rather than showing an empty box", () => {
    const { container } = show(withPush(null));
    expect(screen.getByText(/Nothing read yet/)).toBeTruthy();
    expect(container.querySelector('[data-slot="skeleton"]')).toBeNull();
  });

  // LIV-08 (QA 2026-12-10): spec 4.8 states the cost in these words, always, whatever the card shows.
  // Review of #107: a waiting title is re-read only in the latch's first 30 minutes (isFastWindow).
  it.each([
    ["with no reading", () => withPush(null)],
    ["with a reading", () => withPush(readout())],
    ["while paused", () => withPush(readout(), { apiEnabled: false })],
  ])("always states what checking costs, %s", (_, value) => {
    show(value());
    expect(
      screen.getByText(
        "Checking costs 1 quota unit. The app re-reads this on its own about once a minute while a broadcast is live, and for the first 30 minutes while a title is waiting to land; otherwise it spends nothing.",
      ),
    ).toBeTruthy();
  });

  it("checks on demand and says what the check asks", async () => {
    show(withPush(null));
    const hint = document.getElementById(checkNow().getAttribute("aria-describedby") ?? "");
    // No key in play at all: the hint says so rather than naming one.
    expect(hint?.textContent).toMatch(/no key/i);
    expect(screen.getByText(SIGNAL_COST_NOTE)).toBeTruthy();
    fireEvent.click(checkNow());
    await waitFor(() => expect(screen.getByText("Receiving video")).toBeTruthy());
    expect(read).toHaveBeenCalledTimes(1);
  });

  // The hint said "the default stream key" whatever key was being read: the server reads the key
  // the target broadcast is bound to when it has one. It now names the key, and says why that one.
  it("names the target broadcast's key in the hint, not the default", () => {
    show(
      fakeDashboard({
        state: fakeState({ ingestion: null, signalKey: { streamId: "S2", source: "target" } }),
        streams: [
          { id: "S1", title: "Main hall", keyHint: null },
          { id: "S2", title: "Vertical", keyHint: null },
        ] as Dashboard["streams"],
      }),
    );
    const hint = document.getElementById(checkNow().getAttribute("aria-describedby") ?? "");
    expect(hint?.textContent).toContain("Vertical");
    expect(hint?.textContent).toMatch(/target broadcast/);
    expect(hint?.textContent).not.toMatch(/default/);
  });

  it("names the default key when that is the one in play", () => {
    show(
      fakeDashboard({
        state: fakeState({ ingestion: null, signalKey: { streamId: "S1", source: "default" } }),
        streams: [{ id: "S1", title: "Main hall", keyHint: null }] as Dashboard["streams"],
      }),
    );
    const hint = document.getElementById(checkNow().getAttribute("aria-describedby") ?? "");
    expect(hint?.textContent).toContain("Main hall");
    expect(hint?.textContent).toMatch(/default stream key/);
  });

  it("prints the server's explanation when there is no key to ask about", async () => {
    read.mockResolvedValue({ readout: null, unavailable: "Pick the key OBS pushes to under Settings.", quotaUnits: 0 });
    show(withPush(null));
    fireEvent.click(checkNow());
    await waitFor(() => expect(screen.getByText(/Pick the key OBS pushes to/)).toBeTruthy());
  });

  it("spends nothing while the API switch is off, and says so", () => {
    show(withPush(readout(), { apiEnabled: false }));
    expect(checkNow().hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/YouTube API is paused/)).toBeTruthy();
    expect(screen.queryByRole("status", { name: /Reading/ })).toBeNull();
  });

  it("says the connection is missing while the API state is unknown", () => {
    const { container } = show(withPush(null, { apiKnown: false }));
    expect(screen.getByText(/Waiting for the connection/)).toBeTruthy();
    expect(container.querySelector('[data-slot="skeleton"]')).toBeNull();
  });
});

describe("Signal in, freshness (ported)", () => {
  it("replaces a stale reading with the explanation when the key has gone away", async () => {
    read.mockResolvedValue({
      readout: null,
      unavailable: "The default ingestion key is no longer one of this channel's keys.",
      quotaUnits: 1,
    });
    show(withPush(readout()));
    fireEvent.click(checkNow());
    await waitFor(() => expect(screen.getByText(/no longer one of this channel/)).toBeTruthy());
    expect(screen.queryByText("Receiving video")).toBeNull();
  });

  it("steps aside for a push that is genuinely newer than the explanation", async () => {
    read.mockResolvedValue({ readout: null, unavailable: "No key set.", quotaUnits: 0 });
    const { rerender } = show(withPush(null));
    fireEvent.click(checkNow());
    await waitFor(() => expect(screen.getByText("No key set.")).toBeTruthy());
    rerender(
      <WithDashboard value={withPush(readout({ checkedAt: new Date(Date.now() + 5_000).toISOString() }))}>
        <SignalIn />
      </WithDashboard>,
    );
    expect(screen.getByText("Receiving video")).toBeTruthy();
  });

  it("compares the server's times only: a newer push wins even when the server's clock is behind this one", async () => {
    // The server's clock runs ten minutes behind the browser's.
    const serverNow = () => Date.now() - 600_000;
    read.mockResolvedValue({ readout: null, unavailable: "No key set.", quotaUnits: 0 });
    const before = readout({ state: "no-data", label: "Nothing arriving", checkedAt: new Date(serverNow() - 30_000).toISOString() });
    const { rerender } = show(withPush(before));
    fireEvent.click(checkNow());
    await waitFor(() => expect(screen.getByText("No key set.")).toBeTruthy());
    // The same push again changes nothing: it is not newer than what the check replaced.
    rerender(
      <WithDashboard value={withPush(before)}>
        <SignalIn />
      </WithDashboard>,
    );
    expect(screen.getByText("No key set.")).toBeTruthy();
    // A push the server read after that one wins, though by the browser's clock it is "old".
    rerender(
      <WithDashboard value={withPush(readout({ checkedAt: new Date(serverNow() + 5_000).toISOString() }))}>
        <SignalIn />
      </WithDashboard>,
    );
    expect(screen.getByText("Receiving video")).toBeTruthy();
  });

  it("keeps the newer reading when a push and an on-demand check disagree", async () => {
    const pushed = readout({
      state: "no-data",
      label: "Nothing arriving",
      checkedAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const { rerender } = show(withPush(pushed));
    fireEvent.click(checkNow());
    await waitFor(() => expect(screen.getByText("Receiving video")).toBeTruthy());
    // A late push still carrying the old reading must not undo what the check just learned.
    rerender(
      <WithDashboard value={withPush(pushed)}>
        <SignalIn />
      </WithDashboard>,
    );
    expect(screen.getByText("Receiving video")).toBeTruthy();
  });
});

describe("Signal in, first paint (ported, issue 073)", () => {
  it("stands a placeholder in for the very first check, which has nothing to keep", async () => {
    let answer!: (r: IngestionReport) => void;
    read.mockReturnValue(new Promise((r) => (answer = r)));
    const { container } = show(withPush(null));
    fireEvent.click(checkNow());
    await waitFor(() => expect(container.querySelector('[data-slot="skeleton"]')).toBeTruthy());
    answer({ readout: readout(), unavailable: null, quotaUnits: 1 });
    await waitFor(() => expect(screen.getByText("Receiving video")).toBeTruthy());
    expect(container.querySelector('[data-slot="skeleton"]')).toBeNull();
  });

  it("keeps the reading it has while a later check is in flight", async () => {
    read.mockReturnValue(new Promise(() => {}));
    const { container } = show(withPush(readout()));
    fireEvent.click(checkNow());
    await waitFor(() => expect(screen.getByRole("button", { name: /Checking…/ })).toBeTruthy());
    expect(container.querySelector('[data-slot="skeleton"]')).toBeNull();
    expect(screen.getByText("Receiving video")).toBeTruthy();
  });
});
