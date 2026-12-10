// @vitest-environment jsdom
// Ported from the old SettingsPanel.test.tsx (spec checklist 253 and 265): a person's devices and
// the audit log, against the redesigned People and Audit log cards.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuditEntry } from "@app/shared";
import { AuditCard } from "./AuditCard.js";
import { PeopleCard } from "./PeopleCard.js";
import { AtSettings, person, settingsDashboard, stubSettingsApi } from "./settings-fixture.js";

let api: ReturnType<typeof stubSettingsApi>;
beforeEach(() => {
  api = stubSettingsApi();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const camera = person({ id: "a2", name: "camera", role: "user", seeded: false });

const showPeople = () =>
  render(
    <AtSettings value={settingsDashboard("admin")}>
      <PeopleCard baseUrl={{ url: "http://192.168.1.20:8080", source: "lan-address", companion: { url: "http://192.168.1.20:8080", source: "lan-address" } }} />
    </AtSettings>,
  );

describe("devices (ported)", () => {
  beforeEach(() => {
    api.people.mockResolvedValue({ accounts: [person(), camera] });
  });

  it("lists one person's devices, read fresh, and signs a single one out", async () => {
    api.sessions.mockResolvedValue({
      sessions: [
        { id: "s1", createdAt: "2026-12-01T00:00:00.000Z", lastSeenAt: "2026-12-06T00:00:00.000Z", absoluteExpiresAt: "2027-03-01T00:00:00.000Z" },
        { id: "s2", createdAt: "2026-12-05T00:00:00.000Z", lastSeenAt: "2026-12-07T00:00:00.000Z", absoluteExpiresAt: "2027-03-05T00:00:00.000Z" },
      ],
    } as never);
    showPeople();
    fireEvent.click(await screen.findByRole("button", { name: "Devices for camera" }));
    await waitFor(() => expect(api.sessions).toHaveBeenCalledWith("a2"));
    const signOut = await screen.findAllByRole("button", { name: /Sign out/ });
    expect(signOut).toHaveLength(2);
    fireEvent.click(signOut[0]);
    await waitFor(() => expect(api.revokeSession).toHaveBeenCalledWith("a2", "s1"));
  });

  it("says so plainly when a person is not signed in anywhere", async () => {
    api.sessions.mockResolvedValue({ sessions: [] });
    showPeople();
    fireEvent.click(await screen.findByRole("button", { name: "Devices for camera" }));
    expect(await screen.findByText("Not signed in on any device.")).toBeTruthy();
  });
});

const entry = (over: Partial<AuditEntry> = {}): AuditEntry => ({
  id: "e1",
  ts: "2026-12-07T09:00:00.000Z",
  actor: { kind: "account", id: "a1", name: "omar" },
  action: "changed a role",
  method: "PUT",
  path: "/api/admin/accounts/a2/role",
  target: "a2",
  outcome: "ok",
  status: 200,
  detail: null,
  notable: true,
  ...over,
} as AuditEntry);

const showAudit = () =>
  render(
    <AtSettings value={settingsDashboard("admin")}>
      <AuditCard />
    </AtSettings>,
  );

describe("the audit log (ported)", () => {
  it("shows who did what, naming a machine by its key", async () => {
    api.audit.mockResolvedValue({
      entries: [entry(), entry({ id: "e2", action: "ran a preset", notable: false, actor: { kind: "machine", id: "m1", name: "companion machine" } } as Partial<AuditEntry>)],
    });
    showAudit();
    expect(await screen.findByText("changed a role")).toBeTruthy();
    expect(screen.getByText("companion machine")).toBeTruthy();
    expect(screen.getByText("(machine)")).toBeTruthy();
  });

  it("opens on account changes, and can widen to everything", async () => {
    api.audit.mockResolvedValue({ entries: [entry()] });
    showAudit();
    await waitFor(() => expect(api.audit).toHaveBeenCalled());
    expect(api.audit.mock.calls[0][0]).toMatchObject({ notable: true });
    fireEvent.click(screen.getByRole("radio", { name: "Everything" }));
    await waitFor(() => expect(api.audit.mock.calls.some((c) => c[0]?.notable === false)).toBe(true));
  });

  it("ignores a reply for a filter that is no longer chosen, however late it arrives", async () => {
    let answerNotable!: (v: { entries: AuditEntry[] }) => void;
    api.audit.mockImplementation((q) =>
      q?.notable
        ? new Promise((r) => (answerNotable = r))
        : Promise.resolve({ entries: [entry({ id: "e9", action: "ran a preset", notable: false } as Partial<AuditEntry>)] }),
    );
    showAudit();
    await waitFor(() => expect(api.audit).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("radio", { name: "Everything" }));
    expect(await screen.findByText(/ran a preset/)).toBeTruthy();
    // The account-changes reply lands last; Everything is still what is chosen.
    await act(async () => answerNotable({ entries: [entry()] }));
    expect(screen.getByText(/ran a preset/)).toBeTruthy();
    expect(screen.queryByText(/changed a role/)).toBeNull();
  });

  it("says the log is empty rather than showing an empty box", async () => {
    api.audit.mockResolvedValue({ entries: [] });
    showAudit();
    expect(await screen.findByText("No account or role changes recorded yet.")).toBeTruthy();
  });

  it("is read-only: nothing in it changes or removes an entry", async () => {
    api.audit.mockResolvedValue({ entries: [entry()] });
    showAudit();
    await screen.findByText("changed a role");
    const buttons = screen.getAllByRole("button").map((b) => b.textContent?.trim());
    expect(buttons).toEqual(["Read again"]);
  });

  // A refused press used to read as a success, and no entry said which broadcast changed.
  it("says a press was refused, with the reason code, and names the broadcast it changed", async () => {
    api.audit.mockResolvedValue({
      entries: [
        entry({ id: "r1", action: "changed the privacy", outcome: "refused", code: "SERVICE_DISABLED", target: null, notable: false }),
        entry({ id: "r2", action: "changed the broadcast details", target: "bc-42", targetTitle: "Friday khutbah", code: null, notable: false }),
      ],
    });
    showAudit();
    expect(await screen.findByText("changed the privacy")).toBeTruthy();
    expect(screen.getByText(/Refused/)).toBeTruthy();
    expect(screen.getByText(/SERVICE_DISABLED/)).toBeTruthy();
    expect(screen.getByText("Friday khutbah")).toBeTruthy();
  });
});
