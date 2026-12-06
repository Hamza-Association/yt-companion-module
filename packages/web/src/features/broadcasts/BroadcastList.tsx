import { useEffect, useId, useState } from "react";
import { Link } from "react-router";
import { CircleCheck, CircleHelp, ExternalLink, RefreshCw, TriangleAlert } from "lucide-react";
import { canCreateBroadcasts, type BroadcastListEntry } from "@app/shared";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Bidi } from "@/components/bidi";
import { cn } from "@/lib/utils";
import { api } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { useNow } from "../../hooks/use-now.js";
import { useAnnouncement } from "../../lib/announcer.js";
import {
  onlyKeyNote,
  pausedLines,
  pinName,
  privacyWord,
  rowAccessibleName,
  rowMarker,
  verdictTone,
  whenLabel,
  whereActionsLand,
} from "../../lib/broadcastList.js";
import { ensureBroadcasts, readBroadcasts, useBroadcasts } from "../../lib/broadcastStore.js";
import { messageOf } from "../../lib/flash.js";
import { isOutOfDate } from "../../lib/liveness.js";
import { RowActions } from "./RowActions.js";

/** Spec 4.2, exact. */
export const LEFTOVER_EXPLANATION =
  "On the key OBS pushes to, and this app did not make it. Usually YouTube Studio made it when its Stream tab was opened. If it starts on its own it can air instead of yours. Delete it here if it is not tonight's show.";

const AUTO = "__auto__";

/**
 * The broadcast list (spec 4.2), one component for Live (read-only, headed "What will air") and
 * Broadcasts (`manage`: Copy link, Edit, Delete on each). Both read the same session copy, so they
 * never disagree about which broadcast airs. The target can be picked from either: picking is not
 * destructive.
 */
export function BroadcastList({ manage = false }: { manage?: boolean }) {
  const d = useDashboard();
  const store = useBroadcasts();
  const now = useNow(30_000);
  const headingId = useId();
  const [pinning, setPinning] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [aftermath, setAftermath] = useState<string | null>(null);

  const apiKnown = d.apiKnown;
  const apiOn = d.apiEnabled;
  const pin = d.state?.targetPin ?? null;
  const riding = d.state ? !canCreateBroadcasts(d.state.liveEligibility) : false;
  const stale = isOutOfDate(d.liveness);

  // Read once per session, and nothing before the switch is known to be on.
  useEffect(() => {
    if (apiKnown && apiOn) ensureBroadcasts();
  }, [apiKnown, apiOn, store.attempted]);

  const firstRead = store.reading && !store.listing && !store.error;
  useAnnouncement(firstRead ? "Reading the channel…" : null, "polite");

  const choose = async (value: string) => {
    const entry = store.listing?.entries.find((e) => e.id === value) ?? null;
    if (value !== AUTO && !entry) return;
    setPinning(true);
    setPinError(null);
    setAftermath(null);
    try {
      await api.target.pin(entry ? entry.id : null, entry ? entry.title : null);
      // The choice shown comes from pushed state, so read it now rather than wait for the push.
      d.applyState(await api.state());
    } catch (err) {
      setPinError(messageOf(err));
    } finally {
      setPinning(false);
    }
  };

  const title = manage ? "Broadcasts" : "What will air";
  const description = manage
    ? "Every upcoming and live broadcast on the channel. Choose the one edits land on, or fix and clear them."
    : "Which broadcast starting the encoder airs, and which one edits land on.";

  const listing = store.listing;
  const entries = listing?.entries ?? [];
  const landing = listing ? whereActionsLand(entries, pin) : null;
  const tone = listing ? verdictTone(listing) : null;

  return (
    <Card aria-labelledby={headingId}>
      <CardHeader>
        <CardTitle>
          <h2 id={headingId} className="text-base font-semibold">
            {title}
          </h2>
        </CardTitle>
        <CardDescription className="grid gap-1">
          <span>{description}</span>
          {apiKnown && apiOn && (
            // Stated so nobody puts the list on a timer unknowingly (issue 057).
            <span className="text-xs">
              {listing ? (
                <>
                  Read on demand, never on a timer. The last read cost <span>{listing.quotaUnits} quota units</span>.
                </>
              ) : (
                "Read on demand, never on a timer. Each read costs about 3 quota units."
              )}
            </span>
          )}
        </CardDescription>
        {apiKnown && apiOn && (
          <CardAction>
            <Button size="sm" variant="outline" onClick={() => void readBroadcasts()} disabled={store.reading}>
              {store.reading ? <Spinner data-icon="inline-start" /> : <RefreshCw data-icon="inline-start" aria-hidden />}
              {store.reading ? "Reading…" : "Refresh list"}
            </Button>
          </CardAction>
        )}
      </CardHeader>

      <CardContent className="flex flex-col gap-4">
        {!apiKnown ? (
          <p className="text-sm text-muted-foreground">Waiting for the connection…</p>
        ) : !apiOn ? (
          <div className="grid gap-1 text-sm">
            {pausedLines(pin, manage).map((line) => (
              <p key={line} className="first:text-foreground text-muted-foreground">
                {line}
              </p>
            ))}
          </div>
        ) : firstRead ? (
          <ListSkeleton />
        ) : (
          <>
            {store.error && (
              <Alert variant="destructive" role={undefined}>
                <TriangleAlert aria-hidden />
                <AlertDescription className="text-destructive">{store.error}</AlertDescription>
              </Alert>
            )}

            {listing && tone && (
              <div
                className={cn(
                  "flex gap-2.5 rounded-lg border px-3.5 py-3 text-sm",
                  tone === "warning" ? "border-warning/50 bg-warning/5 dark:bg-warning/10" : "bg-muted/40",
                )}
              >
                {tone === "warning" ? (
                  <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
                ) : (
                  <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
                )}
                <div className="grid gap-1">
                  <p className="font-medium">
                    {listing.verdict}
                  </p>
                  {onlyKeyNote(listing) && <p className="text-muted-foreground">{onlyKeyNote(listing)}</p>}
                </div>
              </div>
            )}

            <div role="status" className="text-sm empty:hidden">
              {landing && <p className="font-medium text-foreground">{landing}</p>}
            </div>
            {aftermath && (
              <p role="status" className="text-sm font-medium">
                {aftermath}
              </p>
            )}
            {pinError && (
              <p className="text-sm text-destructive" role="alert">
                {pinError}
              </p>
            )}
            {manage && riding && (
              <p className="text-sm text-muted-foreground">
                YouTube will not let this channel change broadcasts, so editing is off. Make the change in
                YouTube Studio and this app will follow it.
              </p>
            )}

            <RadioGroup
              aria-label="Broadcast to target"
              value={pin ? pin.id : AUTO}
              onValueChange={(v) => void choose(v)}
              disabled={pinning}
              className="gap-2"
            >
              {stale && (
                <p className="text-xs text-warning">The choice marked here is the last one the app confirmed.</p>
              )}
              <AutoRow checked={!pin} />
              {entries.map((entry) => (
                <BroadcastRow
                  key={entry.id}
                  entry={entry}
                  contested={listing?.contested ?? false}
                  pinned={pin?.id === entry.id}
                  now={now}
                  manage={manage}
                  riding={riding}
                  onDeleted={setAftermath}
                />
              ))}
            </RadioGroup>

            {listing && entries.length === 0 && <EmptyList riding={riding} />}
            {pin && !entries.some((e) => e.id === pin.id) && listing && (
              <p className="text-xs text-muted-foreground">
                Pinned: <Bidi>{pinName(pin)}</Bidi> — not in this list.
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function AutoRow({ checked }: { checked: boolean }) {
  const id = useId();
  return (
    <div
      className={cn(
        "flex items-start gap-3 rounded-lg border p-3 transition-colors",
        checked ? "border-primary/60 bg-primary/5" : "hover:bg-muted/40",
      )}
    >
      <RadioGroupItem
        id={id}
        value={AUTO}
        aria-label="Choose automatically"
        aria-describedby={`${id}-d`}
        className="mt-0.5"
      />
      <label htmlFor={id} className="grid flex-1 cursor-pointer gap-0.5 text-sm">
        <span className="font-medium">Choose automatically</span>
        <span id={`${id}-d`} className="text-muted-foreground">
          Edits whichever broadcast is closest to going live.{" "}
          <span className="sr-only">Let the app rank the waiting broadcasts and edit the one closest to going live.</span>
        </span>
      </label>
    </div>
  );
}

function BroadcastRow({
  entry,
  contested,
  pinned,
  now,
  manage,
  riding,
  onDeleted,
}: {
  entry: BroadcastListEntry;
  contested: boolean;
  pinned: boolean;
  now: number;
  manage: boolean;
  riding: boolean;
  onDeleted: (aftermath: string | null) => void;
}) {
  const id = useId();
  const marker = rowMarker(entry, contested);
  const facts = [
    whenLabel(entry.scheduledStartTime, now),
    entry.boundStreamTitle ?? (entry.boundStreamId ? entry.boundStreamId : "No ingestion key"),
    entry.autoStart ? "Auto-start on" : "Auto-start off",
    privacyWord(entry.privacyStatus),
  ];
  return (
    <div
      className={cn(
        "grid gap-3 rounded-lg border p-3 transition-colors",
        pinned ? "border-primary/60 bg-primary/5" : !entry.isLive && "hover:bg-muted/40",
      )}
    >
      <div className="flex items-start gap-3">
        <RadioGroupItem
          id={id}
          value={entry.id}
          disabled={entry.isLive}
          aria-label={rowAccessibleName(entry, contested, pinned)}
          aria-describedby={`${id}-facts ${id}-reason`}
          className="mt-1"
        />
        <label htmlFor={id} className={cn("grid min-w-0 flex-1 gap-1.5 text-sm", !entry.isLive && "cursor-pointer")}>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Bidi className="min-w-0 text-[0.9375rem] leading-snug font-medium break-words">{entry.title}</Bidi>
            {pinned && <Badge variant="default">Target</Badge>}
            {marker && <MarkerBadge marker={marker} />}
            {entry.leftover && <Badge variant="outline" className="border-warning/60 text-warning">Not made here</Badge>}
          </span>
          <span id={`${id}-facts`} className="flex flex-wrap gap-x-1.5 text-muted-foreground">
            {facts.map((f, i) => (
              // The dot trails its fact, so a wrapped line never starts with one.
              <span key={i} className="whitespace-nowrap">
                {i === 1 ? <Bidi>{f}</Bidi> : f}
                {i < facts.length - 1 && <span aria-hidden className="pl-1.5">·</span>}
              </span>
            ))}
          </span>
          <span id={`${id}-reason`} className="text-foreground/80">
            {entry.isLive ? "On air — actions edit the live broadcast whatever is targeted. " : ""}
            {entry.reason}
          </span>
          <span className="font-mono text-xs text-muted-foreground">{entry.id}</span>
        </label>
      </div>
      {(entry.leftover || manage) && (
        <div className="flex flex-wrap items-center gap-2 pl-7">
          {entry.leftover && (
            <Popover>
              <PopoverTrigger asChild>
                <Button size="xs" variant="ghost" className="text-muted-foreground">
                  <CircleHelp data-icon="inline-start" aria-hidden />
                  Why “Not made here”?
                </Button>
              </PopoverTrigger>
              <PopoverContent className="text-sm" align="start">
                {LEFTOVER_EXPLANATION}
              </PopoverContent>
            </Popover>
          )}
          {manage && <RowActions entry={entry} riding={riding} onDeleted={onDeleted} />}
        </div>
      )}
    </div>
  );
}

function MarkerBadge({ marker }: { marker: NonNullable<ReturnType<typeof rowMarker>> }) {
  if (marker === "On air") return <Badge className="bg-live text-live-foreground">On air</Badge>;
  if (marker === "Competing")
    return (
      <Badge variant="outline" className="border-warning/60 text-warning">
        Competing
      </Badge>
    );
  return (
    <Badge variant="outline" className="border-success/50 text-success">
      Will air
    </Badge>
  );
}

function EmptyList({ riding }: { riding: boolean }) {
  return (
    <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed p-4 text-sm">
      <p className="font-medium">No upcoming or live broadcasts on the channel.</p>
      {riding ? (
        <>
          <p className="text-muted-foreground">
            YouTube will not let this app create broadcasts for this channel, so make one in YouTube Studio.
          </p>
          <Button size="sm" variant="outline" asChild>
            <a href="https://studio.youtube.com/" target="_blank" rel="noreferrer">
              Open YouTube Studio <ExternalLink data-icon="inline-end" aria-hidden />
            </a>
          </Button>
        </>
      ) : (
        <>
          <p className="text-muted-foreground">Prepare one in this app: it is created and bound to the encoder's key.</p>
          <Button size="sm" asChild>
            <Link to="/schedule">Prepare a broadcast</Link>
          </Button>
        </>
      )}
    </div>
  );
}

/** Stands in for the list the first time only; hidden from assistive technology (spec 8). */
function ListSkeleton() {
  return (
    <div aria-hidden className="grid gap-2" data-testid="list-skeleton">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex gap-3 rounded-lg border p-3">
          <Skeleton className="size-4 rounded-full" />
          <div className="grid flex-1 gap-2">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-3 w-1/2" />
            <Skeleton className="h-3 w-5/6" />
          </div>
        </div>
      ))}
    </div>
  );
}
