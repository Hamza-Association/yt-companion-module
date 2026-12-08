import { Suspense, lazy, useCallback, useEffect, useId, useRef, useState } from "react";
import { Lock, RotateCw, TriangleAlert } from "lucide-react";
import { isolate, setupLock, type BroadcastListEntry } from "@app/shared";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { Bidi } from "@/components/bidi";
import { api, type BroadcastEditView, type PrivacyStatus } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { announce, useAnnouncement } from "../../lib/announcer.js";
import {
  RUN_SETTINGS,
  editCostLine,
  editDiff,
  formFrom,
  makesPublic,
  saveBlocker,
  type EditFormValues,
} from "../../lib/broadcastEditForm.js";
import { invalidateBroadcasts, readBroadcasts } from "../../lib/broadcastStore.js";
import type { FieldStatus } from "../../lib/dateTimeField.js";
import { flash, messageOf } from "../../lib/flash.js";
import { streamOptionLabel } from "../../lib/streamBinding.js";
import { ConfirmGoingPublic } from "../schedule/ConfirmGoingPublic.js";

// The calendar is loaded with the form, not with Live: this dialog is reachable from the first
// bundle, and the date picker is the heaviest part of it.
const DateTimeField = lazy(() => import("@/components/date-time-field").then((m) => ({ default: m.DateTimeField })));

/** Spec 4.4: the blank choice for category and key. */
const AS_YOUTUBE_HAS_IT = "— as YouTube has it —";
const BLANK = "__as_is__";
export const START_HINT = "Moving the start time can change which broadcast airs. The list re-reads when you save.";

/**
 * Edit a broadcast (spec 4.4): change any broadcast on the channel without opening YouTube Studio,
 * including ones made there. It opens with a read of the broadcast (2 units), sends only what
 * changed, and states what saving costs before the press. Once an encoder has bound, YouTube will
 * not change how it runs, so that part locks and every locked control is read with the reason.
 */
export function EditBroadcastDialog({
  open,
  onOpenChange,
  entry,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entry: BroadcastListEntry;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-2xl">
        {open && <EditBody key={entry.id} entry={entry} onBusy={setBusy} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function EditBody({
  entry,
  onBusy,
  onDone,
}: {
  entry: BroadcastListEntry;
  onBusy: (busy: boolean) => void;
  onDone: () => void;
}) {
  const [view, setView] = useState<BroadcastEditView | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [reading, setReading] = useState(true);

  const read = useCallback(async (): Promise<BroadcastEditView | null> => {
    setReading(true);
    try {
      const next = await api.broadcasts.editable(entry.id);
      setView(next);
      setReadError(null);
      return next;
    } catch (err) {
      setReadError(messageOf(err));
      return null;
    } finally {
      setReading(false);
    }
  }, [entry.id]);

  useEffect(() => {
    void read();
  }, [read]);

  const firstRead = reading && view === null;
  useAnnouncement(firstRead ? "Reading this broadcast…" : null, "polite");

  return (
    <>
      <DialogHeader className="pr-8">
        <DialogTitle className="leading-snug break-words">
          Edit “<Bidi>{view?.title ?? entry.title}</Bidi>”
        </DialogTitle>
        <DialogDescription>
          Changes are written to YouTube when you save. Only what you change is sent.
        </DialogDescription>
      </DialogHeader>
      {view ? (
        <EditForm broadcastId={entry.id} view={view} reread={read} onBusy={onBusy} onDone={onDone} />
      ) : firstRead ? (
        <div className="grid gap-4">
          <p className="text-sm text-muted-foreground">Reading this broadcast…</p>
          <div aria-hidden className="grid gap-3" data-testid="edit-skeleton">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-24 w-full" />
            <div className="grid gap-3 sm:grid-cols-2">
              <Skeleton className="h-9" />
              <Skeleton className="h-9" />
            </div>
          </div>
        </div>
      ) : (
        <div className="grid gap-4">
          <Alert variant="destructive" role={undefined}>
            <TriangleAlert aria-hidden />
            <AlertDescription className="break-words text-destructive">
              Could not read this broadcast: {readError}
            </AlertDescription>
          </Alert>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onDone}>
              Close
            </Button>
            <Button type="button" onClick={() => void read()} disabled={reading}>
              {reading ? <Spinner data-icon="inline-start" /> : <RotateCw data-icon="inline-start" aria-hidden />}
              Try again
            </Button>
          </DialogFooter>
        </div>
      )}
    </>
  );
}

function EditForm({
  broadcastId,
  view,
  reread,
  onBusy,
  onDone,
}: {
  broadcastId: string;
  view: BroadcastEditView;
  reread: () => Promise<BroadcastEditView | null>;
  onBusy: (busy: boolean) => void;
  onDone: () => void;
}) {
  const d = useDashboard();
  const id = useId();
  const [form, setForm] = useState<EditFormValues>(() => formFrom(view));
  const [startStatus, setStartStatus] = useState<FieldStatus>(view.scheduledStartTime ? "complete" : "empty");
  const [endStatus, setEndStatus] = useState<FieldStatus>(view.scheduledEndTime ? "complete" : "empty");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const diff = editDiff(view, form);
  const blocker = saveBlocker({ diff, form, saving, startStatus, endStatus });
  const cost = editCostLine(diff);
  const lock = setupLock(view.lifeCycleStatus);
  const lockId = `${id}-lock`;
  const set = (patch: Partial<EditFormValues>) => setForm((prev) => ({ ...prev, ...patch }));

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (blocker) return;
    if (makesPublic(diff)) setConfirming(true);
    else void save();
  };

  const save = async () => {
    // One save at a time: a double press lands before React re-renders.
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    onBusy(true);
    setError(null);
    try {
      await api.broadcasts.edit(broadcastId, diff);
      flash(`Saved “${isolate(form.title)}”`);
      onBusy(false);
      onDone();
    } catch (err) {
      const message = messageOf(err);
      setError(message);
      announce(message, "polite");
      // Calls before the failure may have landed (the server names them): read the broadcast
      // again and keep what the operator typed, so only what did not land still reads as changed.
      await reread();
    } finally {
      savingRef.current = false;
      setSaving(false);
      onBusy(false);
      // Either way the channel may have changed: the list reads it again.
      invalidateBroadcasts();
      void readBroadcasts();
    }
  };

  const categories = d.categories;
  const categoryKnown = form.category === null || categories.some((c) => c.id === form.category);
  const streamKnown = form.streamId === null || d.streams.some((s) => s.id === form.streamId);
  const reasonId = `${id}-reason`;
  const costId = `${id}-cost`;

  return (
    <form onSubmit={submit} noValidate className="grid gap-6">
      <fieldset disabled={saving} className="contents">
        <FieldSet className="gap-4">
          <FieldLegend>What viewers see</FieldLegend>
          <Field>
            <FieldLabel htmlFor={`${id}-title`}>Title</FieldLabel>
            <Input
              id={`${id}-title`}
              dir="auto"
              value={form.title}
              aria-invalid={form.title.trim() === "" || undefined}
              onChange={(e) => set({ title: e.target.value })}
              autoComplete="off"
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-description`}>Description</FieldLabel>
            <Textarea
              id={`${id}-description`}
              dir="auto"
              rows={4}
              className="bidi-lines max-h-64 min-h-24"
              value={form.description}
              onChange={(e) => set({ description: e.target.value })}
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            {/* The start's own warning sits with it, so on a phone it is not read as the end's. */}
            <div className="grid content-start gap-2">
              <Suspense fallback={<TimeFieldPlaceholder label="Starts" />}>
                <DateTimeField
                  label="Starts"
                  value={form.startsAt}
                  required
                  disabled={saving}
                  describedBy={`${id}-start-hint`}
                  onChange={(value, status) => {
                    set({ startsAt: value });
                    setStartStatus(status);
                  }}
                />
              </Suspense>
              <p id={`${id}-start-hint`} className="text-xs text-muted-foreground">
                {START_HINT}
              </p>
            </div>
            <Suspense fallback={<TimeFieldPlaceholder label="Ends" />}>
              <DateTimeField
                label="Ends"
                subject="end"
                clearable
                showZone={false}
                value={form.endsAt}
                disabled={saving}
                onChange={(value, status) => {
                  set({ endsAt: value });
                  setEndStatus(status);
                }}
              />
            </Suspense>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor={`${id}-privacy`}>Privacy</FieldLabel>
              <NativeSelect
                id={`${id}-privacy`}
                className="w-full"
                value={form.privacyStatus}
                onChange={(e) => set({ privacyStatus: e.target.value as PrivacyStatus })}
              >
                <NativeSelectOption value="public">Public</NativeSelectOption>
                <NativeSelectOption value="unlisted">Unlisted</NativeSelectOption>
                <NativeSelectOption value="private">Private</NativeSelectOption>
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-category`}>Category</FieldLabel>
              <NativeSelect
                id={`${id}-category`}
                className="w-full"
                aria-describedby={view.categoryNote ? `${id}-category-note` : undefined}
                value={form.category ?? BLANK}
                onChange={(e) => set({ category: e.target.value === BLANK ? null : e.target.value })}
              >
                <NativeSelectOption value={BLANK}>{AS_YOUTUBE_HAS_IT}</NativeSelectOption>
                {!categoryKnown && form.category && (
                  <NativeSelectOption value={form.category}>Category {form.category}</NativeSelectOption>
                )}
                {categories.map((c) => (
                  <NativeSelectOption key={c.id} value={c.id}>
                    {c.title}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              {/* Set when the video read failed and the broadcast's own field stood in (#80). */}
              {view.categoryNote && <FieldDescription id={`${id}-category-note`}>{view.categoryNote}</FieldDescription>}
            </Field>
          </div>
        </FieldSet>

        <div className="border-t pt-5">
        <FieldSet className="gap-4">
          <FieldLegend>How it runs</FieldLegend>
          {lock.locked && (
            <p id={lockId} className="flex gap-2 rounded-lg border bg-muted/50 px-3 py-2.5 text-sm">
              <Lock aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <span>{lock.reason}</span>
            </p>
          )}
          <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
            {RUN_SETTINGS.map(({ flag, label }) => (
              <Field key={flag} orientation="horizontal" data-disabled={lock.locked || undefined} className="gap-2.5">
                <Checkbox
                  id={`${id}-${flag}`}
                  checked={form[flag]}
                  disabled={lock.locked || saving}
                  aria-describedby={lock.locked ? lockId : undefined}
                  onCheckedChange={(checked) => set({ [flag]: checked === true } as Partial<EditFormValues>)}
                />
                <FieldLabel htmlFor={`${id}-${flag}`} className="font-normal">
                  {label}
                </FieldLabel>
              </Field>
            ))}
          </div>
          <Field data-disabled={lock.locked || undefined}>
            <FieldLabel htmlFor={`${id}-key`}>Ingestion key</FieldLabel>
            <NativeSelect
              id={`${id}-key`}
              className="w-full"
              value={form.streamId ?? BLANK}
              disabled={lock.locked || saving}
              aria-describedby={lock.locked ? lockId : undefined}
              onChange={(e) => set({ streamId: e.target.value === BLANK ? null : e.target.value })}
            >
              <NativeSelectOption value={BLANK}>{AS_YOUTUBE_HAS_IT}</NativeSelectOption>
              {!streamKnown && form.streamId && <NativeSelectOption value={form.streamId}>id {form.streamId}</NativeSelectOption>}
              {d.streams.map((s) => (
                <NativeSelectOption key={s.id} value={s.id} dir="auto">
                  {streamOptionLabel(s)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
        </FieldSet>
        </div>
      </fieldset>

      <div className="grid gap-3 border-t pt-5">
        {error && (
          <Alert variant="destructive" role={undefined}>
            <TriangleAlert aria-hidden />
            <AlertDescription className="break-words text-destructive">
              {error}
              <span className="mt-1 block text-muted-foreground">
                The form now shows the broadcast as YouTube has it, with your changes kept.
              </span>
            </AlertDescription>
          </Alert>
        )}
        <p id={costId} className="text-xs text-muted-foreground">
          {cost}
        </p>
        {blocker && blocker !== cost && !saving && (
          <p id={reasonId} className="text-xs text-warning">
            {blocker}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onDone} disabled={saving}>
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={blocker !== null}
            aria-describedby={blocker && blocker !== cost && !saving ? `${costId} ${reasonId}` : costId}
          >
            {saving && <Spinner data-icon="inline-start" />}
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </DialogFooter>
      </div>

      <ConfirmGoingPublic
        open={confirming}
        onOpenChange={setConfirming}
        heading={
          <>
            Make “<Bidi>{form.title.trim()}</Bidi>” public?
          </>
        }
        consequence="Anyone can find and watch it on YouTube as soon as this is saved."
        keepLabel="Keep it as it is"
        confirmLabel="Save and make public"
        onConfirm={save}
      />
    </form>
  );
}

/** Stands in for the date and time input while its code loads; the same height, hidden from AT. */
function TimeFieldPlaceholder({ label }: { label: string }) {
  return (
    <div className="grid gap-3" aria-hidden>
      <span className="text-sm font-medium">{label}</span>
      <Skeleton className="h-9 w-64" />
    </div>
  );
}
