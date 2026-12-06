import { useCallback, useEffect, useId, useState } from "react";
import { CircleCheck, CircleX, ExternalLink, Plug, RefreshCw, Unplug } from "lucide-react";
import { LIVE_ELIGIBILITY_GLOSSARY } from "@app/shared";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { api, type SetupStatus } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { announce } from "../../lib/announcer.js";
import { describeConnection, type ConnectionView } from "../../lib/connection.js";
import { flash, messageOf } from "../../lib/flash.js";
import { waitForServer } from "../../lib/settingsWait.js";
import { ConfirmDialog, CopyValue, Disclosure, InlineError, SectionCard } from "./parts.js";

/** Spec 4.16.1, exact. */
export const ENV_GUIDANCE =
  "This connection is managed outside the app — set YT_CLIENT_ID, YT_CLIENT_SECRET and YT_REFRESH_TOKEN in the environment, or run the token script, then restart. See the operator guide.";
export const MANUAL_GUIDANCE =
  "A connection saved here wins over YT_CLIENT_ID / YT_CLIENT_SECRET / YT_REFRESH_TOKEN in the environment, which is ignored while one is saved. Disconnect first if the environment should win.";
const NOT_BACK =
  "The app has not come back after 15 seconds. Reload this page once it is running again.";

type Phase = "browser" | "finishing" | "google" | "disconnecting" | "restarting";

const PHASE_WORDS: Record<Phase, string> = {
  browser: "Waiting for your browser…",
  finishing: "Finishing up…",
  google: "Opening Google…",
  disconnecting: "Disconnecting…",
  restarting: "Waiting for the app to restart…",
};

/**
 * The YouTube connection (spec 4.16.1). Everyone sees whether the channel is connected, how, and
 * what YouTube lets it do. Only an admin is offered a way to change it, and only the way this
 * host supports: the in-app browser flow, the hosted redirect, pasted credentials, or — for a
 * connection set in the environment — guidance, because nothing here can change that one.
 */
export function ConnectionCard() {
  const d = useDashboard();
  const [status, setStatus] = useState<SetupStatus | null>(d.setup);
  const [checking, setChecking] = useState(true);
  const [readError, setReadError] = useState<string | null>(null);

  const reread = useCallback(async (): Promise<SetupStatus | null> => {
    setChecking(true);
    try {
      const next = await api.setup.status();
      setStatus(next);
      setReadError(null);
      return next;
    } catch (err) {
      setReadError(messageOf(err));
      return null;
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void reread();
  }, [reread]);

  const view = status ? describeConnection(status) : null;

  return (
    <SectionCard id="youtube-connection" description="The YouTube channel this app controls, and how it signs in.">
      {!view ? (
        checking ? (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Spinner aria-hidden /> Checking connection…
          </p>
        ) : (
          <div className="flex flex-col items-start gap-2">
            <InlineError>Could not read the connection. {readError}</InlineError>
            <Button variant="outline" size="sm" onClick={() => void reread()}>
              <RefreshCw data-icon="inline-start" aria-hidden />
              Try again
            </Button>
          </div>
        )
      ) : (
        <>
          <ConnectionStatus view={view} status={status!} />
          {d.admin ? (
            <AdminControls view={view} status={status!} onChanged={reread} />
          ) : (
            <p className="text-muted-foreground">Only an admin can change the YouTube connection.</p>
          )}
        </>
      )}
    </SectionCard>
  );
}

function ConnectionStatus({ view, status }: { view: ConnectionView; status: SetupStatus }) {
  const term = LIVE_ELIGIBILITY_GLOSSARY[status.liveEligibility.mode];
  return (
    <dl className="grid gap-4 sm:grid-cols-2">
      <div className="grid content-start gap-1">
        <dt className="text-xs font-medium text-muted-foreground">Status</dt>
        <dd className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="flex items-center gap-1.5 font-medium">
            {view.connected ? (
              <CircleCheck aria-hidden className="size-4 text-success" />
            ) : (
              <CircleX aria-hidden className="size-4 text-destructive" />
            )}
            {view.connected ? "Connected" : "Not connected"}
          </span>
          {view.flowLabel && <span className="text-muted-foreground">via {view.flowLabel}</span>}
        </dd>
      </div>
      <div className="grid content-start gap-1">
        <dt className="text-xs font-medium text-muted-foreground">What YouTube allows</dt>
        <dd>
          <span className="font-medium">{view.eligibilityLabel}</span>
          <span className="mt-0.5 block text-muted-foreground">{term.meaning}</span>
        </dd>
      </div>
    </dl>
  );
}

function AdminControls({
  view,
  status,
  onChanged,
}: {
  view: ConnectionView;
  status: SetupStatus;
  onChanged: () => Promise<SetupStatus | null>;
}) {
  const [phase, setPhase] = useState<Phase | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const busy = phase !== null;

  const fail = (message: string) => {
    setError(message);
    flash(message, "err");
  };

  // In-app: the request stays open while the person consents in their browser. Hosted: this
  // browser goes to Google and comes back to the app. Either way the server's words are shown.
  const connect = async (override?: { clientId: string; clientSecret: string }) => {
    setError(null);
    if (view.mode === "redirect") {
      setPhase("google");
      try {
        const { url } = await api.setup.authorize(override);
        window.location.assign(url);
      } catch (err) {
        setPhase(null);
        fail(messageOf(err));
      }
      return;
    }
    setPhase("browser");
    announce(PHASE_WORDS.browser);
    try {
      await api.setup.connect(override);
      setPhase("finishing");
      await onChanged();
      flash("YouTube connected");
    } catch (err) {
      fail(messageOf(err));
    } finally {
      setPhase(null);
    }
  };

  const disconnect = async () => {
    setError(null);
    setPhase("disconnecting");
    try {
      await api.setup.disconnect();
    } catch (err) {
      setPhase(null);
      setAsking(false);
      fail(messageOf(err));
      return;
    }
    setAsking(false);
    setPhase("restarting");
    announce(PHASE_WORDS.restarting);
    const back = await waitForServer(() => api.setup.status(), (s) => !s.configured);
    if (!back) {
      setPhase(null);
      fail(`YouTube was disconnected. ${NOT_BACK}`);
      return;
    }
    flash("YouTube disconnected");
    // The app is back in setup: open it fresh, so the first-run screen takes over.
    setTimeout(() => window.location.assign("/"), 1_200);
  };

  if (view.mode === "env") {
    return (
      <p className="rounded-lg border bg-muted/30 p-3 text-muted-foreground">
        {ENV_GUIDANCE}{" "}
        <a href="/guide" target="_blank" rel="noreferrer" className="text-primary underline-offset-4 hover:underline">
          Operator guide
        </a>
      </p>
    );
  }

  const canDisconnect = view.connected;
  const progress = phase && (
    <p className="flex items-center gap-2 text-muted-foreground">
      <Spinner aria-hidden /> {PHASE_WORDS[phase]}
    </p>
  );

  return (
    <div className="flex flex-col gap-4">
      {view.mode !== "manual" && (
        <div className="flex flex-wrap gap-2">
          {view.connected ? (
            <Button variant="outline" disabled={busy} onClick={() => void connect()}>
              <RefreshCw data-icon="inline-start" aria-hidden />
              Reconnect
            </Button>
          ) : (
            <Button disabled={busy} onClick={() => void connect()}>
              <Plug data-icon="inline-start" aria-hidden />
              Connect YouTube
            </Button>
          )}
          {canDisconnect && (
            <Button variant="ghost" className="text-destructive hover:text-destructive" disabled={busy} onClick={() => setAsking(true)}>
              <Unplug data-icon="inline-start" aria-hidden />
              Disconnect
            </Button>
          )}
        </div>
      )}
      {progress}
      {error && <InlineError>{error}</InlineError>}

      {view.mode === "manual" ? (
        <>
          <PasteCredentials
            connected={view.connected}
            intro={
              <p className="text-muted-foreground">
                {MANUAL_GUIDANCE}{" "}
                <a href="/guide" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline">
                  Where do I get these?
                  <ExternalLink aria-hidden className="size-3.5" />
                </a>
              </p>
            }
            onSaved={onChanged}
          />
          {canDisconnect && (
            <div>
              <Button variant="ghost" className="-ml-2.5 text-destructive hover:text-destructive" disabled={busy} onClick={() => setAsking(true)}>
                <Unplug data-icon="inline-start" aria-hidden />
                Disconnect
              </Button>
            </div>
          )}
        </>
      ) : (
        <div className="flex flex-col gap-1">
          <OwnClient mode={view.mode} redirectUri={status.redirectUri} busy={busy} onConnect={connect} />
          {view.mode === "redirect" && (
            <Disclosure label="Google won’t send me back here — paste credentials instead">
              <PasteCredentials
                connected={view.connected}
                intro={
                  <p className="text-muted-foreground">
                    On a computer with a browser, run{" "}
                    <code dir="ltr" className="rounded bg-muted px-1 py-0.5 font-mono text-xs">
                      node packages/server/scripts/get-refresh-token.mjs
                    </code>{" "}
                    with your own Google client, then paste what it prints here.
                  </p>
                }
                onSaved={onChanged}
              />
            </Disclosure>
          )}
        </div>
      )}

      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Disconnect this YouTube channel?"
        consequence="The saved sign-in is discarded and the app returns to setup."
        cancelLabel="Stay connected"
        actionLabel="Disconnect"
        busyLabel="Disconnecting…"
        busy={phase === "disconnecting"}
        onConfirm={() => void disconnect()}
      />
    </div>
  );
}

/** "Use my own Google client instead": the operator's own client ID and secret. */
function OwnClient({
  mode,
  redirectUri,
  busy,
  onConnect,
}: {
  mode: "in-app" | "redirect";
  redirectUri: string;
  busy: boolean;
  onConnect: (override: { clientId: string; clientSecret: string }) => Promise<void>;
}) {
  const id = useId();
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const ready = clientId.trim() !== "" && clientSecret.trim() !== "";
  return (
    <Disclosure label="Use my own Google client instead">
      <FieldGroup className="gap-4">
        <Field>
          <FieldLabel htmlFor={`${id}-client`}>Client ID</FieldLabel>
          <Input id={`${id}-client`} value={clientId} autoComplete="off" spellCheck={false} onChange={(e) => setClientId(e.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-secret`}>Client secret</FieldLabel>
          <Input
            id={`${id}-secret`}
            type="password"
            value={clientSecret}
            autoComplete="off"
            onChange={(e) => setClientSecret(e.target.value)}
          />
        </Field>
      </FieldGroup>
      <div className="grid gap-1.5">
        <p className="text-muted-foreground">Add this authorized redirect URI to your client:</p>
        <CopyValue
          value={redirectUri}
          what="redirect URI"
          copiedMessage="Redirect URI copied"
          handCopyMessage="Could not reach the clipboard — select the redirect URI above and copy it by hand"
        />
      </div>
      <div className="grid gap-1.5">
        <Button
          className="w-fit"
          disabled={!ready || busy}
          aria-describedby={`${id}-why`}
          onClick={() => void onConnect({ clientId: clientId.trim(), clientSecret: clientSecret.trim() })}
        >
          {mode === "redirect" ? "Continue to Google" : "Connect with my client"}
        </Button>
        <p id={`${id}-why`} className="text-xs text-muted-foreground">
          {ready ? "Both are sent only to this app." : "Fill in both the client ID and the client secret."}
        </p>
      </div>
    </Disclosure>
  );
}

/** Client ID, Client secret and Refresh token, pasted by hand: all three required, all trimmed. */
function PasteCredentials({
  connected,
  intro,
  onSaved,
}: {
  connected: boolean;
  intro: React.ReactNode;
  onSaved: () => Promise<SetupStatus | null>;
}) {
  const id = useId();
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [refreshToken, setRefreshToken] = useState("");
  const [phase, setPhase] = useState<"saving" | "rebuilding" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const creds = { clientId: clientId.trim(), clientSecret: clientSecret.trim(), refreshToken: refreshToken.trim() };
  const ready = creds.clientId !== "" && creds.clientSecret !== "" && creds.refreshToken !== "";

  const save = async () => {
    setError(null);
    setPhase("saving");
    try {
      await api.setup.save(creds);
    } catch (err) {
      setPhase(null);
      setError(messageOf(err));
      flash(messageOf(err), "err");
      return;
    }
    setPhase("rebuilding");
    announce("Rebuilding the connection…");
    const back = await waitForServer(() => api.setup.status(), (s) => s.configured);
    setPhase(null);
    if (!back) {
      setError(`The credentials were saved. ${NOT_BACK}`);
      return;
    }
    setClientId("");
    setClientSecret("");
    setRefreshToken("");
    await onSaved();
    flash("Credentials saved — the connection was rebuilt");
  };

  const label = phase === "saving" ? "Saving…" : phase === "rebuilding" ? "Rebuilding the connection…" : connected ? "Replace credentials" : "Save credentials";

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !phase) void save();
      }}
    >
      {intro}
      <FieldGroup className="gap-4">
        <Field>
          <FieldLabel htmlFor={`${id}-client`}>Client ID</FieldLabel>
          <Input id={`${id}-client`} value={clientId} autoComplete="off" spellCheck={false} onChange={(e) => setClientId(e.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-secret`}>Client secret</FieldLabel>
          <Input id={`${id}-secret`} type="password" value={clientSecret} autoComplete="off" onChange={(e) => setClientSecret(e.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-token`}>Refresh token</FieldLabel>
          <Input id={`${id}-token`} type="password" value={refreshToken} autoComplete="off" onChange={(e) => setRefreshToken(e.target.value)} />
        </Field>
      </FieldGroup>
      <div className="grid gap-1.5">
        <Button type="submit" className="w-fit" disabled={!ready || phase !== null} aria-describedby={`${id}-why`}>
          {phase && <Spinner data-icon="inline-start" />}
          {label}
        </Button>
        <p id={`${id}-why`} className="text-xs text-muted-foreground">
          {ready ? "Saving restarts the connection. The secrets are never shown again." : "Fill in all three to save."}
        </p>
      </div>
      {error && <InlineError>{error}</InlineError>}
    </form>
  );
}
