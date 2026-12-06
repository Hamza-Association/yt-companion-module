import { useId, useState } from "react";
import { RefreshCw, ShieldAlert, ShieldCheck, ShieldOff } from "lucide-react";
import type { CrossSiteReadout } from "@app/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { api } from "../../api.js";
import { useFreshReadout, type FreshReadout } from "../../hooks/use-fresh-readout.js";
import { useNow } from "../../hooks/use-now.js";
import { flash, messageOf } from "../../lib/flash.js";
import { clockTime } from "../../lib/liveness.js";
import { crossSiteEvidence, crossSiteFlipError, crossSiteStateLine, newerReading } from "../../lib/settings.js";
import { ConfirmDialog, SectionCard } from "./parts.js";

/** How often the evidence is read again while the page is open and visible. Free: no quota. */
export const CROSS_SITE_READ_MS = 15_000;

/**
 * The guard's readout, kept current while Settings is open: re-read on a timer while the page is
 * visible and whenever the window regains focus. Read by the page, so the jump list knows whether
 * the card exists (an older server has no such route, and then the card is not shown at all).
 */
export function useCrossSiteReadout(enabled: boolean): FreshReadout<CrossSiteReadout> {
  return useFreshReadout(() => api.crossSite.readout(), { intervalMs: CROSS_SITE_READ_MS, enabled });
}

/**
 * Cross-site protection (spec 4.16.4, PR #71). Refuses changes a browser marks as coming from
 * another website. Turning it off is the risky direction, so that asks first; turning it on is one
 * press. When the server was started with CROSS_SITE_GUARD=off the switch cannot do anything, and
 * the card says so instead of offering a control that changes nothing.
 */
export function CrossSiteCard({ fresh }: { fresh: FreshReadout<CrossSiteReadout> }) {
  const id = useId();
  const [answer, setAnswer] = useState<{ value: CrossSiteReadout; at: number } | null>(null);
  const [asking, setAsking] = useState(false);
  const [flipping, setFlipping] = useState(false);
  const r = newerReading({ value: fresh.data, at: fresh.readAt }, answer);
  if (!r) return null;

  const overridden = r.disabledByOperator;
  const on = r.enforcing;

  const flip = async (enforcing: boolean) => {
    setFlipping(true);
    try {
      const next = await api.crossSite.setEnforcing(enforcing);
      setAnswer({ value: next, at: Date.now() });
      flash(enforcing ? "Cross-site protection is on" : "Cross-site protection is off — other websites are no longer refused");
    } catch (err) {
      flash(crossSiteFlipError(err), "err");
      await fresh.reread();
    } finally {
      setFlipping(false);
      setAsking(false);
    }
  };

  const StateIcon = overridden ? ShieldAlert : on ? ShieldCheck : ShieldOff;

  return (
    <SectionCard
      id="cross-site"
      description="Refuses changes that come from another website open in a browser on this network. Companion, this dashboard and the fill page are not affected."
    >
      <div className="grid gap-1.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="flex min-w-0 gap-2 font-medium">
            <StateIcon aria-hidden className={on ? "mt-0.5 size-4 shrink-0 text-success" : "mt-0.5 size-4 shrink-0 text-warning"} />
            <span className="min-w-0">{crossSiteStateLine(r)}</span>
          </p>
          {overridden && (
            <Badge variant="outline" className="border-warning/50 font-normal">
              Overridden by the server
            </Badge>
          )}
        </div>
        {overridden && (
          <p className="text-muted-foreground">
            The server was started with CROSS_SITE_GUARD=off, so nothing is refused whatever the switch here says. It has no effect
            until that setting is removed from the server and the app is restarted.
          </p>
        )}
      </div>

      <CrossSiteEvidence readout={r} readAt={Math.max(fresh.readAt ?? 0, answer?.at ?? 0) || null} fresh={fresh} />

      <div className="grid gap-1.5">
        {overridden ? (
          <Button variant="outline" className="w-fit" disabled aria-describedby={`${id}-why`}>
            <ShieldCheck data-icon="inline-start" aria-hidden />
            Turn protection on
          </Button>
        ) : on ? (
          <Button variant="outline" className="w-fit" disabled={flipping} aria-describedby={`${id}-why`} onClick={() => setAsking(true)}>
            <ShieldOff data-icon="inline-start" aria-hidden />
            Turn protection off
          </Button>
        ) : (
          <Button className="w-fit" disabled={flipping} aria-describedby={`${id}-why`} onClick={() => void flip(true)}>
            {flipping ? <Spinner data-icon="inline-start" /> : <ShieldCheck data-icon="inline-start" aria-hidden />}
            Turn protection on
          </Button>
        )}
        <p id={`${id}-why`} className="text-xs text-muted-foreground">
          {overridden
            ? "Set on the server, not here: remove CROSS_SITE_GUARD=off and restart the app to use this switch."
            : "Turn it off only if it refused something that should have worked. Takes effect at once. No restart."}
        </p>
      </div>

      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Turn off cross-site protection?"
        consequence="Any web page open in a browser on this network can then change the stream. Only do this if it refused something that should have worked."
        cancelLabel="Keep it on"
        actionLabel="Turn it off"
        busyLabel="Turning it off…"
        busy={flipping}
        onConfirm={() => void flip(false)}
      />
    </SectionCard>
  );
}

/**
 * What the guard has refused, and let through while off, since the app started — with when it was
 * last read, so evidence on an open page is never passed off as current when it is not.
 */
export function CrossSiteEvidence({
  readout,
  readAt,
  fresh,
}: {
  readout: CrossSiteReadout;
  /** When what is shown was read: the last periodic read, or a switch's answer if newer. */
  readAt: number | null;
  fresh: FreshReadout<CrossSiteReadout>;
}) {
  const now = useNow(30_000);
  const { summary, last } = crossSiteEvidence(readout, now);
  return (
    <div className="grid gap-1.5 rounded-lg bg-muted/40 px-3.5 py-3">
      <p className="font-medium">{summary}</p>
      {last && <p className="break-words text-muted-foreground">{last}</p>}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span>
          {readAt ? `Read at ${clockTime(readAt)}` : "Not read yet"}
          {fresh.error ? ` · could not read it again: ${messageOf(fresh.error)}` : " · read again every 15 seconds while this page is open"}
        </span>
        <Button variant="ghost" size="xs" className="-my-1" disabled={fresh.reading} onClick={() => void fresh.reread()}>
          {fresh.reading ? <Spinner data-icon="inline-start" /> : <RefreshCw data-icon="inline-start" aria-hidden />}
          Read now
        </Button>
      </div>
    </div>
  );
}
