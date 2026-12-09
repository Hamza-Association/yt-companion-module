import { useState } from "react";
import { RadioTower } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Bidi } from "@/components/bidi";
import { cn } from "@/lib/utils";
import { api, type SessionInfo } from "../api.js";
import { flash, messageOf } from "../lib/flash.js";

/**
 * The page every screen before the dashboard shares (spec 2.1): the product's name, as the page
 * list shows it, above one centred card. No page list and no status: these screens stand alone.
 */
export function GateFrame({
  children,
  wide = false,
  footer,
}: {
  children: React.ReactNode;
  /** Room for a longer form (first-time setup). */
  wide?: boolean;
  footer?: React.ReactNode;
}) {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-6 bg-muted px-4 py-8 md:p-10">
      <div className="flex items-center gap-2">
        <span className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
          <RadioTower className="size-4" aria-hidden />
        </span>
        <span className="grid text-left text-sm leading-tight">
          <span className="font-semibold">Broadcast Control</span>
          <span className="text-xs text-muted-foreground">Companion → YouTube Live</span>
        </span>
      </div>
      <div className={cn("w-full", wide ? "max-w-lg" : "max-w-md")}>{children}</div>
      {footer}
    </main>
  );
}

/** A gate card's heading: a small line naming the step, above the page's one h1. */
export function GateHeading({ eyebrow, title }: { eyebrow?: string; title: React.ReactNode }) {
  return (
    <div className="grid gap-1">
      {eyebrow && <p className="text-sm font-medium text-muted-foreground">{eyebrow}</p>}
      <h1 className="text-xl leading-snug font-semibold text-balance">{title}</h1>
    </div>
  );
}

/**
 * Who is signed in, and the way out, for the screens a signed-in person can be stuck on (setup,
 * setup pending). Signing out tells the server, then reloads (spec 2.2).
 */
export function SignedInAs({ session }: { session: SessionInfo }) {
  const [leaving, setLeaving] = useState(false);
  if (!session.authenticated || !session.account) return null;
  const signOut = () => {
    setLeaving(true);
    api.auth.logout().then(
      () => location.reload(),
      (err: unknown) => {
        setLeaving(false);
        flash(messageOf(err), "err");
      },
    );
  };
  return (
    <p className="flex flex-wrap items-center justify-center gap-x-2 text-sm text-muted-foreground">
      <span>
        Signed in as <Bidi className="font-medium text-foreground">{session.account.name}</Bidi>
      </span>
      <span aria-hidden>·</span>
      <Button variant="link" size="sm" className="h-auto px-0" disabled={leaving} onClick={signOut}>
        {leaving ? "Signing out…" : "Sign out"}
      </Button>
    </p>
  );
}
