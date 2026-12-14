import type { ReactNode } from "react";
import { PRESS_NOT_KNOWN } from "@app/shared";
import { MemoryRouter } from "react-router";
import { vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { DashboardState } from "../api.js";
import { Announcer } from "../lib/announcer.js";
import { DashboardContext, type Dashboard } from "./dashboard.js";

/**
 * For component tests only: a dashboard context with every action stubbed, and a state built from
 * just the fields a test cares about. Components read the rest through optional chaining or not
 * at all, so a partial state stands in for the whole.
 */
export function fakeState(over: Record<string, unknown> = {}): DashboardState {
  const { status, ...rest } = over as { status?: Record<string, unknown> };
  const shown = { broadcastId: "b1", title: "Friday khutbah", privacyStatus: "unlisted", isLive: false, noTarget: false, ...status };
  return {
    status: shown,
    // What a preset press does: by default it updates the broadcast in Status, and with none it is
    // not known yet. A test about creating passes its own.
    nextPress: shown.broadcastId
      ? { action: "update", id: shown.broadcastId, title: shown.title, why: shown.isLive ? "live" : "pinned", reason: null }
      : { action: "none", id: null, title: null, why: null, reason: PRESS_NOT_KNOWN },
    target: { state: "pinned", label: "Pinned", title: "Friday khutbah" },
    busy: false,
    undo: null,
    health: "healthy",
    targetConflict: null,
    liveEligibility: { mode: "normal" },
    air: { state: "will-air", label: "Will air", title: "Friday khutbah", leftovers: [] },
    ...rest,
  } as unknown as DashboardState;
}

export function fakeDashboard(over: Partial<Dashboard> = {}): Dashboard {
  return {
    state: fakeState(),
    liveness: { kind: "live", receivedAt: Date.now() },
    applyState: vi.fn(),
    session: { authenticated: true, role: "admin" } as unknown as Dashboard["session"],
    setup: null,
    admin: true,
    appInfo: null,
    baseUrl: null,
    apiEnabled: true,
    apiKnown: true,
    apiPending: false,
    setApiEnabled: vi.fn(),
    refreshing: false,
    refreshFromYouTube: vi.fn().mockResolvedValue(null),
    undoing: false,
    undo: vi.fn().mockResolvedValue(undefined),
    togglingPrivacy: false,
    setPrivacy: vi.fn().mockResolvedValue(true),
    pushAdHoc: vi.fn().mockResolvedValue(true),
    categories: [],
    streams: [],
    listsRefused: null,
    rereadLists: vi.fn(),
    applySettings: vi.fn(),
    applyNotify: vi.fn(),
    settings: null,
    notify: null,
    webhookUrl: null,
    ...over,
  };
}

export function WithDashboard({ value, children }: { value: Dashboard; children: ReactNode }) {
  return (
    <MemoryRouter>
      <DashboardContext.Provider value={value}>
        <TooltipProvider>
          {children}
          <Announcer />
        </TooltipProvider>
      </DashboardContext.Provider>
    </MemoryRouter>
  );
}
