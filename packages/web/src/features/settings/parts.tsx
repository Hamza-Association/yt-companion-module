import { useEffect, useRef, useState, type ReactNode } from "react";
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
import { ADMIN_ONLY_CHANGE, blockTitle, canChange, sectionTitle, type SettingHelpText, type SettingsBlockId, type SettingsFieldId, type SettingsSectionId } from "../../lib/settings.js";
import { useDashboard } from "../../app/dashboard.js";
import { useCopied } from "../../lib/useCopied.js";
import { SettingHelp } from "./SettingHelp.js";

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
  help,
  action,
  children,
  className,
}: {
  id: SettingsSectionId;
  description?: ReactNode;
  /** An (i) beside the heading, for a section that is one setting (YouTube's connection). */
  help?: SettingHelpText;
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const headingId = `${id}-heading`;
  return (
    <Card id={id} role="region" aria-labelledby={headingId} className={cn(SCROLL_MARGIN, className)}>
      <CardHeader>
        <CardTitle className={help ? "-my-1.5 flex items-center gap-0.5" : undefined}>
          {/* Focusable by script only: arriving at /settings#id moves focus here. */}
          <h2
            id={headingId}
            tabIndex={-1}
            data-section-heading
            className="w-fit rounded-sm text-base font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {sectionTitle(id)}
          </h2>
          {help && <SettingHelp help={help} />}
        </CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
        {action && <CardAction>{action}</CardAction>}
      </CardHeader>
      {children && <CardContent className="flex flex-col gap-5">{children}</CardContent>}
    </Card>
  );
}

/** True when this session may change the part; false shows it read-only. */
export function useCanChange(id: SettingsSectionId | SettingsBlockId | SettingsFieldId): boolean {
  const d = useDashboard();
  return canChange(id, { admin: d.admin, accounts: d.session.authRequired });
}

/**
 * The line a non-admin sees on a part they can read but not change, as the YouTube connection
 * says it. The fields under it are disabled; the server refuses the save too. `children` words it
 * for a page that is not Settings (the Presets page says what cannot be changed).
 */
export function AdminOnlyNote({ children = ADMIN_ONLY_CHANGE }: { children?: ReactNode }) {
  return <p className="text-muted-foreground">{children}</p>;
}

/**
 * A part of a section that other screens link to by its own anchor (`#companion-address`,
 * `#machines`, …): what was a card of its own before the page was grouped into sections. Its
 * heading takes focus when the page is opened at its anchor, as a section's does. The (i), when
 * there is one, sits beside the heading.
 */
export function SettingBlock({
  id,
  description,
  help,
  action,
  children,
  className,
}: {
  id: SettingsBlockId;
  description?: ReactNode;
  help?: SettingHelpText;
  /** A control for the whole block, at the end of its heading row (the audit log's Read again). */
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const headingId = `${id}-heading`;
  return (
    <section id={id} aria-labelledby={headingId} className={cn(SCROLL_MARGIN, "flex flex-col gap-5", className)}>
      <div className={cn("grid gap-1", action && "grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3")}>
        <div className="-my-1.5 flex items-center gap-0.5">
          <h3
            id={headingId}
            tabIndex={-1}
            data-section-heading
            className="w-fit rounded-sm text-[0.9375rem] leading-snug font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {blockTitle(id)}
          </h3>
          {help && <SettingHelp help={help} />}
        </div>
        {action && <div className="row-span-2 self-start">{action}</div>}
        {description && <div className="text-muted-foreground">{description}</div>}
      </div>
      {children}
    </section>
  );
}

/** A small heading inside a card or block, for its second part (Invites, Keys, Create a key). */
export function SubHeading({ children, id, level = 3 }: { children: ReactNode; id?: string; level?: 3 | 4 }) {
  const Tag = level === 4 ? "h4" : "h3";
  return (
    <Tag id={id} className={level === 4 ? "text-sm font-medium" : "text-[0.9375rem] leading-snug font-semibold"}>
      {children}
    </Tag>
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
export function Disclosure({
  label,
  children,
  defaultOpen = false,
  openWhen = false,
  help,
}: {
  label: string;
  children: ReactNode;
  defaultOpen?: boolean;
  /**
   * Opens it when this turns true (a saved value arrived on a hard load), and never closes it: an
   * operator who closed it, or is changing what is inside, keeps it as they left it.
   */
  openWhen?: boolean;
  /** An (i) beside the button, never inside it. */
  help?: SettingHelpText;
}) {
  const [open, setOpen] = useState(defaultOpen || openWhen);
  useEffect(() => {
    if (openWhen) setOpen(true);
  }, [openWhen]);
  const trigger = (
    <CollapsibleTrigger asChild>
      <Button variant="ghost" size="sm" className="-ml-2.5 h-auto min-h-8 w-fit max-w-full text-left whitespace-normal">
        <ChevronDown aria-hidden data-icon="inline-start" className={cn("transition-transform motion-reduce:transition-none", !open && "-rotate-90")} />
        {label}
      </Button>
    </CollapsibleTrigger>
  );
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      {help ? (
        <div className="flex items-center">
          {trigger}
          <SettingHelp help={help} />
        </div>
      ) : (
        trigger
      )}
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
