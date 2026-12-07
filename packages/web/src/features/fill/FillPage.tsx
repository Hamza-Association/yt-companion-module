import { useEffect, useRef, useState } from "react";
import { CircleAlert, CircleCheck, CornerDownLeft, SearchX, TriangleAlert, Tv } from "lucide-react";
import { isolate, type CompanionAddressSetting } from "@app/shared";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { Bidi } from "@/components/bidi";
import { cn } from "@/lib/utils";
import { api, type Preset } from "../../api.js";
import { useAnnouncement, type Politeness } from "../../lib/announcer.js";
import { decidedTarget, type DecidedTarget } from "../../lib/decidedTarget.js";
import { messageOf } from "../../lib/flash.js";
import { claimFill, fillOnceKey, navigationKind, releaseFill, sessionStore } from "../../lib/fillOnce.js";
import { decideReturn, needsSavedAddress, returnLabel } from "../../lib/fillReturn.js";
import type { FillRoute } from "../../lib/fillRoute.js";
import { plainTemplate } from "../../lib/fillStep.js";
import { extractVars, resolvePresetText } from "../../lib/template.js";
import { GateFrame } from "../../boot/GateFrame.js";
import { ConfirmPublic } from "../live/ConfirmPublic.js";
import { FillStep, TemplateText, applyPresetVars, type FillApplyOutcome } from "./FillStep.js";

/** Where the refusal sends an admin to allow a return address (spec 4.16.9). */
export const COMPANION_ADDRESS_SETTING_URL = "/settings#companion-address";

type Refusal = { target: string; reason: string };

/**
 * The page's phases (spec 6.2). From "applying" on, `title` is what is being applied: the preset's
 * title, or for a preset with variables the title as filled in.
 */
type Phase =
  | { kind: "loading" }
  | { kind: "no-preset" }
  | { kind: "unknown"; id: string }
  | { kind: "no-target" }
  | { kind: "fill"; preset: Preset }
  | { kind: "confirm"; preset: Preset }
  | { kind: "applying"; title: string }
  | { kind: "applied"; title: string; checking: boolean; refused: Refusal | null; again: boolean }
  | { kind: "returning"; title: string; to: string }
  | { kind: "failed"; title: string | null; message: string };

export interface FillPageProps {
  /** The parsed link, or null when it names no preset. */
  route: FillRoute | null;
  /** Leaves the page (the return trip, Cancel). Defaults to a real navigation. */
  navigate?: (url: string) => void;
  /** How long to wait for the saved Companion address after applying. */
  redirectTimeoutMs?: number;
  /** The page's own origin, for same-origin returns. */
  origin?: string;
}

/**
 * The `/fill` page (spec 6): a Companion key, or a phone push, opens it to apply one preset. It
 * stands on its own, outside the dashboard: a phone opens it in a fresh tab, one-handed, mid-show.
 *
 * Applying never depends on the return trip. The saved Companion address is read beside the apply
 * (and only when the link's return target needs it), and whatever becomes of that request, the
 * preset is applied first; a refused or unreadable return only means the page stays and says why.
 */
export function FillPage({
  route,
  navigate = (url) => window.location.assign(url),
  redirectTimeoutMs,
  origin = window.location.origin,
}: FillPageProps) {
  const [phase, setPhase] = useState<Phase>(route ? { kind: "loading" } : { kind: "no-preset" });
  // The broadcast this page writes to, read on open and shown before anything is applied. Its id
  // goes with the apply, so the server refuses if the target moved meanwhile (recheck, item 3).
  const [target, setTarget] = useState<DecidedTarget>({ id: null, title: null });
  const targetRef = useRef(target);
  targetRef.current = target;
  // The public question. This page has no live contact to vouch for a public target, so a public
  // preset always asks. `answer` settles the fill step's question; the applied-at-once path asks
  // from its own card.
  const [asking, setAsking] = useState(false);
  const answer = useRef<((go: boolean) => void) | null>(null);
  const claimed = useRef(false);
  // Make public was pressed: the question's closing is not a "keep it as it is".
  const confirmed = useRef(false);
  const started = useRef(false);
  const address = useRef<Promise<CompanionAddressSetting> | null>(null);
  // The newest navigate, so a parent re-rendering with a new function mid-apply is still obeyed.
  const leave = useRef(navigate);
  leave.current = navigate;
  // A page that has gone never navigates: an answer arriving after unmount is dropped.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /** After a successful apply: return if the link asks and the rule allows, otherwise stay and say. */
  const afterApply = async (title: string) => {
    const redirect = route?.redirect ?? null;
    if (!redirect) {
      setPhase({ kind: "applied", title, checking: false, refused: null, again: false });
      return;
    }
    setPhase({ kind: "applied", title, checking: true, refused: null, again: false });
    const verdict = await decideReturn(redirect, {
      origin,
      address: address.current ?? (() => api.companionAddress.get()),
      timeoutMs: redirectTimeoutMs,
    });
    if (!alive.current) return;
    if (verdict.ok) {
      setPhase({ kind: "returning", title, to: returnLabel(verdict) });
      leave.current(verdict.url);
    } else {
      setPhase({ kind: "applied", title, checking: false, refused: { target: verdict.target, reason: verdict.reason }, again: false });
    }
  };

  /**
   * Applies a preset that needs no values, holding this tab's once-per-tab claim. Settles once the
   * apply has; the return trip after it runs on its own, so a question waiting on this closes.
   */
  const applyAtOnce = async (preset: Preset) => {
    setPhase({ kind: "applying", title: preset.title });
    const outcome = await applyPresetVars(preset.id, {}, targetRef.current.id);
    if (outcome !== "applied") {
      if (route) releaseFill(fillOnceKey(route), sessionStore());
      claimed.current = false;
      setPhase({ kind: "failed", title: preset.title, message: outcome === "cancelled" ? "Nothing was sent." : outcome.error });
      return;
    }
    void afterApply(preset.title);
  };

  /** Claims this tab's one apply; false (and the "applied already" card) when it was used. */
  const claim = (preset: Preset): boolean => {
    if (claimed.current || !route) return true;
    if (!claimFill(fillOnceKey(route), navigationKind(), sessionStore())) {
      setPhase({ kind: "applied", title: preset.title, checking: false, refused: null, again: true });
      return false;
    }
    claimed.current = true;
    return true;
  };

  /** "Keep it as it is" on the applied-at-once question: nothing sent, the claim given back. */
  const keep = () => {
    if (route && claimed.current) releaseFill(fillOnceKey(route), sessionStore());
    claimed.current = false;
  };

  useEffect(() => {
    // Once per page: StrictMode's second effect run, and any re-render, must not apply again.
    if (started.current || !route) return;
    started.current = true;
    // Asked for beside the apply, never before it; a rejection is read later, by decideReturn.
    if (route.redirect && needsSavedAddress(route.redirect, origin)) {
      const pending = api.companionAddress.get();
      pending.catch(() => {});
      address.current = pending;
    }
    void (async () => {
      let presets: Preset[];
      let decided: DecidedTarget;
      try {
        // The broadcast is read with the presets: nothing is applied before the page can say which
        // broadcast it would change.
        const [list, state] = await Promise.all([api.presets.list(), api.state()]);
        presets = list;
        decided = state.status.noTarget ? { id: null, title: null } : decidedTarget(state);
      } catch (err) {
        setPhase({ kind: "failed", title: null, message: messageOf(err) });
        return;
      }
      const preset = presets.find((p) => p.id === route.presetId);
      if (!preset) {
        setPhase({ kind: "unknown", id: route.presetId });
        return;
      }
      setTarget(decided);
      targetRef.current = decided;
      // No broadcast: nothing is applied. Sent without an id, the server would pick whatever
      // resolves by then.
      if (!decided.id) {
        setPhase({ kind: "no-target" });
        return;
      }
      if (extractVars(preset).length > 0) {
        setPhase({ kind: "fill", preset });
        return;
      }
      if (!claim(preset)) return;
      if (preset.privacyStatus === "public") {
        setPhase({ kind: "confirm", preset });
        setAsking(true);
        return;
      }
      await applyAtOnce(preset);
    })();
    // The route is fixed for the life of the page.
  }, []);

  const [message, politeness] = phaseAnnouncement(phase);
  useAnnouncement(message, politeness);

  return (
    <GateFrame>
      <Card>
        <FillCard
          phase={phase}
          target={target}
          onCancel={() => leave.current("/")}
          onAsk={(preset) => {
            if (claim(preset)) setAsking(true);
          }}
          confirmApply={(preset) =>
            preset.privacyStatus === "public"
              ? () =>
                  new Promise<boolean>((resolve) => {
                    answer.current = resolve;
                    setAsking(true);
                  })
              : undefined
          }
          apply={async (preset, vars) => {
            const outcome: FillApplyOutcome = await applyPresetVars(preset.id, vars, targetRef.current.id);
            // Say what went out: the title as filled in, not the template it came from.
            if (outcome === "applied") void afterApply(resolvePresetText(preset, vars).title || preset.title);
            // Refused (the target moved, say): read it again, so the step names the broadcast the
            // next press would change, or says there is none.
            else if (outcome !== "cancelled") {
              api.state().then(
                (state) => setTarget(state.status.noTarget ? { id: null, title: null } : decidedTarget(state)),
                () => {},
              );
            }
            return outcome;
          }}
        />
      </Card>
      <ConfirmPublic
        open={asking}
        onOpenChange={(open) => {
          setAsking(open);
          if (!open) {
            if (confirmed.current) {
              // Closing after Make public: the apply has its claim.
              confirmed.current = false;
            } else if (answer.current) {
              // Closed without Make public: the fill step's question is a "no"...
              answer.current(false);
              answer.current = null;
            } else {
              // ...and the at-once path gives its claim back, so a reload asks again.
              keep();
            }
          }
        }}
        title={target.title}
        actsOn="It acts on the broadcast named on this page."
        onConfirm={async () => {
          confirmed.current = true;
          if (answer.current) {
            const go = answer.current;
            answer.current = null;
            go(true);
          } else if (phase.kind === "confirm") {
            await applyAtOnce(phase.preset);
          }
        }}
      />
    </GateFrame>
  );
}

/** A title for a spoken sentence: variables by name, isolated. */
const spoken = (title: string) => isolate(plainTemplate(title));

/** What is said aloud for each phase: status, except a failure, which is an alert. */
function phaseAnnouncement(phase: Phase): [string, Politeness] {
  switch (phase.kind) {
    case "loading":
      return ["Opening fill…", "polite"];
    case "no-preset":
      return [`${NO_PRESET_TITLE}. ${NO_PRESET_HINT}`, "assertive"];
    case "unknown":
      return [`No preset matches “${isolate(phase.id)}”. Check the button’s preset id.`, "assertive"];
    case "no-target":
      return [`Can’t apply. ${NO_TARGET_TITLE}. ${NO_TARGET_HINT}`, "assertive"];
    case "fill":
      return [`Fill “${spoken(phase.preset.title)}”`, "polite"];
    case "confirm":
      return [`Apply “${spoken(phase.preset.title)}”? It makes the broadcast public, so it asks first.`, "polite"];
    case "applying":
      return [`Applying “${spoken(phase.title)}”…`, "polite"];
    case "returning":
      return [`Returning to ${phase.to}…`, "polite"];
    case "applied": {
      const head = `Applied “${spoken(phase.title)}”. ${phase.again ? AGAIN_NOTE : APPLIED_NOTE}`;
      if (phase.refused) {
        return [
          `${head} Not returning to Companion. ${phase.refused.reason} The link asked to return to ${isolate(phase.refused.target)}.`,
          "polite",
        ];
      }
      return [phase.checking ? `${head} Checking where to return…` : head, "polite"];
    }
    case "failed":
      return [`Can’t apply. ${phase.message}`, "assertive"];
  }
}

const APPLIED_NOTE = "Live target updated on YouTube.";
const AGAIN_NOTE = "This tab applied it already, so reloading did not apply it again.";
const NO_PRESET_TITLE = "This link names no preset";
const NO_PRESET_HINT = "Copy the button’s URL again from Copy URL on the Presets page. It ends with ?preset= and the preset id.";

/**
 * Where the apply lands, said before it is pressed: "Will update", then the broadcast's title on a
 * line of its own, isolated, with no quotes round it. Wrapped on a phone, a right-to-left title in
 * quotes set left to right strands a quote mark at the wrong end of a line (as `FillTitle` avoids).
 */
function TargetLanding({ target }: { target: DecidedTarget }) {
  if (!target.title) return <>Will update the target broadcast</>;
  return (
    <span className="grid gap-0.5">
      <span>Will update</span>{" "}
      <Bidi className="block font-semibold">{target.title}</Bidi>
    </span>
  );
}

const NO_TARGET_TITLE = "No broadcast to change";
const NO_TARGET_HINT = "Nothing was applied. Prepare a broadcast on Schedule, or go live, then press the button again.";

function FillCard({
  phase,
  target,
  onCancel,
  onAsk,
  confirmApply,
  apply,
}: {
  phase: Phase;
  target: DecidedTarget;
  onCancel: () => void;
  /** Opens the public question again, for a preset applied at once. */
  onAsk: (preset: Preset) => void;
  confirmApply: (preset: Preset) => (() => Promise<boolean>) | undefined;
  apply: (preset: Preset, vars: Record<string, string>) => Promise<FillApplyOutcome>;
}) {
  switch (phase.kind) {
    case "loading":
      return (
        <CardContent className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
          <Spinner aria-hidden role={undefined} /> Opening fill…
        </CardContent>
      );

    case "no-preset":
      return (
        <>
          <Heading icon={<SearchX aria-hidden />} tone="destructive" status="Can’t apply" title={NO_PRESET_TITLE} />
          <CardContent>
            <p className="text-sm text-muted-foreground">{NO_PRESET_HINT}</p>
          </CardContent>
          <DashboardFooter />
        </>
      );

    case "unknown":
      return (
        <>
          <Heading
            icon={<SearchX aria-hidden />}
            tone="destructive"
            status="Can’t apply"
            title={
              <>
                No preset matches “<Bidi>{phase.id}</Bidi>”.
              </>
            }
          />
          <CardContent>
            <p className="text-sm text-muted-foreground">Check the button’s preset id.</p>
          </CardContent>
          <DashboardFooter />
        </>
      );

    case "no-target":
      return (
        <>
          <Heading icon={<Tv aria-hidden />} tone="destructive" status="Can’t apply" title={NO_TARGET_TITLE} />
          <CardContent>
            <p className="text-sm text-muted-foreground">{NO_TARGET_HINT}</p>
          </CardContent>
          <DashboardFooter />
        </>
      );

    case "fill":
      return (
        <>
          <Heading status="Fill" quoted={phase.preset.title} />
          <CardContent>
            <FillStep
              preset={phase.preset}
              roomy
              landing={<TargetLanding target={target} />}
              unavailable={target.id ? null : "No broadcast to change — prepare one on Schedule, or go live"}
              onCancel={onCancel}
              confirmApply={confirmApply(phase.preset)}
              apply={(vars) => apply(phase.preset, vars)}
            />
          </CardContent>
        </>
      );

    case "confirm":
      return (
        <>
          <Heading status="Apply" quoted={phase.preset.title} />
          <CardContent className="grid gap-2">
            <p className="text-sm font-medium">
              <TargetLanding target={target} />
            </p>
            <p className="text-sm text-muted-foreground">
              This preset makes the broadcast public, so it asks first. Nothing has been applied yet.
            </p>
          </CardContent>
          <CardFooter className="flex flex-wrap gap-2">
            <Button size="lg" className="w-full sm:w-auto" onClick={() => onAsk(phase.preset)}>
              Apply now
            </Button>
            <Button size="lg" variant="outline" className="w-full sm:w-auto" onClick={onCancel}>
              Cancel
            </Button>
          </CardFooter>
        </>
      );

    case "applying":
      return (
        <>
          <Heading icon={<Spinner aria-hidden role={undefined} />} tone="muted" status="Applying" quoted={phase.title} ellipsis />
          <CardContent>
            <p className="text-sm text-muted-foreground">Updating the live target on YouTube.</p>
          </CardContent>
        </>
      );

    case "returning":
      return (
        <>
          <Heading icon={<CircleCheck aria-hidden />} tone="success" status="Applied" quoted={phase.title} />
          <CardContent className="flex items-center gap-2 text-sm text-muted-foreground">
            <CornerDownLeft aria-hidden className="size-4 shrink-0" />
            <span>Returning to {phase.to}…</span>
            <Spinner aria-hidden role={undefined} />
          </CardContent>
        </>
      );

    case "applied":
      return (
        <>
          <Heading icon={<CircleCheck aria-hidden />} tone="success" status="Applied" quoted={phase.title} />
          <CardContent className="grid gap-4">
            <p className="text-sm text-muted-foreground">{phase.again ? AGAIN_NOTE : APPLIED_NOTE}</p>
            {phase.checking && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner aria-hidden role={undefined} /> Checking where to return…
              </p>
            )}
            {phase.refused && <RefusedReturn refusal={phase.refused} />}
          </CardContent>
          {!phase.checking && <DashboardFooter />}
        </>
      );

    case "failed":
      return (
        <>
          <Heading icon={<CircleAlert aria-hidden />} tone="destructive" status="Can’t apply" quoted={phase.title} />
          <CardContent>
            <p className="text-sm">{phase.message}</p>
          </CardContent>
          <DashboardFooter />
        </>
      );
  }
}

/** The return trip the rule would not take: what the link asked for, why not, and where to allow it. */
function RefusedReturn({ refusal }: { refusal: Refusal }) {
  return (
    <Alert variant="warning" role={undefined}>
      <TriangleAlert aria-hidden />
      <AlertTitle>Not returning to Companion</AlertTitle>
      <AlertDescription className="grid gap-3 text-foreground">
        <p>{refusal.reason}</p>
        <div className="grid gap-1">
          <p className="text-xs text-muted-foreground">The link asked to return to</p>
          <code dir="ltr" className="block rounded-md bg-muted px-2 py-1.5 font-mono text-xs break-all text-foreground">
            {refusal.target}
          </code>
        </div>
        <a href={COMPANION_ADDRESS_SETTING_URL} className="w-fit font-medium text-primary underline underline-offset-4">
          Settings → Companion address
        </a>
      </AlertDescription>
    </Alert>
  );
}

function DashboardFooter() {
  return (
    <CardFooter>
      <Button asChild variant="outline" size="lg" className="w-full sm:w-auto">
        <a href="/">Open dashboard</a>
      </Button>
    </CardFooter>
  );
}

const TONE = {
  success: "text-success",
  destructive: "text-destructive",
  muted: "text-muted-foreground",
  neutral: "text-muted-foreground",
} as const;

/**
 * The card's heading: what is happening, then the preset it is happening to, large. One h1, so its
 * accessible name reads as the sentence `Applied “{title}”`. The title is isolated in its own
 * direction inside the quotes, as everywhere else in the dashboard.
 */
function Heading({
  status,
  icon,
  tone = "neutral",
  quoted,
  title,
  ellipsis = false,
}: {
  status: string;
  icon?: React.ReactNode;
  tone?: keyof typeof TONE;
  /** A preset title (variables shown by name), in quotes. */
  quoted?: string | null;
  /** Anything else to show large. */
  title?: React.ReactNode;
  ellipsis?: boolean;
}) {
  const large = "text-xl leading-snug font-semibold text-pretty sm:text-2xl";
  return (
    <CardHeader>
      <h1 className="grid gap-1.5">
        <span className={cn("flex items-center gap-1.5 text-sm font-medium [&_svg]:size-4", TONE[tone])}>
          {icon}
          {status}
        </span>
        {/* Between the two lines, so the heading's name reads as one sentence. A grid drops it visually. */}
        {(quoted || title) && " "}
        {quoted && (
          <span className={large}>
            “
            <Bidi>
              <TemplateText text={quoted} />
            </Bidi>
            ”{ellipsis && "…"}
          </span>
        )}
        {title && <span className={large}>{title}</span>}
      </h1>
    </CardHeader>
  );
}
