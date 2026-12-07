import { Suspense, lazy } from "react";
import { Spinner } from "@/components/ui/spinner";
import type { SessionInfo, SetupStatus } from "../api.js";
import { parseFillRoute } from "../lib/fillRoute.js";
import { GateFrame } from "./GateFrame.js";
import type { Gate } from "./gate.js";

export { GateFrame } from "./GateFrame.js";

/** The wait for the two boot probes (spec 2.1, gate 2). */
export function StartingScreen() {
  return (
    <GateFrame>
      <p className="flex items-center justify-center gap-2 text-sm text-muted-foreground" role="status">
        <Spinner role={undefined} aria-hidden /> Starting…
      </p>
    </GateFrame>
  );
}

// Each screen is its own chunk: most loads never show any of them, and the dashboard's first load
// should not carry their forms (react.dev, `lazy`).
const SignInScreen = lazy(async () => ({ default: (await import("../features/auth/SignInScreen.js")).SignInScreen }));
const InviteScreen = lazy(async () => ({ default: (await import("../features/auth/InviteScreen.js")).InviteScreen }));
const SetupScreen = lazy(async () => ({ default: (await import("../features/setup/SetupScreen.js")).SetupScreen }));
const SetupPendingScreen = lazy(async () => ({
  default: (await import("../features/setup/SetupPendingScreen.js")).SetupPendingScreen,
}));
const FillPage = lazy(async () => ({ default: (await import("../features/fill/FillPage.js")).FillPage }));

export type ScreenGate = Exclude<Gate, { kind: "starting" } | { kind: "dashboard" }>;

/** The screen for every gate that is not the dashboard (spec 2.1), outside the dashboard shell. */
export function GateScreen({
  gate,
  session,
  setup,
  sessionLost,
  onSetupReady,
}: {
  gate: ScreenGate;
  session: SessionInfo;
  setup: SetupStatus | null;
  sessionLost: boolean;
  onSetupReady: (status: SetupStatus) => void;
}) {
  return (
    <Suspense fallback={<LoadingScreen />}>
      {gate.kind === "invite" && <InviteScreen token={gate.token} />}
      {gate.kind === "sign-in" && <SignInScreen sessionLost={sessionLost} />}
      {gate.kind === "fill" && <FillPage route={parseFillRoute(window.location)} />}
      {gate.kind === "setup" && <SetupScreen status={setup} session={session} onReady={onSetupReady} />}
      {gate.kind === "setup-pending" && <SetupPendingScreen session={session} />}
    </Suspense>
  );
}

/** While a screen's chunk loads: the frame, so nothing jumps when it arrives. */
function LoadingScreen() {
  return (
    <GateFrame>
      <p className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
        <Spinner role={undefined} aria-hidden /> Loading…
      </p>
    </GateFrame>
  );
}
