import { useSyncExternalStore } from "react";

/**
 * "Fill pop-ups on this device" (Settings → Notifications): whether a Companion "Request fill"
 * opens the fill form on this dashboard. Kept in this browser only, like the theme, so the stream
 * PC can stop showing a form nobody there answers while the phone in the operator's hand keeps it.
 * The server still offers every request to every dashboard, and phone push is not touched.
 *
 * Storage is a convenience: where it is blocked, pop-ups stay on (the behaviour before the
 * setting), and a change lasts for this page.
 */
export const FILL_POPUPS_KEY = "ytc.fillPopups";

/** Told when this tab changes it; other tabs hear the browser's own `storage` event. */
const CHANGED = "ytc:fill-popups";

/** The choice made on this page when storage could not keep it. */
let fallback = true;

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** On unless this browser saved "off". */
export function fillPopupsOn(): boolean {
  const store = storage();
  if (!store) return fallback;
  try {
    const value = store.getItem(FILL_POPUPS_KEY);
    return value !== "off";
  } catch {
    return fallback;
  }
}

export function setFillPopups(on: boolean): void {
  const store = storage();
  try {
    if (!store) throw new Error("no storage");
    store.setItem(FILL_POPUPS_KEY, on ? "on" : "off");
  } catch {
    // Storage blocked or full: the choice lasts for this page.
    fallback = on;
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CHANGED));
}

function subscribe(onChange: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === FILL_POPUPS_KEY) onChange();
  };
  window.addEventListener(CHANGED, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGED, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

/** The setting, kept current when it changes here or in another tab. */
export function useFillPopups(): boolean {
  return useSyncExternalStore(subscribe, fillPopupsOn, () => true);
}
