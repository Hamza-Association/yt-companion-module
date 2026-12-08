/**
 * The fill step's prefill (spec 4.12): each preset's last successful fill, kept in this browser
 * under `yt-fill-last:{presetId}`. Each preset keeps its own.
 *
 * Storage is a convenience here, never a requirement: a private window that blocks it, a full
 * quota or a value someone edited by hand all read as "nothing remembered", and a write that fails
 * is dropped. Applying a preset must never fail because a browser would not keep a note.
 */
export const FILL_MEMORY_PREFIX = "yt-fill-last:";

/** The part of `Storage` this needs, so tests can hand in a map. */
export interface FillMemoryStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** `localStorage`, or null where touching it throws (blocked storage, no DOM). */
function defaultStore(): FillMemoryStore | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** The values typed the last time this preset applied, or `{}`. */
export function readLastFill(
  presetId: string,
  store: FillMemoryStore | null = defaultStore(),
): Record<string, string> {
  if (!store) return {};
  let raw: string | null;
  try {
    raw = store.getItem(FILL_MEMORY_PREFIX + presetId);
  } catch {
    return {};
  }
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(parsed)) {
    if (typeof value === "string") out[name] = value;
  }
  return out;
}

/**
 * Keeps what was typed for this preset. Only real values: a blank input fell to its default or
 * fallback, and remembering it as "" would prefill a blank that means nothing.
 */
export function rememberFill(
  presetId: string,
  vars: Record<string, string>,
  store: FillMemoryStore | null = defaultStore(),
): void {
  if (!store) return;
  const typed = typedValues(vars);
  try {
    store.setItem(FILL_MEMORY_PREFIX + presetId, JSON.stringify(typed));
  } catch {
    // Blocked or full: the fill worked, the note did not. Nothing to tell the operator.
  }
}

/** Only the inputs with something in them — what the server is sent, and what is remembered. */
export function typedValues(vars: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(vars)) {
    if (value.trim() !== "") out[name] = value;
  }
  return out;
}
