import { useRef, useState } from "react";
import { isolate } from "@app/shared";
import { api, type Preset } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { decidedTarget, NO_BROADCAST, type DecidedTarget } from "../../lib/decidedTarget.js";
import { flash, messageOf } from "../../lib/flash.js";
import { openFill } from "../../lib/presetFill.js";
import { makesPublic } from "../../lib/presetLibrary.js";
import { extractVars } from "../../lib/template.js";

/** The public question: the preset and the broadcast it was opened about, kept while it fades. */
interface Question {
  open: boolean;
  preset: Preset | null;
  target: DecidedTarget;
}

/**
 * "Apply now" (spec 4.12). A preset with variables opens the fill step; one without is applied at
 * once — after asking, when it would make the target public. Applying edits the target and never
 * creates a broadcast. The broadcast is decided at the press (or when the question opens) and sent
 * as `expectTargetId`, so a target that moves meanwhile is refused rather than written to.
 */
export function useApplyPreset() {
  const d = useDashboard();
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [question, setQuestion] = useState<Question>({ open: false, preset: null, target: { id: null, title: null } });

  // One apply at a time. A double press of the same Apply lands before React re-renders and is
  // dropped; another preset pressed meanwhile is told why nothing happened, never dropped in silence.
  const sending = useRef<string | null>(null);

  const send = async (preset: Preset, target: DecidedTarget) => {
    // No broadcast decided on: nothing is sent, or the server would pick whatever resolves.
    if (!target.id) {
      flash(NO_BROADCAST, "err");
      return;
    }
    if (sending.current !== null) {
      if (sending.current !== preset.id) flash("Another preset is still being applied — press again when it has finished.", "err");
      return;
    }
    sending.current = preset.id;
    setApplyingId(preset.id);
    try {
      const res = await api.action.preset(preset.id, undefined, target.id);
      if (res.success) flash(`Applied “${isolate(preset.title)}” to YouTube`);
      else flash(res.error?.message ?? "The preset was not applied.", "err");
    } catch (err) {
      flash(messageOf(err), "err");
    } finally {
      sending.current = null;
      setApplyingId(null);
    }
  };

  const start = (preset: Preset) => {
    if (extractVars(preset).length > 0) {
      // The fill step asks the public question itself, after the values are in.
      openFill(preset);
      return;
    }
    const target = decidedTarget(d.state);
    if (makesPublic(preset.privacyStatus, d.state, d.liveness)) setQuestion({ open: true, preset, target });
    else void send(preset, target);
  };

  return {
    applyingId,
    start,
    /** The public question: open, and the title of the broadcast it names. */
    question: { open: question.open, title: question.target.title },
    /** Settles when the apply has; the question stays open until then. */
    confirm: async () => {
      if (question.preset) await send(question.preset, question.target);
    },
    dismiss: () => setQuestion((q) => ({ ...q, open: false })),
  };
}
