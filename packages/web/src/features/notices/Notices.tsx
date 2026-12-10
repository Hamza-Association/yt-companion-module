import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import {
  Check,
  Copy,
  Download,
  KeyRound,
  OctagonAlert,
  PinOff,
  RefreshCw,
  ShieldAlert,
  Ship,
  Unplug,
  WifiOff,
  TriangleAlert,
  Clock,
} from "lucide-react";
import {
  AIR_GLOSSARY,
  LIVE_ELIGIBILITY_GLOSSARY,
  TARGET_CONFLICT_GLOSSARY,
  type DashboardState,
} from "@app/shared";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Quoted } from "@/components/bidi";
import { api } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { conflictBroadcasts } from "../../lib/broadcastList.js";
import { useBroadcasts } from "../../lib/broadcastStore.js";
import { useNow } from "../../hooks/use-now.js";
import { useAnnouncement } from "../../lib/announcer.js";
import { copyText } from "../../lib/clipboard.js";
import { describeConnection } from "../../lib/connection.js";
import { FIREWALL_GUIDANCE, OFFLINE_EXPLANATION, OFFLINE_TITLE } from "../../lib/firewallGuidance.js";
import { flash, messageOf } from "../../lib/flash.js";
import { lastReceivedLine, livenessHeadline } from "../../lib/liveness.js";
import { pinGoneKey, pinGoneLine } from "../../lib/pinGone.js";
import { expiryNotice } from "../../lib/session.js";
import { TRIGGER_SENTENCE, nothingWillAirUrgent } from "../../lib/statusSummary.js";
import { STRAYS_IN_STUDIO, changesRefused } from "../../lib/studioCopy.js";
import { describeUpdate, hasUpdateNotes } from "../../lib/whatsNew.js";
import { updateErrorMessage } from "../../lib/updateErrors.js";
import { WhatsNewDialog } from "../updates/WhatsNewDialog.js";

/**
 * The notices above every page (spec 5), most serious first: losing the app, then the urgent
 * "Nothing will air", then the account, the update, and the channel's own faults. Each is
 * announced through the page-wide regions (announcer.tsx), alert or status as spec 5.1 says.
 */
export function Notices() {
  const d = useDashboard();
  const s = d.state;
  return (
    <div className="flex flex-col gap-3 empty:hidden">
      <LostAppNotice />
      {s && <NothingWillAirNotice state={s} />}
      <SessionNotice />
      <UpdateNotice />
      {s?.health === "auth_error" && <ConnectionLostNotice />}
      {s?.health === "offline" && <OfflineNotice />}
      {s?.targetConflict && <TargetConflictNotice conflict={s.targetConflict} />}
      <PinGoneNotice gone={s?.pinGone} />
      {s?.liveEligibility.mode === "riding" && <RidingNotice state={s} />}
      {d.listsRefused && <ListsRefusedNotice message={d.listsRefused} />}
    </div>
  );
}

/** Spec 2.3 / 5.1: never present old state as current. */
function LostAppNotice() {
  const { liveness } = useDashboard();
  const now = useNow(10_000);
  const headline = livenessHeadline(liveness);
  const wasDown = useRef(false);
  useAnnouncement(headline ? `${headline}. This page may be out of date.` : null, "assertive");
  const [recovered, setRecovered] = useState<string | null>(null);
  useEffect(() => {
    if (headline) wasDown.current = true;
    else if (wasDown.current && liveness.kind === "live") {
      wasDown.current = false;
      setRecovered(`Back in contact with the app at ${new Date().toLocaleTimeString("en-GB")}.`);
    }
  }, [headline, liveness.kind]);
  useAnnouncement(recovered, "polite");
  if (!headline) return null;
  return (
    <Alert variant={liveness.kind === "lost" ? "destructive" : "warning"} role={undefined}>
      <Unplug aria-hidden />
      <AlertTitle>{headline}</AlertTitle>
      <AlertDescription className="grid gap-1.5 text-foreground/80">
        <p>{lastReceivedLine(liveness, now)}</p>
        <p>What this page and the Companion keys show may be out of date.</p>
        <p className="text-muted-foreground">Reconnecting on its own.</p>
      </AlertDescription>
    </Alert>
  );
}

/** Spec 5.6: the one warning that escalates, and cannot be dismissed while it holds. */
function NothingWillAirNotice({ state }: { state: DashboardState }) {
  const now = useNow(15_000);
  const triggers = nothingWillAirUrgent(state, now);
  useAnnouncement(triggers ? `Urgent: nothing will air. ${AIR_GLOSSARY.nothing.meaning}` : null, "assertive");
  if (!triggers) return null;
  return (
    <Alert variant="urgent" role={undefined} aria-labelledby="urgent-title">
      <OctagonAlert aria-hidden />
      <AlertTitle id="urgent-title" className="text-base font-semibold">
        Starting OBS now airs nothing
      </AlertTitle>
      <AlertDescription className="grid gap-2">
        <p>{AIR_GLOSSARY.nothing.meaning}</p>
        <ul className="list-disc pl-5">
          {triggers.map((t) => (
            <li key={t}>{TRIGGER_SENTENCE[t]}</li>
          ))}
        </ul>
        <p>
          Prepare a broadcast here, or press prepare-and-go on the Stream Deck. Don't open Studio's
          Stream tab: it puts last week's title and privacy on the key.
        </p>
        <div className="pt-1">
          <Button asChild size="sm" variant="secondary">
            <Link to="/schedule">Prepare a broadcast</Link>
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

/** Spec 5.8. */
function SessionNotice() {
  const { session } = useDashboard();
  const [info, setInfo] = useState(session);
  const [renewing, setRenewing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const text = expiryNotice(info);
  useAnnouncement(text, "polite");
  useAnnouncement(error, "assertive");
  if (!text) return null;
  const renew = async () => {
    setRenewing(true);
    setError(null);
    try {
      await api.auth.reauth();
      setInfo(await api.auth.me());
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setRenewing(false);
    }
  };
  return (
    <Alert role={undefined}>
      <Clock aria-hidden />
      <AlertTitle>Sign-in expiring</AlertTitle>
      <AlertDescription className="grid gap-2">
        <p>{text}</p>
        {error && <p className="text-destructive">{error}</p>}
        <div>
          <Button size="sm" variant="outline" onClick={renew} disabled={renewing}>
            {renewing && <Spinner data-icon="inline-start" />}
            {renewing ? "Renewing…" : "Stay signed in"}
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

/** Spec 5.9: never installs on its own, and asks first. */
function UpdateNotice() {
  const { appInfo, admin, session } = useDashboard();
  const [busy, setBusy] = useState<"install" | "retry" | null>(null);
  const [installed, setInstalled] = useState(false);
  const [asking, setAsking] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const view = appInfo ? describeUpdate(appInfo.update) : null;
  useAnnouncement(view ? `${view.title}. ${view.note}` : null, "polite");
  if (!appInfo || !view) return null;
  const userOnly = session.authRequired && !admin;
  const current = appInfo.version;

  const install = async () => {
    setBusy("install");
    try {
      await api.app.install();
      setInstalled(true);
      flash("Installing update — the app will restart");
    } catch (err) {
      flash(updateErrorMessage(err, current, "install"), "err");
    } finally {
      setBusy(null);
    }
  };
  const retry = async () => {
    setBusy("retry");
    try {
      await api.app.check();
    } catch (err) {
      flash(updateErrorMessage(err, current, "check"), "err");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Alert role={undefined}>
      <Download aria-hidden />
      <AlertTitle>{view.title}</AlertTitle>
      <AlertDescription className="grid gap-2">
        <p>
          {view.note}
          {userOnly && view.installable ? " An admin can install it." : ""}
        </p>
        <div className="flex flex-wrap gap-2">
          {view.installable && !userOnly && (
            <Button size="sm" onClick={() => setAsking(true)} disabled={busy !== null || installed}>
              {busy === "install" && <Spinner data-icon="inline-start" />}
              {busy === "install" ? "Installing…" : "Install & restart"}
            </Button>
          )}
          {view.retryable && (
            <Button size="sm" variant="outline" onClick={retry} disabled={busy !== null}>
              {busy === "retry" && <Spinner data-icon="inline-start" />}
              {busy === "retry" ? "Retrying…" : "Retry download"}
            </Button>
          )}
          {hasUpdateNotes(appInfo) && (
            <Button size="sm" variant="ghost" onClick={() => setNotesOpen(true)}>
              What's in it
            </Button>
          )}
        </div>
      </AlertDescription>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Install the update and restart now?</AlertDialogTitle>
            <AlertDialogDescription>
              Companion disconnects for a few seconds. Don't do this during a stream.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Not now</AlertDialogCancel>
            <AlertDialogAction onClick={() => void install()}>Install & restart</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <WhatsNewDialog open={notesOpen} onOpenChange={setNotesOpen} appInfo={appInfo} mode="offered" />
    </Alert>
  );
}

/** Spec 5.2: health is auth error. A link target, so the health readout can point here. */
function ConnectionLostNotice() {
  const { admin, setup, refreshFromYouTube } = useDashboard();
  const [waiting, setWaiting] = useState(false);
  useAnnouncement("YouTube connection lost. The sign-in stopped working.", "assertive");
  const mode = setup ? describeConnection(setup).mode : null;

  const reconnect = async () => {
    if (mode === "redirect") {
      try {
        const { url } = await api.setup.authorize();
        location.assign(url);
      } catch (err) {
        flash(messageOf(err), "err");
      }
      return;
    }
    setWaiting(true);
    try {
      await api.setup.connect();
      await refreshFromYouTube({ quiet: true });
      flash("YouTube reconnected");
    } catch (err) {
      flash(messageOf(err), "err");
    } finally {
      setWaiting(false);
    }
  };

  return (
    <Alert variant="destructive" role={undefined} id="reauth" tabIndex={-1}>
      <KeyRound aria-hidden />
      <AlertTitle>YouTube connection lost</AlertTitle>
      <AlertDescription className="grid gap-2">
        <p>
          {admin
            ? "The sign-in stopped working. Reconnect to carry on."
            : "The sign-in stopped working. Ask an admin to reconnect."}
        </p>
        {admin && (
          <div>
            {mode === "in-app" || mode === "redirect" ? (
              <Button size="sm" onClick={reconnect} disabled={waiting}>
                {waiting && <Spinner data-icon="inline-start" />}
                {waiting ? "Waiting for your browser…" : "Reconnect"}
              </Button>
            ) : (
              <Button size="sm" asChild>
                <Link to="/settings#youtube-connection">Reconnect in settings</Link>
              </Button>
            )}
          </div>
        )}
      </AlertDescription>
    </Alert>
  );
}

/** Spec 5.3: a network fault, never a sign-in problem, so it never offers Reconnect. */
function OfflineNotice() {
  const { refreshFromYouTube } = useDashboard();
  const [testing, setTesting] = useState(false);
  useAnnouncement(`${OFFLINE_TITLE}. ${OFFLINE_EXPLANATION}`, "assertive");

  // The refresh answers with fresh state; the outcome is read from that, not from what is shown.
  const test = async () => {
    setTesting(true);
    const next = await refreshFromYouTube({ quiet: true });
    setTesting(false);
    if (next && next.health !== "offline") flash("Reached YouTube — connection restored");
    else flash("Still can't reach YouTube. Try the firewall steps below.", "err");
  };

  return (
    <Alert variant="destructive" role={undefined} id="firewall" tabIndex={-1}>
      <WifiOff aria-hidden />
      <AlertTitle>{OFFLINE_TITLE}</AlertTitle>
      <AlertDescription className="grid gap-3 text-foreground/80">
        <p>{OFFLINE_EXPLANATION}</p>
        <div className="grid gap-3 sm:grid-cols-2 [&>*]:min-w-0">
          {FIREWALL_GUIDANCE.map((g) => (
            <section key={g.os} className="grid min-w-0 gap-1.5">
              <h3 className="font-medium text-foreground">{g.os}</h3>
              <ol className="grid min-w-0 list-decimal gap-1.5 pl-5 [&>li]:min-w-0">
                {g.steps.map((step) => (
                  <li key={step.text}>
                    {step.text}
                    {step.command && <CommandLine command={step.command} />}
                  </li>
                ))}
              </ol>
            </section>
          ))}
        </div>
        <div>
          <Button size="sm" variant="outline" onClick={() => void test()} disabled={testing}>
            {testing ? <Spinner data-icon="inline-start" /> : <RefreshCw data-icon="inline-start" aria-hidden />}
            {testing ? "Testing…" : "Test again"}
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

function CommandLine({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-1.5 flex items-center gap-1 rounded-md border bg-muted/50 py-1 pr-1 pl-2">
      <code className="min-w-0 flex-1 overflow-x-auto font-mono text-xs whitespace-nowrap text-foreground">{command}</code>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={copied ? "Copied" : "Copy command"}
        onClick={async () => {
          if (await copyText(command)) {
            setCopied(true);
            flash("Command copied");
            setTimeout(() => setCopied(false), 2500);
          } else {
            flash("Couldn't copy. Select the command and copy it by hand.", "err");
          }
        }}
      >
        {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
      </Button>
    </div>
  );
}

/** Spec 5.4: a warning, never an alert — and it now includes the remedy, word for word. */
function TargetConflictNotice({ conflict }: { conflict: NonNullable<DashboardState["targetConflict"]> }) {
  const { refreshFromYouTube, refreshing, state } = useDashboard();
  const { listing } = useBroadcasts();
  const term = TARGET_CONFLICT_GLOSSARY[conflict.code];
  // The server words the heading from the facts (how many share the key, and whose key it is).
  const heading = conflict.heading ?? term.label;
  useAnnouncement(`${heading}. ${conflict.message}`, "polite");
  // Titles, not raw ids: from the list when it has been read, else the broadcast the app holds.
  const known = [
    ...(listing?.entries ?? []),
    ...(state?.status.broadcastId && state.status.title ? [{ id: state.status.broadcastId, title: state.status.title }] : []),
  ];
  const involved = conflictBroadcasts(conflict.ids, known);
  // The remedy is a delete: point at this app's own Delete, never at YouTube Studio (PRD-18) —
  // unless YouTube refuses this channel's deletes, when Studio's Content page is the way.
  const deletes = conflict.code === "MULTIPLE_UPCOMING" || conflict.code === "SHARED_STREAM_KEY";
  const deletesRefused = deletes && state != null && changesRefused(state.liveEligibility);
  return (
    <Alert variant="warning" role={undefined}>
      <TriangleAlert aria-hidden />
      <AlertTitle>{heading}</AlertTitle>
      <AlertDescription className="grid gap-2 text-foreground/80">
        <p dir="auto" className="bidi-lines">
          {conflict.message}
        </p>
        <p className="font-medium text-foreground">{deletesRefused ? STRAYS_IN_STUDIO : term.remedy}</p>
        {involved.length > 0 && (
          <div className="grid gap-1">
            <p>Broadcasts:</p>
            <ul className="grid gap-0.5">
              {involved.map((b) => (
                <li key={b.id} className="flex flex-wrap items-baseline gap-x-2">
                  {b.title ? <Quoted className="text-foreground">{b.title}</Quoted> : null}
                  <span className="font-mono text-xs">{b.id}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          {deletes && (
            <Button size="sm" asChild>
              <Link to="/broadcasts">Open Broadcasts</Link>
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={() => void refreshFromYouTube()} disabled={refreshing}>
            {refreshing ? <Spinner data-icon="inline-start" /> : <RefreshCw data-icon="inline-start" aria-hidden />}
            {refreshing ? "Checking…" : "Re-check"}
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

/**
 * LIV-10: the pinned broadcast was deleted, from this tab or any other. The same sentence the
 * deleting tab shows beside the list, so every tab knows its pin became the app's pick. A status,
 * never an alert: nothing is wrong, the target moved. Dismissed for this tab only.
 */
function PinGoneNotice({ gone }: { gone: DashboardState["pinGone"] | undefined }) {
  const [dismissed, setDismissed] = useState<string | null>(null);
  const line = pinGoneLine(gone, dismissed);
  useAnnouncement(line, "polite");
  if (!line || !gone) return null;
  return (
    <Alert role={undefined}>
      <PinOff aria-hidden />
      <AlertTitle>The pinned broadcast was deleted</AlertTitle>
      <AlertDescription className="grid gap-2">
        <p>{line}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" asChild>
            <Link to="/broadcasts">Choose on Broadcasts</Link>
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setDismissed(pinGoneKey(gone))}>
            Dismiss
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

/** Spec 5.5: shown only when riding; YouTube is the one refusing, and nothing here is broken. */
function RidingNotice({ state }: { state: DashboardState }) {
  const term = LIVE_ELIGIBILITY_GLOSSARY.riding;
  const { reason, message } = state.liveEligibility;
  useAnnouncement(`${term.label}. ${term.meaning}`, "polite");
  return (
    <Alert role={undefined}>
      <Ship aria-hidden />
      <AlertTitle>{term.label}</AlertTitle>
      <AlertDescription className="grid gap-2">
        <p>{term.meaning}</p>
        <p className="text-foreground">{term.remedy}</p>
        {(reason || message) && (
          <div className="rounded-md bg-muted px-3 py-2">
            <p className="text-xs font-medium text-foreground">What YouTube said</p>
            {reason && <code className="font-mono text-xs">{reason}</code>}
            {message && (
              <p dir="auto" className="bidi-lines">
                {message}
              </p>
            )}
          </div>
        )}
      </AlertDescription>
    </Alert>
  );
}

/**
 * #71: the server refused reading the category or stream-key list as a cross-site request, so
 * those menus are empty. The server's sentence names what to set (PUBLIC_ORIGIN) and the way out
 * (CROSS_SITE_GUARD), so it is shown word for word.
 */
function ListsRefusedNotice({ message }: { message: string }) {
  const { rereadLists } = useDashboard();
  useAnnouncement("Couldn't read the category and stream key lists.", "polite");
  return (
    <Alert variant="warning" role={undefined}>
      <ShieldAlert aria-hidden />
      <AlertTitle>Couldn't read the category and stream key lists</AlertTitle>
      <AlertDescription className="grid gap-2">
        <p>Those menus stay empty until this is fixed. The app said:</p>
        <p className="rounded-md bg-muted px-3 py-2 text-foreground">{message}</p>
        <div>
          <Button size="sm" variant="outline" onClick={rereadLists}>
            <RefreshCw data-icon="inline-start" aria-hidden />
            Read them again
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

