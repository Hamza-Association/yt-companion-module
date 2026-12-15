import { useRef, useState } from "react";
import { isolate, type PressOutcome } from "@app/shared";
import { api, type Preset } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { decidedPress, PRESS_NOT_READ, type DecidedPress } from "../../lib/decidedTarget.js";
import { flash, messageOf } from "../../lib/flash.js";
import { openFill } from "../../lib/presetFill.js";
import { pressActsOn, pressCreatesOn, pressMakesPublic } from "../../lib/presetLibrary.js";
import { extractVars } from "../../lib/template.js";

/** The public question: the preset and the press it was opened about, kept while it fades. */
interface Question {
  open: boolean;
  preset: Preset | null;
  target: DecidedPress;
}

/** What the flash says once a press landed: what it did, to which broadcast. */
export function pressFlash(preset: Pick<Preset, "title">, outcome: PressOutcome | undefined): string {
  const title = outcome?.title ?? preset.title;
  if (outcome?.action === "created") return `Created “${isolate(title)}” on YouTube, starting now`;
  // Which broadcast it retitled, and a start moved to now (QA of #121, UX 6).
  const moved = outcome?.movedStart ? ", its start moved to now" : "";
  if (outcome?.was && outcome.was !== title) return `Updated “${isolate(outcome.was)}” on YouTube: now “${isolate(title)}”${moved}`;
  return `Applied “${isolate(title)}” to YouTube${moved}`;
}

/** {@link pressFlash}, followed by the server's warning when the press landed with one. */
export function pressFlashWith(preset: Pick<Preset, "title">, outcome: PressOutcome | undefined, warning?: string | null): string {
  const done = pressFlash(preset, outcome);
  return warning ? `${done}. ${warning}` : done;
}

/**
 * "Apply now" (spec 4.12). A preset with variables opens the fill step; one without is applied at
 * once — after asking, when it would make the broadcast public. One press updates the broadcast that
 * will air, or creates one starting now when none will (shared/presetPress.ts). What it does is
 * decided at the press (or when the question opens) from the state push, and sent as
 * `expectTargetId` (null for a create), so a decision that moves meanwhile is refused rather than
 * carried out somewhere else.
 */
export function useApplyPreset() {
  const d = useDashboard();
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [question, setQuestion] = useState<Question>({
    open: false,
    preset: null,
    target: { action: "none", id: null, title: null, reason: PRESS_NOT_READ },
  });

  // One apply at a time. A double press of the same Apply lands before React re-renders and is
  // dropped; another preset pressed meanwhile is told why nothing happened, never dropped in silence.
  const sending = useRef<string | null>(null);

  const send = async (preset: Preset, target: DecidedPress) => {
    // Nothing a press could do (paused, not known, nothing to create with): nothing is sent.
    if (target.action === "none") {
      flash(target.reason ?? PRESS_NOT_READ, "err");
      return;
    }
    if (sending.current !== null) {
      if (sending.current !== preset.id) flash("Another preset is still being applied — press again when it has finished.", "err");
      return;
    }
    sending.current = preset.id;
    setApplyingId(preset.id);
    try {
      const res = await api.action.preset(preset.id, undefined, target.action === "update" ? target.id : null);
      // Landed with a part left undone (the broadcast is not on the OBS key, so it won't air): said
      // as a warning beside what landed, never as a plain success (tenth review of #121).
      if (res.success) flash(pressFlashWith(preset, res.press, res.warning), res.warning ? "warn" : "ok");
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
    // This preset's own readout: what the server decides for it (its own key, or any key for Keep).
    const target = decidedPress(d.state, preset.id);
    if (pressMakesPublic(preset.privacyStatus, d.state, d.liveness, preset.id)) setQuestion({ open: true, preset, target });
    else void send(preset, target);
  };

  return {
    applyingId,
    start,
    /**
     * The public question: open, the title of the broadcast it names, whether it creates one and on
     * which key, and where the broadcast it updates stands (QA of #121, bug 2 and UX 5).
     */
    question: {
      open: question.open,
      title: question.target.title,
      creates: question.target.action === "create",
      createsOn: question.preset ? pressCreatesOn(question.preset, d.settings, d.streams) : null,
      actsOn: question.preset ? pressActsOn(d.state, question.preset.id) : undefined,
    },
    /** Settles when the apply has; the question stays open until then. */
    confirm: async () => {
      if (question.preset) await send(question.preset, question.target);
    },
    dismiss: () => setQuestion((q) => ({ ...q, open: false })),
  };
}
