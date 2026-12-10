import { useState } from "react";
import { Check, Copy, Pencil, Trash2 } from "lucide-react";
import { deleteConfirmation, type BroadcastListEntry } from "@app/shared";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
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
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Bidi } from "@/components/bidi";
import { cn } from "@/lib/utils";
import { api } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { canDelete, deleteAftermath, type DeleteAftermath } from "../../lib/broadcastList.js";
import { deletingPinnedHere, forgetDeletingHere } from "../../lib/pinGone.js";
import { invalidateBroadcasts, readBroadcasts } from "../../lib/broadcastStore.js";
import { copyText } from "../../lib/clipboard.js";
import { flash, messageOf } from "../../lib/flash.js";
import { useCopied } from "../../lib/useCopied.js";
import { watchUrl } from "../../lib/watch.js";
import { CHANGES_REFUSED_REASON } from "../../lib/studioCopy.js";
import { DeleteWarning } from "./DeleteWarning.js";
import { EditBroadcastDialog } from "./EditBroadcastDialog.js";

/**
 * Copy link, Edit and Delete for one broadcast (spec 4.2, Broadcasts page only). Delete is never
 * offered once a broadcast is on air or has aired, and always asks first, naming the broadcast and
 * the link that will stop working (spec 4.5). While YouTube refuses this channel's edits and
 * deletes (`changesRefused`), both are shown off, each read with the reason and where to go
 * instead, rather than offered and then refused.
 */
export function RowActions({
  entry,
  locked,
  onDeleted,
}: {
  entry: BroadcastListEntry;
  locked: boolean;
  onDeleted: (aftermath: DeleteAftermath | null) => void;
}) {
  const d = useDashboard();
  const [copied, markCopied] = useCopied();
  const [fallback, setFallback] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [gone, setGone] = useState(false);
  const [editing, setEditing] = useState(false);
  const url = watchUrl(entry.id);
  const confirm = deleteConfirmation({
    title: entry.title,
    watchUrl: url,
    privacyStatus: entry.privacyStatus,
    appCreated: entry.appCreated,
  });

  const copy = async () => {
    if (await copyText(url)) {
      setFallback(null);
      markCopied(url);
    } else {
      markCopied(null);
      setFallback(url);
    }
  };

  const remove = async () => {
    setDeleting(true);
    setGone(false);
    // This tab says the pin went with it beside the list; the notice above the page need not.
    if (d.state?.targetPin?.id === entry.id) deletingPinnedHere(entry.id);
    let pinCleared = false;
    try {
      const res = await api.broadcasts.remove(entry.id);
      pinCleared = res.pinCleared;
      if (!pinCleared) forgetDeletingHere(entry.id);
      // The row goes once the list is read again: focus goes to the list's heading, not to it.
      setGone(true);
      setAsking(false);
      flash(`Deleted from YouTube`);
      onDeleted(deleteAftermath(entry.title, res));
      // Removing one can change what will air: read the channel again.
      invalidateBroadcasts();
      void readBroadcasts();
    } catch (err) {
      forgetDeletingHere(entry.id);
      setAsking(false);
      onDeleted(null);
      flash(messageOf(err), "err");
    } finally {
      setDeleting(false);
    }
    // After the write, apart from it: a failed read does not make the deletion a failure, and the
    // next push brings the cleared pin anyway.
    if (pinCleared) api.state().then(d.applyState, () => {});
  };

  const lockId = `locked-${entry.id}`;
  // Named per broadcast, as Presets names its rows: a list of "Edit, Edit, Edit" tells a screen
  // reader nothing (tester report 4, item 23).
  const named = (action: string) => `${action}: ${entry.title}`;

  return (
    <>
      <Button size="sm" variant="outline" aria-label={named(copied === url ? "Copied" : "Copy link")} onClick={() => void copy()}>
        {copied === url ? <Check data-icon="inline-start" aria-hidden /> : <Copy data-icon="inline-start" aria-hidden />}
        {copied === url ? "Copied" : "Copy link"}
      </Button>
      {locked && (
        <span id={lockId} className="sr-only">
          {CHANGES_REFUSED_REASON}
        </span>
      )}
      {locked ? (
        <Locked>
          <Button size="sm" variant="outline" disabled aria-label={named("Edit")} aria-describedby={lockId}>
            <Pencil data-icon="inline-start" aria-hidden />
            Edit
          </Button>
        </Locked>
      ) : (
        <Button size="sm" variant="outline" aria-label={named("Edit")} onClick={() => setEditing(true)}>
          <Pencil data-icon="inline-start" aria-hidden />
          Edit
        </Button>
      )}
      {canDelete(entry) &&
        (locked ? (
          <Locked className="sm:ml-auto">
            <Button size="sm" variant="ghost" disabled aria-label={named("Delete")} aria-describedby={lockId}>
              <Trash2 data-icon="inline-start" aria-hidden />
              Delete
            </Button>
          </Locked>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            className="text-destructive hover:text-destructive sm:ml-auto"
            aria-label={named("Delete")}
            onClick={() => setAsking(true)}
          >
            <Trash2 data-icon="inline-start" aria-hidden />
            Delete
          </Button>
        ))}
      {fallback && (
        <p className="basis-full text-sm text-destructive">
          Couldn't copy. Select the link and copy it by hand:{" "}
          <span className="font-mono text-foreground select-all">{fallback}</span>
        </p>
      )}
      {!locked && <EditBroadcastDialog open={editing} onOpenChange={setEditing} entry={entry} />}
      <AlertDialog open={asking} onOpenChange={(o) => !deleting && setAsking(o)}>
        <AlertDialogContent returnFocus={gone ? "list" : "opener"}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete “<Bidi>{entry.title}</Bidi>” from YouTube?
            </AlertDialogTitle>
            {/* The warning is the shared text, word for word: the server refuses with the same. */}
            <AlertDialogDescription className="break-words">
              <DeleteWarning text={confirm.warning} url={url} />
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
    </>
  );
}

/**
 * A disabled action that can still be reached and read: the reason shows on hover or focus. Screen
 * readers get it from the always-present span the buttons are described by, not from the tooltip,
 * which is only in the page while open.
 */
function Locked({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className={cn("inline-flex", className)}>
          {children}
        </span>
      </TooltipTrigger>
      <TooltipContent>{CHANGES_REFUSED_REASON}</TooltipContent>
    </Tooltip>
  );
}
