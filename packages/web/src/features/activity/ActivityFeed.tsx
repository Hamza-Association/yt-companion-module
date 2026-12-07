import { useEffect, useId, useState } from "react";
import { CircleX, ExternalLink, Info, TriangleAlert, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { api, type LogEntry, type LogLevel } from "../../api.js";
import { useNow } from "../../hooks/use-now.js";
import { useAnnouncement } from "../../lib/announcer.js";
import {
  CATEGORY_LABEL,
  FEED_TEXT,
  LEVEL_LABEL,
  eventTime,
  feedState,
  filterEntries,
  filterOptions,
  needsGuide,
  reconcileEntries,
  type LogFilter,
} from "../../lib/logFeed.js";

/** How often the feed is read while the page is open and visible (spec 4.15). */
export const ACTIVITY_POLL_MS = 4000;

/**
 * The activity ring buffer, read every 4 s while the page is open and the tab visible, and at once
 * when it is shown again. An unchanged read keeps the same array, so an idle feed does not
 * re-render.
 */
export function useActivityFeed(intervalMs = ACTIVITY_POLL_MS) {
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [read, setRead] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    let inFlight = false;
    const poll = async () => {
      if (inFlight || document.visibilityState !== "visible") return;
      inFlight = true;
      try {
        const next = await api.logs();
        if (!live) return;
        setEntries((current) => reconcileEntries(current, next));
        setFailed(false);
        setRead(true);
      } catch {
        if (live) setFailed(true);
      } finally {
        inFlight = false;
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), intervalMs);
    const onShown = () => void poll();
    window.addEventListener("focus", onShown);
    document.addEventListener("visibilitychange", onShown);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener("focus", onShown);
      document.removeEventListener("visibilitychange", onShown);
    };
  }, [intervalMs]);

  return { entries, read, failed };
}

const LEVEL_LOOK: Record<LogLevel, { icon: LucideIcon; className: string }> = {
  info: { icon: Info, className: "text-muted-foreground" },
  warn: { icon: TriangleAlert, className: "text-warning" },
  error: { icon: CircleX, className: "text-destructive" },
};

/**
 * Activity (spec 4.15): what this app did, newest first. The last 200 events, held in memory until
 * the server restarts; separate from the audit log.
 */
export function ActivityFeed() {
  const id = useId();
  const now = useNow(60_000);
  const { entries, read, failed } = useActivityFeed();
  const [filter, setFilter] = useState<LogFilter>("all");
  const state = feedState({ read, error: failed, entries, filter });
  useAnnouncement(state === "first-read" ? FEED_TEXT["first-read"] : null, "polite");
  const shown = filterEntries(entries, filter);
  const options = filterOptions(entries, filter);

  return (
    <Card aria-labelledby={`${id}-heading`}>
      <CardHeader>
        <CardTitle>
          <h2 id={`${id}-heading`} className="text-base font-semibold">
            Activity
          </h2>
        </CardTitle>
        <CardDescription>
          What this app did, newest first. The last 200 events, kept until the app restarts. Updates every 4 seconds
          while this page is open.
        </CardDescription>
      </CardHeader>
      <CardContent className="gap-4">
        {entries.length > 0 && (
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            spacing={0}
            value={filter}
            onValueChange={(v) => v && setFilter(v as LogFilter)}
            aria-label="Show events"
            className="flex-wrap"
          >
            {options.map((o) => (
              <ToggleGroupItem key={o.value} value={o.value} className="px-3">
                {o.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}

        {failed && entries.length > 0 && (
          <p className="flex items-center gap-2 text-xs text-warning">
            <TriangleAlert aria-hidden className="size-3.5" />
            Could not reach the activity feed just now. These are the last events read.
          </p>
        )}

        {state === "first-read" ? (
          <div aria-hidden className="grid gap-3" data-testid="activity-skeleton">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="grid gap-2 border-b pb-3 last:border-0">
                <Skeleton className="h-3 w-40" />
                <Skeleton className="h-4 w-3/4" />
              </div>
            ))}
          </div>
        ) : state === "list" ? (
          <ol className="grid" aria-labelledby={`${id}-heading`}>
            {shown.map((entry, i) => (
              <EventRow key={`${entry.ts}-${i}`} entry={entry} now={now} />
            ))}
          </ol>
        ) : (
          <p className={cn("text-sm", state === "failed" ? "text-destructive" : "text-muted-foreground")}>
            {FEED_TEXT[state]}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function EventRow({ entry, now }: { entry: LogEntry; now: number }) {
  const look = LEVEL_LOOK[entry.level];
  const Icon = look.icon;
  return (
    <li className="grid gap-1.5 border-b py-3 first:pt-0 last:border-0 last:pb-0 sm:grid-cols-[8.75rem_minmax(0,1fr)] sm:gap-4">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs sm:flex-col sm:items-start sm:gap-1">
        <time dateTime={entry.ts} className="text-muted-foreground tabular-nums">
          {eventTime(entry.ts, now)}
        </time>
        <span className="flex items-center gap-2">
          <span className={cn("flex items-center gap-1 font-medium", look.className)}>
            <Icon aria-hidden className="size-3.5" />
            {LEVEL_LABEL[entry.level]}
          </span>
          <Badge variant="outline" className="h-5 px-1.5 text-[0.6875rem] font-normal">
            {CATEGORY_LABEL[entry.category]}
          </Badge>
        </span>
      </div>
      <div className="grid gap-1 text-sm">
        <p dir="auto" className="break-words">
          {entry.message}
        </p>
        {needsGuide(entry.category) && (
          <a
            href="/guide"
            target="_blank"
            rel="noreferrer"
            className="flex w-fit items-center gap-1 text-xs font-medium text-primary underline-offset-4 hover:underline"
          >
            How to fix
            <ExternalLink aria-hidden className="size-3" />
          </a>
        )}
      </div>
    </li>
  );
}
