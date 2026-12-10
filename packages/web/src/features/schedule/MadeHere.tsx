import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Check, Copy, Trash2 } from "lucide-react";
import { deleteConfirmation, subjectOf } from "@app/shared";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Bidi } from "@/components/bidi";
import { cn } from "@/lib/utils";
import { api, type PreparedBroadcast } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { useNow } from "../../hooks/use-now.js";
import { useAnnouncement } from "../../lib/announcer.js";
import { aftermathText, deleteAftermath, type DeleteAftermath } from "../../lib/broadcastList.js";
import { deletingPinnedHere, forgetDeletingHere } from "../../lib/pinGone.js";
import { invalidateBroadcasts, readBroadcasts } from "../../lib/broadcastStore.js";
import { copyText } from "../../lib/clipboard.js";
import { flash, messageOf } from "../../lib/flash.js";
import { canCopyPrepared, canDeletePrepared, preparedStatus } from "../../lib/preparedList.js";
import { CHANGES_REFUSED_REASON, changesRefused } from "../../lib/studioCopy.js";
import { useCopied } from "../../lib/useCopied.js";
import { DeleteAftermathNote, DeleteWarning } from "../broadcasts/DeleteWarning.js";

export interface MadeHereRecord {
  records: PreparedBroadcast[] | null;
  error: string | null;
  reading: boolean;
  reread: () => Promise<void>;
}

/** How long a changed push waits for the next one of the same write before the record is read. */
export const MADE_HERE_SETTLE_MS = 150;

/**
 * What, in the state push, says a record may have changed: the target's id, title and privacy (a
 * preset, an ad-hoc update, a privacy change, an Undo or a Companion press renamed it, and the
 * server updated its record) and the prepared readout. Not the whole push: that changes on every
 * refresh, and the record would be read again for nothing.
 */
function recordKey(state: ReturnType<typeof useDashboard>["state"]): string | null {
  if (!state) return null;
  const { broadcastId, title, privacyStatus } = state.status;
  return JSON.stringify([broadcastId, title, privacyStatus, state.prepared ?? null]);
}

/**
 * The ownership record (spec 4.7): read on load, again after a create, a cleanup or a delete, and
 * again when the state push says a broadcast it may name has changed.
 */
export function useMadeHere(): MadeHereRecord {
  const d = useDashboard();
  const key = recordKey(d.state);
  const seenKey = useRef(key);
  const [records, setRecords] = useState<PreparedBroadcast[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(true);
  const live = useRef(true);

  const reread = useCallback(async () => {
    setReading(true);
    try {
      const next = await api.broadcasts.prepared();
      if (!live.current) return;
      setRecords(next);
      setError(null);
    } catch (err) {
      if (live.current) setError(messageOf(err));
    } finally {
      if (live.current) setReading(false);
    }
  }, []);

  useEffect(() => {
    live.current = true;
    void reread();
    return () => {
      live.current = false;
    };
  }, [reread]);

  // The first read is the one above, and the first push after it says nothing new; after that a
  // push triggers a read only when it differs from the last. Settled briefly first: one write
  // pushes twice (the record lands, then the cache), and the two are one read.
  useEffect(() => {
    if (key === seenKey.current) return;
    const first = seenKey.current === null;
    seenKey.current = key;
    if (first || key === null) return;
    const timer = setTimeout(() => void reread(), MADE_HERE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [key, reread]);

  return { records, error, reading, reread };
}

/**
 * "Made here" (spec 4.7): what this app has created, newest first. Free — an ownership record, not
 * a YouTube read. Removed entries stay listed with their reason; aired ones offer no delete. Empty,
 * it shows nothing at all.
 */
export function MadeHere({ made }: { made: MadeHereRecord }) {
  const d = useDashboard();
  const id = useId();
  const now = useNow(30_000);
  const deleteReason = !d.apiKnown
    ? "Waiting for the connection…"
    : !d.apiEnabled
      ? "The YouTube API is paused. Turn it on to delete."
      : d.state && changesRefused(d.state.liveEligibility)
        ? CHANGES_REFUSED_REASON
        : null;
  const [copied, markCopied] = useCopied();
  const [fallback, setFallback] = useState<string | null>(null);
  const [aftermath, setAftermath] = useState<DeleteAftermath | null>(null);
  const firstRead = made.reading && made.records === null && made.error === null;
  useAnnouncement(firstRead ? "Reading what this app has made…" : null, "polite");
  useAnnouncement(aftermathText(aftermath), "polite");

  if (!firstRead && made.error === null && (made.records?.length ?? 0) === 0) return null;

  const copy = async (record: PreparedBroadcast) => {
    if (await copyText(record.watchUrl)) {
      setFallback(null);
      markCopied(record.id);
    } else {
      markCopied(null);
      setFallback(record.id);
    }
  };

  return (
    // A confirmed Delete takes the row's buttons away, so focus comes back to the heading.
    <Card aria-labelledby={`${id}-heading`} data-return-focus={`${id}-heading`}>
      <CardHeader>
        <CardTitle>
          <h2 id={`${id}-heading`} tabIndex={-1} className="text-base font-semibold">
            Made here
          </h2>
        </CardTitle>
        <CardDescription>
          Broadcasts this app made, newest first.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <DeleteAftermathNote aftermath={aftermath} />
        {deleteReason && made.records?.some(canDeletePrepared) && (
          <p id={`${id}-delete-reason`} className="text-xs text-muted-foreground">
            {deleteReason}
          </p>
        )}
        {firstRead ? (
          <div aria-hidden className="grid gap-2" data-testid="made-here-skeleton">
            {[0, 1].map((i) => (
              <div key={i} className="grid gap-2 rounded-lg border px-3 py-2.5">
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-3 w-1/3" />
              </div>
            ))}
          </div>
        ) : made.error !== null && made.records === null ? (
          <p className="text-sm text-destructive">
            Could not read what this app has made. The form still works; reload to try again.
          </p>
        ) : (
          <ul className="grid gap-2" aria-labelledby={`${id}-heading`}>
            {made.records!.map((record) => (
              <MadeHereRow
                key={record.id}
                record={record}
                now={now}
                copied={copied === record.id}
                copyFailed={fallback === record.id}
                deleteReasonId={deleteReason ? `${id}-delete-reason` : null}
                onCopy={() => void copy(record)}
                onDeleted={(line) => {
                  setAftermath(line);
                  void made.reread();
                }}
              />
            ))}
          </ul>
        )}
        {made.error !== null && made.records !== null && (
          <p className="text-xs text-destructive">Could not read the record again; this is what it held before.</p>
        )}
      </CardContent>
    </Card>
  );
}

function MadeHereRow({
  record,
  now,
  copied,
  copyFailed,
  deleteReasonId,
  onCopy,
  onDeleted,
}: {
  record: PreparedBroadcast;
  now: number;
  copied: boolean;
  copyFailed: boolean;
  /** The id of the line saying why Delete is off, or null while it is on. */
  deleteReasonId: string | null;
  onCopy: () => void;
  onDeleted: (aftermath: DeleteAftermath | null) => void;
}) {
  const d = useDashboard();
  const [asking, setAsking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [gone, setGone] = useState(false);
  const removed = record.retiredAt !== null;
  const aired = record.airedAt !== null;
  const confirm = deleteConfirmation(subjectOf(record));

  const remove = async () => {
    setDeleting(true);
    setGone(false);
    // This tab says the pin went with it beside the list; the notice above the page need not.
    if (d.state?.targetPin?.id === record.id) deletingPinnedHere(record.id);
    try {
      const res = await api.broadcasts.remove(record.id);
      if (!res.pinCleared) forgetDeletingHere(record.id);
      // The row goes once the list is read again: focus goes to the list's heading, not to it.
      setGone(true);
      setAsking(false);
      flash("Deleted from YouTube");
      onDeleted(deleteAftermath(record.title, res));
      if (res.pinCleared) api.state().then(d.applyState, () => {});
      invalidateBroadcasts();
      void readBroadcasts();
    } catch (err) {
      forgetDeletingHere(record.id);
      setAsking(false);
      onDeleted(null);
      flash(messageOf(err), "err");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <li className={cn("grid gap-2 rounded-lg border px-3 py-2.5", removed && "bg-muted/30")}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="grid min-w-0 flex-[1_1_14rem] gap-0.5 text-sm">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Bidi className={cn("min-w-0 leading-snug font-medium break-words", removed && "text-muted-foreground")}>
              {record.title}
            </Bidi>
            {removed && <Badge variant="outline">Removed</Badge>}
            {aired && !removed && <Badge variant="outline">Aired</Badge>}
          </span>
          <span className="text-muted-foreground">{preparedStatus(record, now)}</span>
        </div>
        {(canCopyPrepared(record) || canDeletePrepared(record)) && (
          <div className="flex flex-wrap items-center gap-2">
            {canCopyPrepared(record) && (
              <Button size="sm" variant="outline" onClick={onCopy} aria-label={copied ? "Copied" : `Copy link: ${record.title}`}>
                {copied ? <Check data-icon="inline-start" aria-hidden /> : <Copy data-icon="inline-start" aria-hidden />}
                {copied ? "Copied" : "Copy link"}
              </Button>
            )}
            {canDeletePrepared(record) && (
              <Button
                size="sm"
                variant="ghost"
                className="text-destructive hover:text-destructive"
                disabled={deleteReasonId !== null}
                aria-describedby={deleteReasonId ?? undefined}
                aria-label={`Delete: ${record.title}`}
                onClick={() => setAsking(true)}
              >
                <Trash2 data-icon="inline-start" aria-hidden />
                Delete
              </Button>
            )}
          </div>
        )}
      </div>
      {copyFailed && (
        <p className="text-sm text-destructive">
          Couldn't copy. Select the link and copy it by hand:{" "}
          <span className="font-mono break-all text-foreground select-all">{record.watchUrl}</span>
        </p>
      )}
      <AlertDialog open={asking} onOpenChange={(o) => !deleting && setAsking(o)}>
        <AlertDialogContent returnFocus={gone ? "list" : "opener"}>
          <AlertDialogHeader>
            <AlertDialogTitle className="break-words">
              Delete “<Bidi>{record.title}</Bidi>” from YouTube?
            </AlertDialogTitle>
            {/* The shared warning, word for word: the server refuses an unconfirmed delete with the same. */}
            <AlertDialogDescription className="break-words">
              <DeleteWarning text={confirm.warning} url={subjectOf(record).watchUrl} />
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Keep it</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleting}
              onClick={(e) => {
                e.preventDefault();
                void remove();
              }}
            >
              {deleting && <Spinner data-icon="inline-start" />}
              {deleting ? "Deleting…" : "Delete from YouTube"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}
