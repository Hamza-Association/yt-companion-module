import { useEffect, useId, useRef, useState } from "react";
import { BellRing } from "lucide-react";
import { FILL_REQUEST_TTL_MS, isolate, type FillRequest, type PressOutcome } from "@app/shared";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { Preset } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { announce } from "../../lib/announcer.js";
import { decidedPress, pressLanding, PRESS_NOT_READ, type DecidedPress } from "../../lib/decidedTarget.js";
import { fillPopupsOn } from "../../lib/fillPopups.js";
import { toast } from "sonner";
import { FLASH_MS, flash } from "../../lib/flash.js";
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
import { applyBlockedReason, pressActsOn, pressCreatesOn, pressMakesPublic } from "../../lib/presetLibrary.js";
import { ensurePresets, getPresets, readPresets } from "../../lib/presetStore.js";
import { resolvePresetText, templateLabel } from "../../lib/template.js";
import { FillStep, FillTitle, applyPresetVars, fillTitleText } from "../fill/FillStep.js";
import { pressFlash } from "./useApplyPreset.js";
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
/**
 * How long the pop-ups-off toast stays: what is left of the request's own life, counted from the
 * key press, so Open is offered only while the request can be answered. The toast is also taken
 * away the moment the request ends; this is the fallback. Never shorter than a flash, so a clock
 * that differs from the server's cannot make it vanish unread.
 */
export function fillRequestToastMs(request: FillRequest, now = Date.now()): number {
  const left = Date.parse(request.requestedAt) + FILL_REQUEST_TTL_MS - now;
  if (Number.isNaN(left)) return FILL_REQUEST_TTL_MS;
  return Math.min(FILL_REQUEST_TTL_MS, Math.max(FLASH_MS, left));
}

const requestToastId = (id: string) => `fill-request-${id}`;
const waitingSentence = (title: string) =>
  `Companion asked to fill “${isolate(templateLabel(title))}”. It opens when you close this one.`;

export function PresetFillHost() {
  const d = useDashboard();
  const pending = d.state?.fillRequest ?? null;
  const pendingRef = useRef<FillRequest | null>(pending);
  pendingRef.current = pending;
  const tracker = useRef(new FillRequestTracker());
  // A request held back by a busy step. `asked` marks one the operator chose with Open, which
  // opens when the step closes even with pop-ups off.
  const waiting = useRef<{ request: FillRequest; asked: boolean } | null>(null);
  const shownId = useRef<string | null>(null);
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
        // Open answers the request only while it lasts, and waits behind a busy step exactly as
        // the pop-up does.
        const found = preset;
        shownId.current = request.id;
        toast.info(`Companion asked to fill “${isolate(templateLabel(found.title))}”. Pop-ups are off here.`, {
          id: requestToastId(request.id),
          duration: fillRequestToastMs(request),
          action: {
            label: "Open",
            onClick: () => {
              if (!stillPending(request, pendingRef.current)) {
                flash("That request has ended");
                return;
              }
              if (isBusyFill(getFillSession())) {
                waiting.current = { request, asked: true };
                flash(waitingSentence(found.title));
                return;
              }
              openFill(found, { kind: "request", requestId: request.id });
            },
          },
        });
        return;
      }
      if (isBusyFill(getFillSession())) {
        waiting.current = { request, asked: false };
        flash(waitingSentence(preset.title));
        return;
      }
      openFill(preset, { kind: "request", requestId: request.id });
      announce(`Companion asked for a fill. ${fillTitleText(preset.title)}`, "polite");
    };

    // The toast for an ended or replaced request goes with it: its Open could no longer answer.
    if (shownId.current !== null && shownId.current !== pending?.id) {
      toast.dismiss(requestToastId(shownId.current));
      shownId.current = null;
    }
    if (shouldAutoClose(getFillSession(), pending)) closeFill();
    const request = tracker.current.claim(pending);
    if (request) void take(request);
    // Keyed on the request id: the same request rides every push until it ends.
  }, [pending?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // A request that waited for the step to close opens now, if the server still holds it.
  useEffect(() => {
    if (session !== null || !waiting.current) return;
    const { request, asked } = waiting.current;
    waiting.current = null;
    if (!stillPending(request, pendingRef.current) || (!fillPopupsOn() && !asked)) return;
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
  // What the apply was decided to do, captured at the press, before any question: the question
  // names it and the apply carries it, so a decision that moves meanwhile is refused.
  const [decided, setDecided] = useState<DecidedPress>({ action: "none", id: null, title: null, reason: PRESS_NOT_READ });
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
    const target = decidedPress(stateRef.current, p.id);
    decidedRef.current = target;
    setDecided(target);
    if (!pressMakesPublic(p.privacyStatus, stateRef.current, livenessRef.current, p.id)) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      answer.current = resolve;
      setAsking(true);
    });
  };

  const apply = (p: Preset, request: boolean) => async (vars: Record<string, string>) => {
    let landed: PressOutcome | undefined;
    let warning: string | null = null;
    const outcome = await applyPresetVars(p.id, vars, decidedRef.current, (o, w) => {
      landed = o;
      warning = w;
    });
    if (outcome === "applied") {
      const title = resolvePresetText(p, vars).title || p.title;
      const done = request && landed?.action !== "created" ? "Preset applied to YouTube" : pressFlash({ title }, landed);
      // A warning (the broadcast is not on the OBS key) is said with it, as a warning.
      flash(warning ? `${done}. ${warning}` : done, warning ? "warn" : "ok");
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
            {d.state && <p className="text-sm font-medium">{pressLanding(decidedPress(d.state, preset.id))}</p>}
          </DialogHeader>
          <FillStep
            key={session.key}
            preset={preset}
            noteId={noteId}
            apply={apply(preset, fromCompanion)}
            confirmApply={confirmApply(preset)}
            onCancel={closeFill}
            onDirty={() => markFillDirty(true)}
            unavailable={applyBlockedReason(d.state, d, preset.id)}
            creates={decidedPress(d.state, preset.id).action === "create"}
          />
          <ConfirmPublic
            open={asking}
            onOpenChange={(open) => {
              setAsking(open);
              if (!open) settle(false);
            }}
            title={decided.title}
            creates={decided.action === "create"}
            createsOn={pressCreatesOn(preset, d.settings, d.streams)}
            actsOn={pressActsOn(d.state, preset.id)}
            onConfirm={() => settle(true)}
          />
        </DialogContent>
      )}
    </Dialog>
  );
}
