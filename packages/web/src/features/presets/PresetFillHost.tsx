import { useEffect, useId, useRef, useState } from "react";
import { BellRing } from "lucide-react";
import { isolate, type FillRequest } from "@app/shared";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { Preset } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { announce } from "../../lib/announcer.js";
import { decidedTarget, type DecidedTarget } from "../../lib/decidedTarget.js";
import { fillPopupsOn } from "../../lib/fillPopups.js";
import { toast } from "sonner";
import { flash } from "../../lib/flash.js";
import {
  FillRequestTracker,
  closeFill,
  getFillSession,
  isBusyFill,
  markFillDirty,
  openFill,
  shouldAutoClose,
  stillPending,
  useFillSession,
  type FillSession,
} from "../../lib/presetFill.js";
import { applyBlockedReason, makesPublic } from "../../lib/presetLibrary.js";
import { ensurePresets, getPresets, readPresets } from "../../lib/presetStore.js";
import { resolvePresetText, templateLabel } from "../../lib/template.js";
import { FillStep, FillTitle, applyPresetVars, fillTitleText } from "../fill/FillStep.js";
import { adHocLanding } from "../live/AdHocDialog.js";
import { ConfirmPublic } from "../live/ConfirmPublic.js";

/** Spec 4.12, for a request naming a preset this dashboard cannot find even after re-reading. */
export const unknownPresetMessage = (id: string) => `Companion asked to fill unknown preset “${isolate(id)}”`;

/**
 * The fill step, over whatever page is open (spec 4.12, 6.1). Mounted once in the shell, so a
 * "Request fill" key reaches the operator wherever they are, and the Presets page opens the same
 * step rather than a second one.
 *
 * Companion's requests ride the state push. Each is opened once; a preset this copy of the library
 * does not know is re-read first, and dropped if a newer press (or expiry) replaced it meanwhile.
 * A step Companion opened closes when its request ends — unless someone has typed in it. One the
 * operator opened, or one being typed in, is never taken away: a newer request waits for it to
 * close, and opens then if it is still pending. A dashboard whose "Fill pop-ups on this device" is
 * off opens none of Companion's requests: it says each one in a toast with Open instead.
 */
/** As long as the server holds a fill request (30 s), so Open is offered while it can be answered. */
export const FILL_REQUEST_TOAST_MS = 30_000;

export function PresetFillHost() {
  const d = useDashboard();
  const pending = d.state?.fillRequest ?? null;
  const pendingRef = useRef<FillRequest | null>(pending);
  pendingRef.current = pending;
  const tracker = useRef(new FillRequestTracker());
  const waiting = useRef<FillRequest | null>(null);
  const session = useFillSession();

  // The library is read once when the dashboard opens (spec checklist 17).
  useEffect(() => ensurePresets(), []);

  useEffect(() => {
    const take = async (request: FillRequest) => {
      // "Fill pop-ups on this device" is off here (Settings → Notifications): this dashboard lets
      // Companion's request pass. Read at the request, so a change applies to the next one. The
      // step the operator opens from Presets is not a pop-up, and still opens.
      let preset = getPresets().presets?.find((p) => p.id === request.presetId);
      if (!preset) {
        const fresh = await readPresets();
        // Replaced by a newer press, or expired, while the library was read: it does not open.
        if (!stillPending(request, pendingRef.current)) return;
        preset = fresh?.find((p) => p.id === request.presetId);
        if (!preset) {
          flash(unknownPresetMessage(request.presetId), "err");
          return;
        }
      }
      if (!fillPopupsOn()) {
        // Off means no pop-up, not that nobody hears it: a toast that takes nothing over says the
        // request came, and Open opens it here while it lasts (review of #114).
        const found = preset;
        toast.info(`Companion asked to fill “${isolate(templateLabel(found.title))}”. Pop-ups are off here.`, {
          id: `fill-request-${request.id}`,
          duration: FILL_REQUEST_TOAST_MS,
          action: {
            label: "Open",
            onClick: () => {
              const live = stillPending(request, pendingRef.current);
              openFill(found, live ? { kind: "request", requestId: request.id } : undefined);
            },
          },
        });
        return;
      }
      if (isBusyFill(getFillSession())) {
        waiting.current = request;
        const sentence = `Companion asked to fill “${isolate(templateLabel(preset.title))}”. It opens when you close this one.`;
        flash(sentence);
        return;
      }
      openFill(preset, { kind: "request", requestId: request.id });
      announce(`Companion asked for a fill. ${fillTitleText(preset.title)}`, "polite");
    };

    if (shouldAutoClose(getFillSession(), pending)) closeFill();
    const request = tracker.current.claim(pending);
    if (request) void take(request);
    // Keyed on the request id: the same request rides every push until it ends.
  }, [pending?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // A request that waited for the step to close opens now, if the server still holds it.
  useEffect(() => {
    if (session !== null || !waiting.current) return;
    const request = waiting.current;
    waiting.current = null;
    if (!stillPending(request, pendingRef.current) || !fillPopupsOn()) return;
    const preset = getPresets().presets?.find((p) => p.id === request.presetId);
    if (preset) openFill(preset, { kind: "request", requestId: request.id });
  }, [session]);

  return <PresetFillDialog session={session} />;
}

/** The dialog around the shared fill step: the title, the close button, and the public question. */
function PresetFillDialog({ session }: { session: FillSession | null }) {
  const d = useDashboard();
  const noteId = useId();
  const [asking, setAsking] = useState(false);
  const answer = useRef<((go: boolean) => void) | null>(null);
  const stateRef = useRef(d.state);
  stateRef.current = d.state;
  const livenessRef = useRef(d.liveness);
  livenessRef.current = d.liveness;
  // The broadcast the apply was decided for, captured at the press, before any question: the
  // question names it and the apply carries its id, so a target that moves meanwhile is refused.
  const [decided, setDecided] = useState<DecidedTarget>({ id: null, title: null });
  const decidedRef = useRef(decided);

  const settle = (go: boolean) => {
    answer.current?.(go);
    answer.current = null;
  };

  // A question left open when the step goes away is a "no".
  useEffect(() => {
    if (!session) {
      settle(false);
      setAsking(false);
    }
  }, [session]);

  const preset = session?.preset ?? null;
  const fromCompanion = session?.origin.kind === "request";

  const confirmApply = (p: Preset) => () => {
    const target = decidedTarget(stateRef.current);
    decidedRef.current = target;
    setDecided(target);
    if (!makesPublic(p.privacyStatus, stateRef.current, livenessRef.current)) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      answer.current = resolve;
      setAsking(true);
    });
  };

  const apply = (p: Preset, request: boolean) => async (vars: Record<string, string>) => {
    const outcome = await applyPresetVars(p.id, vars, decidedRef.current.id);
    if (outcome === "applied") {
      const title = resolvePresetText(p, vars).title || p.title;
      flash(request ? "Preset applied to YouTube" : `Applied “${isolate(title)}” to YouTube`);
      closeFill();
    }
    return outcome;
  };

  return (
    <Dialog open={session !== null} onOpenChange={(open) => !open && closeFill()}>
      {session && preset && (
        <DialogContent aria-describedby={noteId} className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg">
          <DialogHeader className="pr-8">
            {fromCompanion && (
              <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <BellRing aria-hidden className="size-3.5" />
                From a Companion key
              </p>
            )}
            <DialogTitle className="font-normal">
              <FillTitle title={preset.title} />
            </DialogTitle>
            {d.state && <p className="text-sm font-medium">{adHocLanding(d.state)}</p>}
          </DialogHeader>
          <FillStep
            key={session.key}
            preset={preset}
            noteId={noteId}
            apply={apply(preset, fromCompanion)}
            confirmApply={confirmApply(preset)}
            onCancel={closeFill}
            onDirty={() => markFillDirty(true)}
            unavailable={applyBlockedReason(d.state, d)}
          />
          <ConfirmPublic
            open={asking}
            onOpenChange={(open) => {
              setAsking(open);
              if (!open) settle(false);
            }}
            title={decided.title}
            onConfirm={() => settle(true)}
          />
        </DialogContent>
      )}
    </Dialog>
  );
}
