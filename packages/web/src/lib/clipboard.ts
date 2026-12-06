/**
 * Puts text on the clipboard, and says whether it got there.
 *
 * This app is normally opened as `http://<host>:8080` on the LAN, and the Clipboard API exists
 * only in a secure context (https, or localhost). On every machine but the one running the
 * server, `navigator.clipboard` is therefore absent — not a failing promise, absent — and a copy
 * button that calls it straight throws a TypeError and does nothing at all.
 *
 * So: the Clipboard API when the page has one, which is the documented way. When it has not, or
 * refuses, the legacy `execCommand("copy")` on a scratch field. MDN marks that command deprecated
 * and not guaranteed, and it is used here only because no standard API is offered to a plain-HTTP
 * page; every current browser still honours it inside a click. When both fail the answer is
 * `false`, and the caller puts the text on screen to be copied by hand — a copy button must never
 * be a press that silently does nothing.
 */
export async function copyText(text: string): Promise<boolean> {
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  if (clipboard && typeof clipboard.writeText === "function") {
    try {
      await clipboard.writeText(text);
      return true;
    } catch {
      // Refused (permissions policy, no user activation): the legacy path may still be allowed.
    }
  }
  return legacyCopy(text);
}

function legacyCopy(text: string): boolean {
  if (typeof document === "undefined" || typeof document.execCommand !== "function") return false;
  const previous = document.activeElement as HTMLElement | null;
  const area = document.createElement("textarea");
  area.value = text;
  // Read-only so a phone does not raise its keyboard; fixed and transparent so selecting it
  // neither scrolls the page nor flashes anything on screen.
  area.setAttribute("readonly", "");
  area.setAttribute("aria-hidden", "true");
  area.style.position = "fixed";
  area.style.top = "0";
  area.style.left = "0";
  area.style.opacity = "0";
  area.style.pointerEvents = "none";
  document.body.appendChild(area);
  area.focus({ preventScroll: true });
  area.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  } finally {
    area.remove();
    previous?.focus?.({ preventScroll: true });
  }
  return copied;
}
