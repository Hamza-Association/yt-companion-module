import { useEffect, useRef, useState } from "react";
import {
  checkFillRedirect,
  COMPANION_ADDRESS_HELP,
  isCompanionShorthand,
  type FillRedirectVerdict,
} from "@app/shared";
import { api, type Preset } from "./api.js";
import { PresetFillModal } from "./components/PresetFillModal.js";
import { extractVars } from "./lib/template.js";
import type { FillRoute } from "./lib/fillRoute.js";

interface Props {
  route: FillRoute;
  /** How to leave for an allowed redirect. Injectable so a test can see where it would go. */
  navigate?: (url: string) => void;
  /** How long to wait for the saved Companion address before refusing the return. */
  redirectTimeoutMs?: number;
}

/** Long enough for a slow phone on Wi-Fi, short enough that nobody stares at a stuck page. */
const REDIRECT_TIMEOUT_MS = 3000;

/**
 * Terminal states for the Companion deep-link landing. The fill popup itself owns the
 * `fill` interaction; every other outcome is a single-line console readout with a tally
 * lamp, echoing the dashboard's control-surface language.
 */
type Phase =
  | { kind: "loading" }
  | { kind: "firing"; preset: Preset }
  | { kind: "fill"; preset: Preset }
  | { kind: "applied"; preset: Preset }
  | { kind: "error"; message: string };

const goTo = (url: string) => {
  window.location.href = url;
};

/** `promise`, or a rejection saying nobody answered once `ms` has passed. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no answer after ${ms / 1000} s`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * The verdict on the link's `redirect`, or null when the link carries none. Never rejects, and
 * settles within `timeoutMs`.
 *
 * Runs beside the apply, never in front of it: a return address must not be able to hold back a
 * title change. Local and same-origin returns need no setting, so they are decided at once with
 * no request. Anything else needs the saved Companion address; one that cannot be read in time
 * refuses the return and says so. Only a link that asked for Companion by name is sent to the
 * setting: for any other address the setting may not be the problem at all.
 */
async function judgeRedirect(
  redirect: string | null,
  timeoutMs: number,
): Promise<FillRedirectVerdict | null> {
  if (!redirect) return null;
  const origin = window.location.origin;
  const unaided = checkFillRedirect(redirect, { companionAddress: null, origin });
  if (unaided.ok) return unaided;
  try {
    const { companionAddress } = await withTimeout(api.companionAddress.get(), timeoutMs);
    return checkFillRedirect(redirect, { companionAddress, origin });
  } catch (e) {
    const why = (e as Error).message;
    return {
      ...unaided,
      reason: isCompanionShorthand(redirect)
        ? `Could not read the saved Companion address (${why}), so the fill page will not return to Companion. Check ${COMPANION_ADDRESS_HELP}.`
        : `It is not a local address, and the saved Companion address could not be read (${why}) to check it against, so the fill page will not go there.`,
    };
  }
}

/** What the page says while it leaves for an allowed return. */
function returningTo(verdict: Extract<FillRedirectVerdict, { ok: true }>): string {
  if (verdict.companion) return "Returning to Companion…";
  return `Returning to ${new URL(verdict.url).host}…`;
}

export function FillPage({ route, navigate = goTo, redirectTimeoutMs = REDIRECT_TIMEOUT_MS }: Props) {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  // Companion may reload the same deep link; guard the variable-less auto-fire so it runs once.
  const fired = useRef(false);
  // Set when a fill actually applied, so the popup's close is read as success, not cancel.
  const applied = useRef(false);
  // Where to go after applying. Judged beside the apply, and shown once it is known: undefined
  // while it is still being judged, null when the link carries no redirect.
  const [verdict, setVerdict] = useState<FillRedirectVerdict | null | undefined>(undefined);
  // The effect run now in charge. A run ends when the page unmounts or the route changes, and
  // nothing started under it — the popup's fire included — may navigate after that.
  const liveRun = useRef<{ active: boolean }>({ active: false });
  const judging = useRef<Promise<FillRedirectVerdict | null>>(Promise.resolve(null));
  // Read through refs, so a parent passing a new function or number on each render cannot re-run
  // the effect below: a re-run would orphan the fire already in flight (fired.current blocks a
  // second one) and leave the page on "Applying…" for good.
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const timeoutRef = useRef(redirectTimeoutMs);
  timeoutRef.current = redirectTimeoutMs;

  useEffect(() => {
    const run = { active: true };
    liveRun.current = run;
    setVerdict(undefined);
    const judged = judgeRedirect(route.redirect, timeoutRef.current);
    judging.current = judged;
    void judged.then((v) => {
      if (run.active) setVerdict(v);
    });

    const fireVarless = async (preset: Preset) => {
      try {
        const r = await api.action.preset(preset.id);
        if (!run.active) return;
        if (r.success) {
          setPhase({ kind: "applied", preset });
          // Only a return the rule allows is followed; a refused one leaves the operator on the
          // applied state, which names it and says why.
          const v = await judged;
          if (run.active && v?.ok) navigateRef.current(v.url);
        } else {
          setPhase({ kind: "error", message: r.error?.message ?? "Action failed." });
        }
      } catch (e) {
        if (run.active) setPhase({ kind: "error", message: (e as Error).message });
      }
    };

    // Not joined to the redirect check: the preset fires the moment the presets arrive.
    api.presets
      .list()
      .then((presets) => {
        if (!run.active) return;
        const preset = presets.find((p) => p.id === route.presetId);
        if (!preset) {
          setPhase({
            kind: "error",
            message: `No preset matches “${route.presetId}”. Check the button’s preset id.`,
          });
          return;
        }
        if (extractVars(preset).length === 0) {
          setPhase({ kind: "firing", preset });
          if (!fired.current) {
            fired.current = true;
            void fireVarless(preset);
          }
        } else {
          setPhase({ kind: "fill", preset });
        }
      })
      .catch((e) => {
        if (run.active) setPhase({ kind: "error", message: (e as Error).message });
      });

    return () => {
      run.active = false;
    };
  }, [route.presetId, route.redirect]);

  // The popup fires the action and returns its result at once; on success we bounce to Companion
  // when the rule allows it. A refused return lands on the applied state once the popup closes.
  const fire = async (presetId: string, vars: Record<string, string>) => {
    const run = liveRun.current;
    const judged = judging.current;
    const r = await api.action.preset(presetId, vars);
    if (r.success) {
      applied.current = true;
      // As fireVarless does: a page that has gone, or moved to another link, stays put.
      void judged.then((v) => {
        if (run.active && v?.ok) navigateRef.current(v.url);
      });
    }
    return r;
  };

  if (phase.kind === "fill") {
    const preset = phase.preset;
    // The popup closes itself on success as well as on cancel. A success must not be treated as
    // "the operator backed out": with a redirect it would race the bounce to Companion and win,
    // and without one it would drop the phone operator on the dashboard with no confirmation.
    const close = () => {
      if (applied.current) setPhase({ kind: "applied", preset });
      else goTo("/");
    };
    return (
      <FillShell>
        <PresetFillModal preset={preset} fire={fire} onClose={close} />
      </FillShell>
    );
  }

  const lamp =
    phase.kind === "applied"
      ? "lamp--ready"
      : phase.kind === "error"
        ? "lamp--err"
        : "lamp--warn";

  const heading =
    phase.kind === "loading"
      ? "Opening fill…"
      : phase.kind === "firing"
        ? `Applying “${phase.preset.title}”…`
        : phase.kind === "applied"
          ? `Applied “${phase.preset.title}”`
          : "Can’t apply";

  const refused = verdict && !verdict.ok ? verdict : null;
  const detail =
    phase.kind === "error"
      ? phase.message
      : phase.kind === "applied"
        ? refused
          ? `Not returning to “${refused.target}”. ${refused.reason}`
          : verdict?.ok
            ? returningTo(verdict)
            : route.redirect && verdict === undefined
              ? "Checking where to return…"
              : "Live target updated on YouTube."
        : "Firing the preset action.";

  return (
    <FillShell>
      <div className="console" role="status" aria-live="polite">
        <span className="eyebrow">Companion · fill</span>
        <div className="console__line">
          <span className={`lamp ${lamp}`} />
          <h1 className="console__head">{heading}</h1>
        </div>
        <p className="console__detail">{detail}</p>
        {phase.kind === "error" || (phase.kind === "applied" && refused) ? (
          <a className="btn btn--sm" href="/">
            Open dashboard
          </a>
        ) : null}
      </div>
    </FillShell>
  );
}

function FillShell({ children }: { children: React.ReactNode }) {
  return <div className="fill-stage">{children}</div>;
}
