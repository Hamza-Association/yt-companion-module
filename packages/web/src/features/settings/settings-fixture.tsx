import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { vi } from "vitest";
import type {
  CrossSiteReadout,
  DeviceTokenSummary,
  GraceReadout,
  InviteSummary,
  Person,
  SessionInfo,
  SetupStatus,
} from "@app/shared";
import { TooltipProvider } from "@/components/ui/tooltip";
import { api } from "../../api.js";
import { DashboardContext, type Dashboard } from "../../app/dashboard.js";
import { fakeDashboard } from "../../app/dashboard-fixture.js";
import { Announcer } from "../../lib/announcer.js";

/**
 * For Settings tests only: every client call the page makes, stubbed with a quiet default, so a
 * test overrides just the ones it is about. The spies are returned for assertions.
 */

export const setupStatus = (over: Partial<SetupStatus> = {}): SetupStatus => ({
  configured: true,
  hasClientId: true,
  hasClientSecret: true,
  hasRefreshToken: true,
  activeFlow: "bundled",
  connectMode: "in-app",
  hasBundledClient: true,
  redirectUri: "http://127.0.0.1:8723/oauth/callback",
  liveEligibility: { mode: "unknown", reason: null, message: null, checkedAt: null },
  ...over,
});

export const person = (over: Partial<Person> = {}): Person => ({
  id: "a1",
  name: "omar",
  role: "admin",
  createdAt: "2026-08-01T00:00:00.000Z",
  seeded: true,
  ...over,
});

export const invite = (over: Partial<InviteSummary> = {}): InviteSummary => ({
  id: "i1",
  role: "user",
  createdAt: new Date(Date.now() - 3_600_000).toISOString(),
  expiresAt: new Date(Date.now() + 20 * 3_600_000).toISOString(),
  invitedBy: "omar",
  state: "open",
  redeemedBy: null,
  ...over,
});

export const machine = (over: Partial<DeviceTokenSummary> = {}): DeviceTokenSummary => ({
  id: "m1",
  name: "booth laptop",
  createdAt: "2026-08-01T00:00:00.000Z",
  createdBy: "omar",
  lastUsedAt: null,
  revokedAt: null,
  ...over,
});

export const grace = (over: Partial<GraceReadout> = {}): GraceReadout => ({
  enforcing: false,
  daysSinceTokenless: 2,
  daysRequired: 14,
  goLivesSinceTokenless: 0,
  goLivesRequired: 1,
  met: false,
  lastTokenlessAt: "2026-12-05T19:30:00.000Z",
  lastTokenlessClient: "Companion/3.4.0",
  lastTokenlessFrom: "192.168.1.40",
  lastTokenlessRoute: "/api/action",
  tokenlessCount: 37,
  ...over,
});

export const crossSite = (over: Partial<CrossSiteReadout> = {}): CrossSiteReadout => ({
  enforcing: true,
  disabledByOperator: false,
  refusedCount: 0,
  letThroughCount: 0,
  lastRefused: null,
  ...over,
});

export function stubSettingsApi() {
  return {
    status: vi.spyOn(api.setup, "status").mockResolvedValue(setupStatus()),
    connect: vi.spyOn(api.setup, "connect").mockResolvedValue({ ok: true }),
    authorize: vi.spyOn(api.setup, "authorize").mockResolvedValue({ url: "https://accounts.google.com/o/oauth2/v2/auth?state=abc" }),
    disconnect: vi.spyOn(api.setup, "disconnect").mockResolvedValue({ ok: true, restarting: true }),
    saveCreds: vi.spyOn(api.setup, "save").mockResolvedValue({ ok: true, restarting: true }),
    people: vi.spyOn(api.people, "list").mockResolvedValue({ accounts: [] }),
    setRole: vi.spyOn(api.people, "setRole").mockResolvedValue({ account: person() }),
    removePerson: vi.spyOn(api.people, "remove").mockResolvedValue({ account: person() }),
    sessions: vi.spyOn(api.people, "sessions").mockResolvedValue({ sessions: [] }),
    revokeSession: vi.spyOn(api.people, "revokeSession").mockResolvedValue({ ok: true }),
    invites: vi.spyOn(api.people, "invites").mockResolvedValue({ invites: [] }),
    createInvite: vi.spyOn(api.people, "invite").mockResolvedValue({ token: "tok", path: "/invite?token=tok", invite: invite() }),
    cancelInvite: vi.spyOn(api.people, "cancelInvite").mockResolvedValue({ ok: true }),
    machines: vi.spyOn(api.machines, "list").mockResolvedValue({ tokens: [] }),
    createMachine: vi.spyOn(api.machines, "create").mockResolvedValue({ token: "ytm_abc123", device: machine() }),
    revokeMachine: vi.spyOn(api.machines, "revoke").mockResolvedValue({ device: machine({ revokedAt: new Date().toISOString() }) }),
    grace: vi.spyOn(api.machines, "grace").mockResolvedValue(grace()),
    setGrace: vi.spyOn(api.machines, "setEnforcing").mockResolvedValue(grace({ enforcing: true })),
    crossSite: vi.spyOn(api.crossSite, "readout").mockResolvedValue(crossSite()),
    setCrossSite: vi.spyOn(api.crossSite, "setEnforcing").mockResolvedValue(crossSite()),
    audit: vi.spyOn(api.audit, "list").mockResolvedValue({ entries: [] }),
    settings: vi.spyOn(api.settings, "get").mockResolvedValue({ defaultCategory: null, defaultStreamBoundId: null, defaultPrivacy: "public", tieWindowMinutes: 30, sharedKeyPolicy: "soonest", latencyPreference: null, reuseWindowMinutes: 120 }),
    saveSettings: vi.spyOn(api.settings, "save").mockImplementation(async (s) => s),
    patchSettings: vi
      .spyOn(api.settings, "patch")
      .mockImplementation(async (f) => ({ defaultCategory: null, defaultStreamBoundId: null, defaultPrivacy: "public", tieWindowMinutes: 30, sharedKeyPolicy: "soonest", latencyPreference: null, reuseWindowMinutes: 120, ...f })),
    webhook: vi.spyOn(api.webhook, "get").mockResolvedValue({ url: null }),
    saveWebhook: vi.spyOn(api.webhook, "save").mockImplementation(async (url) => ({ url })),
    notify: vi.spyOn(api.notify, "get").mockResolvedValue({ ntfyServer: "https://ntfy.sh", ntfyTopic: "", publicBaseUrl: "" }),
    saveNotify: vi.spyOn(api.notify, "save").mockImplementation(async (n) => n),
    patchNotify: vi
      .spyOn(api.notify, "patch")
      .mockImplementation(async (f) => ({ ntfyServer: "https://ntfy.sh", ntfyTopic: "", publicBaseUrl: "", ...f })),
    baseUrl: vi.spyOn(api, "baseUrl").mockResolvedValue({ url: "http://192.168.1.20:8080", source: "lan-address", companion: { url: "http://192.168.1.20:8080", source: "lan-address" } }),
    presets: vi.spyOn(api.presets, "list").mockResolvedValue([]),
    companionAddress: vi.spyOn(api.companionAddress, "get").mockResolvedValue({ companionAddress: null }),
    saveCompanionAddress: vi.spyOn(api.companionAddress, "save").mockImplementation(async (v) => ({ companionAddress: v })),
  };
}

/** A session: no accounts (desktop, LAN), or a signed-in admin or user on an install with accounts. */
export function sessionOf(kind: "no-accounts" | "admin" | "user"): SessionInfo {
  if (kind === "no-accounts") {
    return { authRequired: false, authenticated: false, account: null, expiringSoon: false, absoluteExpiresAt: null };
  }
  return {
    authRequired: true,
    authenticated: true,
    account: { id: "a1", name: "omar", role: kind },
    expiringSoon: false,
    absoluteExpiresAt: null,
  };
}

export function settingsDashboard(kind: "no-accounts" | "admin" | "user", over: Partial<Dashboard> = {}): Dashboard {
  return fakeDashboard({ session: sessionOf(kind), admin: kind !== "user", ...over });
}

/** Like WithDashboard, but at a chosen address, so `/settings#…` can be tested. */
export function AtSettings({ value, at = "/settings", children }: { value: Dashboard; at?: string; children: ReactNode }) {
  return (
    <MemoryRouter initialEntries={[at]}>
      <DashboardContext.Provider value={value}>
        <TooltipProvider>
          {children}
          <Announcer />
        </TooltipProvider>
      </DashboardContext.Provider>
    </MemoryRouter>
  );
}
