import { useCallback, useEffect, useId, useState } from "react";
import { CircleCheck, CircleDashed, KeyRound, RefreshCw, ShieldCheck, TriangleAlert } from "lucide-react";
import { isolate, type GraceReadout } from "@app/shared";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Bidi } from "@/components/bidi";
import { cn } from "@/lib/utils";
import { api, type DeviceTokenSummary } from "../../api.js";
import { useFreshReadout } from "../../hooks/use-fresh-readout.js";
import { useNow } from "../../hooks/use-now.js";
import { useAnnouncement } from "../../lib/announcer.js";
import { flash, messageOf } from "../../lib/flash.js";
import {
  MACHINE_NAME_MAX,
  graceHalves,
  graceLead,
  graceVerdict,
  keyStatus,
  lastKeylessLine,
  machineNameProblem,
  newerReading,
  quietDays,
  requireKeyConsequence,
} from "../../lib/settings.js";
import { ConfirmDialog, CopyValue, InlineError, SectionCard, SubHeading } from "./parts.js";

/**
 * Machines and the key requirement (spec 4.16.3). Companion signs in with a key; this card hands
 * keys out, takes them back, and decides — on two pieces of evidence, never one — whether a key is
 * required. Admin only, and only on an install with accounts.
 */
export function MachinesCard() {
  return (
    <SectionCard
      id="machines"
      description="Companion runs unattended, so it signs in with a key instead of a password. A key can run the show and nothing else — it can never manage people or the YouTube connection."
    >
      <KeyRequirement />
      <Separator />
      <Keys />
    </SectionCard>
  );
}

function KeyRequirement() {
  const id = useId();
  const now = useNow(60_000);
  const fresh = useFreshReadout(() => api.machines.grace(), { intervalMs: 30_000 });
  const [answer, setAnswer] = useState<{ value: GraceReadout; at: number } | null>(null);
  const [asking, setAsking] = useState(false);
  const [flipping, setFlipping] = useState(false);
  const g = newerReading({ value: fresh.data, at: fresh.readAt }, answer);

  useAnnouncement(g === null && fresh.reading ? "Reading the key requirement…" : null);

  const flip = async (enforcing: boolean) => {
    setFlipping(true);
    try {
      const next = await api.machines.setEnforcing(enforcing);
      setAnswer({ value: next, at: Date.now() });
      flash(
        enforcing
          ? "A key is now required on every Companion connection"
          : "Key requirement off — connections without a key are accepted again",
      );
    } catch (err) {
      flash(messageOf(err), "err");
      // Find out what the server really thinks. If that fails too, the last known state and its
      // control stay on screen: the rollback must not vanish when it is most needed.
      await fresh.reread();
    } finally {
      setFlipping(false);
      setAsking(false);
    }
  };

  if (!g) {
    if (fresh.error) {
      return (
        <div className="flex flex-col items-start gap-2">
          <InlineError>Could not read the key requirement. {messageOf(fresh.error)}</InlineError>
          <Button variant="outline" size="sm" onClick={() => void fresh.reread()}>
            <RefreshCw data-icon="inline-start" aria-hidden />
            Try again
          </Button>
        </div>
      );
    }
    return (
      <div aria-hidden className="grid gap-3">
        <Skeleton className="h-5 w-2/3" />
        <Skeleton className="h-20 w-full" />
      </div>
    );
  }

  const { daysHold, goLivesHold } = graceHalves(g);
  const safe = g.enforcing || g.met;
  const last = lastKeylessLine(g, now);

  return (
    <section aria-labelledby={`${id}-heading`} className="flex flex-col gap-4">
      <div className="grid gap-1">
        <SubHeading id={`${id}-heading`}>Key requirement</SubHeading>
        <p className="font-medium">{graceLead(g)}</p>
      </div>

      <dl className="grid grid-cols-2 gap-3">
        <Gauge label="Quiet days" value={quietDays(g)} of={g.daysSinceTokenless === null ? null : g.daysRequired} holds={daysHold} />
        <Gauge label="Go-lives since" value={String(g.goLivesSinceTokenless)} of={g.goLivesRequired} holds={goLivesHold} />
      </dl>

      <div
        className={cn(
          "flex gap-2.5 rounded-lg border px-3.5 py-3",
          safe ? "bg-muted/40" : "border-warning/50 bg-warning/5 dark:bg-warning/10",
        )}
      >
        {safe ? (
          <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
        ) : (
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
        )}
        <p>{graceVerdict(g)}</p>
      </div>

      {last && <p className="text-muted-foreground break-words">{last}</p>}

      <div className="grid gap-1.5">
        {g.enforcing ? (
          // The rollback for a dark Stream Deck: one press, never a question.
          <Button variant="outline" className="w-fit" disabled={flipping} aria-describedby={`${id}-note`} onClick={() => void flip(false)}>
            {flipping && <Spinner data-icon="inline-start" />}
            Stop requiring a key
          </Button>
        ) : (
          <Button className="w-fit" disabled={flipping} aria-describedby={`${id}-note`} onClick={() => setAsking(true)}>
            <KeyRound data-icon="inline-start" aria-hidden />
            Require a key
          </Button>
        )}
        <p id={`${id}-note`} className="text-xs text-muted-foreground">
          {g.enforcing ? "Turning this off accepts keyless connections again, at once." : "Takes effect on the next connection. No restart."}
        </p>
      </div>

      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Require a key on every Companion connection?"
        consequence={requireKeyConsequence(g, now)}
        cancelLabel="Not yet"
        actionLabel="Require a key"
        busyLabel="Requiring a key…"
        busy={flipping}
        onConfirm={() => void flip(true)}
      />
    </section>
  );
}

/** One half of the evidence: its count against its threshold, and whether it holds, in words. */
function Gauge({ label, value, of, holds }: { label: string; value: string; of: number | null; holds: boolean }) {
  return (
    <div className="grid content-start gap-1 rounded-lg border p-3">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="flex items-baseline gap-1">
        <span className="text-lg font-semibold tabular-nums">{value}</span>
        {of !== null && <span className="text-muted-foreground tabular-nums">/ {of}</span>}
      </dd>
      <dd className="flex items-center gap-1 text-xs">
        {holds ? (
          <CircleCheck aria-hidden className="size-3.5 text-success" />
        ) : (
          <CircleDashed aria-hidden className="size-3.5 text-muted-foreground" />
        )}
        <span className={holds ? "text-success" : "text-muted-foreground"}>{holds ? "Holds" : "Not yet"}</span>
      </dd>
    </div>
  );
}

function Keys() {
  const id = useId();
  const now = useNow(60_000);
  const [keys, setKeys] = useState<DeviceTokenSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<{ token: string; name: string } | null>(null);
  const [revoking, setRevoking] = useState<DeviceTokenSummary | null>(null);
  const [busyRevoke, setBusyRevoke] = useState(false);
  const problem = machineNameProblem(name);

  const read = useCallback(async () => {
    try {
      const res = await api.machines.list();
      setKeys(res.tokens);
      setError(null);
    } catch (err) {
      setError(messageOf(err));
    }
  }, []);

  useEffect(() => {
    void read();
  }, [read]);

  const create = async () => {
    if (problem) return;
    setCreating(true);
    const machine = name.trim();
    try {
      const res = await api.machines.create(machine);
      setCreated({ token: res.token, name: res.device.name });
      setName("");
      flash(`Key created for ${isolate(res.device.name)} — copy it before you close this`);
      void read();
    } catch (err) {
      flash(messageOf(err), "err");
    } finally {
      setCreating(false);
    }
  };

  const revoke = async () => {
    if (!revoking) return;
    setBusyRevoke(true);
    try {
      await api.machines.revoke(revoking.id);
      flash(`${isolate(revoking.name)} revoked`);
    } catch (err) {
      flash(messageOf(err), "err");
    } finally {
      setBusyRevoke(false);
      setRevoking(null);
      void read();
    }
  };

  return (
    <section aria-labelledby={`${id}-heading`} className="flex flex-col gap-4">
      <SubHeading id={`${id}-heading`}>Keys</SubHeading>
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <Field>
          <FieldLabel htmlFor={`${id}-name`}>Machine name</FieldLabel>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              id={`${id}-name`}
              value={name}
              maxLength={MACHINE_NAME_MAX}
              placeholder="companion machine"
              dir="auto"
              autoComplete="off"
              className="sm:max-w-xs"
              aria-describedby={`${id}-why`}
              onChange={(e) => setName(e.target.value)}
            />
            <Button type="submit" className="w-fit" disabled={!!problem || creating} aria-describedby={`${id}-why`}>
              {creating ? <Spinner data-icon="inline-start" /> : <KeyRound data-icon="inline-start" aria-hidden />}
              Create key
            </Button>
          </div>
          <FieldDescription id={`${id}-why`}>
            {problem && name !== "" ? problem : "Name the machine the key goes into, so it can be revoked with confidence later."}
          </FieldDescription>
        </Field>
      </form>

      {created && (
        <div className="flex flex-col gap-2 rounded-lg border border-warning/50 bg-warning/5 p-3 dark:bg-warning/10">
          <p className="font-medium">
            New key for <Bidi>{created.name}</Bidi>
          </p>
          <CopyValue
            value={created.token}
            what="key"
            copiedMessage="Key copied"
            handCopyMessage="Could not reach the clipboard — select the key above and copy it by hand"
          />
          <p className="text-sm">
            Copy this now — the key is not shown again. Paste it into <Bidi>{created.name}</Bidi>’s Companion module settings. Losing it
            means revoking this key and creating another.
          </p>
          <Button variant="ghost" size="sm" className="-ml-2.5 w-fit" onClick={() => setCreated(null)}>
            Done
          </Button>
        </div>
      )}

      {error && keys === null && <InlineError>Could not read the keys. {error}</InlineError>}
      {keys?.length === 0 && <p className="text-muted-foreground">No keys yet.</p>}
      {keys && keys.length > 0 && (
        <ul className="flex flex-col divide-y rounded-lg border">
          {keys.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                <Bidi className={cn("min-w-0 font-medium break-words", k.revokedAt && "text-muted-foreground")}>{k.name}</Bidi>
                <span className="text-muted-foreground">{keyStatus(k, now)}</span>
              </div>
              {!k.revokedAt && (
                <Button variant="ghost" size="xs" className="text-destructive hover:text-destructive" aria-label={`Revoke ${k.name}`} onClick={() => setRevoking(k)}>
                  Revoke
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        title={
          <>
            Revoke the key for <Bidi>{revoking?.name ?? ""}</Bidi>?
          </>
        }
        consequence="That machine stops working at once."
        cancelLabel="Keep the key"
        actionLabel="Revoke"
        busyLabel="Revoking…"
        busy={busyRevoke}
        onConfirm={() => void revoke()}
      />
    </section>
  );
}
