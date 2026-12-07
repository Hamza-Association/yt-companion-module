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
import { api } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { canDelete, pinClearedLine } from "../../lib/broadcastList.js";
import { invalidateBroadcasts, readBroadcasts } from "../../lib/broadcastStore.js";
import { copyText } from "../../lib/clipboard.js";
import { flash, messageOf } from "../../lib/flash.js";
import { useCopied } from "../../lib/useCopied.js";
import { watchUrl } from "../../lib/watch.js";
import { DeleteWarning } from "./DeleteWarning.js";
import { EditBroadcastDialog } from "./EditBroadcastDialog.js";

/**
 * Copy link, Edit and Delete for one broadcast (spec 4.2, Broadcasts page only). Delete is never
 * offered once a broadcast is on air or has aired, and always asks first, naming the broadcast and
 * the link that will stop working (spec 4.5).
 */
export function RowActions({
  entry,
  riding,
  onDeleted,
}: {
  entry: BroadcastListEntry;
  riding: boolean;
  onDeleted: (aftermath: string | null) => void;
}) {
  const d = useDashboard();
  const [copied, markCopied] = useCopied();
  const [fallback, setFallback] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [deleting, setDeleting] = useState(false);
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
    try {
      const res = await api.broadcasts.remove(entry.id);
      setAsking(false);
      flash(`Deleted from YouTube`);
      onDeleted(res.pinCleared ? pinClearedLine(entry.title) : null);
      if (res.pinCleared) d.applyState(await api.state());
      // Removing one can change what will air: read the channel again.
      invalidateBroadcasts();
      void readBroadcasts();
    } catch (err) {
      setAsking(false);
      onDeleted(null);
      flash(messageOf(err), "err");
    } finally {
      setDeleting(false);
    }
  };

  const editReason = riding ? "YouTube will not let this channel change broadcasts right now" : null;

  return (
    <>
      <Button size="sm" variant="outline" onClick={() => void copy()}>
        {copied === url ? <Check data-icon="inline-start" aria-hidden /> : <Copy data-icon="inline-start" aria-hidden />}
        {copied === url ? "Copied" : "Copy link"}
      </Button>
      {editReason ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span tabIndex={0} className="inline-flex">
              <Button size="sm" variant="outline" disabled aria-describedby={`edit-reason-${entry.id}`}>
                <Pencil data-icon="inline-start" aria-hidden />
                Edit
              </Button>
            </span>
          </TooltipTrigger>
          <TooltipContent id={`edit-reason-${entry.id}`}>{editReason}</TooltipContent>
        </Tooltip>
      ) : (
        <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
          <Pencil data-icon="inline-start" aria-hidden />
          Edit
        </Button>
      )}
      {canDelete(entry) && (
        <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive sm:ml-auto" onClick={() => setAsking(true)}>
          <Trash2 data-icon="inline-start" aria-hidden />
          Delete
        </Button>
      )}
      {fallback && (
        <p className="basis-full text-sm text-destructive">
          Could not reach the clipboard — here is the link, copy it by hand:{" "}
          <span className="font-mono text-foreground select-all">{fallback}</span>
        </p>
      )}
      <EditBroadcastDialog open={editing} onOpenChange={setEditing} entry={entry} />
      <AlertDialog open={asking} onOpenChange={(o) => !deleting && setAsking(o)}>
        <AlertDialogContent>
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
