import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, CircleAlert, CircleCheck, Copy } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { api, type SessionInfo, type SetupStatus } from "../../api.js";
import { announce, useAnnouncement } from "../../lib/announcer.js";
import { copyText } from "../../lib/clipboard.js";
import { clearConnectReturn, readConnectReturn } from "../../lib/connectReturn.js";
import { messageOf } from "../../lib/flash.js";
import { RESTART_TIMEOUT_MESSAGE, setupPlan, waitForReady, type WaitOptions } from "../../lib/setupFlow.js";
import { useCopied } from "../../lib/useCopied.js";
import { GateFrame, GateHeading, SignedInAs } from "../../boot/GateFrame.js";

/** Which part of the screen is working, and what its button says meanwhile. */
type Busy =
  | null
  | { by: "one-click" | "own" | "paste" | "return"; label: string };

/**
 * First-time setup (spec 4.18): connecting the channel this control surface drives. Offered to an
 * admin, or to anyone on an install without accounts, while no channel is connected.
 *
 * Which ways in it shows comes from what this host can do (`setupPlan`). Whichever is used, the
 * server restarts afterwards, and the screen waits for it before the dashboard appears.
 */
export function SetupScreen({
  status,
  session,
  onReady,
  wait,
}: {
  /** The setup probe's answer, or null when it failed: then only the manual form is offered. */
  status: SetupStatus | null;
  session: SessionInfo;
  /** The restarted server reports the channel connected: show the dashboard. */
  onReady: (status: SetupStatus) => void;
  /** For tests: the restart wait's clock. */
  wait?: WaitOptions;
}) {
  const plan = setupPlan(status);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [ownOpen, setOwnOpen] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const returned = useRef(false);

  const fail = (message: string) => {
    setBusy(null);
    setError(message);
    announce(message, "assertive");
  };

  /** After a save or a consent: wait out the restart, then hand over to the dashboard. */
  const finish = async (by: NonNullable<Busy>["by"], label: string) => {
    setBusy({ by, label });
    const ready = await waitForReady(() => api.setup.status(), wait);
    if (ready) onReady(ready);
    else fail(RESTART_TIMEOUT_MESSAGE);
  };

  // The hosted flow comes back here from Google with the outcome in the address (spec 4.18).
  useEffect(() => {
    if (returned.current) return;
    returned.current = true;
    const back = readConnectReturn(new URL(window.location.href));
    if (!back) return;
    clearConnectReturn();
    if (back.ok) {
      setNotice("YouTube connected.");
      void finish("return", "Finishing up…");
    } else {
      fail(back.message);
    }
    // Once, on arrival.
  }, []);

  useAnnouncement(busy?.label, "polite");

  const run = async (by: "one-click" | "own", override?: { clientId: string; clientSecret: string }) => {
    setError(null);
    if (plan.mode === "redirect") {
      setBusy({ by, label: "Opening Google…" });
      try {
        const { url } = await api.setup.authorize(override);
        window.location.assign(url);
      } catch (err) {
        fail(messageOf(err));
      }
      return;
    }
    setBusy({ by, label: "Waiting for your browser…" });
    try {
      await api.setup.connect(override);
    } catch (err) {
      fail(messageOf(err));
      return;
    }
    await finish(by, "Finishing up…");
  };

  const paste = async (creds: { clientId: string; clientSecret: string; refreshToken: string }) => {
    setError(null);
    setBusy({ by: "paste", label: "Saving…" });
    try {
      await api.setup.save(creds);
    } catch (err) {
      fail(messageOf(err));
      return;
    }
    await finish("paste", "Connecting…");
  };

  const locked = busy !== null;

  return (
    <GateFrame wide footer={<SignedInAs session={session} />}>
      <Card>
        <CardHeader>
          <GateHeading eyebrow="First-time setup" title="Connect your YouTube channel" />
          <CardDescription>
            Sign in with the Google account that owns the channel this control surface will drive. Your credentials
            stay on this machine and are only used to talk to the YouTube API.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-6">
          {notice && busy?.by === "return" && (
            <Alert role={undefined}>
              <CircleCheck aria-hidden className="text-success" />
              <AlertTitle>{notice}</AlertTitle>
              <AlertDescription className="flex items-center gap-2">
                <Spinner role={undefined} aria-hidden /> Finishing up… waiting for the app to restart.
              </AlertDescription>
            </Alert>
          )}
          {error && (
            <Alert variant="destructive" role={undefined}>
              <CircleAlert aria-hidden />
              <AlertTitle>The channel is not connected yet</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {plan.oneClick && (
            <div className="grid gap-2">
              <Button size="lg" className="w-full" disabled={locked} onClick={() => void run("one-click")}>
                {busy?.by === "one-click" && <Spinner data-icon="inline-start" role={undefined} aria-hidden />}
                {busy?.by === "one-click" ? busy.label : "Connect YouTube"}
              </Button>
              <p className="text-xs text-muted-foreground">
                {busy?.by === "one-click" && busy.label === "Waiting for your browser…"
                  ? "Finish in the browser window that opened, then come back here."
                  : plan.hint}
              </p>
            </div>
          )}

          {plan.ownClient === "folded" && (
            <Disclosure label="Use my own credentials instead" open={ownOpen} onOpenChange={setOwnOpen}>
              <OwnClientForm
                primary={false}
                status={status}
                action={plan.ownClientAction}
                busy={busy?.by === "own" ? busy.label : null}
                locked={locked}
                onSubmit={(o) => void run("own", o)}
              />
            </Disclosure>
          )}
          {plan.ownClient === "shown" && (
            <OwnClientForm
              primary
              status={status}
              action={plan.ownClientAction}
              busy={busy?.by === "own" ? busy.label : null}
              locked={locked}
              onSubmit={(o) => void run("own", o)}
            />
          )}

          {plan.pasteFallback && (
            <Disclosure
              label="Google won’t send me back here — enter a refresh token instead"
              open={pasteOpen}
              onOpenChange={setPasteOpen}
            >
              <PasteForm
                primary={false}
                busy={busy?.by === "paste" ? busy.label : null}
                locked={locked}
                onSubmit={(c) => void paste(c)}
              />
            </Disclosure>
          )}
          {plan.mode === "paste" && (
            <PasteForm primary busy={busy?.by === "paste" ? busy.label : null} locked={locked} onSubmit={(c) => void paste(c)} />
          )}
        </CardContent>
      </Card>
    </GateFrame>
  );
}

function Disclosure({
  label,
  open,
  onOpenChange,
  children,
}: {
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="grid gap-4">
      <div className="grid gap-4">
        <Separator />
        <CollapsibleTrigger asChild>
          <Button variant="ghost" className="h-auto justify-between gap-3 px-2 py-2 text-left whitespace-normal">
            <span>{label}</span>
            <ChevronDown aria-hidden className={`transition-transform ${open ? "rotate-180" : ""}`} />
          </Button>
        </CollapsibleTrigger>
      </div>
      {/* Its own bordered panel: a second, separate way in, whose fields repeat the first form's. */}
      <CollapsibleContent className="rounded-lg border p-4">{children}</CollapsibleContent>
    </Collapsible>
  );
}

/** Where the credentials come from: the operator guide, in a new tab so the form keeps its values. */
function WhereFrom() {
  return (
    <a href="/guide" target="_blank" rel="noreferrer" className="text-sm font-medium text-primary underline-offset-4 hover:underline">
      Where do I get these?
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

/** The operator's own Google client: ID and secret, both required and trimmed, the secret masked. */
function OwnClientForm({
  primary,
  status,
  action,
  busy,
  locked,
  onSubmit,
}: {
  /** The screen's main way in (no one-click button above it). */
  primary: boolean;
  status: SetupStatus | null;
  action: string;
  busy: string | null;
  locked: boolean;
  onSubmit: (override: { clientId: string; clientSecret: string }) => void;
}) {
  const id = useId();
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const missing = !clientId.trim() || !clientSecret.trim() ? "Enter both the client ID and the client secret." : null;

  return (
    <form
      className="grid gap-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!missing && !locked) onSubmit({ clientId: clientId.trim(), clientSecret: clientSecret.trim() });
      }}
    >
      <WhereFrom />
      <fieldset disabled={locked} className="contents">
        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel htmlFor={`${id}-client`}>Client ID</FieldLabel>
            <Input
              id={`${id}-client`}
              autoComplete="off"
              spellCheck={false}
              className="font-mono text-sm"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-secret`}>Client secret</FieldLabel>
            <Input
              id={`${id}-secret`}
              type="password"
              autoComplete="off"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
            />
          </Field>
        </FieldGroup>
      </fieldset>
      {status?.redirectUri && <RedirectUri uri={status.redirectUri} />}
      <SubmitWithReason primary={primary} label={action} busy={busy} locked={locked} missing={missing} />
    </form>
  );
}

/** Headless, or the hosted fallback: all three credentials, required and trimmed, secrets masked. */
function PasteForm({
  primary,
  busy,
  locked,
  onSubmit,
}: {
  primary: boolean;
  busy: string | null;
  locked: boolean;
  onSubmit: (creds: { clientId: string; clientSecret: string; refreshToken: string }) => void;
}) {
  const id = useId();
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [refreshToken, setRefreshToken] = useState("");
  const missing =
    !clientId.trim() || !clientSecret.trim() || !refreshToken.trim()
      ? "Enter the client ID, the client secret and the refresh token."
      : null;

  return (
    <form
      className="grid gap-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!missing && !locked) {
          onSubmit({ clientId: clientId.trim(), clientSecret: clientSecret.trim(), refreshToken: refreshToken.trim() });
        }
      }}
    >
      <WhereFrom />
      <fieldset disabled={locked} className="contents">
        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel htmlFor={`${id}-client`}>Client ID</FieldLabel>
            <Input
              id={`${id}-client`}
              autoComplete="off"
              spellCheck={false}
              className="font-mono text-sm"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-secret`}>Client secret</FieldLabel>
            <Input
              id={`${id}-secret`}
              type="password"
              autoComplete="off"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-token`}>Refresh token</FieldLabel>
            <Input
              id={`${id}-token`}
              type="password"
              autoComplete="off"
              value={refreshToken}
              onChange={(e) => setRefreshToken(e.target.value)}
            />
          </Field>
        </FieldGroup>
      </fieldset>
      <SubmitWithReason primary={primary} label="Connect channel" busy={busy} locked={locked} missing={missing} />
    </form>
  );
}

/** The redirect URI to register on the client, verbatim, with a copy that works over plain HTTP. */
function RedirectUri({ uri }: { uri: string }) {
  const id = useId();
  const [copied, markCopied] = useCopied();
  const [failed, setFailed] = useState(false);
  const copy = async () => {
    const ok = await copyText(uri);
    setFailed(!ok);
    markCopied(ok ? uri : null);
    announce(ok ? "Redirect URI copied" : "Copy failed. Select the address and copy it by hand.", ok ? "polite" : "assertive");
  };
  return (
    <div className="grid gap-1.5">
      <p id={`${id}-label`} className="text-sm font-medium">
        Authorized redirect URI — add this to your client:
      </p>
      <div className="flex items-stretch gap-2">
        <code
          aria-labelledby={`${id}-label`}
          dir="ltr"
          className="min-w-0 flex-1 rounded-md border bg-muted/50 px-2.5 py-2 font-mono text-xs break-all select-all"
        >
          {uri}
        </code>
        <Button type="button" variant="outline" className="h-auto shrink-0" onClick={() => void copy()}>
          <Copy data-icon="inline-start" aria-hidden />
          {copied === uri ? "Copied" : "Copy"}
        </Button>
      </div>
      {failed && (
        <FieldDescription className="text-destructive">
          Copy failed. Select the address above and copy it by hand.
        </FieldDescription>
      )}
    </div>
  );
}

function SubmitWithReason({
  primary,
  label,
  busy,
  locked,
  missing,
}: {
  primary: boolean;
  label: string;
  busy: string | null;
  locked: boolean;
  missing: string | null;
}) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <Button
        type="submit"
        size="lg"
        variant={primary ? "default" : "outline"}
        className="w-full"
        disabled={locked || !!missing}
        aria-describedby={missing && !locked ? id : undefined}
      >
        {busy && <Spinner data-icon="inline-start" role={undefined} aria-hidden />}
        {busy ?? label}
      </Button>
      {missing && !locked && (
        <p id={id} className="text-center text-xs text-muted-foreground">
          {missing}
        </p>
      )}
    </div>
  );
}
