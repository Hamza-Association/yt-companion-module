import { useEffect } from "react";
import { PresetBackup } from "../features/presets/PresetBackup.js";
import { PresetLibrary } from "../features/presets/PresetLibrary.js";
import { ensurePresets } from "../lib/presetStore.js";

/**
 * Presets (spec 4.10): the library of one-press updates, then the backup. Applying one with
 * variables opens the fill step, which the shell shows over any page (Companion's fill requests
 * open it too).
 */
export function PresetsPage() {
  useEffect(() => ensurePresets(), []);
  return (
    <div className="flex flex-col gap-4">
      <PresetLibrary />
      <PresetBackup />
    </div>
  );
}
