import { useId, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { copyText } from "../../lib/clipboard.js";
import { flash } from "../../lib/flash.js";
import { useCopied } from "../../lib/useCopied.js";

/** Spec 4.10, reworded for a box beside its button. */
export const CLIPBOARD_FAILED = "Could not reach the clipboard — select the text in the box and copy it by hand";

/**
 * A value Companion needs, on screen in full, with a copy button beside it (spec 4.10, 7.1).
 *
 * The text stays in a read-only box that selects itself on focus, so when the clipboard cannot be
 * reached — a LAN page over plain HTTP, a refused permission — it is already there to copy by hand,
 * and the failure says so where the operator is looking.
 */
export function CopyField({
  label,
  value,
  copyLabel,
  copiedMessage,
  hint,
}: {
  label: string;
  value: string;
  /** "Copy URL", "Copy JSON". */
  copyLabel: string;
  /** "Fill URL copied". */
  copiedMessage: string;
  hint?: React.ReactNode;
}) {
  const id = useId();
  const box = useRef<HTMLInputElement>(null);
  const [copied, markCopied] = useCopied();
  const [failed, setFailed] = useState(false);

  const copy = async () => {
    if (await copyText(value)) {
      setFailed(false);
      markCopied(value);
      flash(copiedMessage);
    } else {
      markCopied(null);
      setFailed(true);
      flash(CLIPBOARD_FAILED, "err");
      box.current?.focus();
      box.current?.select();
    }
  };

  const done = copied === value;
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          ref={box}
          id={id}
          readOnly
          value={value}
          dir="ltr"
          spellCheck={false}
          onFocus={(e) => e.currentTarget.select()}
          aria-describedby={hint || failed ? `${id}-hint` : undefined}
          aria-invalid={failed || undefined}
          className={cn("h-8 min-w-0 flex-1 font-mono text-xs md:text-xs", failed && "border-destructive")}
        />
        <Button type="button" size="sm" variant="outline" className="w-fit shrink-0" onClick={() => void copy()}>
          {done ? <Check data-icon="inline-start" aria-hidden /> : <Copy data-icon="inline-start" aria-hidden />}
          {done ? "Copied" : copyLabel}
        </Button>
      </div>
      {(hint || failed) && (
        <p id={`${id}-hint`} className={cn("text-xs", failed ? "text-destructive" : "text-muted-foreground")}>
          {failed ? CLIPBOARD_FAILED : hint}
        </p>
      )}
    </div>
  );
}
