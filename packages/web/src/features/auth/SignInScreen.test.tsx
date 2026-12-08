// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Announcer } from "../../lib/announcer.js";
import { SignInScreen } from "./SignInScreen.js";

/** Spec 4.20, parity 309–310. */

const login = vi.fn<(name: string, password: string) => Promise<unknown>>();

vi.mock("../../api.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../api.js")>();
  return { ...real, api: { auth: { login: (n: string, p: string) => login(n, p), logout: vi.fn() } } };
});

// A braced body: a function returned from beforeEach runs as cleanup, and mockReset returns the mock.
beforeEach(() => {
  login.mockReset();
});
afterEach(cleanup);

function show(props: Parameters<typeof SignInScreen>[0] = {}) {
  const onSignedIn = vi.fn();
  render(
    <>
      <SignInScreen onSignedIn={onSignedIn} {...props} />
      <Announcer />
    </>,
  );
  return { onSignedIn };
}

const username = () => screen.getByLabelText("Username") as HTMLInputElement;
const password = () => screen.getByLabelText("Password") as HTMLInputElement;
const submit = () => screen.getByRole("button", { name: /Sign in|Signing in…/ }) as HTMLButtonElement;

describe("SignInScreen", () => {
  it("names the screen and gives the reason to sign in", () => {
    show();
    expect(screen.getByRole("heading", { level: 1, name: "Sign in" })).toBeTruthy();
    expect(screen.getByText("Control surface")).toBeTruthy();
    expect(
      screen.getByText(
        "This deployment is shared. Sign in so actions on the live channel are attributable to the person who made them.",
      ),
    ).toBeTruthy();
  });

  it("puts focus on the username, offered for autofill as a username", () => {
    show();
    expect(document.activeElement).toBe(username());
    expect(username().getAttribute("autocomplete")).toBe("username");
    expect(password().getAttribute("autocomplete")).toBe("current-password");
    expect(password().type).toBe("password");
  });

  it("cannot submit while either input is empty, and says why", () => {
    show();
    expect(submit().disabled).toBe(true);
    expect(document.getElementById(submit().getAttribute("aria-describedby")!)?.textContent).toBe("Enter your username.");
    fireEvent.change(username(), { target: { value: "omar" } });
    expect(submit().disabled).toBe(true);
    expect(document.getElementById(submit().getAttribute("aria-describedby")!)?.textContent).toBe("Enter your password.");
    fireEvent.change(username(), { target: { value: "   " } });
    fireEvent.change(password(), { target: { value: "secret" } });
    expect(submit().disabled).toBe(true);
    fireEvent.change(username(), { target: { value: "omar" } });
    expect(submit().disabled).toBe(false);
  });

  it("trims the username, locks the form while it runs, then reloads on success", async () => {
    let finish!: () => void;
    login.mockReturnValue(new Promise<void>((r) => (finish = r)));
    const { onSignedIn } = show();
    fireEvent.change(username(), { target: { value: "  omar  " } });
    fireEvent.change(password(), { target: { value: "secret password" } });
    fireEvent.click(submit());
    expect(login).toHaveBeenCalledWith("omar", "secret password");
    expect(submit().textContent).toContain("Signing in…");
    expect(submit().disabled).toBe(true);
    expect(username().closest("fieldset")?.disabled).toBe(true);
    finish();
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1));
  });

  it.each([
    "Incorrect username or password.",
    "Too many sign-in attempts. Try again in 15 minute(s).",
  ])("shows the refusal word for word, announces it as an alert, clears the password and stays: %s", async (refusal) => {
    login.mockRejectedValue(new Error(refusal));
    const { onSignedIn } = show();
    fireEvent.change(username(), { target: { value: "omar" } });
    fireEvent.change(password(), { target: { value: "wrong one" } });
    fireEvent.click(submit());
    expect(await screen.findByText(refusal)).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(refusal));
    expect(password().value).toBe("");
    expect(username().value).toBe("omar");
    expect(onSignedIn).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { level: 1, name: "Sign in" })).toBeTruthy();
  });

  it("says the sign-in ended when the session was lost mid-session", () => {
    show({ sessionLost: true });
    expect(screen.getByText("Your sign-in has ended. Sign in again to carry on.")).toBeTruthy();
  });
});
