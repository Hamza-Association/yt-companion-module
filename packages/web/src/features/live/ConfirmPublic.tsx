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
  actsOn = "It is the target shown in Status.",
  creates = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The broadcast it acts on, when the app knows it. */
  title: string | null;
  /** Why this press makes it public, when that is not plain from the button (Undo). */
  detail?: string;
  /** Where the broadcast it acts on is named, for a page with no Status panel (the fill page). */
  actsOn?: string;
  /** The press creates a new broadcast, starting now, rather than changing one (a preset press). */
  creates?: boolean;
  onConfirm: () => unknown;
}) {
  const { busy, locked, guardOpenChange, confirm } = useConfirmOnce(open, onConfirm, onOpenChange);
  return (
    <AlertDialog open={open} onOpenChange={guardOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {creates ? (
              "Create a public broadcast?"
            ) : title ? (
              <>
                Make “<Bidi>{title}</Bidi>” public?
              </>
            ) : (
              "Make the target broadcast public?"
            )}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {creates
              ? "Nothing waits to air, so this press creates a new broadcast, starting now. Anyone can find and watch it on YouTube straight away."
              : (
                <>
                  {detail ? `${detail} ` : null}Anyone can find and watch it on YouTube straight away. {actsOn}
                </>
              )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={locked}>Keep it as it is</AlertDialogCancel>
          <AlertDialogAction disabled={locked} onClick={confirm}>
            {busy && <Spinner data-icon="inline-start" />}
            {creates ? "Create public broadcast" : "Make public"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
