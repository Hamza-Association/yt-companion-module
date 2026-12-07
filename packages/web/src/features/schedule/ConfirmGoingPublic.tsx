import type { ReactNode } from "react";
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
import { useConfirmOnce } from "../live/useConfirmOnce.js";

/**
 * The question asked before a broadcast is created public, or edited to public (the dashboard's
 * rule, as in `features/live/ConfirmPublic.tsx`: going public is always confirmed). The safe
 * answer comes first and has the focus. Once answered it stays open, disabled, until the action
 * settles, so a second press cannot create or save twice.
 */
export function ConfirmGoingPublic({
  open,
  onOpenChange,
  heading,
  consequence,
  keepLabel,
  confirmLabel,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  heading: ReactNode;
  consequence: string;
  keepLabel: string;
  confirmLabel: string;
  onConfirm: () => unknown;
}) {
  const { busy, locked, guardOpenChange, confirm } = useConfirmOnce(open, onConfirm, onOpenChange);
  return (
    <AlertDialog open={open} onOpenChange={guardOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">{heading}</AlertDialogTitle>
          <AlertDialogDescription>{consequence}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={locked}>{keepLabel}</AlertDialogCancel>
          <AlertDialogAction disabled={locked} onClick={confirm}>
            {busy && <Spinner data-icon="inline-start" />}
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
