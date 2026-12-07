import { useState } from "react";
import { isolate } from "@app/shared";
import { api, type Preset } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { flash, messageOf } from "../../lib/flash.js";
import { openFill } from "../../lib/presetFill.js";
import { makesPublic } from "../../lib/presetLibrary.js";
import { extractVars } from "../../lib/template.js";

/**
 * "Apply now" (spec 4.12). A preset with variables opens the fill step; one without is applied at
 * once — after asking, when it would make the target public. Applying edits the target and never
 * creates a broadcast.
 */
export function useApplyPreset() {
  const d = useDashboard();
  const [applyingId, setApplyingId] = useState<string | null>(null);
  /** The preset waiting on the public question, if any. */
  const [confirming, setConfirming] = useState<Preset | null>(null);

  const send = async (preset: Preset) => {
    setApplyingId(preset.id);
    try {
      const res = await api.action.preset(preset.id);
      if (res.success) flash(`Applied “${isolate(preset.title)}” to YouTube`);
      else flash(res.error?.message ?? "The preset was not applied.", "err");
    } catch (err) {
      flash(messageOf(err), "err");
    } finally {
      setApplyingId(null);
    }
  };

  const start = (preset: Preset) => {
    if (extractVars(preset).length > 0) {
      // The fill step asks the public question itself, after the values are in.
      openFill(preset);
      return;
    }
    if (makesPublic(preset.privacyStatus, d.state)) setConfirming(preset);
    else void send(preset);
  };

  return {
    applyingId,
    start,
    confirming,
    /** The public question's answers. */
    confirm: () => {
      const preset = confirming;
      setConfirming(null);
      if (preset) void send(preset);
    },
    dismiss: () => setConfirming(null),
  };
}
