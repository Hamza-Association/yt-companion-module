import { useEffect, useState } from "react";
import { RouterProvider } from "react-router/dom";
import { api, onSessionLost, type SessionInfo, type SetupStatus } from "../api.js";
import { DashboardProvider } from "../app/dashboard.js";
import { router } from "../app/routes.js";
import { NO_SIGN_IN, bootGate } from "./gate.js";
import { GateScreen, StartingScreen } from "./screens.js";

/**
 * Runs the boot gates (spec 2.1) and hands over to the dashboard once none applies.
 */
export function Boot() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [setup, setSetup] = useState<SetupStatus | null>(null);
  const [setupFailed, setSetupFailed] = useState(false);
  const [sessionLost, setSessionLost] = useState(false);

  useEffect(() => onSessionLost(() => setSessionLost(true)), []);

  useEffect(() => {
    api.auth.me().then(setSession, () => setSession(NO_SIGN_IN));
    api.setup.status().then(setSetup, () => setSetupFailed(true));
  }, []);

  const gate = bootGate({
    pathname: location.pathname,
    search: location.search,
    session,
    setup,
    setupFailed,
    sessionLost,
  });

  switch (gate.kind) {
    case "starting":
      return <StartingScreen />;
    case "dashboard":
      return (
        <DashboardProvider session={session ?? NO_SIGN_IN} setup={setup}>
          <RouterProvider router={router} />
        </DashboardProvider>
      );
    default:
      return <GateScreen gate={gate} />;
  }
}
