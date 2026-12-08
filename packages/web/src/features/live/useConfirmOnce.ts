import { useEffect, useRef, useState, type MouseEvent } from "react";

/**
 * The answer to a question that writes, acted on once: the dialog stays open and disabled until
 * the action settles, then closes (the delete dialogs' pattern). A second press while it runs, or
 * in the exit animation's last clickable frames, sends nothing: the latch holds until the question
 * is next opened, not just until the action settles (recheck of #85, item 4).
 */
export function useConfirmOnce(open: boolean, onConfirm: () => unknown, onOpenChange: (open: boolean) => void) {
  /** `running` while the action is out; `answered` once it settled, until the question reopens. */
  const [phase, setPhase] = useState<"idle" | "running" | "answered">("idle");
  const latched = useRef(false);

  // A new asking starts unanswered. Only on opening: closing keeps the latch through the fade.
  useEffect(() => {
    if (open) {
      latched.current = false;
      setPhase("idle");
    }
  }, [open]);

  const confirm = async (e: MouseEvent) => {
    // Radix would close the dialog on click; it closes once the action has settled instead.
    e.preventDefault();
    if (latched.current) return;
    latched.current = true;
    setPhase("running");
    try {
      await onConfirm();
    } finally {
      setPhase("answered");
      onOpenChange(false);
    }
  };

  /** Escape and the outside click wait too, while the action runs. */
  const guardOpenChange = (next: boolean) => {
    if (phase !== "running") onOpenChange(next);
  };

  return {
    /** The action is out: show the spinner. */
    busy: phase === "running",
    /** Nothing more can be pressed: running, or answered and on its way out. */
    locked: phase !== "idle",
    confirm,
    guardOpenChange,
  };
}
