import { Construction } from "lucide-react";
import { useLocation } from "react-router";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { NAV_PAGES } from "../lib/nav.js";

/** Interim: the pages rebuilt at the second checkpoint (Presets, Schedule, Activity, Settings). */
export function PendingPage() {
  const { pathname } = useLocation();
  const page = NAV_PAGES.find((p) => p.path === pathname);
  return (
    <Empty className="border border-dashed">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Construction aria-hidden />
        </EmptyMedia>
        <EmptyTitle>{page?.label ?? "This page"} is being rebuilt</EmptyTitle>
        <EmptyDescription>{page?.hint}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
