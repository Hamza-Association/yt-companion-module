import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Ban, CirclePause, Plus, Power, TriangleAlert } from "lucide-react";
import { canCreateBroadcasts, isolate } from "@app/shared";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { DateTimeField } from "@/components/date-time-field";
import { cn } from "@/lib/utils";
import { ApiError, api, type PreparedBroadcast, type Preset, type PrivacyStatus } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { announce } from "../../lib/announcer.js";
import { invalidateBroadcasts, readBroadcasts } from "../../lib/broadcastStore.js";
import type { FieldStatus } from "../../lib/dateTimeField.js";
import { messageOf } from "../../lib/flash.js";
import {
  EMPTY_DRAFT,
  OPENING,
  RIDING_INSTEAD,
  RIDING_REASON,
  PREPARE_TERMS,
  createBlocker,
  createdTitle,
  describePrepareCost,
  describeRetire,
  defaultPrivacyOf,
  draftForPreset,
  followDefault,
  followPreset,
  keyHint,
  privacyHint,
  withPrivacy,
  effectiveCategory,
  inherited,
  missingVars,
  openingText,
  prepareRequest,
  spentDraft,
  varPlaceholder,
  type PrepareDraft,
} from "../../lib/prepareForm.js";
import { isStaleBinding, streamOptionLabel } from "../../lib/streamBinding.js";
import { extractVars } from "../../lib/template.js";
import { ConfirmGoingPublic } from "./ConfirmGoingPublic.js";

const INHERIT = "__inherit__";
const ONE_OFF = "__one_off__";
/** Spec 4.6: the blank choice for category and key. */
const INHERIT_LABEL = "— from the preset or default —";

export interface PrepareOutcome {
  prepared: PreparedBroadcast;
  /** The preparation only half landed: read it before anything else. */
  warning: string | null;
  /** It landed whole, with something worth knowing (the latency YouTube would not take). */
  notice?: string | null;
}

/**
 * Prepare a broadcast (spec 4.6): create tonight's broadcast ahead of time, with its real title,
 * bound to the key OBS already holds. Creating is only ever this explicit press, and a public one
 * is confirmed first. In riding mode every control is shown, unavailable, and each one is described
 * by the riding reason (issue 061).
 */
export function PrepareForm({
  presets,
  presetsError,
  onCreated,
  onRecordChanged,
}: {
  presets: Preset[];
  presetsError: string | null;
  onCreated: (outcome: PrepareOutcome) => void;
  /** The made-here record changed (a create or a cleanup): read it again. */
  onRecordChanged: () => void;
}) {
  const d = useDashboard();
  const id = useId();
  const [draft, setDraft] = useState<PrepareDraft>(EMPTY_DRAFT);
  const [startStatus, setStartStatus] = useState<FieldStatus>("empty");
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);
  const [confirming, setConfirming] = useState(false);
  const [refusal, setRefusal] = useState<{ message: string; code: string | null } | null>(null);
  const [retiring, setRetiring] = useState(false);
  const [retireOutcome, setRetireOutcome] = useState<string | null>(null);

  const riding = d.state ? !canCreateBroadcasts(d.state.liveEligibility) : false;
  const preset = presets.find((p) => p.id === draft.presetId) ?? null;
  // A preset edited after it was chosen: an untouched privacy follows it (see followPreset).
  useEffect(() => setDraft((prev) => followPreset(prev, preset)), [preset]);
  // With no preset, an untouched privacy is the default privacy in Settings, read after the form
  // opened or changed since (see followDefault). Only the form's starting value: public still asks.
  const fallbackPrivacy = defaultPrivacyOf(d.settings);
  useEffect(() => setDraft((prev) => followDefault(prev, fallbackPrivacy)), [fallbackPrivacy]);
  const fields = useMemo(() => (preset ? extractVars(preset) : []), [preset]);
  const missing = missingVars(fields, draft.vars);
  const title = createdTitle(draft, preset);
  const blocker = createBlocker({
    apiKnown: d.apiKnown,
    apiEnabled: d.apiEnabled,
    riding,
    creating,
    draft,
    preset,
    startStatus,
  });
  const category = effectiveCategory(draft, preset, d.settings);
  const opening = d.apiKnown ? openingText({ apiKnown: d.apiKnown, apiEnabled: d.apiEnabled, riding }) : OPENING.ready;

  // Riding: everything shown, nothing usable, and the reason read with every control. Busy: locked.
  const locked = riding || creating;
  // The controls are described by the reason alone, not by what to do in Studio instead.
  const lockReason = riding ? `${id}-riding-reason` : undefined;
  const set = (patch: Partial<PrepareDraft>) => setDraft((prev) => ({ ...prev, ...patch }));

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (blocker) return;
    if (draft.privacyStatus === "public") setConfirming(true);
    else void create();
  };

  const create = async () => {
    // One create at a time: a double press would put two broadcasts on the key.
    if (creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    setRefusal(null);
    setRetireOutcome(null);
    try {
      const res = await api.broadcasts.prepare(prepareRequest(draft, preset));
      setDraft(spentDraft);
      setStartStatus("empty");
      onCreated({ prepared: res.prepared, warning: res.warning, notice: res.notice ?? null });
      announce(
        res.warning
          ? `Created “${isolate(res.prepared.title)}”, but not everything was saved. See Share this.`
          : `Created “${isolate(res.prepared.title)}”. Its link is ready to share.`,
        "polite",
      );
      onRecordChanged();
      // A new broadcast changes what will air: the list is read again, and the state too.
      invalidateBroadcasts();
      void readBroadcasts();
      api.state().then(d.applyState, () => {});
    } catch (err) {
      const message = messageOf(err);
      setRefusal({ message, code: err instanceof ApiError ? err.code : null });
      announce(message, "polite");
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  };

  const retire = async () => {
    setRetiring(true);
    setRetireOutcome(null);
    try {
      const res = await api.broadcasts.retire();
      const outcome = describeRetire(res);
      setRetireOutcome(outcome);
      announce(outcome, "polite");
      onRecordChanged();
      if (res.retired.length > 0) {
        invalidateBroadcasts();
        void readBroadcasts();
      }
    } catch (err) {
      setRetireOutcome(messageOf(err));
    } finally {
      setRetiring(false);
    }
  };

  const reasonId = `${id}-reason`;
  const channelFull = refusal?.code === "BROADCAST_LIMIT_REACHED";

  return (
    <Card aria-labelledby={`${id}-heading`}>
      <CardHeader>
        <CardTitle>
          <h2 id={`${id}-heading`} className="text-base font-semibold">
            Prepare a broadcast
          </h2>
        </CardTitle>
        <CardDescription
          id={`${id}-opening`}
          className={cn((riding || (d.apiKnown && !d.apiEnabled)) && "flex gap-2 text-foreground")}
        >
          {riding && <Ban aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />}
          {!riding && d.apiKnown && !d.apiEnabled && <CirclePause aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />}
          {riding ? (
            <span>
              <span id={`${id}-riding-reason`}>{RIDING_REASON}</span> {RIDING_INSTEAD}
            </span>
          ) : (
            <span>{opening}</span>
          )}
        </CardDescription>
      </CardHeader>
      <form onSubmit={submit} noValidate className="contents">
        <CardContent>
          <FieldGroup className="gap-5">
            <PresetField
              id={id}
              presets={presets}
              presetsError={presetsError}
              value={draft.presetId}
              disabled={locked}
              describedBy={lockReason}
              onChange={(next) =>
                setDraft((prev) => draftForPreset(prev, presets.find((p) => p.id === next) ?? null, fallbackPrivacy))
              }
            />

            <Field>
              <FieldLabel htmlFor={`${id}-title`}>Title</FieldLabel>
              {preset ? (
                <Input
                  id={`${id}-title`}
                  dir="auto"
                  readOnly
                  value={title.title}
                  placeholder={missing.length > 0 ? "Fill in the variables below" : ""}
                  aria-describedby={[`${id}-title-hint`, lockReason].filter(Boolean).join(" ")}
                  disabled={riding}
                  className="bg-muted/40"
                />
              ) : (
                <Input
                  id={`${id}-title`}
                  dir="auto"
                  placeholder="Friday service"
                  value={draft.title}
                  onChange={(e) => set({ title: e.target.value })}
                  disabled={locked}
                  aria-describedby={lockReason}
                  autoComplete="off"
                />
              )}
              {preset && (
                <FieldDescription id={`${id}-title-hint`}>
                  As it will be created.
                </FieldDescription>
              )}
            </Field>

            {fields.length > 0 && (
              // The box is drawn around the fieldset, not by it, so the legend sits inside it.
              <div className="rounded-lg border p-4">
              <FieldSet className="gap-3">
                <FieldLegend variant="label" className="mb-1">
                  Variables
                </FieldLegend>
                <FieldDescription>
                  A blank box uses its default.
                </FieldDescription>
                <div className="grid gap-3 sm:grid-cols-2">
                  {fields.map((f) => {
                    const blank = missing.includes(f.name);
                    return (
                      <Field key={f.name} data-invalid={blank || undefined} className="gap-1.5">
                        <FieldLabel htmlFor={`${id}-var-${f.name}`} className="font-mono text-xs">
                          {f.name}
                        </FieldLabel>
                        <Input
                          id={`${id}-var-${f.name}`}
                          dir="auto"
                          value={draft.vars[f.name] ?? ""}
                          placeholder={varPlaceholder(f)}
                          aria-invalid={blank || undefined}
                          aria-required={f.required || undefined}
                          aria-describedby={lockReason}
                          disabled={locked}
                          autoComplete="off"
                          onChange={(e) => set({ vars: { ...draft.vars, [f.name]: e.target.value } })}
                        />
                      </Field>
                    );
                  })}
                </div>
              </FieldSet>
              </div>
            )}

            <div className="grid gap-5 sm:grid-cols-2">
              <DateTimeField
                label="Starts"
                value={draft.startsAt}
                required
                disabled={locked}
                describedBy={lockReason}
                onChange={(value, status) => {
                  set({ startsAt: value });
                  setStartStatus(status);
                }}
              />
              <Field>
                <FieldLabel htmlFor={`${id}-privacy`}>Privacy</FieldLabel>
                <NativeSelect
                  id={`${id}-privacy`}
                  className="w-full"
                  value={draft.privacyStatus}
                  disabled={locked}
                  aria-describedby={[`${id}-privacy-hint`, lockReason].filter(Boolean).join(" ")}
                  onChange={(e) => setDraft((prev) => withPrivacy(prev, e.target.value as PrivacyStatus))}
                >
                  <NativeSelectOption value="public">Public</NativeSelectOption>
                  <NativeSelectOption value="unlisted">Unlisted</NativeSelectOption>
                  <NativeSelectOption value="private">Private</NativeSelectOption>
                </NativeSelect>
                <FieldDescription id={`${id}-privacy-hint`}>
                  {privacyHint(draft, preset, fallbackPrivacy)}
                </FieldDescription>
              </Field>
            </div>

            <div className="grid gap-5 sm:grid-cols-2">
              <CategoryField
                id={id}
                value={draft.category}
                presetCategory={preset?.category ?? null}
                disabled={locked}
                describedBy={lockReason}
                onChange={(category) => set({ category })}
              />
              <KeyField
                id={id}
                value={draft.streamId}
                presetKey={preset?.streamBoundId ?? null}
                disabled={locked}
                describedBy={lockReason}
                onChange={(streamId) => set({ streamId })}
              />
            </div>
          </FieldGroup>
        </CardContent>

        <CardFooter className="flex-col items-stretch gap-4 border-t">
          <div className="grid gap-1.5 text-sm">
            <p className="flex gap-2 font-medium">
              <Power aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              {PREPARE_TERMS}
            </p>
            <p className="pl-6 text-xs text-muted-foreground">{describePrepareCost(category !== null)}</p>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
            <Button type="submit" disabled={blocker !== null} aria-describedby={reasonId} className="sm:w-auto">
              {creating ? <Spinner data-icon="inline-start" /> : <Plus data-icon="inline-start" aria-hidden />}
              {creating ? "Creating…" : "Create broadcast"}
            </Button>
            <p id={reasonId} className="text-xs text-muted-foreground">
              {blocker && !creating ? blocker : creating ? "Creating the broadcast…" : `Creates “${isolate(title.title.trim())}” on YouTube now.`}
            </p>
          </div>

          {refusal && (
            <Alert variant="destructive" role={undefined}>
              <TriangleAlert aria-hidden />
              <AlertDescription className="grid gap-3 text-destructive">
                <p className="break-words">{refusal.message}</p>
                {channelFull && (
                  <div className="grid gap-2 text-foreground">
                    <p className="text-muted-foreground">
                      Removes only broadcasts this app made that never aired and were due over 12 hours ago.
                    </p>
                    <div>
                      <Button type="button" size="sm" variant="outline" disabled={retiring} onClick={() => void retire()}>
                        {retiring && <Spinner data-icon="inline-start" />}
                        {retiring ? "Clearing…" : "Clear old broadcasts"}
                      </Button>
                    </div>
                    {retireOutcome && <p className="break-words">{retireOutcome}</p>}
                  </div>
                )}
              </AlertDescription>
            </Alert>
          )}
        </CardFooter>
      </form>

      <ConfirmGoingPublic
        open={confirming}
        onOpenChange={setConfirming}
        heading={
          <>
            Create “<bdi dir="auto">{title.title.trim()}</bdi>” as a public broadcast?
          </>
        }
        consequence="Anyone can find and open it as soon as it is created. It airs publicly when OBS starts."
        keepLabel="Keep editing"
        confirmLabel="Create public broadcast"
        onConfirm={create}
      />
    </Card>
  );
}

function PresetField({
  id,
  presets,
  presetsError,
  value,
  disabled,
  describedBy,
  onChange,
}: {
  id: string;
  presets: Preset[];
  presetsError: string | null;
  value: string | null;
  disabled: boolean;
  describedBy: string | undefined;
  onChange: (presetId: string | null) => void;
}) {
  const hintId = `${id}-preset-hint`;
  return (
    <Field>
      <FieldLabel htmlFor={`${id}-preset`}>From preset</FieldLabel>
      <NativeSelect
        id={`${id}-preset`}
        className="w-full"
        value={value ?? ONE_OFF}
        disabled={disabled}
        aria-describedby={[hintId, describedBy].filter(Boolean).join(" ")}
        onChange={(e) => onChange(e.target.value === ONE_OFF ? null : e.target.value)}
      >
        <NativeSelectOption value={ONE_OFF}>— one-off, title below —</NativeSelectOption>
        {presets.map((p) => (
          <NativeSelectOption key={p.id} value={p.id} dir="auto">
            {p.title}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <FieldDescription id={hintId}>
        {value
          ? "Uses the preset's title and description."
          : "Or type a one-off title below."}
        {presetsError && <span className="block text-destructive">Could not read the presets: {presetsError}</span>}
      </FieldDescription>
    </Field>
  );
}

function CategoryField({
  id,
  value,
  presetCategory,
  disabled,
  describedBy,
  onChange,
}: {
  id: string;
  value: string | null;
  presetCategory: string | null;
  disabled: boolean;
  describedBy: string | undefined;
  onChange: (category: string | null) => void;
}) {
  const d = useDashboard();
  const hintId = `${id}-category-hint`;
  const from = inherited(null, presetCategory, d.settings?.defaultCategory);
  const name = (cid: string) => isolate(d.categories.find((c) => c.id === cid)?.title ?? `category ${cid}`);
  return (
    <Field>
      <FieldLabel htmlFor={`${id}-category`}>Category</FieldLabel>
      <NativeSelect
        id={`${id}-category`}
        className="w-full"
        value={value ?? INHERIT}
        disabled={disabled}
        aria-describedby={[hintId, describedBy].filter(Boolean).join(" ")}
        onChange={(e) => onChange(e.target.value === INHERIT ? null : e.target.value)}
      >
        <NativeSelectOption value={INHERIT}>{INHERIT_LABEL}</NativeSelectOption>
        {d.categories.map((c) => (
          <NativeSelectOption key={c.id} value={c.id}>
            {c.title}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <FieldDescription id={hintId}>
        {value
          ? "Chosen for this broadcast."
          : from.id
            ? `Now ${name(from.id)}, from ${from.source === "preset" ? "the preset" : "the app default"}.`
            : "None set. YouTube's default applies."}
      </FieldDescription>
    </Field>
  );
}

function KeyField({
  id,
  value,
  presetKey,
  disabled,
  describedBy,
  onChange,
}: {
  id: string;
  value: string | null;
  presetKey: string | null;
  disabled: boolean;
  describedBy: string | undefined;
  onChange: (streamId: string | null) => void;
}) {
  const d = useDashboard();
  const hintId = `${id}-key-hint`;
  const from = inherited(null, presetKey, d.settings?.defaultStreamBoundId);
  const stale = value === null && isStaleBinding(from.id, d.streams);
  const none = value === null && from.id === null;
  const defaultKey = d.settings?.defaultStreamBoundId ?? null;
  const obsLine = keyHint(value, from, defaultKey, isStaleBinding(defaultKey, d.streams));
  const label = (sid: string) => {
    const s = d.streams.find((x) => x.id === sid);
    return isolate(s ? streamOptionLabel(s) : `id ${sid}`);
  };
  return (
    <Field data-invalid={stale || undefined}>
      <FieldLabel htmlFor={`${id}-key`}>Stream key</FieldLabel>
      <NativeSelect
        id={`${id}-key`}
        className="w-full"
        value={value ?? INHERIT}
        disabled={disabled}
        aria-invalid={stale || undefined}
        aria-describedby={[hintId, describedBy].filter(Boolean).join(" ")}
        onChange={(e) => onChange(e.target.value === INHERIT ? null : e.target.value)}
      >
        <NativeSelectOption value={INHERIT}>{INHERIT_LABEL}</NativeSelectOption>
        {d.streams.map((s) => (
          <NativeSelectOption key={s.id} value={s.id} dir="auto">
            {streamOptionLabel(s)}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <FieldDescription id={hintId}>
        {obsLine && <span className="block">{obsLine}</span>}
        {value === null && (
          <span className={cn("block", (stale || none) && "text-warning")}>
            {stale
              ? `The ${from.source === "preset" ? "preset's" : "default"} key (id ${from.id}) isn't on this channel. Choose one here.`
              : from.id
                ? `Now ${label(from.id)}, from ${from.source === "preset" ? "the preset" : "the app default"}.`
                : "No key on the preset or in Settings. Choose one here."}
          </span>
        )}
      </FieldDescription>
    </Field>
  );
}
