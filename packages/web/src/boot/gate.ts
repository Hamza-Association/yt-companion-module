import type { SessionInfo, SetupStatus } from "../api.js";
import { canAdminister, showLogin } from "../lib/session.js";

/**
 * Which screen the page opens on (spec 2.1). The same bundle serves every path, and the first
 * gate that applies wins.
 */
export type Gate =
  | { kind: "invite"; token: string }
  | { kind: "starting" }
  | { kind: "sign-in" }
  | { kind: "fill" }
  | { kind: "setup" }
  | { kind: "setup-pending" }
  | { kind: "dashboard" };

export interface GateInput {
  pathname: string;
  search: string;
  /** Who am I; null until the probe has answered. A failed probe arrives as {@link NO_SIGN_IN}. */
  session: SessionInfo | null;
  /** Is the channel connected; null until the probe has answered. */
  setup: SetupStatus | null;
  /** True when the setup probe failed: assume connected, and let the dashboard report the error. */
  setupFailed: boolean;
  /** Any guarded request answered 401, at boot or later. Outranks "Starting". */
  sessionLost: boolean;
}

/** What a failed who-am-I is read as: a deployment without sign-in. */
export const NO_SIGN_IN: SessionInfo = {
  authRequired: false,
  authenticated: false,
  account: null,
  expiringSoon: false,
  absoluteExpiresAt: null,
};

export function bootGate(input: GateInput): Gate {
  if (input.pathname === "/invite") {
    const token = new URLSearchParams(input.search).get("token");
    if (token) return { kind: "invite", token };
  }
  if (input.sessionLost) return { kind: "sign-in" };
  const setupKnown = input.setup !== null || input.setupFailed;
  if (input.session === null || !setupKnown) return { kind: "starting" };
  if (showLogin(input.session)) return { kind: "sign-in" };
  if (input.pathname === "/fill") return { kind: "fill" };
  const connected = input.setupFailed || input.setup?.configured !== false;
  if (!connected) return canAdminister(input.session) ? { kind: "setup" } : { kind: "setup-pending" };
  return { kind: "dashboard" };
}
