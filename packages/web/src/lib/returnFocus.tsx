import { useRef, useState, type ReactNode } from "react";

type AutoFocusHandler = (event: Event) => void;

/**
 * The control a dialog should give focus back to: whatever had focus as it opened. A menu item is
 * gone by the time its dialog closes, so for one the menu's own button stands in (Radix labels a
 * menu with its trigger's id).
 */
function openerOf(active: Element | null): HTMLElement | null {
  if (!(active instanceof HTMLElement) || active === active.ownerDocument.body) return null;
  const menu = active.closest('[role="menu"]');
  const triggerId = menu?.getAttribute("aria-labelledby");
  if (triggerId) return active.ownerDocument.getElementById(triggerId) ?? active;
  return active;
}

/**
 * Notes what had focus as the dialog's content first renders. Rendered inside the content, so it
 * exists only while the dialog is open, and read while rendering, before anything in the dialog
 * takes focus: Radix's own `onOpenAutoFocus` is skipped altogether when a field inside has
 * `autoFocus` (Ad-hoc's title, the preset editor), because focus is already inside by then.
 */
function NoteOpener({ note }: { note: (opener: HTMLElement | null) => void }): null {
  useState(() => note(openerOf(document.activeElement)));
  return null;
}

/**
 * Gives focus back to the control that opened a dialog when it closes, whether by Escape, Cancel
 * or the ✕ (A11Y-01, QA 2026-12-10).
 *
 * Radix returns focus to a `Dialog.Trigger`, and every dialog here is controlled with none, so
 * focus fell to the page body. Radix's documented hook for where focus goes on close is the
 * content's `onCloseAutoFocus`: prevent its default and focus the element yourself. Wired into the
 * dialog, alert dialog and sheet wrappers in components/ui, so every dialog gets it without a line
 * of its own: put `opener` first inside the content and pass `onCloseAutoFocus` to it.
 *
 * A dialog's own `onCloseAutoFocus` runs first, and one that prevents the default keeps its choice
 * (the default-key question puts focus back in its input). An opener that has left the page — a
 * row that was deleted — is not chased: focus is left to Radix.
 */
export function useReturnFocus(onCloseAutoFocus?: AutoFocusHandler): {
  opener: ReactNode;
  onCloseAutoFocus: AutoFocusHandler;
} {
  const opener = useRef<HTMLElement | null>(null);
  return {
    opener: <NoteOpener note={(el) => (opener.current = el)} />,
    onCloseAutoFocus: (event: Event) => {
      onCloseAutoFocus?.(event);
      const back = opener.current;
      opener.current = null;
      if (event.defaultPrevented || !back?.isConnected) return;
      event.preventDefault();
      back.focus();
    },
  };
}
