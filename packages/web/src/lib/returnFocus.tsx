import { useRef, useState, type ReactNode } from "react";

type AutoFocusHandler = (event: Event) => void;

/** Where focus goes on close: the control that opened the dialog, or its list's landmark. */
export type ReturnFocusTo = "opener" | "list";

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
function NoteOpener({ note }: { note: (opener: Opener) => void }): null {
  useState(() => {
    const control = openerOf(document.activeElement);
    // Read now, while the opener is on the page: once its row is deleted it has no ancestors.
    const landmark = control?.closest<HTMLElement>("[data-return-focus]")?.dataset.returnFocus ?? null;
    note({ control, landmark });
  });
  return null;
}

/** The control that opened the dialog, and the id its list names for when that control is gone. */
interface Opener {
  control: HTMLElement | null;
  landmark: string | null;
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
 * (the default-key question puts focus back in its input).
 *
 * An opener can be gone by the close: a confirmed Delete removes the row its button was in. A list
 * names where focus goes then with `data-return-focus="<id>"` on an element around its rows, the id
 * being its heading's (with `tabIndex={-1}`). Without one, focus is left to Radix.
 *
 * The row may also go just *after* the close, once the list is read again, taking the focus that was
 * just returned with it. A dialog that knows its opener is going says so with `to: "list"`, read at
 * the close, and focus goes to the list's landmark straight away.
 */
export function useReturnFocus(
  onCloseAutoFocus?: AutoFocusHandler,
  to: ReturnFocusTo = "opener",
): {
  opener: ReactNode;
  onCloseAutoFocus: AutoFocusHandler;
} {
  const opener = useRef<Opener | null>(null);
  // Read at the close through a ref: the wrapper renders with the new value, but the content can
  // unmount in that same render without rendering again, leaving Radix the previous handler.
  const where = useRef(to);
  where.current = to;
  return {
    opener: <NoteOpener note={(o) => (opener.current = o)} />,
    onCloseAutoFocus: (event: Event) => {
      onCloseAutoFocus?.(event);
      const noted = opener.current;
      opener.current = null;
      if (event.defaultPrevented || !noted) return;
      const back = noted.control?.isConnected && where.current === "opener"
        ? noted.control
        : noted.landmark
          ? document.getElementById(noted.landmark)
          : null;
      if (!back) return;
      event.preventDefault();
      back.focus();
    },
  };
}
