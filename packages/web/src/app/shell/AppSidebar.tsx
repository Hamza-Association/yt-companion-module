import { useEffect, useState } from "react";
import { NavLink, useLocation } from "react-router";
import {
  Activity,
  BookOpen,
  CalendarPlus,
  ChevronsUpDown,
  LayoutGrid,
  ListVideo,
  LogOut,
  Radio,
  RadioTower,
  Settings,
  Sparkles,
  SquareTerminal,
  type LucideIcon,
} from "lucide-react";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { api } from "../../api.js";
import { NAV_PAGES } from "../../lib/nav.js";
import { isOutOfDate } from "../../lib/liveness.js";
import { cn } from "@/lib/utils";
import { flash, messageOf } from "../../lib/flash.js";
import { useDashboard } from "../dashboard.js";
import { WhatsNewDialog } from "../../features/updates/WhatsNewDialog.js";
import { markSeen, readLastSeen, shouldAnnounce } from "../../lib/whatsNew.js";

const ICONS: Record<string, LucideIcon> = {
  "/": Radio,
  "/presets": LayoutGrid,
  "/schedule": CalendarPlus,
  "/broadcasts": ListVideo,
  "/activity": Activity,
  "/settings": Settings,
};

/**
 * The page list (spec 3.1) with the product's identity above it and the account and version
 * below. The Live entry carries the on-air tally, so going on air is noticed from any page.
 */
export function AppSidebar() {
  const d = useDashboard();
  const { pathname } = useLocation();
  const { isMobile, setOpenMobile } = useSidebar();
  const [whatsNew, setWhatsNew] = useState(false);
  const onAir = d.state?.status.isLive === true;
  const lastKnown = isOutOfDate(d.liveness);
  const version = d.appInfo?.version;

  // Opens by itself once after the running version changes, never on a fresh install (spec 4.17).
  useEffect(() => {
    if (!version) return;
    if (shouldAnnounce(version, readLastSeen())) setWhatsNew(true);
    markSeen(version);
  }, [version]);
  const account = d.session.authenticated ? d.session.account : null;

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <div className="flex items-center gap-2 p-1 group-data-[collapsible=icon]:p-0">
              <span className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
                <RadioTower className="size-4" aria-hidden />
              </span>
              <span className="grid flex-1 text-left text-sm leading-tight group-data-[collapsible=icon]:hidden">
                <span className="truncate font-semibold">Broadcast Control</span>
                <span className="truncate text-xs text-muted-foreground">Companion → YouTube Live</span>
              </span>
            </div>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        <nav aria-label="Dashboard sections">
          <SidebarGroup>
            <SidebarGroupContent>
              <SidebarMenu>
                {NAV_PAGES.map((page) => {
                  const Icon = ICONS[page.path] ?? Radio;
                  // Live is current only on "/" itself, never on every path under it.
                  const active = page.path === "/" ? pathname === "/" : pathname.startsWith(page.path);
                  return (
                    <SidebarMenuItem key={page.path}>
                      <SidebarMenuButton
                        asChild
                        isActive={active}
                        tooltip={{ children: `${page.label} — ${page.hint}`, hidden: isMobile }}
                      >
                        <NavLink
                          to={page.path}
                          end={page.path === "/"}
                          aria-current={active ? "page" : undefined}
                          onClick={() => isMobile && setOpenMobile(false)}
                        >
                          <Icon aria-hidden />
                          <span>{page.label}</span>
                          <span className="sr-only">: {page.hint}</span>
                        </NavLink>
                      </SidebarMenuButton>
                      {page.path === "/" && onAir && (
                        // Last known only while contact is lost: the word stays, the live colour goes.
                        <SidebarMenuBadge
                          className={cn(
                            "font-semibold",
                            lastKnown ? "border border-border text-muted-foreground" : "bg-live text-live-foreground",
                          )}
                        >
                          LIVE{lastKnown && <span className="sr-only"> (last known)</span>}
                        </SidebarMenuBadge>
                      )}
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </nav>

        <SidebarGroup className="mt-auto">
          <SidebarGroupLabel>Help</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton asChild size="sm" tooltip="Operator manual & Companion setup">
                  <a href="/guide" target="_blank" rel="noreferrer">
                    <BookOpen aria-hidden />
                    <span>Operator manual & Companion setup</span>
                    <span className="sr-only"> (opens in a new tab)</span>
                  </a>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton asChild size="sm" tooltip="API console">
                  <a href="/docs" target="_blank" rel="noreferrer">
                    <SquareTerminal aria-hidden />
                    <span>API console</span>
                    <span className="sr-only"> (opens in a new tab)</span>
                  </a>
                </SidebarMenuButton>
              </SidebarMenuItem>
              {d.appInfo?.version && (
                <SidebarMenuItem>
                  <SidebarMenuButton size="sm" tooltip="What's new in this version" onClick={() => setWhatsNew(true)}>
                    <Sparkles aria-hidden />
                    <span>
                      v{d.appInfo.version.replace(/^v/, "")}
                      <span className="sr-only"> — What's new in this version</span>
                    </span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              )}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      {account && (
        <SidebarFooter>
          <SidebarMenu>
            <SidebarMenuItem>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <SidebarMenuButton size="lg" className="data-[state=open]:bg-sidebar-accent">
                    <span className="flex size-8 items-center justify-center rounded-lg bg-muted text-xs font-semibold uppercase">
                      {account.name.slice(0, 2)}
                    </span>
                    <span className="grid flex-1 text-left text-sm leading-tight">
                      <span className="truncate font-medium" dir="auto">
                        {account.name}
                      </span>
                      <span className="truncate text-xs text-muted-foreground capitalize">{account.role}</span>
                    </span>
                    <ChevronsUpDown className="ml-auto size-4" aria-hidden />
                  </SidebarMenuButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent side={isMobile ? "bottom" : "right"} align="end" className="min-w-56">
                  <DropdownMenuLabel className="font-normal">
                    Signed in as <span dir="auto" className="font-medium">{account.name}</span>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() =>
                      api.auth.logout().then(
                        () => location.reload(),
                        (err: unknown) => flash(messageOf(err), "err"),
                      )
                    }
                  >
                    <LogOut aria-hidden />
                    Sign out
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
      )}
      <SidebarRail />
      <WhatsNewDialog open={whatsNew} onOpenChange={setWhatsNew} appInfo={d.appInfo} mode="running" />
    </Sidebar>
  );
}
