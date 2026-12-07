import { Navigate, createBrowserRouter } from "react-router";
import { RouteError } from "./RouteError.js";
import { AppShell } from "./shell/AppShell.js";
import { LivePage } from "../pages/LivePage.js";

/**
 * The dashboard's pages (spec 3.1). `NAV_PAGES` lists the same paths for the page list; a test
 * holds the two together. Unknown paths go to Live, replacing the bad URL.
 *
 * Live is in the first bundle: it is the page opened during a show. Every other page is its own
 * chunk, loaded on the way there through the router's `lazy` (reactrouter.com, "Lazy loading"),
 * so the first load carries no form, calendar or settings code. A page whose chunk cannot be
 * loaded (the app was updated under an open tab) reaches the root's error element, with Reload.
 */
export const router = createBrowserRouter([
  {
    path: "/",
    element: <AppShell />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <LivePage /> },
      { path: "presets", lazy: { Component: async () => (await import("../pages/PresetsPage.js")).PresetsPage } },
      { path: "schedule", lazy: { Component: async () => (await import("../pages/SchedulePage.js")).SchedulePage } },
      { path: "broadcasts", lazy: { Component: async () => (await import("../pages/BroadcastsPage.js")).BroadcastsPage } },
      { path: "activity", lazy: { Component: async () => (await import("../pages/ActivityPage.js")).ActivityPage } },
      { path: "settings", lazy: { Component: async () => (await import("../pages/SettingsPage.js")).SettingsPage } },
      { path: "*", element: <Navigate to="/" replace /> },
    ],
  },
]);
