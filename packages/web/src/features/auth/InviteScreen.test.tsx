// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ApiError } from "../../api.js";
import { Announcer } from "../../lib/announcer.js";
import { InviteScreen } from "./InviteScreen.js";

/** Spec 4.21, parity 311–314. */

const inspect = vi.fn<(token: string) => Promise<{ ok: boolean; role: "admin" | "user"; expiresAt: string }>>();
const redeem = vi.fn<(token: string, name: string, password: string) => Promise<unknown>>();

vi.mock("../../api.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../api.js")>();
  return {
    ...real,
    api: {
      invite: { inspect: (t: string) => inspect(t), redeem: (t: string, n: string, p: string) => redeem(t, n, p) },
      auth: { logout: vi.fn() },
    },
  };
});

const valid = (role: "admin" | "user") => ({ ok: true, role, expiresAt: "2026-12-08T00:00:00Z" });

beforeEach(() => {
  inspect.mockReset().mockResolvedValue(valid("user"));
  redeem.mockReset().mockResolvedValue({ account: { id: "a", name: "Bilal", role: "user" } });
});
afterEach(cleanup);

function show() {
  const onRedeemed = vi.fn();
  render(
    <>
      <InviteScreen token="tok" onRedeemed={onRedeemed} />
      <Announcer />
    </>,
  );
  return { onRedeemed };
}

const password = () => screen.getByLabelText("Password") as HTMLInputElement;
const create = () => screen.getByRole("button", { name: /Create account|Setting up…/ }) as HTMLButtonElement;

describe("InviteScreen", () => {
  it("says it is checking the invite first", () => {
    inspect.mockReturnValue(new Promise(() => {}));
    show();
    expect(screen.getByText("Checking your invite…")).toBeTruthy();
    expect(inspect).toHaveBeenCalledWith("tok");
  });

  it("says what a User invite grants before anything is typed", async () => {
    show();
    expect(await screen.findByRole("heading", { level: 1, name: "Set up your sign-in" })).toBeTruthy();
    expect(
      screen.getByText("Choose a username and password. Nobody else knows them, and nobody shares a login here."),
    ).toBeTruthy();
    expect(screen.getByText("This invite grants User")).toBeTruthy();
    expect(screen.getByText("Run the show: applying presets, titles, going live and ending the stream.")).toBeTruthy();
  });

  it("names Admin as admin", async () => {
    inspect.mockResolvedValue(valid("admin"));
    show();
    expect(await screen.findByText("This invite grants Admin")).toBeTruthy();
    expect(screen.getByText("Run the show, and manage people, presets and the YouTube connection.")).toBeTruthy();
  });

  it.each([
    "This invite has expired. Ask an admin for a new link.",
    "This invite has already been used. Ask an admin for a new link.",
    "This invite link is not valid. Ask an admin for a new one.",
  ])("is a dead end with no inputs for a dead link: %s", async (reason) => {
    inspect.mockRejectedValue(new ApiError(reason, "INVITE_INVALID"));
    show();
    expect(await screen.findByRole("heading", { level: 1, name: "This link cannot be used" })).toBeTruthy();
    expect(screen.getByText(reason)).toBeTruthy();
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
    expect(document.querySelectorAll("input")).toHaveLength(0);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("does not call a server fault a dead link, and offers to check again", async () => {
    inspect.mockRejectedValueOnce(new ApiError("Something went wrong on the server.", "SERVER_ERROR"));
    show();
    expect(await screen.findByText("Something went wrong on the server.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("This invite grants User")).toBeTruthy();
  });

  it("hints the 12-character floor and refuses Create account below it", async () => {
    show();
    await screen.findByText("This invite grants User");
    expect(screen.getByText("At least 12 characters.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "Bilal" } });
    fireEvent.change(password(), { target: { value: "elevenchars" } });
    expect(create().disabled).toBe(true);
    expect(document.getElementById(create().getAttribute("aria-describedby")!)?.textContent).toMatch(/at least 12 characters/);
    fireEvent.change(password(), { target: { value: "twelve chars" } });
    expect(create().disabled).toBe(false);
  });

  it("shows a refusal, clears the password and lets them try again", async () => {
    redeem.mockRejectedValueOnce(new ApiError('Someone here is already called "Bilal".', "INVALID_REQUEST"));
    const { onRedeemed } = show();
    await screen.findByText("This invite grants User");
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "Bilal" } });
    fireEvent.change(password(), { target: { value: "a long enough password" } });
    fireEvent.click(create());
    expect(await screen.findByText('Someone here is already called "Bilal".')).toBeTruthy();
    expect(password().value).toBe("");
    expect(onRedeemed).not.toHaveBeenCalled();
  });

  it("signs in on success, leaving the address bar clean", async () => {
    const { onRedeemed } = show();
    await screen.findByText("This invite grants User");
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "  Bilal " } });
    fireEvent.change(password(), { target: { value: "a long enough password" } });
    fireEvent.click(create());
    expect(create().textContent).toContain("Setting up…");
    await waitFor(() => expect(onRedeemed).toHaveBeenCalledTimes(1));
    expect(redeem).toHaveBeenCalledWith("tok", "Bilal", "a long enough password");
  });

  it("turns into the dead end when the link dies while they type", async () => {
    redeem.mockRejectedValueOnce(new ApiError("This invite has expired. Ask an admin for a new link.", "INVITE_INVALID"));
    show();
    await screen.findByText("This invite grants User");
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "Bilal" } });
    fireEvent.change(password(), { target: { value: "a long enough password" } });
    fireEvent.click(create());
    expect(await screen.findByRole("heading", { level: 1, name: "This link cannot be used" })).toBeTruthy();
    expect(document.querySelectorAll("input")).toHaveLength(0);
  });
});
