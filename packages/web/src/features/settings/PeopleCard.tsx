import { useCallback, useEffect, useId, useState } from "react";
import { ChevronDown, Laptop, Link2, RefreshCw, UserMinus } from "lucide-react";
import { isolate, type BaseUrlInfo } from "@app/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Field } from "@/components/ui/field";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Bidi } from "@/components/bidi";
import { cn } from "@/lib/utils";
import { api, type DeviceSession, type InviteSummary, type Person } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { useNow } from "../../hooks/use-now.js";
import { useAnnouncement } from "../../lib/announcer.js";
import { flash, messageOf } from "../../lib/flash.js";
import { SETTING_HELP, deviceSessionLine, inviteIsOpen, inviteLink, inviteStatus } from "../../lib/settings.js";
import { ConfirmDialog, CopyValue, InlineError, SettingBlock, SubHeading } from "./parts.js";
import { SettingLabel } from "./SettingHelp.js";

const ROLE_WORD: Record<Person["role"], string> = { admin: "Admin", user: "User" };

/**
 * People (spec 4.16.2): who can sign in, what each may do, the devices they are signed in on, and
 * the invite links that let someone new in. Admin only, and only on an install with accounts.
 */
export function PeopleCard({ baseUrl }: { baseUrl: BaseUrlInfo | null }) {
  const d = useDashboard();
  const [people, setPeople] = useState<Person[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Person | null>(null);
  const [busyRemove, setBusyRemove] = useState(false);

  const read = useCallback(async () => {
    try {
      const { accounts } = await api.people.list();
      setPeople(accounts);
      setError(null);
    } catch (err) {
      setError(messageOf(err));
    }
  }, []);

  useEffect(() => {
    void read();
  }, [read]);

  const firstRead = people === null && error === null;
  useAnnouncement(firstRead ? "Reading people…" : null);

  const remove = async () => {
    if (!removing) return;
    setBusyRemove(true);
    try {
      await api.people.remove(removing.id);
      flash(`${isolate(removing.name)} removed`);
    } catch (err) {
      flash(messageOf(err), "err");
    } finally {
      setBusyRemove(false);
      setRemoving(null);
      void read();
    }
  };

  return (
    <SettingBlock
      id="people"
      description="Everyone here can run the show. An admin also manages people and the YouTube connection."
    >
      {firstRead && (
        <div aria-hidden className="flex flex-col gap-2">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      )}
      {error && people === null && (
        <div className="flex flex-col items-start gap-2">
          <InlineError>Could not read the people on this install. {error}</InlineError>
          <Button variant="outline" size="sm" onClick={() => void read()}>
            <RefreshCw data-icon="inline-start" aria-hidden />
            Try again
          </Button>
        </div>
      )}
      {people && (
        <ul className="flex flex-col divide-y rounded-lg border">
          {people.map((p) => (
            <PersonRow key={p.id} person={p} isYou={d.session.account?.id === p.id} onChanged={read} onRemove={() => setRemoving(p)} />
          ))}
        </ul>
      )}

      <Separator />
      <Invites baseUrl={baseUrl} />

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={
          <>
            Remove <Bidi>{removing?.name ?? ""}</Bidi>?
          </>
        }
        consequence="They are signed out everywhere at once, and need a new invite to get back in."
        cancelLabel="Keep them"
        actionLabel="Remove"
        busyLabel="Removing…"
        busy={busyRemove}
        onConfirm={() => void remove()}
      />
    </SettingBlock>
  );
}

function PersonRow({
  person,
  isYou,
  onChanged,
  onRemove,
}: {
  person: Person;
  isYou: boolean;
  onChanged: () => Promise<void>;
  onRemove: () => void;
}) {
  const id = useId();
  const [pending, setPending] = useState<Person["role"] | null>(null);

  // The list is read again after a change whether it worked or not, so the choice shown is the
  // server's, never one it refused.
  const changeRole = async (role: Person["role"]) => {
    setPending(role);
    try {
      await api.people.setRole(person.id, role);
      flash(`${isolate(person.name)} is now ${role === "admin" ? "an admin" : "a user"}`);
    } catch (err) {
      flash(messageOf(err), "err");
    } finally {
      await onChanged();
      setPending(null);
    }
  };

  return (
    <li className="flex flex-col gap-3 p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-40 flex-wrap items-center gap-x-2 gap-y-1">
          <Bidi className="min-w-0 font-medium break-words">{person.name}</Bidi>
          {isYou && <span className="text-xs text-muted-foreground">(you)</span>}
          {person.seeded && (
            <Badge variant="outline" className="font-normal text-muted-foreground">
              set up at install
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor={`${id}-role`} className="sr-only">
            Role for {person.name}
          </label>
          <NativeSelect
            id={`${id}-role`}
            size="sm"
            value={pending ?? person.role}
            disabled={pending !== null}
            onChange={(e) => void changeRole(e.target.value as Person["role"])}
          >
            <NativeSelectOption value="admin">{ROLE_WORD.admin}</NativeSelectOption>
            <NativeSelectOption value="user">{ROLE_WORD.user}</NativeSelectOption>
          </NativeSelect>
          {pending && <Spinner aria-hidden className="size-4" />}
        </div>
      </div>
      <Devices
        person={person}
        beside={
          // Never offered for the account set up at install: the server refuses it.
          !person.seeded && (
            <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" aria-label={`Remove ${person.name}`} onClick={onRemove}>
              <UserMinus data-icon="inline-start" aria-hidden />
              Remove
            </Button>
          )
        }
      />
    </li>
  );
}

/** A person's signed-in devices, read fresh each time the list is opened. */
function Devices({ person, beside }: { person: Person; beside?: React.ReactNode }) {
  const now = useNow(60_000);
  const [open, setOpen] = useState(false);
  const [sessions, setSessions] = useState<DeviceSession[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState<string | null>(null);

  const read = useCallback(async () => {
    try {
      const res = await api.people.sessions(person.id);
      setSessions(res.sessions);
      setError(null);
    } catch (err) {
      setError(messageOf(err));
    }
  }, [person.id]);

  const toggle = (next: boolean) => {
    setOpen(next);
    if (next) {
      setSessions(null);
      setError(null);
      void read();
    }
  };

  const signOut = async (sessionId: string) => {
    setSigningOut(sessionId);
    try {
      await api.people.revokeSession(person.id, sessionId);
      flash(`Signed one of ${isolate(person.name)}’s devices out`);
    } catch (err) {
      flash(messageOf(err), "err");
    } finally {
      setSigningOut(null);
      void read();
    }
  };

  return (
    <Collapsible open={open} onOpenChange={toggle}>
      <div className="flex flex-wrap items-center gap-2">
        <CollapsibleTrigger asChild>
          <Button variant="outline" size="sm" className="w-fit" aria-label={`Devices for ${person.name}`}>
            <Laptop data-icon="inline-start" aria-hidden />
            Devices
            <ChevronDown data-icon="inline-end" aria-hidden className={cn("transition-transform motion-reduce:transition-none", open && "rotate-180")} />
          </Button>
        </CollapsibleTrigger>
        {beside}
      </div>
      <CollapsibleContent>
        <div className="mt-2 rounded-md bg-muted/40 p-3">
          {sessions === null && !error && (
            <p className="flex items-center gap-2 text-muted-foreground">
              <Spinner aria-hidden /> Reading devices…
            </p>
          )}
          {error && <InlineError>Could not read the devices. {error}</InlineError>}
          {sessions?.length === 0 && <p className="text-muted-foreground">Not signed in on any device.</p>}
          {sessions && sessions.length > 0 && (
            <ul className="flex flex-col gap-2">
              {sessions.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-2">
                  <span>{deviceSessionLine(s, now)}</span>
                  <Button variant="outline" size="xs" disabled={signingOut !== null} onClick={() => void signOut(s.id)}>
                    {signingOut === s.id && <Spinner data-icon="inline-start" />}
                    Sign out
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Invite links: made here, shown once, sent however the admin normally would. */
function Invites({ baseUrl }: { baseUrl: BaseUrlInfo | null }) {
  const id = useId();
  const now = useNow(60_000);
  const [invites, setInvites] = useState<InviteSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [role, setRole] = useState<Person["role"]>("user");
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<{ link: string; role: Person["role"] } | null>(null);
  const [withdrawing, setWithdrawing] = useState<string | null>(null);

  const read = useCallback(async () => {
    try {
      const res = await api.people.invites();
      setInvites(res.invites);
      setError(null);
    } catch (err) {
      setError(messageOf(err));
    }
  }, []);

  useEffect(() => {
    void read();
  }, [read]);

  const create = async () => {
    setCreating(true);
    try {
      const res = await api.people.invite(role);
      setCreated({ link: inviteLink(baseUrl, res.path, window.location.origin), role: res.invite.role });
      flash("Invite created — copy the link before you close this");
      void read();
    } catch (err) {
      flash(messageOf(err), "err");
    } finally {
      setCreating(false);
    }
  };

  const withdraw = async (inviteId: string) => {
    setWithdrawing(inviteId);
    try {
      await api.people.cancelInvite(inviteId);
      flash("Invite withdrawn");
    } catch (err) {
      flash(messageOf(err), "err");
    } finally {
      setWithdrawing(null);
      void read();
    }
  };

  return (
    <section aria-labelledby={`${id}-heading`} className="flex flex-col gap-4">
      <div className="grid gap-1">
        <SubHeading level={4} id={`${id}-heading`}>Invites</SubHeading>
        <p className="text-muted-foreground">
          Nothing is emailed. Create a link and send it yourself. It works once and expires within a day.
        </p>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <Field className="w-auto">
          <SettingLabel htmlFor={`${id}-role`} help={SETTING_HELP.inviteRole}>
            Invite role
          </SettingLabel>
          <NativeSelect id={`${id}-role`} value={role} onChange={(e) => setRole(e.target.value as Person["role"])}>
            <NativeSelectOption value="user">{ROLE_WORD.user}</NativeSelectOption>
            <NativeSelectOption value="admin">{ROLE_WORD.admin}</NativeSelectOption>
          </NativeSelect>
        </Field>
        <Button onClick={() => void create()} disabled={creating}>
          {creating ? <Spinner data-icon="inline-start" /> : <Link2 data-icon="inline-start" aria-hidden />}
          Create invite link
        </Button>
      </div>

      {created && (
        <div className="flex flex-col gap-2 rounded-lg border border-warning/50 bg-warning/5 p-3 dark:bg-warning/10">
          <p className="font-medium">New {created.role === "admin" ? "admin" : "user"} invite</p>
          <CopyValue
            value={created.link}
            what="invite link"
            copiedMessage="Invite link copied"
            handCopyMessage="Couldn't copy. Select the invite link above and copy it by hand"
          />
          <p className="text-sm">Copy this now — the link is not shown again. Losing it means creating another.</p>
          <Button variant="ghost" size="sm" className="-ml-2.5 w-fit" onClick={() => setCreated(null)}>
            Done
          </Button>
        </div>
      )}

      {error && invites === null && <InlineError>Could not read the invites. {error}</InlineError>}
      {invites && invites.length > 0 && (
        <ul className="flex flex-col divide-y rounded-lg border">
          {invites.map((inv) => (
            <li key={inv.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="font-medium">{ROLE_WORD[inv.role]}</span>
                <span className="text-muted-foreground">{inviteStatus(inv, now)}</span>
              </div>
              {inviteIsOpen(inv, now) && (
                <Button variant="outline" size="xs" disabled={withdrawing !== null} onClick={() => void withdraw(inv.id)}>
                  {withdrawing === inv.id && <Spinner data-icon="inline-start" />}
                  Withdraw
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {invites?.length === 0 && !created && <p className="text-muted-foreground">No invites yet.</p>}
    </section>
  );
}
