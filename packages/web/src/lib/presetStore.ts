import { useSyncExternalStore } from "react";
import { messageOf } from "./flash.js";
import { api, type Preset } from "../api.js";

/**
 * The preset library for this browser session (spec 2.3, checklist 17: read once on load).
 *
 * One copy, shared by the Presets page and the fill popup that can open over any page, so the two
 * never disagree about what a preset is. Read once when the dashboard opens; after a change the
 * server's answer goes straight in. A fill request for a preset this copy does not know re-reads it
 * (spec 4.12) — the library may have changed on another screen.
 */
export interface PresetStoreState {
  presets: Preset[] | null;
  /** A read is in flight. With a list already shown, that list stays on screen. */
  reading: boolean;
  error: string | null;
  attempted: boolean;
}

const EMPTY: PresetStoreState = { presets: null, reading: false, error: null, attempted: false };

let current: PresetStoreState = EMPTY;
let inFlight: Promise<Preset[] | null> | null = null;
let generation = 0;
const listeners = new Set<() => void>();

function set(next: Partial<PresetStoreState>): void {
  current = { ...current, ...next };
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Reads the library; resolves to the fresh list, or null when the read failed. Joins one in flight. */
export function readPresets(): Promise<Preset[] | null> {
  if (inFlight) return inFlight;
  const mine = ++generation;
  set({ reading: true, attempted: true });
  inFlight = api.presets
    .list()
    .then(
      (presets) => {
        if (mine === generation) set({ presets, error: null });
        return presets;
      },
      (err: unknown) => {
        if (mine === generation) set({ error: messageOf(err) });
        return null;
      },
    )
    .finally(() => {
      if (mine === generation) set({ reading: false });
      inFlight = null;
    });
  return inFlight;
}

/** Reads once per session. */
export function ensurePresets(): void {
  if (!current.attempted && !inFlight) void readPresets();
}

/** The whole library as the server just answered it (import). */
export function setPresets(presets: Preset[]): void {
  set({ presets, error: null });
}

/** One preset as the server just answered it (create, update, duplicate). */
export function upsertPreset(preset: Preset): void {
  const list = current.presets ?? [];
  const at = list.findIndex((p) => p.id === preset.id);
  set({ presets: at === -1 ? [...list, preset] : list.map((p, i) => (i === at ? preset : p)) });
}

export function removePreset(id: string): void {
  set({ presets: (current.presets ?? []).filter((p) => p.id !== id) });
}

export function getPresets(): PresetStoreState {
  return current;
}

/** Test seam: a cold session. */
export function resetPresets(): void {
  generation++;
  inFlight = null;
  current = EMPTY;
  for (const l of listeners) l();
}

export function usePresets(): PresetStoreState {
  return useSyncExternalStore(subscribe, () => current, () => current);
}
