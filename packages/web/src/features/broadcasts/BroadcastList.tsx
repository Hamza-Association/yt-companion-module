import { useEffect, useId, useState } from "react";
import { Link } from "react-router";
import { ChevronDown, CircleCheck, ExternalLink, RefreshCw, TriangleAlert } from "lucide-react";
import { canCreateBroadcasts, type BroadcastListEntry, type BroadcastListing, type DashboardState } from "@app/shared";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Bidi } from "@/components/bidi";
import { cn } from "@/lib/utils";
import { api } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { useNow } from "../../hooks/use-now.js";
import { useAnnouncement } from "../../lib/announcer.js";
import {
  liveRowReason,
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
import { clockTime, isOutOfDate } from "../../lib/liveness.js";
import { asOfLabel, verdictAsOf } from "../../lib/lastKnown.js";
import { STUDIO_HOME } from "../../lib/watch.js";
import {
  CHANGES_REFUSED_NOTE,
  RIDING_CAN_CHANGE,
  RIDING_EMPTY,
  changesRefused,
  leftoverExplanation,
} from "../../lib/studioCopy.js";
import { LastKnownIcon } from "../status/tone.js";
import { RowActions } from "./RowActions.js";


const AUTO = "__auto__";

/**
 * The broadcast list (spec 4.2) in two parts that read one session copy, so they never disagree:
 * the verdict ("what will air") and the rows (where edits land). Live shows them apart — the
 * verdict first, the on-air actions and the signal next, the rows last — so the controls used
 * during a show are not below a long list on a phone. Broadcasts shows both in one card, with
 * Copy link, Edit and Delete on each row.
 */
function useBroadcastList() {
  const d = useDashboard();
  const store = useBroadcasts();
  const apiKnown = d.apiKnown;
  const apiOn = d.apiEnabled;

  // Read once per session, and nothing before the switch is known to be on.
  useEffect(() => {
    if (apiKnown && apiOn) ensureBroadcasts();
  }, [apiKnown, apiOn, store.attempted]);

  const pin = d.state?.targetPin ?? null;
  return {
    store,
    listing: store.listing,
    entries: store.listing?.entries ?? [],
    pin,
    apiKnown,
    apiOn,
    ready: apiKnown && apiOn,
    firstRead: store.reading && !store.listing && !store.error,
    riding: d.state ? !canCreateBroadcasts(d.state.liveEligibility) : false,
    /** Riding for a reason that refuses this app's Edit and Delete too (YouTube's live errors page). */
    locked: d.state ? changesRefused(d.state.liveEligibility) : false,
    stale: isOutOfDate(d.liveness),
    /** While contact is lost, when the verdict shown was read; else null. */
    verdictAt: verdictAsOf(store.readAt, d.liveness),
    /** When the channel was last read, shown always: the list is read on demand, never on a timer. */
    readAt: store.readAt,
    /**
     * The pushed state refreshed after this list was read and its "what airs" answer differs: the
     * channel changed since, so the verdict is out of date until the list is read again.
     */
    movedOn: stateMovedOn(store.listing, d.state),
  };
}

/**
 * Whether the dashboard state is the newer answer and says something else airs. Decided on the
 * server's clock alone (the state's refresh time against the list's read time): a state refreshed
 * before the list was read is the older answer, and the list is not called out of date by it.
 * Not known (either time missing or unreadable) is not "out of date".
 */
export function stateMovedOn(listing: BroadcastListing | null, state: DashboardState | null): boolean {
  if (!listing || !state?.air || !state.lastRefreshedAt) return false;
  const refreshed = Date.parse(state.lastRefreshedAt);
  const read = Date.parse(listing.readAt);
  if (!Number.isFinite(refreshed) || !Number.isFinite(read) || refreshed <= read) return false;
  return listing.air.state !== state.air.state;
}

type ListModel = ReturnType<typeof useBroadcastList>;

const COST_NOTE = (listing: BroadcastListing | null) =>
  // Stated so nobody puts the list on a timer unknowingly (issue 057).
  listing ? (
    <>
      Read on demand, never on a timer. The last read cost <span>{listing.quotaUnits} quota units</span>.
    </>
  ) : (
    "Read on demand, never on a timer. Each read costs about 3 quota units."
  );

function RefreshButton({ m }: { m: ListModel }) {
  return (
    <Button size="sm" variant="outline" onClick={() => void readBroadcasts()} disabled={m.store.reading}>
      {m.store.reading ? <Spinner data-icon="inline-start" /> : <RefreshCw data-icon="inline-start" aria-hidden />}
      {m.store.reading ? "Reading…" : "Refresh list"}
    </Button>
  );
}

/** Live, first: which broadcast airs if the encoder starts, and where a press lands. */
export function WhatWillAir() {
  const m = useBroadcastList();
  const headingId = useId();
  useAnnouncement(m.firstRead ? "Reading the channel…" : null, "polite");
  return (
    <Card aria-labelledby={headingId} className="gap-4">
      <CardHeader>
        <CardTitle>
          <h2 id={headingId} className="text-base font-semibold">
            What will air
          </h2>
        </CardTitle>
        <CardDescription className="text-xs">{m.ready ? COST_NOTE(m.listing) : null}</CardDescription>
        {m.ready && (
          <CardAction>
            <RefreshButton m={m} />
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <ListState m={m} manage={false} skeleton={<VerdictSkeleton />} />
        {m.ready && !m.firstRead && <Verdict m={m} />}
      </CardContent>
    </Card>
  );
}

/** Live, last: the rows, to pick where edits land. */
export function TargetList() {
  const m = useBroadcastList();
  const headingId = useId();
  if (!m.ready) return null;
  return (
    <Card aria-labelledby={headingId} className="gap-4">
      <CardHeader>
        <CardTitle>
          <h2 id={headingId} className="text-base font-semibold">
            Where edits land
          </h2>
        </CardTitle>
        <CardDescription>Choose the broadcast actions edit, or let the app choose. Picking changes nothing on YouTube.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {m.firstRead ? <ListSkeleton /> : <Rows m={m} manage={false} />}
      </CardContent>
    </Card>
  );
}

/** Broadcasts: verdict and rows in one card, with the management actions on each row. */
export function BroadcastList() {
  const m = useBroadcastList();
  const headingId = useId();
  useAnnouncement(m.firstRead ? "Reading the channel…" : null, "polite");
  return (
    <Card aria-labelledby={headingId}>
      <CardHeader>
        <CardTitle>
          <h2 id={headingId} className="text-base font-semibold">
            Broadcasts
          </h2>
        </CardTitle>
        <CardDescription className="grid gap-1">
          <span>Every upcoming and live broadcast on the channel. Choose the one edits land on, or fix and clear them.</span>
          {m.ready && <span className="text-xs">{COST_NOTE(m.listing)}</span>}
        </CardDescription>
        {m.ready && (
          <CardAction>
            <RefreshButton m={m} />
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <ListState m={m} manage skeleton={<ListSkeleton />} />
        {m.ready && !m.firstRead && (
          <>
            <Verdict m={m} />
            {m.riding && (
              <p className="text-sm text-muted-foreground">{m.locked ? CHANGES_REFUSED_NOTE : RIDING_CAN_CHANGE}</p>
            )}
            <Rows m={m} manage />
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** Waiting, paused, first read, or a failed read: the list's states before there is a verdict. */
function ListState({ m, manage, skeleton }: { m: ListModel; manage: boolean; skeleton: React.ReactNode }) {
  if (!m.apiKnown) return <p className="text-sm text-muted-foreground">Waiting for the connection…</p>;
  if (!m.apiOn)
    return (
      <div className="grid gap-1 text-sm">
        {pausedLines(m.pin, manage).map((line) => (
          <p key={line} className="text-muted-foreground first:text-foreground">
            {line}
          </p>
        ))}
      </div>
    );
  if (m.firstRead) return <>{skeleton}</>;
  if (!m.store.error) return null;
  return (
    <Alert variant="destructive" role={undefined}>
      <TriangleAlert aria-hidden />
      <AlertDescription className="text-destructive">{m.store.error}</AlertDescription>
    </Alert>
  );
}

function Verdict({ m }: { m: ListModel }) {
  const listing = m.listing;
  const tone = listing ? verdictTone(listing) : null;
  const landing = listing ? whereActionsLand(m.entries, m.pin) : null;
  // Kept through lost contact, the verdict keeps its words but not its green or amber; so does a
  // verdict the live readout has moved on from.
  const asOf = m.verdictAt;
  const lastKnown = asOf != null || m.movedOn;
  const readAt = m.readAt != null ? `Read at ${clockTime(m.readAt)}.` : null;
  return (
    <>
      {listing && tone && (
        <div
          className={cn(
            "flex gap-2.5 rounded-lg border px-3.5 py-3 text-sm",
            !lastKnown && tone === "warning" ? "border-warning/50 bg-warning/5 dark:bg-warning/10" : "bg-muted/40",
          )}
        >
          {lastKnown ? (
            <LastKnownIcon className="mt-0.5" />
          ) : tone === "warning" ? (
            <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
          ) : (
            <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
          )}
          <div className="grid gap-1">
            <p className="font-medium">{listing.verdict}</p>
            {onlyKeyNote(listing) && <p className="text-muted-foreground">{onlyKeyNote(listing)}</p>}
            {m.movedOn ? (
              <p className="text-xs text-muted-foreground">
                Out of date: what will air has changed since this was read. Press Refresh list to read the channel again. {readAt}
              </p>
            ) : asOf != null ? (
              <p className="text-xs text-muted-foreground">Last known, {asOfLabel(asOf)}.</p>
            ) : (
              readAt && <p className="text-xs text-muted-foreground">{readAt}</p>
            )}
          </div>
        </div>
      )}
      <div role="status" className="text-sm empty:hidden">
        {landing && <p className={cn("font-medium", lastKnown ? "text-muted-foreground" : "text-foreground")}>{landing}</p>}
      </div>
    </>
  );
}

function Rows({ m, manage }: { m: ListModel; manage: boolean }) {
  const d = useDashboard();
  const now = useNow(30_000);
  const [pinning, setPinning] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [aftermath, setAftermath] = useState<string | null>(null);
  const { listing, entries, pin } = m;
  const liveCount = entries.filter((e) => e.isLive).length;

  const choose = async (value: string) => {
    const entry = entries.find((e) => e.id === value) ?? null;
    if (value !== AUTO && !entry) return;
    setPinning(true);
    setPinError(null);
    setAftermath(null);
    let pinned = false;
    try {
      await api.target.pin(entry ? entry.id : null, entry ? entry.title : null);
      pinned = true;
    } catch (err) {
      setPinError(messageOf(err));
    } finally {
      setPinning(false);
    }
    // The choice shown comes from pushed state, so read it now rather than wait for the push. Apart
    // from the pin: a failed read is not a failed pin, and the push brings the choice anyway.
    if (pinned) api.state().then(d.applyState, () => {});
  };

  return (
    <>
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
      <RadioGroup
        aria-label="Broadcast to target"
        value={pin ? pin.id : AUTO}
        onValueChange={(v) => void choose(v)}
        disabled={pinning}
        className="gap-2"
      >
        {m.stale && <p className="text-xs text-warning">The choice marked here is the last one the app confirmed.</p>}
        <AutoRow checked={!pin} />
        {entries.map((entry) => (
          <BroadcastRow
            key={entry.id}
            entry={entry}
            contested={listing?.contested ?? false}
            pinned={pin?.id === entry.id}
            liveCount={liveCount}
            now={now}
            manage={manage}
            locked={m.locked}
            onDeleted={setAftermath}
          />
        ))}
      </RadioGroup>
      {listing && entries.length === 0 && <EmptyList riding={m.riding} />}
      {pin && listing && !entries.some((e) => e.id === pin.id) && (
        <p className="text-xs text-muted-foreground">
          Pinned: <Bidi>{pinName(pin)}</Bidi> — not in this list.
        </p>
      )}
    </>
  );
}

function AutoRow({ checked }: { checked: boolean }) {
  const id = useId();
  return (
    <div
      className={cn(
        "flex items-start gap-3 rounded-lg border px-3 py-2.5 transition-colors",
        checked ? "border-primary/60 bg-primary/5" : "hover:bg-muted/40",
      )}
    >
      <RadioGroupItem id={id} value={AUTO} aria-label="Choose automatically" aria-describedby={`${id}-d`} className="mt-0.5" />
      <label htmlFor={id} className="grid flex-1 cursor-pointer gap-0.5 text-sm">
        <span className="font-medium">Choose automatically</span>
        <span id={`${id}-d`} className="text-muted-foreground">
          Edits whichever broadcast is closest to going live.
        </span>
      </label>
    </div>
  );
}

/**
 * One broadcast, compact: title and badges, then one line of facts. The reason sentence is shown
 * on the target row and on a live row; on the others it sits under "Why?", with the id and, for a
 * broadcast this app did not make, what that means. Screen readers always get the reason: it is
 * the radio's description whether or not it is shown.
 */
function BroadcastRow({
  entry,
  contested,
  pinned,
  liveCount,
  now,
  manage,
  locked,
  onDeleted,
}: {
  entry: BroadcastListEntry;
  contested: boolean;
  pinned: boolean;
  liveCount: number;
  now: number;
  manage: boolean;
  locked: boolean;
  onDeleted: (aftermath: string | null) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const marker = rowMarker(entry, contested);
  const reason = entry.isLive ? liveRowReason(entry, liveCount) : entry.reason;
  const reasonShown = pinned || entry.isLive || open;
  const facts = [
    whenLabel(entry.scheduledStartTime, now),
    entry.boundStreamTitle ?? (entry.boundStreamId ? entry.boundStreamId : "No ingestion key"),
    entry.autoStart ? "Auto-start on" : "Auto-start off",
    privacyWord(entry.privacyStatus),
  ];
  return (
    <div
      className={cn(
        "grid gap-2 rounded-lg border px-3 py-2.5 transition-colors",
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
        <div className="grid min-w-0 flex-1 gap-1 text-sm">
          <label htmlFor={id} className={cn("grid gap-1", !entry.isLive && "cursor-pointer")}>
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Bidi className="min-w-0 text-[0.9375rem] leading-snug font-medium break-words">{entry.title}</Bidi>
              {pinned && <Badge variant="default">Target</Badge>}
              {marker && <MarkerBadge marker={marker} />}
              {entry.leftover && (
                <Badge variant="outline" className="border-warning/60 text-warning">
                  Not made here
                </Badge>
              )}
            </span>
            <span id={`${id}-facts`} className="flex flex-wrap gap-x-1.5 text-muted-foreground">
              {facts.map((f, i) => (
                // The dot trails its fact, so a wrapped line never starts with one.
                <span key={i} className="whitespace-nowrap">
                  {i === 1 ? <Bidi>{f}</Bidi> : f}
                  {i < facts.length - 1 && (
                    <span aria-hidden className="pl-1.5">
                      ·
                    </span>
                  )}
                </span>
              ))}
            </span>
          </label>
          <span id={`${id}-reason`} className={reasonShown ? "text-foreground/80" : "sr-only"}>
            {reason}
          </span>
          {open && (
            <div id={`${id}-more`} className="grid gap-1 text-xs text-muted-foreground">
              {entry.leftover && <p>{leftoverExplanation(locked)}</p>}
              <p>
                YouTube id <span className="font-mono select-all">{entry.id}</span>
              </p>
            </div>
          )}
        </div>
        <Button
          size="xs"
          variant="ghost"
          className="shrink-0 text-muted-foreground"
          aria-expanded={open}
          aria-controls={open ? `${id}-more` : undefined}
          aria-label={`Why? ${entry.title}`}
          onClick={() => setOpen((o) => !o)}
        >
          Why?
          <ChevronDown data-icon="inline-end" aria-hidden className={cn("transition-transform", open && "rotate-180")} />
        </Button>
      </div>
      {manage && (
        <div className="flex flex-wrap items-center gap-2 pl-7">
          <RowActions entry={entry} locked={locked} onDeleted={onDeleted} />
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
          <p className="text-muted-foreground">{RIDING_EMPTY}</p>
          <Button size="sm" variant="outline" asChild>
            <a href={STUDIO_HOME} target="_blank" rel="noreferrer">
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

/** Stands in for the verdict the first time only; hidden from assistive technology (spec 8). */
function VerdictSkeleton() {
  return (
    <div aria-hidden className="grid gap-2 rounded-lg border px-3.5 py-3" data-testid="verdict-skeleton">
      <Skeleton className="h-4 w-3/4" />
      <Skeleton className="h-3 w-1/2" />
    </div>
  );
}

/** Stands in for the list the first time only; hidden from assistive technology (spec 8). */
function ListSkeleton() {
  return (
    <div aria-hidden className="grid gap-2" data-testid="list-skeleton">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex gap-3 rounded-lg border px-3 py-2.5">
          <Skeleton className="size-4 rounded-full" />
          <div className="grid flex-1 gap-2">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        </div>
      ))}
    </div>
  );
}
