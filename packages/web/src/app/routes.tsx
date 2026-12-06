import { Navigate, createBrowserRouter } from "react-router";
import { AppShell } from "./shell/AppShell.js";
import { LivePage } from "../pages/LivePage.js";
import { BroadcastsPage } from "../pages/BroadcastsPage.js";
import { PendingPage } from "../pages/PendingPage.js";

/**
 * The dashboard's pages (spec 3.1). `NAV_PAGES` lists the same paths for the page list; a test
 * holds the two together. Unknown paths go to Live, replacing the bad URL.
 */
export const router = createBrowserRouter([
  {
    path: "/",
    element: <AppShell />,
    children: [
      { index: true, element: <LivePage /> },
      { path: "presets", element: <PendingPage /> },
      { path: "schedule", element: <PendingPage /> },
      { path: "broadcasts", element: <BroadcastsPage /> },
      { path: "activity", element: <PendingPage /> },
      { path: "settings", element: <PendingPage /> },
      { path: "*", element: <Navigate to="/" replace /> },
    ],
  },
]);
