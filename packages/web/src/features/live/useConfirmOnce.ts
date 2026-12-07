import { useRef, useState, type MouseEvent } from "react";

/**
 * The answer to a question that writes, acted on once: the dialog stays open and disabled until
 * the action settles, then closes (the delete dialogs' pattern). A second press while it runs, or
 * the exit animation's last clickable frames, sends nothing.
 */
export function useConfirmOnce(onConfirm: () => unknown, onOpenChange: (open: boolean) => void) {
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  const confirm = async (e: MouseEvent) => {
    // Radix would close the dialog on click; it closes once the action has settled instead.
    e.preventDefault();
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      running.current = false;
      setBusy(false);
      onOpenChange(false);
    }
  };

  /** Escape and the outside click wait too, while the action runs. */
  const guardOpenChange = (open: boolean) => {
    if (!running.current) onOpenChange(open);
  };

  return { busy, confirm, guardOpenChange };
}
