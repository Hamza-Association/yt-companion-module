import { useCallback, useEffect, useId, useState } from "react";
import { CircleAlert, Link2Off, ShieldCheck, UserRound } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { ApiError, api, type Person } from "../../api.js";
import { announce, useAnnouncement } from "../../lib/announcer.js";
import { messageOf } from "../../lib/flash.js";
import { GateFrame, GateHeading } from "../../boot/GateFrame.js";

/** The server's own floor (packages/server/src/auth/accounts.ts, MIN_PASSWORD_LENGTH). */
export const MIN_PASSWORD_LENGTH = 12;

/** What each role lets the invitee do, said before they type anything (spec 4.21). */
export const GRANTS: Record<Person["role"], { label: string; does: string }> = {
  admin: { label: "Admin", does: "Run the show, and manage people, presets and the YouTube connection." },
  user: { label: "User", does: "Run the show: applying presets, titles, going live and ending the stream." },
};

type State =
  | { kind: "checking" }
  | { kind: "dead"; reason: string }
  | { kind: "unreadable"; message: string }
  | { kind: "valid"; role: Person["role"] };

/** A refusal about the link itself (spent, stale, unknown), as opposed to the form or the server. */
const isDeadLink = (err: unknown) => err instanceof ApiError && err.code === "INVITE_INVALID";

/**
 * Redeeming an invite (spec 4.21). It comes before sign-in, because the person following the link
 * has no account yet. Success signs them in; the spent token leaves the address bar as the page
 * reloads at `/` (spec 2.1).
 */
export function InviteScreen({
  token,
  onRedeemed = () => window.location.replace("/"),
}: {
  token: string;
  onRedeemed?: () => void;
}) {
  const [state, setState] = useState<State>({ kind: "checking" });

  const check = useCallback(() => {
    setState({ kind: "checking" });
    api.invite.inspect(token).then(
      (res) => setState({ kind: "valid", role: res.role }),
      (err: unknown) =>
        setState(isDeadLink(err) ? { kind: "dead", reason: messageOf(err) } : { kind: "unreadable", message: messageOf(err) }),
    );
  }, [token]);

  useEffect(check, [check]);

  useAnnouncement(
    state.kind === "checking" ? "Checking your invite…" : state.kind === "dead" ? `This link cannot be used. ${state.reason}` : null,
    state.kind === "dead" ? "assertive" : "polite",
  );

  return (
    <GateFrame>
      <Card>
        {state.kind === "checking" && (
          <CardContent className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
            <Spinner role={undefined} aria-hidden /> Checking your invite…
          </CardContent>
        )}

        {state.kind === "dead" && (
          <>
            <CardHeader>
              <span className="mb-1 flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground">
                <Link2Off className="size-4" aria-hidden />
              </span>
              <GateHeading title="This link cannot be used" />
              <CardDescription>{state.reason}</CardDescription>
            </CardHeader>
          </>
        )}

        {state.kind === "unreadable" && (
          <>
            <CardHeader>
              <GateHeading title="Could not check this invite" />
              <CardDescription>{state.message}</CardDescription>
            </CardHeader>
            <CardContent>
              <Button variant="outline" size="lg" className="w-full" onClick={check}>
                Try again
              </Button>
            </CardContent>
          </>
        )}

        {state.kind === "valid" && (
          <RedeemForm
            token={token}
            role={state.role}
            onRedeemed={onRedeemed}
            onDead={(reason) => setState({ kind: "dead", reason })}
          />
        )}
      </Card>
    </GateFrame>
  );
}

function RedeemForm({
  token,
  role,
  onRedeemed,
  onDead,
}: {
  token: string;
  role: Person["role"];
  onRedeemed: () => void;
  onDead: (reason: string) => void;
}) {
  const id = useId();
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const grant = GRANTS[role];
  const GrantIcon = role === "admin" ? ShieldCheck : UserRound;

  const missing = !name.trim()
    ? "Choose a username."
    : password.length < MIN_PASSWORD_LENGTH
      ? `The password needs at least ${MIN_PASSWORD_LENGTH} characters (${password.length} so far).`
      : null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || missing) return;
    setBusy(true);
    setError(null);
    try {
      await api.invite.redeem(token, name.trim(), password);
      onRedeemed();
    } catch (err) {
      const message = messageOf(err);
      announce(message, "assertive");
      if (isDeadLink(err)) {
        onDead(message);
        return;
      }
      setError(message);
      setPassword("");
      setBusy(false);
    }
  };

  return (
    <>
      <CardHeader>
        <GateHeading title="Set up your sign-in" />
        <CardDescription>
          Choose a username and password. Nobody else knows them, and nobody shares a login here.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={(e) => void submit(e)} className="grid gap-5" noValidate>
          <div className="flex items-start gap-3 rounded-lg border bg-muted/40 p-3">
            <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md bg-background text-primary ring-1 ring-border">
              <GrantIcon className="size-4" aria-hidden />
            </span>
            <div className="grid gap-0.5 text-sm">
              <p className="font-medium">This invite grants {grant.label}</p>
              <p className="text-muted-foreground">{grant.does}</p>
            </div>
          </div>
          <fieldset disabled={busy} className="contents">
            <FieldGroup className="gap-4">
              <Field>
                <FieldLabel htmlFor={`${id}-name`}>Username</FieldLabel>
                <Input
                  id={`${id}-name`}
                  name="username"
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  dir="auto"
                  autoFocus
                  className="h-10"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${id}-password`}>Password</FieldLabel>
                <Input
                  id={`${id}-password`}
                  name="new-password"
                  type="password"
                  autoComplete="new-password"
                  className="h-10"
                  aria-describedby={`${id}-password-hint`}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <FieldDescription id={`${id}-password-hint`}>At least 12 characters.</FieldDescription>
              </Field>
            </FieldGroup>
          </fieldset>
          {error && (
            <Alert variant="destructive" role={undefined}>
              <CircleAlert aria-hidden />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className="grid gap-1.5">
            <Button
              type="submit"
              size="lg"
              className="w-full"
              disabled={busy || !!missing}
              aria-describedby={missing ? `${id}-why` : undefined}
            >
              {busy && <Spinner data-icon="inline-start" role={undefined} aria-hidden />}
              {busy ? "Setting up…" : "Create account"}
            </Button>
            {missing && !busy && (
              <p id={`${id}-why`} className="text-center text-xs text-muted-foreground">
                {missing}
              </p>
            )}
          </div>
        </form>
      </CardContent>
    </>
  );
}
