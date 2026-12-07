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
import { Spinner } from "@/components/ui/spinner";
import { Bidi } from "@/components/bidi";
import { useConfirmOnce } from "./useConfirmOnce.js";

/**
 * The question asked before anything here makes a broadcast public. Public is the one change an
 * audience sees at once and that a later "undo" cannot take back from whoever already saw it, so
 * it is never one press. "Keep it as it is" has focus. Once answered it stays open, disabled, until
 * the change settles, so a second press cannot send it again.
 */
export function ConfirmPublic({
  open,
  onOpenChange,
  title,
  detail,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The broadcast it acts on, when the app knows it. */
  title: string | null;
  /** Why this press makes it public, when that is not plain from the button (Undo). */
  detail?: string;
  onConfirm: () => unknown;
}) {
  const { busy, guardOpenChange, confirm } = useConfirmOnce(onConfirm, onOpenChange);
  return (
    <AlertDialog open={open} onOpenChange={guardOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {title ? (
              <>
                Make “<Bidi>{title}</Bidi>” public?
              </>
            ) : (
              "Make the target broadcast public?"
            )}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {detail ? `${detail} ` : null}Anyone can find and watch it on YouTube as soon as this lands. It acts on the target
            shown in Status.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Keep it as it is</AlertDialogCancel>
          <AlertDialogAction disabled={busy} onClick={confirm}>
            {busy && <Spinner data-icon="inline-start" />}
            Make public
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
