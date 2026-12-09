import { useId, useRef, useState } from "react";
import { CircleAlert, Info } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { api } from "../../api.js";
import { announce } from "../../lib/announcer.js";
import { messageOf } from "../../lib/flash.js";
import { GateFrame, GateHeading } from "../../boot/GateFrame.js";

/**
 * Sign-in (spec 4.20). Shown when the deployment needs it and nobody is signed in, and whenever a
 * request answers "not signed in" mid-session (spec 2.2). A refusal is the server's sentence, word
 * for word; nobody gets past this screen without a session.
 */
export function SignInScreen({
  sessionLost = false,
  onSignedIn = () => location.reload(),
}: {
  /** The session ended while the dashboard was open: say so, so the screen is not a mystery. */
  sessionLost?: boolean;
  /** After signing in the page reloads, so everything re-reads with the new session (spec 2.1). */
  onSignedIn?: () => void;
}) {
  const id = useId();
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const missing = !name.trim() ? "Enter your username." : !password ? "Enter your password." : null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || missing) return;
    setBusy(true);
    setError(null);
    try {
      await api.auth.login(name.trim(), password);
      onSignedIn();
    } catch (err) {
      const message = messageOf(err);
      setError(message);
      announce(message, "assertive");
      setPassword("");
      setBusy(false);
      // Back to the box that needs retyping, once the form unlocks.
      requestAnimationFrame(() => passwordRef.current?.focus());
    }
  };

  return (
    <GateFrame>
      <Card>
        <CardHeader>
          <GateHeading eyebrow="Control surface" title="Sign in" />
          <CardDescription>
            This deployment is shared. Sign in so actions on the live channel are attributable to the person who made
            them.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={(e) => void submit(e)} className="grid gap-5" noValidate>
            {sessionLost && !error && (
              <Alert role={undefined}>
                <Info aria-hidden />
                <AlertDescription className="text-foreground">Your sign-in has ended. Sign in again to carry on.</AlertDescription>
              </Alert>
            )}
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
                    ref={passwordRef}
                    id={`${id}-password`}
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    className="h-10"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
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
                {busy ? "Signing in…" : "Sign in"}
              </Button>
              {missing && !busy && (
                <p id={`${id}-why`} className="text-center text-xs text-muted-foreground">
                  {missing}
                </p>
              )}
            </div>
          </form>
        </CardContent>
      </Card>
    </GateFrame>
  );
}
