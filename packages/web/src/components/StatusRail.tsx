import { describeBroadcastState, ACTION_GLOSSARY, HEALTH_GLOSSARY } from "@app/shared";
import type { AirReadout, AirState } from "@app/shared";
import type { DashboardState, QuotaSnapshot, HealthStatus } from "../api.js";
import { HealthExplainer } from "./HealthExplainer.js";
import { LAMP_FOR_KEY_COLOR } from "../lib/lamps.js";

// Derive the lamp class from the canonical glossary key colour so a glossary recolour reaches the
// dashboard without a second edit — the same consumption pattern healthExplainer.ts uses.
const HEALTH_LAMP: Record<string, string> = Object.fromEntries(
  Object.entries(HEALTH_GLOSSARY).map(([state, term]) => [state, LAMP_FOR_KEY_COLOR[term.keyColor]]),
);

function QuotaReadout({ quota }: { quota: QuotaSnapshot | undefined }) {
  if (!quota) return null;
  const pct =
    quota.limit > 0 ? Math.min(100, (quota.used / quota.limit) * 100) : 0;
  // Yellow past 75%, red past 90% — a mid-stream warning before the 403 hits.
  const level = pct >= 90 ? "err" : pct >= 75 ? "warn" : "ok";
  return (
    <div className="readout">
      <span className="readout__label">API quota</span>
      <span className="readout__value">
        <span className={`quota-bar quota-bar--${level}`}>
          <span className="quota-bar__fill" style={{ width: `${pct}%` }} />
        </span>
        <span className="mono quota-count">
          {quota.used.toLocaleString()} / {quota.limit.toLocaleString()}
        </span>
      </span>
    </div>
  );
}

export function StatusRail({
  state,
  onRefresh,
  refreshing,
  onToggleApi,
  version,
  onShowWhatsNew,
  account,
  onSignOut,
}: {
  state: DashboardState | null;
  onRefresh: () => void;
  refreshing: boolean;
  onToggleApi: (next: boolean) => void;
  /** Running app version, once the app info lands. Null on hosts that never report one. */
  version: string | null;
  /** Reopens What's New for the running build — the on-demand path (PRD-09 §B.2). */
  onShowWhatsNew: () => void;
  /**
   * Who is signed in, or null when this deployment does not authenticate (issue 043). On the
   * desktop and LAN installs that is always null and the rail looks exactly as it always has.
   */
  account: { id: string; name: string; role: "admin" | "user" } | null;
  onSignOut: () => void;
}) {
  const isLive = state?.status.isLive ?? false;
  const noTarget = state?.status.noTarget ?? false;
  // Canonical broadcast-state copy — never inline "On air"/"Standby" here again (issue 021).
  const broadcast = describeBroadcastState({ isLive, noTarget });
  const health = state?.health ?? "ok";
  const busy = state?.busy ?? false;
  // Default to armed until the first state lands, so the breaker doesn't flash "paused" on load.
  const apiEnabled = state?.apiEnabled ?? true;

  return (
    <aside className="rail">
      <div className="rail__brand">
        <span className="eyebrow">Companion &rarr; YouTube Live</span>
        <h1>Broadcast Control</h1>
        <a className="rail__manual" href="/guide" target="_blank" rel="noreferrer">
          Operator manual &amp; Companion setup &rarr;
        </a>
      </div>

      {/* Main breaker — cuts every YouTube call so an idle rig spends zero quota. */}
      <div className={`breaker ${apiEnabled ? "breaker--on" : "breaker--off"}`}>
        <div className="breaker__meta">
          <span className="eyebrow">YouTube API</span>
          <span className="breaker__state">{apiEnabled ? "Live" : "Paused"}</span>
          <span className="breaker__note">
            {apiEnabled
              ? "Actions and background polling active"
              : "No calls sent — quota untouched"}
          </span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={apiEnabled}
          aria-label={apiEnabled ? "Pause YouTube API" : "Enable YouTube API"}
          className="breaker__switch"
          disabled={state == null}
          onClick={() => onToggleApi(!apiEnabled)}
        >
          <span className="breaker__track">
            <span className="breaker__knob" />
          </span>
        </button>
      </div>

      <div className="tally">
        <div className="tally__lamp">
          <span className={`lamp ${isLive ? "lamp--live" : "lamp--ready"}`} />
          <span className="eyebrow">{broadcast.label}</span>
        </div>
        <div className="tally__state">{broadcast.badge}</div>
        {/* dir="auto": the title is usually Arabic, and in a left-to-right box its line breaks
            and trailing punctuation land on the wrong side. */}
        <div className="tally__title" dir="auto">
          {noTarget
            ? "No broadcast — create or go live on YouTube"
            : (state?.status.title ?? "No metadata cached yet")}
        </div>
      </div>

      <div className="readouts">
        <div className="readout">
          <span className="readout__label">Target</span>
          <span className="readout__value">
            {/* Names how the target was chosen, not what kind of broadcast it is: what matters
                to the operator is whether they picked this broadcast or the app did. */}
            {noTarget
              ? "None"
              : isLive
                ? "Live broadcast"
                : state?.targetPin
                  ? (state.targetPin.label ?? state.targetPin.id)
                  : "Chosen automatically"}
          </span>
        </div>
        <div className="readout">
          <span className="readout__label">Privacy</span>
          <span className="readout__value mono">
            {state?.status.privacyStatus ?? "—"}
          </span>
        </div>
        {state?.air ? <AirReadoutRow air={state.air} stale={state.health !== "ok"} /> : null}
        <div className="readout readout--health">
          <span className="readout__label">Health</span>
          <span className="readout__value">
            <HealthExplainer
              health={health as HealthStatus}
              lampClass={HEALTH_LAMP[health] ?? "lamp--err"}
            />
          </span>
        </div>
        <div className="readout">
          <span className="readout__label">Pipeline</span>
          <span className="readout__value">
            <span className={`lamp ${busy ? "lamp--warn" : ""}`} />
            {busy ? "Processing" : "Ready"}
          </span>
        </div>
        <QuotaReadout quota={state?.quota} />
      </div>

      <div className="rail__foot">
        <button
          className="btn btn--sm"
          onClick={onRefresh}
          disabled={refreshing || !apiEnabled}
          title={
            apiEnabled
              ? "Re-fetch the current title, status and privacy live from YouTube"
              : "Enable the YouTube API to refresh"
          }
        >
          {refreshing ? "Refreshing…" : ACTION_GLOSSARY.refreshState.label}
        </button>
        <div style={{ marginTop: 8 }}>
          {state?.lastRefreshedAt
            ? `Cache updated ${new Date(state.lastRefreshedAt).toLocaleTimeString()}`
            : "Awaiting first refresh…"}
        </div>
        {state?.healthMessage ? (
          <div style={{ marginTop: 6 }}>{state.healthMessage}</div>
        ) : null}
        <a className="rail__docs" href="/docs" target="_blank" rel="noreferrer">
          API console <span aria-hidden="true">&rarr;</span>
        </a>
        {/* Who is at the controls. On a shared deployment this is the answer to "who changed the
            title" before the audit log (issue 050) can answer it properly. */}
        {account ? (
          <div className="rail__account">
            <span className="rail__account-name mono">{account.name}</span>
            <button type="button" className="rail__signout" onClick={onSignOut}>
              Sign out
            </button>
          </div>
        ) : null}

        {/* The build stamp doubles as the way back into What's New — like the firmware label on a
            rack unit, it says what you are running and is where you go to ask what changed. */}
        {version ? (
          <button
            type="button"
            className="rail__version"
            onClick={onShowWhatsNew}
            title="What's new in this version"
          >
            v{version}
          </button>
        ) : null}
      </div>
    </aside>
  );
}

const AIR_LAMP: Record<AirState, string> = {
  "on-air": "lamp--live",
  "will-air": "lamp--ready",
  contested: "lamp--warn",
  nothing: "lamp--err",
  unknown: "lamp--idle",
};

/**
 * "If OBS starts now, what airs?" (PRD-18). Only a broadcast on the encoder's key with auto-start
 * on airs. Test 4 round 0 was the encoder going active with none, and nothing on the dashboard
 * saying so. The words come from the shared glossary; the full sentence is on hover.
 *
 * While refreshes are failing the server keeps the last answer through a blip, so its age is
 * shown beside it: an answer from two minutes ago reads differently from one taken just now.
 */
function AirReadoutRow({ air, stale }: { air: AirReadout; stale: boolean }) {
  const leftovers = air.leftovers?.length ?? 0;
  return (
    <div className="readout">
      <span className="readout__label">If OBS starts</span>
      <span className="readout__value" title={air.meaning}>
        <span className={`lamp ${AIR_LAMP[air.state]}`} />
        {air.label}
        {leftovers > 0 ? ` · ${leftovers} not made here` : null}
        {stale && air.refreshedAt ? ` · as of ${new Date(air.refreshedAt).toLocaleTimeString()}` : null}
      </span>
    </div>
  );
}
