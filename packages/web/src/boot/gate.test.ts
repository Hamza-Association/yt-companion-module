import { describe, expect, it } from "vitest";
import type { SessionInfo, SetupStatus } from "../api.js";
import { NO_SIGN_IN, bootGate, type GateInput } from "./gate.js";

const connected = { configured: true } as SetupStatus;
const notConnected = { configured: false } as SetupStatus;
const signedOut: SessionInfo = { ...NO_SIGN_IN, authRequired: true };
const user: SessionInfo = {
  ...NO_SIGN_IN,
  authRequired: true,
  authenticated: true,
  account: { id: "u", name: "Bilal", role: "user" },
};
const admin: SessionInfo = { ...user, account: { id: "a", name: "Omar", role: "admin" } };

const input = (over: Partial<GateInput> = {}): GateInput => ({
  pathname: "/",
  search: "",
  session: NO_SIGN_IN,
  setup: connected,
  setupFailed: false,
  sessionLost: false,
  ...over,
});

// Spec 2.1: the first gate that applies wins.
describe("bootGate", () => {
  it("puts an invite link before everything, sign-in included", () => {
    expect(bootGate(input({ pathname: "/invite", search: "?token=abc", session: null, sessionLost: true }))).toEqual({
      kind: "invite",
      token: "abc",
    });
  });

  it("reads /invite without a token as any other path", () => {
    expect(bootGate(input({ pathname: "/invite", search: "", session: signedOut })).kind).toBe("sign-in");
    expect(bootGate(input({ pathname: "/invite", search: "?token=", session: user })).kind).toBe("dashboard");
  });

  it("sends a fill link back to sign-in when the session is lost, and does not apply", () => {
    expect(bootGate(input({ pathname: "/fill", search: "?preset=p1", session: user, sessionLost: true })).kind).toBe(
      "sign-in",
    );
  });

  it("reads a failed who-am-I as no sign-in, so an unconnected channel still reaches setup", () => {
    expect(bootGate(input({ session: NO_SIGN_IN, setup: notConnected })).kind).toBe("setup");
  });

  it("waits on both probes before deciding anything else", () => {
    expect(bootGate(input({ session: null })).kind).toBe("starting");
    expect(bootGate(input({ setup: null })).kind).toBe("starting");
  });

  it("lets a lost session outrank the Starting wait", () => {
    expect(bootGate(input({ session: null, setup: null, sessionLost: true })).kind).toBe("sign-in");
  });

  it("asks for sign-in when the deployment needs it and nobody is signed in", () => {
    expect(bootGate(input({ session: signedOut })).kind).toBe("sign-in");
  });

  it("opens the fill page behind sign-in but ahead of the setup gate", () => {
    expect(bootGate(input({ pathname: "/fill", setup: notConnected })).kind).toBe("fill");
    expect(bootGate(input({ pathname: "/fill", session: signedOut })).kind).toBe("sign-in");
  });

  it("sends whoever can administer to setup, and a user to setup pending", () => {
    expect(bootGate(input({ setup: notConnected })).kind).toBe("setup");
    expect(bootGate(input({ setup: notConnected, session: admin })).kind).toBe("setup");
    expect(bootGate(input({ setup: notConnected, session: user })).kind).toBe("setup-pending");
  });

  it("assumes the channel is connected when the setup probe failed", () => {
    expect(bootGate(input({ setup: null, setupFailed: true })).kind).toBe("dashboard");
  });

  it("opens the dashboard otherwise", () => {
    expect(bootGate(input({ session: user })).kind).toBe("dashboard");
  });
});
