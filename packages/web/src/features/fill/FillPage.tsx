import { useEffect, useId, useRef, useState } from "react";
import { CircleAlert, CircleCheck, CornerDownLeft, SearchX, TriangleAlert, Tv } from "lucide-react";
import { PRESS_NOT_KNOWN, isolate, type CompanionAddressSetting, type PressOutcome } from "@app/shared";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { Bidi } from "@/components/bidi";
import { cn } from "@/lib/utils";
import { api, type DashboardState, type Preset } from "../../api.js";
import { announce, useAnnouncement, type Politeness } from "../../lib/announcer.js";
import { CREATES_NOW, PRESS_NOT_READ, decidedPress, pressLanding, type DecidedPress } from "../../lib/decidedTarget.js";
import { messageOf } from "../../lib/flash.js";
import { alreadyFilled, fillOnceKey, markFilled, navigationKind, releaseFill, sessionStore } from "../../lib/fillOnce.js";
import { decideReturn, needsSavedAddress, returnLabel } from "../../lib/fillReturn.js";
import type { FillRoute } from "../../lib/fillRoute.js";
import { plainTemplate } from "../../lib/fillStep.js";
import { freshPress, pressKey } from "../../lib/freshTarget.js";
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
  /** Nothing waits to air: pressing creates a new broadcast, starting now (shared/presetPress.ts). */
  | { kind: "no-target"; preset: Preset }
  | { kind: "paused"; preset: Preset }
  | { kind: "fill"; preset: Preset }
  | { kind: "confirm"; preset: Preset }
  | { kind: "applying"; title: string; creates: boolean }
  | {
      kind: "applied";
      title: string;
      checking: boolean;
      refused: Refusal | null;
      again: boolean;
      created?: boolean;
      /** The server's warning: part of the press did not land (the broadcast is not on the OBS key). */
      warning?: string | null;
      /** For an update: what the broadcast was called before, and whether its start moved to now. */
      was?: string | null;
      movedStart?: boolean;
    }
  | { kind: "returning"; title: string; to: string; created?: boolean }
  /** `preset` is the one to try again; null when the page never got as far as one. */
  | { kind: "failed"; preset: Preset | null; message: string };

export interface FillPageProps {
  /** The parsed link, or null when it names no preset. */
  route: FillRoute | null;
  /** Leaves the page (the return trip, Cancel). Defaults to a real navigation. */
  navigate?: (url: string) => void;
  /** How long to wait for the saved Companion address after applying. */
  redirectTimeoutMs?: number;
  /** How long a TARGET_CHANGED refusal holds Apply while the server looks again. */
  targetTimeoutMs?: number;
  /** The page's own origin, for same-origin returns. */
  origin?: string;
  /** How often the page reads the state again while what a press does is not known yet. */
  knownPollMs?: number;
}

/**
 * Not known yet, for now: the server has not read the channel since it started, or a read for the
 * readout failed or timed out. The page reads again until it is known (twelfth review of #121,
 * item 4); any other reason a press would do nothing stands.
 */
const notKnownYet = (d: DecidedPress) => d.action === "none" && (d.reason === PRESS_NOT_KNOWN || d.reason === PRESS_NOT_READ);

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
  targetTimeoutMs = 10_000,
  origin = window.location.origin,
  knownPollMs = 1_500,
}: FillPageProps) {
  const [phase, setPhase] = useState<Phase>(route ? { kind: "loading" } : { kind: "no-preset" });
  // What a press does, named on the page: the broadcast it updates, or a new one. Read on open, and
  // again only after a TARGET_CHANGED refusal, with Apply held meanwhile, so it never changes under
  // a press.
  const [target, setTarget] = useState<DecidedPress>({ action: "none", id: null, title: null, reason: PRESS_NOT_READ });
  const targetRef = useRef(target);
  targetRef.current = target;
  const [checking, setChecking] = useState(false);
  // The YouTube API switch was off when the page read the state: nothing would be sent, so Apply is
  // held and the page says so before anything is typed (tester report 4, item 24).
  const [paused, setPaused] = useState(false);
  // What the fill step's Apply was pressed for: taken at the press, sent as `expectTargetId`.
  const decided = useRef(target);
  // The public question. This page has no live contact to vouch for a public target, so a public
  // preset always asks. `asked` is the broadcast it opened with: the one it names, and the one its
  // answer writes to, whatever the page reads meanwhile (recheck of round 4, item 1).
  const [asking, setAsking] = useState(false);
  const [asked, setAsked] = useState(target);
  const answer = useRef<((go: boolean) => void) | null>(null);
  const started = useRef(false);
  // An at-once apply is out, or asking: a second press before the page redraws does nothing.
  const inFlight = useRef(false);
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
  const afterApply = async (title: string, created = false, warning: string | null = null) => {
    const redirect = route?.redirect ?? null;
    const named = { was: landed.current?.was ?? null, movedStart: landed.current?.movedStart === true };
    // With a warning the page stays, so the person who pressed reads it before OBS starts.
    if (!redirect || warning) {
      setPhase({ kind: "applied", title, checking: false, refused: null, again: false, created, warning, ...named });
      return;
    }
    setPhase({ kind: "applied", title, checking: true, refused: null, again: false, created, ...named });
    const verdict = await decideReturn(redirect, {
      origin,
      address: address.current ?? (() => api.companionAddress.get()),
      timeoutMs: redirectTimeoutMs,
    });
    if (!alive.current) return;
    if (verdict.ok) {
      setPhase({ kind: "returning", title, to: returnLabel(verdict), created });
      leave.current(verdict.url);
    } else {
      setPhase({ kind: "applied", title, checking: false, refused: { target: verdict.target, reason: verdict.reason }, again: false, created, ...named });
    }
  };

  /** Asks before making `about` public. False when the question is closed any other way. */
  const ask = (about: DecidedPress) =>
    new Promise<boolean>((resolve) => {
      answer.current?.(false);
      answer.current = resolve;
      setAsked(about);
      setAsking(true);
    });
  const settle = (go: boolean) => {
    answer.current?.(go);
    answer.current = null;
  };

  // Whether the last apply that landed created its broadcast, for the note it ends on, and the
  // server's warning when part of it did not land.
  const created = useRef(false);
  const warned = useRef<string | null>(null);
  const landed = useRef<PressOutcome | null>(null);

  /** Sends the apply as decided: to the broadcast it updates, or creating one. */
  const send = async (preset: Preset, vars: Record<string, string>, to: DecidedPress): Promise<FillApplyOutcome> => {
    // Read beside the apply, never before it: only its stamp is used, to tell the cache that got
    // a write refused from the one the server's refresh brings.
    const before = api.state().catch(() => null);
    created.current = false;
    warned.current = null;
    landed.current = null;
    const outcome = await applyPresetVars(preset.id, vars, to, (o, w) => {
      landed.current = o;
      created.current = o.action === "created";
      warned.current = w;
    });
    if (typeof outcome === "object" && outcome.code === "TARGET_CHANGED") void lookAgain(pressKey(to), before);
    return outcome;
  };

  /** Holds Apply until the page can say again what the next press would do. */
  const lookAgain = async (refused: string, before: Promise<DashboardState | null>) => {
    setChecking(true);
    const found = await freshPress({
      refused,
      presetId: route?.presetId,
      before,
      read: api.state,
      alive: () => alive.current,
      timeoutMs: targetTimeoutMs,
    });
    if (!alive.current) return;
    if (found) setTarget(found);
    setChecking(false);
    announce(pressLanding(found ?? targetRef.current));
  };

  /** Applies a preset that needs no values to the broadcast on the page, asking first if it is public. */
  const applyAtOnce = async (preset: Preset) => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      await askAndApply(preset);
    } finally {
      inFlight.current = false;
    }
  };
  const askAndApply = async (preset: Preset) => {
    const to = targetRef.current;
    if (preset.privacyStatus === "public" && !(await ask(to))) return;
    setPhase({ kind: "applying", title: preset.title, creates: to.action === "create" });
    if (route) markFilled(fillOnceKey(route), sessionStore());
    const outcome = await send(preset, {}, to);
    if (outcome === "applied") {
      await afterApply(preset.title, created.current, warned.current);
      return;
    }
    if (route) releaseFill(fillOnceKey(route), sessionStore());
    setPhase({ kind: "failed", preset, message: outcome === "cancelled" ? "Nothing was sent." : outcome.error });
  };

  /** Names what a press does on the page (and whether the API is paused). */
  const land = (press: DecidedPress, off: boolean) => {
    setTarget(press);
    targetRef.current = press;
    setPaused(off);
  };

  /**
   * Reads the state again until what a press does is known, or the page is closed (null). A
   * transient "not known" never holds Apply for good (twelfth review of #121, item 4).
   */
  const untilKnown = async (presetId: string): Promise<{ press: DecidedPress; off: boolean } | null> => {
    // The page shows it is looking ("Checking what a press would do…"), with Apply held.
    setChecking(true);
    try {
      return await readUntilKnown(presetId);
    } finally {
      if (alive.current) setChecking(false);
    }
  };
  const readUntilKnown = async (presetId: string): Promise<{ press: DecidedPress; off: boolean } | null> => {
    for (;;) {
      await new Promise((r) => setTimeout(r, knownPollMs));
      if (!alive.current) return null;
      try {
        const state = await api.state();
        if (!alive.current) return null;
        const press = decidedPress(state, presetId);
        if (!notKnownYet(press)) return { press, off: state.apiEnabled === false };
      } catch {
        // Not answering yet: read again.
      }
    }
  };

  /** What a preset with no values does once the page knows what a press does: as on open. */
  const proceed = async (preset: Preset, found: DecidedPress, off: boolean) => {
    // Paused: nothing is sent, so nothing is applied at once, and the boxes say so up front.
    if (off) {
      setPhase({ kind: "paused", preset });
      return;
    }
    // A press that would do nothing (no key to create with, not known yet): nothing is sent, and
    // the page says why, with Apply held. Not known yet, the page reads again (untilKnown).
    if (found.action === "none") {
      setPhase({ kind: "failed", preset, message: found.reason ?? PRESS_NOT_READ });
      return;
    }
    // Nothing waits to air: the page says a new broadcast will be created, starting now, and
    // creates it on "Create broadcast". Nothing is created just by opening a link.
    if (found.action === "create") {
      setPhase({ kind: "no-target", preset });
      return;
    }
    if (preset.privacyStatus === "public") setPhase({ kind: "confirm", preset });
    await applyAtOnce(preset);
  };

  useEffect(() => {
    // Once per page: StrictMode's second effect run, and any re-render, must not apply again.
    if (started.current || !route) return;
    started.current = true;
    // Checked as the page opens, marked only when it sends: a reload with the question still open
    // has applied nothing (recheck of round 4, item 2).
    const already = alreadyFilled(fillOnceKey(route), navigationKind(), sessionStore());
    // Asked for beside the apply, never before it; a rejection is read later, by decideReturn.
    if (route.redirect && needsSavedAddress(route.redirect, origin)) {
      const pending = api.companionAddress.get();
      pending.catch(() => {});
      address.current = pending;
    }
    void (async () => {
      let presets: Preset[];
      let found: DecidedPress;
      let off = false;
      try {
        // What a press does is read with the presets: nothing is applied before the page can say
        // which broadcast it would change, or that it creates one.
        const [list, state] = await Promise.all([api.presets.list(), api.state()]);
        presets = list;
        // Read for this preset, with its own keys: what the server decides when it is pressed.
        found = decidedPress(state, route.presetId);
        off = state.apiEnabled === false;
      } catch (err) {
        setPhase({ kind: "failed", preset: null, message: messageOf(err) });
        return;
      }
      const preset = presets.find((p) => p.id === route.presetId);
      if (!preset) {
        setPhase({ kind: "unknown", id: route.presetId });
        return;
      }
      const fills = extractVars(preset).length > 0;
      if (already && !fills) {
        setPhase({ kind: "applied", title: preset.title, checking: false, refused: null, again: true });
        return;
      }
      setTarget(found);
      targetRef.current = found;
      setPaused(off);
      if (fills) {
        setPhase({ kind: "fill", preset });
        // Apply is held while it is not known, and released once it is.
        if (notKnownYet(found)) {
          const known = await untilKnown(route.presetId);
          if (known) land(known.press, known.off);
        }
        return;
      }
      await proceed(preset, found, off);
      if (!notKnownYet(found)) return;
      const known = await untilKnown(route.presetId);
      if (!known) return;
      land(known.press, known.off);
      await proceed(preset, known.press, known.off);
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
          checking={checking}
          paused={paused}
          onCancel={() => leave.current("/")}
          onApply={(preset) => void applyAtOnce(preset)}
          confirmApply={async (preset) => {
            decided.current = targetRef.current;
            return preset.privacyStatus !== "public" || (await ask(decided.current));
          }}
          apply={async (preset, vars) => {
            const outcome = await send(preset, vars, decided.current);
            // Say what went out: the title as filled in, not the template it came from.
            if (outcome === "applied") void afterApply(resolvePresetText(preset, vars).title || preset.title, created.current, warned.current);
            return outcome;
          }}
        />
      </Card>
      <ConfirmPublic
        open={asking}
        onOpenChange={(open) => {
          setAsking(open);
          // Closed without Make public is a "no"; after Make public there is no answer left to give.
          if (!open) settle(false);
        }}
        title={asked.title}
        creates={asked.action === "create"}
        actsOn="It is the broadcast named on this page."
        onConfirm={() => settle(true)}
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
      return [`${CREATES_NOW}. Apply “${spoken(phase.preset.title)}”?`, "polite"];
    case "paused":
      return [`Can’t apply. ${PAUSED_TITLE}. ${PAUSED_HINT}`, "assertive"];
    case "fill":
      return [`Fill “${spoken(phase.preset.title)}”`, "polite"];
    case "confirm":
      return [`Apply “${spoken(phase.preset.title)}”? It makes the broadcast public, so it asks first.`, "polite"];
    case "applying":
      return [phase.creates ? `Creating “${spoken(phase.title)}”…` : `Applying “${spoken(phase.title)}”…`, "polite"];
    case "returning":
      return [`Returning to ${phase.to}…`, "polite"];
    case "applied": {
      const head = `${phase.created ? "Created" : "Applied"} “${spoken(phase.title)}”. ${noteFor(phase)}${phase.warning ? ` ${phase.warning}` : ""}`;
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

const APPLIED_NOTE = "Updated on YouTube.";
const CREATED_NOTE = "Created on YouTube, starting now. It goes live when OBS starts streaming.";
const AGAIN_NOTE = "Already applied in this tab. Reloading didn't apply it again.";
/** A create that landed with a warning: no promise that it goes live (tenth review of #121). */
const CREATED_WARNED_NOTE = "Created on YouTube, starting now.";
const NOT_ON_KEY_TITLE = "Won't air yet";

/** The line under "Applied": what landed, and that it goes live with OBS only when nothing was left undone. */
function noteFor(phase: { again: boolean; created?: boolean; warning?: string | null; was?: string | null; movedStart?: boolean }): string {
  if (phase.again) return AGAIN_NOTE;
  if (phase.created) return phase.warning ? CREATED_WARNED_NOTE : CREATED_NOTE;
  // Which broadcast it retitled, and a start moved to now (QA of #121, UX 6).
  const updated = phase.was ? `Updated “${isolate(phase.was)}” on YouTube.` : APPLIED_NOTE;
  return phase.movedStart ? `${updated} Its start moved to now.` : updated;
}
const NO_PRESET_TITLE = "This link names no preset";
const NO_PRESET_HINT = "Copy the fill link again from the Presets page. It ends with ?preset= and the preset id.";

/**
 * Where the apply lands, said before it is pressed: "Will update", then the broadcast's title on a
 * line of its own, isolated, with no quotes round it. Wrapped on a phone, a right-to-left title in
 * quotes set left to right strands a quote mark at the wrong end of a line (as `FillTitle` avoids).
 */
function TargetLanding({ target, checking }: { target: DecidedPress; checking: boolean }) {
  if (checking) {
    return (
      <span className="flex items-center gap-2">
        <Spinner aria-hidden role={undefined} /> Checking what a press would do…
      </span>
    );
  }
  if (target.action !== "update" || !target.title) return <>{pressLanding(target)}</>;
  return (
    <span className="grid gap-0.5">
      <span>Will update</span>{" "}
      <Bidi className="block font-semibold">{target.title}</Bidi>
    </span>
  );
}

const NO_TARGET_TITLE = "Nothing waits to air";
const NO_TARGET_HINT =
  "Pressing Create broadcast creates a new broadcast from this preset, starting now, on the preset's stream key or else the key OBS uses. It goes live when OBS starts streaming.";

/** The YouTube API switch is off: what the page says, up front and under a held Apply. */
const PAUSED_TITLE = "The YouTube API is paused";
const PAUSED_HINT =
  "Nothing is sent to YouTube while it is paused. Turn it on in the dashboard's Status panel, then press the button again.";

/** Why Apply is held, or null when it can be pressed. */
function applyHeld(target: DecidedPress, checking: boolean, paused: boolean): string | null {
  if (paused) return PAUSED_HINT;
  if (checking) return "Apply comes back once the page says above what a press would do";
  return target.action === "none" ? (target.reason ?? PRESS_NOT_READ) : null;
}

/** The button's word for what it does. */
const applyLabel = (target: DecidedPress) => (target.action === "create" ? "Create broadcast" : "Apply now");

function FillCard({
  phase,
  target,
  checking,
  paused,
  onCancel,
  onApply,
  confirmApply,
  apply,
}: {
  phase: Phase;
  target: DecidedPress;
  /** Reading the target again after a refusal. */
  checking: boolean;
  /** The YouTube API switch is off. */
  paused: boolean;
  onCancel: () => void;
  /** Applies a preset without variables, asking first if it is public. */
  onApply: (preset: Preset) => void;
  confirmApply: (preset: Preset) => Promise<boolean>;
  apply: (preset: Preset, vars: Record<string, string>) => Promise<FillApplyOutcome>;
}) {
  const held = applyHeld(target, checking, paused);
  const landingId = useId();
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
          <Heading icon={<Tv aria-hidden />} status={NO_TARGET_TITLE} name={phase.preset.title} />
          <CardContent className="grid gap-2">
            <p className="text-sm font-medium">
              <TargetLanding target={target} checking={checking} />
            </p>
            <p id={landingId} className="text-sm text-muted-foreground">
              {held ?? NO_TARGET_HINT}
            </p>
          </CardContent>
          <CardFooter className="flex flex-wrap gap-2">
            <Button
              size="lg"
              className="w-full sm:w-auto"
              disabled={!!held}
              aria-describedby={landingId}
              onClick={() => onApply(phase.preset)}
            >
              {applyLabel(target)}
            </Button>
            <Button size="lg" variant="outline" className="w-full sm:w-auto" onClick={onCancel}>
              Cancel
            </Button>
          </CardFooter>
        </>
      );

    case "paused":
      return (
        <>
          <Heading icon={<CircleAlert aria-hidden />} tone="destructive" status={PAUSED_TITLE} name={phase.preset.title} />
          <CardContent className="grid gap-2">
            <p className="text-sm font-medium">
              <TargetLanding target={target} checking={checking} />
            </p>
            <p id={landingId} className="text-sm text-muted-foreground">
              {PAUSED_HINT}
            </p>
          </CardContent>
          <DashboardFooter>
            <Button size="lg" className="w-full sm:w-auto" disabled aria-describedby={landingId}>
              Apply now
            </Button>
          </DashboardFooter>
        </>
      );

    case "fill":
      return (
        <>
          <Heading status="Fill" name={phase.preset.title} />
          <CardContent className="grid gap-4">
            {paused && (
              <Alert variant="warning" role={undefined}>
                <TriangleAlert aria-hidden />
                <AlertTitle>{PAUSED_TITLE}</AlertTitle>
                <AlertDescription className="text-foreground">{PAUSED_HINT}</AlertDescription>
              </Alert>
            )}
            <FillStep
              preset={phase.preset}
              roomy
              landing={<TargetLanding target={target} checking={checking} />}
              unavailable={held}
              creates={target.action === "create"}
              onCancel={onCancel}
              confirmApply={() => confirmApply(phase.preset)}
              apply={(vars) => apply(phase.preset, vars)}
            />
          </CardContent>
        </>
      );

    case "confirm":
      return (
        <>
          <Heading status="Apply" name={phase.preset.title} />
          <CardContent className="grid gap-2">
            <p className="text-sm font-medium">
              <TargetLanding target={target} checking={checking} />
            </p>
            <p className="text-sm text-muted-foreground">
              This preset makes the broadcast public, so it asks first. Nothing has been applied yet.
            </p>
          </CardContent>
          <CardFooter className="flex flex-wrap gap-2">
            <Button size="lg" className="w-full sm:w-auto" disabled={!!held} onClick={() => onApply(phase.preset)}>
              {applyLabel(target)}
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
          <Heading icon={<Spinner aria-hidden role={undefined} />} tone="muted" status="Applying…" name={phase.title} />
          <CardContent>
            <p className="text-sm text-muted-foreground">
              {phase.creates ? "Creating the broadcast on YouTube, starting now." : "Updating the broadcast on YouTube."}
            </p>
          </CardContent>
        </>
      );

    case "returning":
      return (
        <>
          <Heading icon={<CircleCheck aria-hidden />} tone="success" status={phase.created ? "Created" : "Applied"} name={phase.title} />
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
          <Heading icon={<CircleCheck aria-hidden />} tone="success" status={phase.created ? "Created" : "Applied"} name={phase.title} />
          <CardContent className="grid gap-4">
            <p className="text-sm text-muted-foreground">{noteFor(phase)}</p>
            {phase.warning && (
              <Alert variant="warning">
                <TriangleAlert aria-hidden />
                <AlertTitle>{NOT_ON_KEY_TITLE}</AlertTitle>
                <AlertDescription className="text-foreground">{phase.warning}</AlertDescription>
              </Alert>
            )}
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
          <Heading icon={<CircleAlert aria-hidden />} tone="destructive" status="Can’t apply" name={phase.preset?.title} />
          <CardContent className="grid gap-3">
            <p className="text-sm">{phase.message}</p>
            {phase.preset && (
              <p id={landingId} className="text-sm font-medium">
                {checking || target.action !== "none" ? (
                  <TargetLanding target={target} checking={checking} />
                ) : held !== phase.message ? (
                  held
                ) : null}
              </p>
            )}
          </CardContent>
          <DashboardFooter>
            {phase.preset && (
              <Button
                size="lg"
                className="w-full sm:w-auto"
                disabled={!!held}
                aria-describedby={landingId}
                onClick={() => phase.preset && onApply(phase.preset)}
              >
                {applyLabel(target)}
              </Button>
            )}
          </DashboardFooter>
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
        <p className="text-xs text-muted-foreground">Only an admin can set it. If you aren't one, ask an admin.</p>
      </AlertDescription>
    </Alert>
  );
}

function DashboardFooter({ children }: { children?: React.ReactNode }) {
  return (
    <CardFooter className="flex flex-wrap gap-2">
      {children}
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
 * accessible name reads as `Applied {title}`. The preset's name is a line of its own in its own
 * direction, with no quotes round it (as `FillTitle`): round a right-to-left name they come apart.
 */
function Heading({
  status,
  icon,
  tone = "neutral",
  name,
  title,
}: {
  status: string;
  icon?: React.ReactNode;
  tone?: keyof typeof TONE;
  /** A preset's title, variables shown by name. */
  name?: string | null;
  /** Anything else to show large. */
  title?: React.ReactNode;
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
        {(name || title) && " "}
        {name && (
          <Bidi className={cn("block", large)}>
            <TemplateText text={name} />
          </Bidi>
        )}
        {title && <span className={large}>{title}</span>}
      </h1>
    </CardHeader>
  );
}
