import { useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, Copy, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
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
import { cn } from "@/lib/utils";
import { copyText } from "../../lib/clipboard.js";
import { flash } from "../../lib/flash.js";
import { ADMIN_ONLY_CHANGE, sectionTitle, type SettingsSectionId } from "../../lib/settings.js";
import { useCopied } from "../../lib/useCopied.js";

/**
 * The pieces every Settings card shares: the card itself (with the anchor other screens link to),
 * a copy field that works over plain HTTP, the question asked before anything dangerous, and a
 * disclosure for the parts most people never open.
 */

/** Room for the sticky top bar (and, on a phone, the glance row under it) when a card is jumped to. */
const SCROLL_MARGIN = "scroll-mt-32 lg:scroll-mt-20";

export function SectionCard({
  id,
  description,
  action,
  children,
  className,
}: {
  id: SettingsSectionId;
  description: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const headingId = `${id}-heading`;
  return (
    <Card id={id} role="region" aria-labelledby={headingId} className={cn(SCROLL_MARGIN, className)}>
      <CardHeader>
        <CardTitle>
          {/* Focusable by script only: arriving at /settings#id moves focus here. */}
          <h2
            id={headingId}
            tabIndex={-1}
            data-section-heading
            className="w-fit rounded-sm text-base font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {sectionTitle(id)}
          </h2>
        </CardTitle>
        <CardDescription>{description}</CardDescription>
        {action && <CardAction>{action}</CardAction>}
      </CardHeader>
      {children && <CardContent className="flex flex-col gap-5">{children}</CardContent>}
    </Card>
  );
}

/**
 * The line a non-admin sees on a section they can read but not change, as the YouTube connection
 * says it. The fields under it are disabled; the server refuses the save too.
 */
export function AdminOnlyNote() {
  return <p className="text-muted-foreground">{ADMIN_ONLY_CHANGE}</p>;
}

/** A small heading inside a card, for its second part (Invites, Keys, Create a key). */
export function SubHeading({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <h3 id={id} className="text-sm font-semibold">
      {children}
    </h3>
  );
}

/**
 * A value to paste somewhere else, with Copy. The value stays on screen, selectable, so when the
 * clipboard cannot be reached (plain HTTP, no permission) it can still be copied by hand — and the
 * card says so rather than letting the press do nothing (PR #70).
 */
export function CopyValue({
  value,
  what,
  copiedMessage,
  handCopyMessage,
  className,
}: {
  value: string;
  /** What is being copied, for the button's name: "invite link". */
  what: string;
  copiedMessage: string;
  handCopyMessage: string;
  className?: string;
}) {
  const [copied, markCopied] = useCopied();
  const [failed, setFailed] = useState(false);
  const code = useRef<HTMLElement>(null);

  const copy = async () => {
    if (await copyText(value)) {
      setFailed(false);
      markCopied(value);
      flash(copiedMessage);
      return;
    }
    markCopied(null);
    setFailed(true);
    flash(handCopyMessage, "err");
    // Selected for them, so the hand copy is one shortcut away.
    const node = code.current;
    const selection = typeof window === "undefined" ? null : window.getSelection();
    if (node && selection) selection.selectAllChildren(node);
  };

  return (
    <div className={cn("grid gap-1.5", className)}>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
        <code
          ref={code}
          dir="ltr"
          className="min-w-0 flex-1 rounded-md bg-muted px-2.5 py-2 font-mono text-xs leading-relaxed break-all select-all"
        >
          {value}
        </code>
        <Button variant="outline" size="sm" className="w-fit shrink-0" aria-label={`${copied === value ? "Copied" : "Copy"} ${what}`} onClick={() => void copy()}>
          {copied === value ? <Check data-icon="inline-start" aria-hidden /> : <Copy data-icon="inline-start" aria-hidden />}
          {copied === value ? "Copied" : "Copy"}
        </Button>
      </div>
      {failed && <p className="text-sm text-destructive">{handCopyMessage}</p>}
    </div>
  );
}

/**
 * The question before a dangerous change (spec 8): the question as the title, the consequence in
 * one line, and the safe answer focused, so Enter or Escape changes nothing.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  consequence,
  cancelLabel,
  actionLabel,
  busyLabel,
  busy = false,
  destructive = true,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  consequence: ReactNode;
  cancelLabel: string;
  actionLabel: string;
  busyLabel?: string;
  busy?: boolean;
  destructive?: boolean;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{consequence}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{cancelLabel}</AlertDialogCancel>
          <AlertDialogAction
            variant={destructive ? "destructive" : "default"}
            disabled={busy}
            onClick={(e) => {
              // The dialog stays open until the change has an answer.
              e.preventDefault();
              onConfirm();
            }}
          >
            {busy && <Spinner data-icon="inline-start" />}
            {busy ? (busyLabel ?? actionLabel) : actionLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Something most people never need, folded away behind a named button. */
export function Disclosure({ label, children, defaultOpen = false }: { label: string; children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <Button variant="ghost" size="sm" className="-ml-2.5 h-auto min-h-8 w-fit max-w-full text-left whitespace-normal">
          <ChevronDown aria-hidden data-icon="inline-start" className={cn("transition-transform motion-reduce:transition-none", !open && "-rotate-90")} />
          {label}
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-2 flex flex-col gap-4 rounded-lg border bg-muted/30 p-4">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** A failure that stays on the card after its message has gone: what failed, in the server's words. */
export function InlineError({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <p id={id} className="flex gap-1.5 text-sm text-destructive">
      <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}
