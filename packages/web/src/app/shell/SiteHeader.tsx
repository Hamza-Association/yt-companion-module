import { useLocation } from "react-router";
import { PanelRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { NAV_PAGES } from "../../lib/nav.js";
import { isOutOfDate } from "../../lib/liveness.js";
import { airAsOf, stateAsOf } from "../../lib/lastKnown.js";
import { useNow } from "../../hooks/use-now.js";
import { useDashboard } from "../dashboard.js";
import { AirGlance, OnAirTally, TargetGlance } from "../../features/status/readouts.js";
import { StatusPanel } from "../../features/status/StatusPanel.js";
import { ModeToggle } from "./ModeToggle.js";

/**
 * The bar above every page: the page's name, and the three facts an operator checks at a glance —
 * on air or not, what starting OBS would air, and where a press lands. On a wide screen the full
 * status sits beside the page instead; here it opens in a sheet.
 */
export function SiteHeader() {
  const d = useDashboard();
  const now = useNow(15_000);
  const { pathname } = useLocation();
  const page = NAV_PAGES.find((p) => (p.path === "/" ? pathname === "/" : pathname.startsWith(p.path)));
  const stale = isOutOfDate(d.liveness);
  const asOf = stateAsOf(d.liveness);
  const airAt = d.state ? airAsOf(d.state, d.liveness) : null;

  // In the bar the two share one line and the titles give way; in their own row they may wrap.
  const glance = (inBar: boolean) =>
    d.state && (
      <div
        className={cn("flex min-w-0 items-center gap-2", inBar ? "flex-nowrap" : "flex-wrap")}
        aria-label={stale ? "At a glance — last known, may be out of date" : "At a glance"}
        role="group"
      >
        <AirGlance state={d.state} now={now} asOf={airAt} className={inBar ? "max-w-1/2 shrink-0" : "max-w-full"} />
        <TargetGlance state={d.state} asOf={asOf} className={inBar ? "shrink" : "max-w-full"} />
      </div>
    );

  return (
    <header className="sticky top-0 z-20 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
      <div className="flex h-14 items-center gap-2 px-4 lg:px-6">
        <SidebarTrigger className="-ml-1" />
        <Separator orientation="vertical" className="mx-1 data-[orientation=vertical]:h-4" />
        <h1 className="shrink-0 text-base font-medium">{page?.label ?? "Live"}</h1>
        <OnAirTally state={d.state} asOf={asOf} className="ml-1" />
        {/* Mid-size screens: the glance fits in the bar. */}
        <div className="ml-2 hidden min-w-0 flex-1 lg:flex xl:hidden">{glance(true)}</div>
        <div className="ml-auto flex items-center gap-1">
          <Sheet>
            <SheetTrigger asChild>
              <Button variant="outline" size="sm" className="xl:hidden">
                <PanelRight data-icon="inline-start" aria-hidden />
                Status
              </Button>
            </SheetTrigger>
            <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-sm">
              <SheetHeader>
                <SheetTitle>Status</SheetTitle>
                <SheetDescription>What the app knows right now, and its controls.</SheetDescription>
              </SheetHeader>
              <StatusPanel className="px-4 pb-6" />
            </SheetContent>
          </Sheet>
          <ModeToggle />
        </div>
      </div>
      {/* Narrow screens: the glance gets its own row, so it is never behind a press. */}
      {d.state && <div className="border-t px-4 py-2 lg:hidden">{glance(false)}</div>}
    </header>
  );
}
