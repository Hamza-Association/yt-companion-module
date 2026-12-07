import { useEffect, useRef } from "react";
import { Outlet, ScrollRestoration } from "react-router";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { announce } from "../../lib/announcer.js";
import { useDashboard } from "../dashboard.js";
import { Notices } from "../../features/notices/Notices.js";
import { StatusPanel } from "../../features/status/StatusPanel.js";
import { PresetFillHost } from "../../features/presets/PresetFillHost.js";
import { AppSidebar } from "./AppSidebar.js";
import { SiteHeader } from "./SiteHeader.js";
import { useConnectReturnToSettings } from "./useConnectReturnToSettings.js";

/**
 * The dashboard frame (spec 2.1 gate 6): the page list, the bar with the at-a-glance facts, the
 * notices, the page, and — on a wide screen — the full status beside it.
 */
export function AppShell() {
  useAirAnnouncements();
  useConnectReturnToSettings();
  return (
    <SidebarProvider>
      <AppSidebar />
      <SidebarInset>
        <SiteHeader />
        <div className="flex flex-1 items-start">
          <div className="flex min-w-0 flex-1 flex-col gap-4 p-4 lg:p-6">
            <Notices />
            <Outlet />
          </div>
          <aside
            aria-label="Status"
            className="sticky top-14 hidden max-h-[calc(100svh-3.5rem)] w-80 shrink-0 overflow-y-auto border-l px-5 py-5 xl:block"
          >
            <h2 className="mb-4 text-sm font-semibold">Status</h2>
            <StatusPanel />
          </aside>
        </div>
      </SidebarInset>
      <ScrollRestoration />
      <PresetFillHost />
    </SidebarProvider>
  );
}

/** "If OBS starts" is a status: announced politely when it changes, never on first arrival. */
function useAirAnnouncements() {
  const { state } = useDashboard();
  const label = state?.air?.label ?? null;
  const prev = useRef<string | null>(null);
  useEffect(() => {
    if (label && prev.current && label !== prev.current) announce(`If OBS starts: ${label}`, "polite");
    if (label) prev.current = label;
  }, [label]);
}
