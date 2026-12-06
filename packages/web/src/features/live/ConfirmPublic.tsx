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
import { Bidi } from "@/components/bidi";

/**
 * The question asked before anything here makes a broadcast public. Public is the one change an
 * audience sees at once and that a later "undo" cannot take back from whoever already saw it, so
 * it is never one press. "Keep it as it is" has focus.
 */
export function ConfirmPublic({
  open,
  onOpenChange,
  title,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The broadcast it acts on, when the app knows it. */
  title: string | null;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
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
            Anyone can find and watch it on YouTube as soon as this lands. It acts on the target shown in Status.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it as it is</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>Make public</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
