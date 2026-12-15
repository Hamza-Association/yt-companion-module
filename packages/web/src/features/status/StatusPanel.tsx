import { useId, useState } from "react";
import { ChevronDown, CircleDot, CirclePause, ExternalLink, Info, RefreshCw } from "lucide-react";
import { ACTION_GLOSSARY, type DashboardState } from "@app/shared";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Bidi, Quoted } from "@/components/bidi";
import { api } from "../../api.js";
import { flash, messageOf } from "../../lib/flash.js";
import { cn } from "@/lib/utils";
import { useDashboard } from "../../app/dashboard.js";
import { useNow } from "../../hooks/use-now.js";
import { explainHealth } from "../../lib/healthExplainer.js";
import { clockTime, isOutOfDate } from "../../lib/liveness.js";
import { airAsOf, asOfLabel, stateAsOf } from "../../lib/lastKnown.js";
import { QUOTA_LEVEL_WORD, airSuffix, nothingWillAirUrgent, quotaReadout } from "../../lib/statusSummary.js";
import { stamp } from "../../lib/broadcastList.js";
import { bindingLabel } from "../../lib/streamBinding.js";
import { ConfirmDialog } from "../settings/parts.js";
import { AIR_LOOK, HEALTH_LOOK, LastKnownIcon, TARGET_LOOK, TONE_TEXT, ToneIcon } from "./tone.js";
import { OnAirTally } from "./readouts.js";

/**
 * The persistent status summary (spec 3.2): beside every page on a wide screen, in a sheet on a
 * narrow one. Everything here but the API switch and Refresh comes from pushed state, so while
 * the dashboard cannot vouch for that state every heading says "last known".
 */
export function StatusPanel({ className }: { className?: string }) {
  const d = useDashboard();
  const stale = isOutOfDate(d.liveness);
  const asOf = stateAsOf(d.liveness);
  return (
    <div className={cn("flex flex-col gap-5 text-sm", className)}>
      {stale && (
        <p className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-foreground">
          Last known values{asOf != null ? `, ${asOfLabel(asOf)}` : ""}. Not confirmed recently.
        </p>
      )}
      {d.state ? (
        <Readouts state={d.state} asOf={asOf} airAt={airAsOf(d.state, d.liveness)} />
      ) : (
        <p className="text-muted-foreground">Not read yet…</p>
      )}
      <Separator />
      <Controls />
    </div>
  );
}

function Readouts({ state, asOf, airAt }: { state: DashboardState; asOf: number | null; airAt: number | null }) {
  const now = useNow();
  const air = state.air;
  // No alarm raised on a reading the dashboard cannot vouch for.
  const urgent = airAt == null && nothingWillAirUrgent(state, now) !== null;
  const health = explainHealth(state.health);
  const paused = state.apiEnabled === false;
  const quota = quotaReadout(state.quota.used, state.quota.limit);
  const suffix = airSuffix(state);

  return (
    <>
      {/* Idle names nothing: a title under "Idle" reads as if that broadcast were on air. */}
      <Readout label="On air" asOf={asOf}>
        {state.status.isLive ? (
          <>
            <OnAirTally state={state} asOf={asOf} timed={false} />
            <p className="mt-1.5">
              {state.status.title ? <Bidi className="block">{state.status.title}</Bidi> : "Title not read yet"}
            </p>
            <p className="mt-1 text-muted-foreground">
              Privacy: <span className="text-foreground">{privacyLabel(state.status.privacyStatus)}</span>
            </p>
          </>
        ) : (
          <p className="flex items-center gap-1.5 font-medium">
            <CircleDot aria-hidden className="size-4 text-muted-foreground" />
            Nothing on air
          </p>
        )}
      </Readout>

      {!air && (
        <Readout label="If OBS starts" asOf={airAt} bannerAt={asOf}>
          {/* Paused, the app stops reading the channel, so there is no answer to wait for. */}
          {state.apiEnabled !== false ? (
            <>
              <p className="flex items-center gap-1.5 font-medium">
                <ToneIcon {...AIR_LOOK.unknown} />
                Not known
              </p>
              <p className="mt-1 text-muted-foreground">Not worked out yet.</p>
            </>
          ) : (
            <>
              <p className="flex items-center gap-1.5 font-medium">
                <ToneIcon icon={CirclePause} tone="muted" />
                Paused
              </p>
              <p className="mt-1 text-muted-foreground">{PAUSED_AIR}</p>
            </>
          )}
        </Readout>
      )}
      {air && (
        <Readout label="If OBS starts" asOf={airAt} bannerAt={asOf} explain={air.meaning}>
          <p className={cn("flex items-center gap-1.5 font-medium", urgent && "text-destructive")}>
            {airAt != null ? <LastKnownIcon /> : <ToneIcon {...AIR_LOOK[air.state]} />}
            <span
              className={
                airAt != null ? "text-foreground" : TONE_TEXT[AIR_LOOK[air.state].tone === "muted" ? "neutral" : AIR_LOOK[air.state].tone]
              }
            >
              {air.label}
            </span>
          </p>
          {air.title && (air.state === "on-air" || air.state === "will-air") && (
            <p className="mt-1">
              <Bidi className="block">{air.title}</Bidi>
            </p>
          )}
          {/* One of ours airs first and others on the key wait for later: said, not alarmed (QA of #121, UX 2). */}
          {air.state === "will-air" && air.later && air.later.length > 0 && <p className="mt-1 text-muted-foreground">{air.meaning}</p>}
          {suffix && <p className={cn("mt-1", airAt != null ? "text-muted-foreground" : "text-warning")}>{suffix}</p>}
        </Readout>
      )}

      <Readout label="Target" asOf={asOf} explain={state.target.state === "unknown" ? undefined : state.target.meaning}>
        <p className="flex items-center gap-1.5 font-medium">
          {asOf != null ? <LastKnownIcon /> : <ToneIcon {...TARGET_LOOK[state.target.state]} />}
          {state.target.label}
        </p>
        {state.target.title && (
          <p className="mt-1">
            <Bidi className="block">{state.target.title}</Bidi>
          </p>
        )}
        {/* "Not known yet" carries its advice in plain sight: wait before pressing anything that writes. */}
        {state.target.state === "unknown" && <p className="mt-1 text-muted-foreground">{state.target.meaning}</p>}
      </Readout>

      <Readout label="Prepared" asOf={asOf} explain={`${state.prepared.meaning} ${state.prepared.remedy}`}>
        <p className={cn("font-medium", state.prepared.keyColor === "Yellow" && asOf == null && "text-warning")}>
          {state.prepared.label}
        </p>
        {state.prepared.title && (
          <p className="mt-1">
            <Bidi className="block">{state.prepared.title}</Bidi>
          </p>
        )}
        {/* Which broadcast the encoder airs first, when it is not this one (tester report 4, item 3). */}
        {state.prepared.airsFirst && (
          <p className="mt-1 text-muted-foreground">
            {state.prepared.airsFirst.onAir ? "On air now:" : "Airs first when the encoder starts:"}{" "}
            <Bidi className="text-foreground">{state.prepared.airsFirst.title ?? state.prepared.airsFirst.id}</Bidi>
          </p>
        )}
        {state.prepared.scheduledStartTime && (
          <p className="mt-1 text-muted-foreground">Starts {stamp(state.prepared.scheduledStartTime)}</p>
        )}
        {state.prepared.watchUrl && (
          <a
            href={state.prepared.watchUrl}
            target="_blank"
            rel="noreferrer"
            className="mt-1 inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline"
          >
            Watch link <ExternalLink aria-hidden className="size-3.5" />
          </a>
        )}
      </Readout>

      {state.latch && <LatchLine latch={state.latch} />}

      {/* Paused, the app makes no YouTube calls, so "Healthy" would vouch for a link nobody is using. */}
      <Readout label="Health" asOf={asOf} explain={paused ? PAUSED_HEALTH : health.meaning} explainLabel="What this means">
        <p className="flex items-center gap-1.5 font-medium">
          {asOf != null ? <LastKnownIcon /> : paused ? <ToneIcon icon={CirclePause} tone="muted" /> : <ToneIcon {...HEALTH_LOOK[state.health]} />}
          {paused ? "Paused" : health.label}
        </p>
        {!paused && state.healthMessage && <p className="mt-1 text-muted-foreground">{state.healthMessage}</p>}
        {!paused && health.link && (
          <a href={health.link.href} className="mt-1 inline-block text-primary underline-offset-4 hover:underline">
            {health.link.label}
          </a>
        )}
      </Readout>

      <div className="grid grid-cols-2 gap-4">
        <Readout label="Pipeline" asOf={asOf}>
          <p className="flex items-center gap-1.5 font-medium">
            {state.busy && <Spinner aria-hidden className="size-3.5" />}
            {state.busy ? "Processing" : "Ready"}
          </p>
        </Readout>
        <Readout label="Quota today" asOf={asOf}>
          <p className="font-medium tabular-nums">{quota.text}</p>
        </Readout>
      </div>
      <div className="-mt-2">
        <Progress
          value={quota.pct}
          aria-label="Quota used today"
          className={cn(
            quota.level === "warning" && "[&>[data-slot=progress-indicator]]:bg-warning",
            quota.level === "critical" && "[&>[data-slot=progress-indicator]]:bg-destructive",
          )}
        />
        <p className={cn("mt-1.5 text-xs", quota.level === "normal" ? "text-muted-foreground" : TONE_TEXT[quota.level === "warning" ? "warn" : "danger"])}>
          {QUOTA_LEVEL_WORD[quota.level]} · {Math.round(quota.pct)}% used
        </p>
      </div>
    </>
  );
}

/**
 * The armed go-live latch, with a way to drop it (tester report 4, item 2). It used to live only
 * inside the server, and the only way to clear it was editing store.json.
 */
function LatchLine({ latch }: { latch: NonNullable<DashboardState["latch"]> }) {
  const { streams } = useDashboard();
  const key = latch.streamId ? bindingLabel(latch.streamId, streams) : null;
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const what = latch.title ? <Quoted>{latch.title}</Quoted> : "The last change";
  const disarm = async () => {
    setBusy(true);
    try {
      const { disarmed } = await api.latch.disarm();
      flash(disarmed ? "Disarmed. Nothing will be applied when a broadcast goes live." : "Nothing was waiting.");
      setAsking(false);
    } catch (err) {
      flash(messageOf(err), "err");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Readout label="Waiting for go-live" asOf={null} explain={LATCH_MEANING}>
      {/*
        Where the title is now, then what happens if YouTube airs another broadcast on its key:
        true for a broadcast a press created too, which is the one waiting (QA of #121, UX 4).
      */}
      <p>
        {what}
        {latch.privacyStatus ? ` (${privacyLabel(latch.privacyStatus)})` : ""} is{" "}
        {latch.targetTitle && latch.targetTitle !== latch.title ? (
          <>
            on <Quoted>{latch.targetTitle}</Quoted>
          </>
        ) : key ? (
          "on the broadcast waiting to air"
        ) : (
          "on the broadcast it was written to"
        )}
        .
      </p>
      {key ? (
        <p className="mt-1 text-muted-foreground">
          If YouTube airs a different broadcast on <Quoted>{key}</Quoted> instead, the app puts this title on that one
          too{latch.publicLeft ? ", but not public: make it public yourself once it is live" : ""}.
        </p>
      ) : (
        // No key known: the replay matches nothing (stateCache replaysOnto), so promise none.
        <p className="mt-1 text-muted-foreground">
          That broadcast is not on a stream key, so no other broadcast gets this title when one goes live.
        </p>
      )}
      <Button size="sm" variant="outline" className="mt-2" disabled={busy} onClick={() => setAsking(true)}>
        Disarm…
      </Button>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Disarm the waiting title?"
        consequence={
          <>
            {what} will not be applied when another broadcast goes live. Nothing is sent to YouTube, and the broadcast it
            is already on keeps it.
          </>
        }
        cancelLabel="Keep it"
        actionLabel="Disarm"
        busyLabel="Disarming…"
        busy={busy}
        destructive={false}
        onConfirm={() => void disarm()}
      />
    </Readout>
  );
}

const LATCH_MEANING =
  "A preset or update was written to a broadcast that is not on air yet. For six hours, if YouTube starts a different broadcast on the same stream key, the app puts the same title on that one too (never making it public). Disarm drops it; nothing is sent to YouTube.";

function Controls() {
  const d = useDashboard();
  const switchId = useId();
  const noteId = useId();
  const on = d.apiEnabled;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-3">
        <div className="grid gap-0.5">
          <label htmlFor={switchId} className="font-medium">
            YouTube API <span className="font-normal text-muted-foreground">· {on ? "Live" : "Paused"}</span>
          </label>
          <p id={noteId} className="text-muted-foreground">
            {on ? "Sending actions and reading status" : "Paused. Nothing is sent to YouTube."}
          </p>
        </div>
        <Switch
          id={switchId}
          checked={on}
          disabled={!d.apiKnown || d.apiPending}
          onCheckedChange={(next) => d.setApiEnabled(next)}
          aria-label={on ? "Pause YouTube API" : "Enable YouTube API"}
          aria-describedby={noteId}
          className="mt-0.5"
        />
      </div>

      <div className="grid gap-1.5">
        <Button
          variant="outline"
          onClick={() => void d.refreshFromYouTube()}
          disabled={!on || d.refreshing}
          aria-describedby={`${noteId}-refresh`}
        >
          {d.refreshing ? <Spinner data-icon="inline-start" /> : <RefreshCw data-icon="inline-start" aria-hidden />}
          {d.refreshing ? "Refreshing…" : ACTION_GLOSSARY.refreshState.label}
        </Button>
        <p id={`${noteId}-refresh`} className="text-xs text-muted-foreground">
          {on ? "Reads the title, status and privacy again" : "Turn the YouTube API on to refresh"}
        </p>
        <p className="text-xs text-muted-foreground">
          {d.state?.lastRefreshedAt
            ? `Last read ${clockTime(Date.parse(d.state.lastRefreshedAt))}`
            : "Not read yet…"}
        </p>
      </div>
    </div>
  );
}

/** The two readouts that turn on reading YouTube, while the switch is off (tester report 4, item 24). */
const PAUSED_AIR = "Not worked out while the YouTube API is paused.";
const PAUSED_HEALTH =
  "The YouTube API is paused, so the app is not calling YouTube and cannot say whether it can reach it. Turn the API on below to check.";

function privacyLabel(p: string | null): string {
  if (!p) return "—";
  return p.charAt(0).toUpperCase() + p.slice(1);
}

/**
 * One readout: a small heading, its value, and — when it has one — its meaning on request, as a
 * disclosure wired to the text it opens.
 */
function Readout({
  label,
  asOf,
  bannerAt,
  explain,
  explainLabel,
  children,
}: {
  label: string;
  /** While the value is only last known, the time it was true; else null. */
  asOf: number | null;
  /**
   * The time the banner above already gives, when there is one. The heading repeats a time only
   * when it differs, as "If OBS starts" does when the channel was last read before contact was lost.
   * Left out, the value's time is the banner's.
   */
  bannerAt?: number | null;
  explain?: string;
  explainLabel?: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const heading = (
    <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
      {label}
      {asOf != null && (
        <span className="ml-1 normal-case tracking-normal">
          · last known{bannerAt !== undefined && bannerAt !== asOf ? `, ${asOfLabel(asOf)}` : ""}
        </span>
      )}
    </h3>
  );
  if (!explain) {
    return (
      <section className="grid gap-1.5">
        {heading}
        <div>{children}</div>
      </section>
    );
  }
  return (
    <Collapsible open={open} onOpenChange={setOpen} asChild>
      <section className="grid gap-1.5">
        <div className="flex items-center justify-between gap-2">
          {heading}
          <CollapsibleTrigger asChild>
            <Button variant="ghost" size="xs" className="-my-1 text-muted-foreground">
              <Info data-icon="inline-start" aria-hidden />
              {explainLabel ?? "Explain"}
              <span className="sr-only"> “{label}”</span>
              <ChevronDown aria-hidden className={cn("transition-transform", open && "rotate-180")} />
            </Button>
          </CollapsibleTrigger>
        </div>
        <div>{children}</div>
        <CollapsibleContent>
          <p className="rounded-md bg-muted px-3 py-2 text-muted-foreground">{explain}</p>
        </CollapsibleContent>
      </section>
    </Collapsible>
  );
}

