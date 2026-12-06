import { useEffect, useRef, useState } from "react";
import { checkFillRedirect, type FillRedirectVerdict } from "@app/shared";
import { api, type Preset } from "./api.js";
import { PresetFillModal } from "./components/PresetFillModal.js";
import { extractVars } from "./lib/template.js";
import type { FillRoute } from "./lib/fillRoute.js";

interface Props {
  route: FillRoute;
  /** How to leave for an allowed redirect. Injectable so a test can see where it would go. */
  navigate?: (url: string) => void;
}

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

/**
 * The verdict on the link's `redirect`, against the saved Companion address — or null when the
 * link carries none. Never rejects: the apply waits on this, and a return address must not be
 * able to stop a title change. An unreadable setting refuses the return and says so.
 */
async function judgeRedirect(redirect: string | null): Promise<FillRedirectVerdict | null> {
  if (!redirect) return null;
  const origin = window.location.origin;
  try {
    const { companionAddress } = await api.companionAddress.get();
    return checkFillRedirect(redirect, { companionAddress, origin });
  } catch (e) {
    const verdict = checkFillRedirect(redirect, { companionAddress: null, origin });
    if (verdict.ok) return verdict;
    return {
      ...verdict,
      reason: `Could not read the saved Companion address (${(e as Error).message}), so the fill page will not return there. Check Settings → Companion address.`,
    };
  }
}

export function FillPage({ route, navigate = goTo }: Props) {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  // Companion may reload the same deep link; guard the variable-less auto-fire so it runs once.
  const fired = useRef(false);
  // Set when a fill actually applied, so the popup's close is read as success, not cancel.
  const applied = useRef(false);
  // Where to go after applying, decided once the saved Companion address has been read.
  const [verdict, setVerdict] = useState<FillRedirectVerdict | null>(null);
  const verdictRef = useRef<FillRedirectVerdict | null>(null);

  useEffect(() => {
    let active = true;

    const fireVarless = async (preset: Preset) => {
      try {
        const r = await api.action.preset(preset.id);
        if (!active) return;
        if (r.success) {
          // Only a return the rule allows is followed; a refused one leaves the operator on the
          // applied state, which names it and says why.
          if (verdictRef.current?.ok) return navigate(verdictRef.current.url);
          setPhase({ kind: "applied", preset });
        } else {
          setPhase({ kind: "error", message: r.error?.message ?? "Action failed." });
        }
      } catch (e) {
        if (active) setPhase({ kind: "error", message: (e as Error).message });
      }
    };

    Promise.all([api.presets.list(), judgeRedirect(route.redirect)])
      .then(([presets, judged]) => {
        if (!active) return;
        verdictRef.current = judged;
        setVerdict(judged);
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
        if (active) setPhase({ kind: "error", message: (e as Error).message });
      });

    return () => {
      active = false;
    };
  }, [route.presetId, route.redirect, navigate]);

  // The popup fires the action and returns its result; on success we bounce to Companion when the
  // rule allows it. A refused return lands on the applied state once the popup closes.
  const fire = async (presetId: string, vars: Record<string, string>) => {
    const r = await api.action.preset(presetId, vars);
    if (r.success) {
      applied.current = true;
      if (verdictRef.current?.ok) navigate(verdictRef.current.url);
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
          : verdict
            ? "Returning to Companion…"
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
