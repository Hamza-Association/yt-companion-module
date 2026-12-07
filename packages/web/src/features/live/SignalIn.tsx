import { useRef, useState } from "react";
import { Activity } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Bidi } from "@/components/bidi";
import { cn } from "@/lib/utils";
import { api, type IngestionReadout } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { useNow } from "../../hooks/use-now.js";
import { useAnnouncement } from "../../lib/announcer.js";
import { messageOf } from "../../lib/flash.js";
import { asOfLabel } from "../../lib/lastKnown.js";
import { isOutOfDate } from "../../lib/liveness.js";
import { CHECK_HINT, SIGNAL_COST_NOTE, newerOf, readAgo } from "../../lib/signal.js";
import { INGESTION_LOOK, LastKnownIcon, TONE_TEXT, ToneIcon } from "../status/tone.js";

/**
 * Signal in (spec 4.8): is the encoder's video reaching YouTube on the key? A different question
 * from health (can the app reach YouTube) and from the audience view (what viewers see).
 */
export function SignalIn() {
  const d = useDashboard();
  const now = useNow(30_000);
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState<{
    readout: IngestionReadout | null;
    unavailable: string | null;
    /** The server's time on the push this check replaced, or null when there was none. */
    replaced: string | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pushed = d.state?.ingestion ?? null;
  const pushedRef = useRef(pushed);
  pushedRef.current = pushed;
  // An explanation from a check stands until a push genuinely newer than it arrives: one the server
  // read after the push the check replaced. Server times only, so a skewed browser clock cannot
  // hold an explanation up or let an old push through.
  const explanationStands =
    checked?.unavailable != null &&
    !(pushed && (checked.replaced === null || Date.parse(pushed.checkedAt) > Date.parse(checked.replaced)));
  const reading = explanationStands ? null : newerOf(pushed, checked?.readout ?? null);
  const firstCheck = checking && !reading && !explanationStands;
  useAnnouncement(firstCheck ? "Reading the ingestion key…" : null, "polite");

  const check = async () => {
    setChecking(true);
    setError(null);
    try {
      const report = await api.ingestion.read();
      setChecked({ readout: report.readout, unavailable: report.unavailable, replaced: pushedRef.current?.checkedAt ?? null });
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setChecking(false);
    }
  };

  const paused = d.apiKnown && !d.apiEnabled;
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 className="text-base font-semibold">Signal in</h2>
        </CardTitle>
        <CardDescription>Is the encoder's video reaching YouTube on the key?</CardDescription>
        <CardAction>
          {/* The hint is the button's description and its tooltip; the footer states the cost to everyone. */}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void check()}
                disabled={!d.apiKnown || paused || checking}
                aria-describedby="signal-check-hint"
              >
                {checking ? <Spinner data-icon="inline-start" /> : <Activity data-icon="inline-start" aria-hidden />}
                {checking ? "Checking…" : "Check now"}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" className="max-w-64">
              {CHECK_HINT}
            </TooltipContent>
          </Tooltip>
          <span id="signal-check-hint" className="sr-only">
            {CHECK_HINT}
          </span>
        </CardAction>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        {!d.apiKnown ? (
          <p className="text-muted-foreground">Waiting for the connection…</p>
        ) : paused ? (
          <p className="text-muted-foreground">
            The YouTube API is switched off, so nothing is being read. Turn it back on under Status to check the signal.
          </p>
        ) : error ? (
          <p className="text-destructive">{error}</p>
        ) : explanationStands ? (
          <p>{checked?.unavailable}</p>
        ) : reading ? (
          <Reading reading={reading} now={now} stale={isOutOfDate(d.liveness) && reading === pushed} />
        ) : firstCheck ? (
          <div aria-hidden className="grid gap-2">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        ) : (
          <p className="text-muted-foreground">
            Nothing read yet. This fills itself in while a broadcast is live or a title is waiting to land — check now for
            an answer before then.
          </p>
        )}
      </CardContent>
      <CardFooter className="text-xs text-muted-foreground">
        <p>{SIGNAL_COST_NOTE}</p>
      </CardFooter>
    </Card>
  );
}

/**
 * One reading. While contact with the app is lost, the reading pushed before it keeps its words but
 * not its colour: one neutral icon, and the time it was read (the same rule as the Status panel).
 */
function Reading({ reading, now, stale }: { reading: IngestionReadout; now: number; stale: boolean }) {
  const look = INGESTION_LOOK[reading.state];
  const readAt = Date.parse(reading.checkedAt);
  return (
    <div className="grid gap-2">
      <p
        className={cn(
          "flex items-center gap-2 text-base font-semibold",
          stale ? "text-foreground" : TONE_TEXT[look.tone === "muted" ? "neutral" : look.tone],
        )}
      >
        {stale ? <LastKnownIcon className="size-5" /> : <ToneIcon {...look} className="size-5" />}
        {reading.label}
      </p>
      <p>{reading.meaning}</p>
      {reading.state !== "receiving" && <p className="font-medium">{reading.remedy}</p>}
      {reading.issues.length > 0 && (
        <ul className="grid gap-1 rounded-md bg-muted px-3 py-2">
          {reading.issues.map((issue, i) => (
            <li key={i}>
              {issue.severity && <span className="font-medium capitalize">{issue.severity}: </span>}
              {issue.description ?? issue.reason}
            </li>
          ))}
        </ul>
      )}
      <p className="text-muted-foreground">
        <Bidi>{reading.streamTitle ?? reading.streamId}</Bidi> · {readAgo(reading.checkedAt, now)}
        {stale && <span> · last known{Number.isNaN(readAt) ? "" : `, ${asOfLabel(readAt)}`}</span>}
      </p>
    </div>
  );
}
