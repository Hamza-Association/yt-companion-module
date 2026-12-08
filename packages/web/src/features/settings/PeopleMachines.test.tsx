// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api.js";
import { MachinesCard } from "./MachinesCard.js";
import { PeopleCard } from "./PeopleCard.js";
import { AtSettings, grace, invite, machine, person, settingsDashboard, stubSettingsApi } from "./settings-fixture.js";

/**
 * People (4.16.2) and Machines (4.16.3): removing a person and revoking a key ask first; the
 * account set up at install cannot be removed; one-time secrets are shown once; turning the key
 * requirement on asks (naming what will break), turning it off is one press and never vanishes.
 */

let api: ReturnType<typeof stubSettingsApi>;
beforeEach(() => {
  api = stubSettingsApi();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const showPeople = () =>
  render(
    <AtSettings value={settingsDashboard("admin")}>
      <PeopleCard baseUrl={{ url: "http://192.168.1.20:8080", source: "lan-address", companion: { url: "http://192.168.1.20:8080", source: "lan-address" } }} />
    </AtSettings>,
  );

const showMachines = () =>
  render(
    <AtSettings value={settingsDashboard("admin")}>
      <MachinesCard />
    </AtSettings>,
  );

const bilal = person({ id: "p2", name: "بلال الحسيني", role: "user", seeded: false });

describe("people", () => {
  beforeEach(() => {
    api.people.mockResolvedValue({ accounts: [person(), bilal] });
  });

  it("never offers to remove the account set up at install", async () => {
    showPeople();
    expect(await screen.findByRole("button", { name: "Remove بلال الحسيني" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove omar" })).toBeNull();
    expect(screen.getByText("set up at install")).toBeTruthy();
  });

  it("asks before removing someone, with Keep them focused, and removes only once confirmed", async () => {
    showPeople();
    fireEvent.click(await screen.findByRole("button", { name: "Remove بلال الحسيني" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("They are signed out everywhere at once, and need a new invite to get back in.")).toBeTruthy();
    const keep = within(dialog).getByRole("button", { name: "Keep them" });
    expect(document.activeElement).toBe(keep);
    fireEvent.click(keep);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(api.removePerson).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Remove بلال الحسيني" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(api.removePerson).toHaveBeenCalledWith("p2"));
  });

  it("changes a role from the row and reads the list again, also when the server refuses", async () => {
    api.setRole.mockRejectedValue(new ApiError("At least one admin must remain", null));
    showPeople();
    fireEvent.change(await screen.findByLabelText("Role for بلال الحسيني"), { target: { value: "admin" } });
    await waitFor(() => expect(api.setRole).toHaveBeenCalledWith("p2", "admin"));
    await waitFor(() => expect(api.people).toHaveBeenCalledTimes(2));
    // The list as the server has it: still a user.
    expect((screen.getByLabelText("Role for بلال الحسيني") as HTMLSelectElement).value).toBe("user");
  });
});

describe("invites", () => {
  it("offers Withdraw only on invites that can still be used", async () => {
    api.invites.mockResolvedValue({
      invites: [
        invite({ id: "open" }),
        invite({ id: "used", state: "redeemed", redeemedBy: "Yusuf Demir" }),
        invite({ id: "old", expiresAt: new Date(Date.now() - 60_000).toISOString() }),
      ],
    });
    showPeople();
    expect(await screen.findByText(/used by/)).toBeTruthy();
    expect(screen.getByText("expired")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Withdraw" })).toHaveLength(1);
  });

  it("shows a new invite link once, built on this app's reachable address", async () => {
    showPeople();
    fireEvent.click(await screen.findByRole("button", { name: "Create invite link" }));
    expect(await screen.findByText("http://192.168.1.20:8080/invite?token=tok")).toBeTruthy();
    expect(screen.getByText("Copy this now — the link is not shown again. Losing it means creating another.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByText("http://192.168.1.20:8080/invite?token=tok")).toBeNull();
  });
});

describe("the key requirement", () => {
  it("shows both halves of the evidence and what still connects without a key", async () => {
    showMachines();
    expect(await screen.findByText("Something is still connecting without a key.")).toBeTruthy();
    expect(screen.getByText("Quiet days")).toBeTruthy();
    expect(screen.getByText("Go-lives since")).toBeTruthy();
    expect(screen.getByText(/Companion\/3\.4\.0/)).toBeTruthy();
    expect(screen.getByText(/37 in total/)).toBeTruthy();
  });

  it("asks before requiring a key, naming the client that would stop working", async () => {
    showMachines();
    fireEvent.click(await screen.findByRole("button", { name: "Require a key" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/Companion\/3\.4\.0/)).toBeTruthy();
    expect(within(dialog).getByText(/It stops working at once\./)).toBeTruthy();
    const notYet = within(dialog).getByRole("button", { name: "Not yet" });
    expect(document.activeElement).toBe(notYet);
    fireEvent.click(notYet);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(api.setGrace).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Require a key" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Require a key" }));
    await waitFor(() => expect(api.setGrace).toHaveBeenCalledWith(true));
    expect(await screen.findByRole("button", { name: "Stop requiring a key" })).toBeTruthy();
  });

  it("stops requiring a key in one press", async () => {
    api.grace.mockResolvedValue(grace({ enforcing: true }));
    api.setGrace.mockResolvedValue(grace({ enforcing: false }));
    showMachines();
    fireEvent.click(await screen.findByRole("button", { name: "Stop requiring a key" }));
    await waitFor(() => expect(api.setGrace).toHaveBeenCalledWith(false));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("keeps the way back on screen when turning it off fails and so does the re-read", async () => {
    api.grace.mockResolvedValue(grace({ enforcing: true }));
    showMachines();
    const stop = await screen.findByRole("button", { name: "Stop requiring a key" });
    api.setGrace.mockRejectedValue(new ApiError("Request failed (500)", null));
    api.grace.mockRejectedValue(new ApiError("Request failed (500)", null));
    fireEvent.click(stop);
    await waitFor(() => expect(api.grace).toHaveBeenCalledTimes(2));
    await waitFor(() => expect((screen.getByRole("button", { name: "Stop requiring a key" }) as HTMLButtonElement).disabled).toBe(false));
  });
});

describe("keys", () => {
  it("will not create a key without a name", async () => {
    showMachines();
    const create = (await screen.findByRole("button", { name: "Create key" })) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Machine name"), { target: { value: "   " } });
    expect(create.disabled).toBe(true);
    expect(screen.getByText(/Name the machine, so you can revoke its key later/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Machine name"), { target: { value: "booth laptop" } });
    expect(create.disabled).toBe(false);
  });

  it("shows a new key once", async () => {
    showMachines();
    fireEvent.change(await screen.findByLabelText("Machine name"), { target: { value: "booth laptop" } });
    fireEvent.click(screen.getByRole("button", { name: "Create key" }));
    await waitFor(() => expect(api.createMachine).toHaveBeenCalledWith("booth laptop"));
    expect(await screen.findByText("ytm_abc123")).toBeTruthy();
    expect(screen.getByText(/Copy this now — the key is not shown again\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByText("ytm_abc123")).toBeNull();
  });

  it("asks before revoking a key, and offers nothing on one already revoked", async () => {
    api.machines.mockResolvedValue({
      tokens: [machine(), machine({ id: "m2", name: "old studio pc", revokedAt: "2026-12-01T10:00:00.000Z" })],
    });
    showMachines();
    expect(screen.queryByRole("button", { name: "Revoke old studio pc" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Revoke booth laptop" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("That machine stops working at once.")).toBeTruthy();
    const keep = within(dialog).getByRole("button", { name: "Keep the key" });
    expect(document.activeElement).toBe(keep);
    fireEvent.click(keep);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(api.revokeMachine).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Revoke booth laptop" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(api.revokeMachine).toHaveBeenCalledWith("m1"));
    expect(screen.queryByRole("button", { name: "Revoke old studio pc" })).toBeNull();
  });
});
