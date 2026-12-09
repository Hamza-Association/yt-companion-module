import { describeBroadcastState, type DashboardState } from "@app/shared";
import { Badge } from "@/components/ui/badge";
import { Bidi } from "@/components/bidi";
import { cn } from "@/lib/utils";
import { asOfLabel } from "../../lib/lastKnown.js";
import { airSuffix, nothingWillAirUrgent } from "../../lib/statusSummary.js";
import { AIR_LOOK, LastKnownIcon, TARGET_LOOK, TONE_TEXT, ToneIcon } from "./tone.js";

/**
 * The on-air tally: "LIVE" or "IDLE". The live colour is reserved for this and nothing else, so it
 * means one thing anywhere on the page (spec 3.2). While the state is only last known (`asOf`),
 * it keeps its word but not its colour, and says its time.
 */
export function OnAirTally({
  state,
  asOf = null,
  timed = true,
  className,
}: {
  state: DashboardState | null;
  asOf?: number | null;
  /** Whether the badge itself says the time; off where a banner beside it already does. */
  timed?: boolean;
  className?: string;
}) {
  if (!state) {
    return (
      <Badge variant="outline" className={cn("text-muted-foreground", className)}>
        Waiting…
      </Badge>
    );
  }
  const term = describeBroadcastState(state.status);
  const live = state.status.isLive && asOf == null;
  return (
    <Badge
      variant="outline"
      className={cn(
        "gap-1.5 font-semibold tracking-wide",
        live ? "border-transparent bg-live text-live-foreground" : "text-muted-foreground",
        className,
      )}
      aria-label={asOf == null ? term.label : `${term.label}, last known ${asOfLabel(asOf)}`}
    >
      {asOf == null ? (
        <span
          aria-hidden
          className={cn("size-1.5 rounded-full", live ? "animate-pulse bg-live-foreground" : "bg-muted-foreground/60")}
        />
      ) : (
        <LastKnownIcon className="size-3" />
      )}
      {term.badge}
      {asOf != null && timed && <span className="font-normal tracking-normal">· {asOfLabel(asOf)}</span>}
    </Badge>
  );
}

/** "If OBS starts: Will air · “title”". Compact enough for the header on every page. */
export function AirGlance({
  state,
  now,
  asOf = null,
  className,
}: {
  state: DashboardState;
  now: number;
  asOf?: number | null;
  className?: string;
}) {
  const air = state.air;
  // No answer yet: said, not left out, so the bar never looks as if the question did not apply.
  if (!air) {
    return (
      <div className={cn("flex min-w-0 items-center gap-1.5 rounded-md bg-muted/60 px-2 py-1 text-sm", className)}>
        <span className="shrink-0 text-muted-foreground">If OBS starts</span>
        <ToneIcon {...AIR_LOOK.unknown} />
        <span className="shrink-0 font-medium">Not known</span>
        {asOf != null && <AsOf at={asOf} />}
      </div>
    );
  }
  const look = AIR_LOOK[air.state];
  const known = asOf != null;
  // An alarm raised on a reading the dashboard cannot vouch for would be a guess in red.
  const urgent = !known && nothingWillAirUrgent(state, now) !== null;
  const suffix = airSuffix(state);
  return (
    <div
      className={cn(
        "flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-sm",
        urgent ? "bg-urgent text-urgent-foreground" : "bg-muted/60",
        className,
      )}
    >
      <span className={cn("shrink-0", urgent ? "text-urgent-foreground/85" : "text-muted-foreground")}>If OBS starts</span>
      {known ? (
        <LastKnownIcon />
      ) : (
        <ToneIcon icon={look.icon} tone={look.tone} className={urgent ? "text-urgent-foreground" : undefined} />
      )}
      <span
        className={cn(
          "shrink-0 font-medium",
          urgent ? "text-urgent-foreground" : known ? "text-foreground" : TONE_TEXT[look.tone === "muted" ? "neutral" : look.tone],
        )}
      >
        {air.label}
      </span>
      {air.title && (air.state === "on-air" || air.state === "will-air") && <GlanceTitle title={air.title} />}
      {suffix && (
        <span className={cn("shrink-0", urgent ? "text-urgent-foreground/85" : known ? "text-muted-foreground" : "text-warning")}>
          · {suffix}
        </span>
      )}
      {known && <AsOf at={asOf} />}
    </div>
  );
}

/** "Target: Best guess · “title”". */
export function TargetGlance({ state, asOf = null, className }: { state: DashboardState; asOf?: number | null; className?: string }) {
  const t = state.target;
  const look = TARGET_LOOK[t.state];
  return (
    <div className={cn("flex min-w-0 items-center gap-1.5 rounded-md bg-muted/60 px-2 py-1 text-sm", className)}>
      <span className="shrink-0 text-muted-foreground">Target</span>
      {asOf != null ? <LastKnownIcon /> : <ToneIcon icon={look.icon} tone={look.tone} />}
      <span className="shrink-0 font-medium">{t.label}</span>
      {t.title && <GlanceTitle title={t.title} />}
      {asOf != null && <AsOf at={asOf} />}
    </div>
  );
}

/** "· as of 03:34:47", kept whole while the title beside it gives way. */
export function AsOf({ at, className }: { at: number; className?: string }) {
  return <span className={cn("shrink-0 text-xs whitespace-nowrap text-muted-foreground", className)}>· {asOfLabel(at)}</span>;
}

/**
 * A title cut to fit, cut at its own end: the isolate truncates itself, so an Arabic title keeps
 * its first words and loses its last, with the ellipsis on its left.
 */
function GlanceTitle({ title }: { title: string }) {
  return (
    <>
      <span aria-hidden className="shrink-0 text-muted-foreground">
        ·
      </span>
      <Bidi className="min-w-0 truncate text-muted-foreground">{title}</Bidi>
    </>
  );
}
