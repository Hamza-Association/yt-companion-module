import { describeBroadcastState, type DashboardState } from "@app/shared";
import { Badge } from "@/components/ui/badge";
import { Bidi } from "@/components/bidi";
import { cn } from "@/lib/utils";
import { airSuffix, nothingWillAirUrgent } from "../../lib/statusSummary.js";
import { AIR_LOOK, TARGET_LOOK, TONE_TEXT, ToneIcon } from "./tone.js";

/**
 * The on-air tally: "LIVE" or "IDLE". The live colour is reserved for this and nothing else, so it
 * means one thing anywhere on the page (spec 3.2).
 */
export function OnAirTally({ state, className }: { state: DashboardState | null; className?: string }) {
  if (!state) {
    return (
      <Badge variant="outline" className={cn("text-muted-foreground", className)}>
        Waiting…
      </Badge>
    );
  }
  const term = describeBroadcastState(state.status);
  const live = state.status.isLive;
  return (
    <Badge
      variant="outline"
      className={cn(
        "gap-1.5 font-semibold tracking-wide",
        live ? "border-transparent bg-live text-live-foreground" : "text-muted-foreground",
        className,
      )}
      aria-label={term.label}
    >
      <span
        aria-hidden
        className={cn("size-1.5 rounded-full", live ? "animate-pulse bg-live-foreground" : "bg-muted-foreground/60")}
      />
      {term.badge}
    </Badge>
  );
}

/** "If OBS starts: Will air · “title”". Compact enough for the header on every page. */
export function AirGlance({ state, now, className }: { state: DashboardState; now: number; className?: string }) {
  const air = state.air;
  if (!air) return null;
  const look = AIR_LOOK[air.state];
  const urgent = nothingWillAirUrgent(state, now) !== null;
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
      <ToneIcon icon={look.icon} tone={look.tone} className={urgent ? "text-urgent-foreground" : undefined} />
      <span className={cn("shrink-0 font-medium", urgent ? "text-urgent-foreground" : TONE_TEXT[look.tone === "muted" ? "neutral" : look.tone])}>
        {air.label}
      </span>
      {air.title && (air.state === "on-air" || air.state === "will-air") && <GlanceTitle title={air.title} />}
      {suffix && <span className={cn("shrink-0", urgent ? "text-urgent-foreground/85" : "text-warning")}>· {suffix}</span>}
    </div>
  );
}

/** "Target: Best guess · “title”". */
export function TargetGlance({ state, className }: { state: DashboardState; className?: string }) {
  const t = state.target;
  const look = TARGET_LOOK[t.state];
  return (
    <div className={cn("flex min-w-0 items-center gap-1.5 rounded-md bg-muted/60 px-2 py-1 text-sm", className)}>
      <span className="shrink-0 text-muted-foreground">Target</span>
      <ToneIcon icon={look.icon} tone={look.tone} />
      <span className="shrink-0 font-medium">{t.label}</span>
      {t.title && <GlanceTitle title={t.title} />}
    </div>
  );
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
