import { useEffect, useId, useState, type ReactNode } from "react";
import { Link } from "react-router";
import {
  DEFAULT_REUSE_WINDOW_MINUTES,
  DEFAULT_TIE_WINDOW_MINUTES,
  REUSE_WINDOW_MAX_MINUTES,
  REUSE_WINDOW_MIN_MINUTES,
  isReuseWindowMinutes,
  TIE_WINDOW_MINUTES,
  type DefaultSettings,
  type LatencyPreference,
  type PrivacyStatus,
  type SharedKeyPolicy,
  type TieWindowMinutes,
} from "@app/shared";
import { Field, FieldDescription, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { api } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { useFreshReadout } from "../../hooks/use-fresh-readout.js";
import { flash, messageOf } from "../../lib/flash.js";
import { SETTING_HELP, newerReading, type SettingHelpText } from "../../lib/settings.js";
import { DefaultBindingField } from "./DefaultBindingField.js";
import { AdminOnlyNote, Disclosure, SectionCard, useCanChange } from "./parts.js";
import { SettingLabel } from "./SettingHelp.js";

/** Nothing saved: no category or key, public, the default tie window, use the soonest, YouTube's latency. */
const NONE: DefaultSettings = {
  defaultCategory: null,
  defaultStreamBoundId: null,
  defaultPrivacy: "public",
  tieWindowMinutes: DEFAULT_TIE_WINDOW_MINUTES,
  sharedKeyPolicy: "soonest",
  latencyPreference: null,
  reuseWindowMinutes: DEFAULT_REUSE_WINDOW_MINUTES,
};

/** True when two readings hold the same settings, field by field. */
function sameSettings(a: DefaultSettings | null | undefined, b: DefaultSettings): boolean {
  return (
    !!a &&
    a.defaultCategory === b.defaultCategory &&
    a.defaultStreamBoundId === b.defaultStreamBoundId &&
    a.defaultPrivacy === b.defaultPrivacy &&
    a.tieWindowMinutes === b.tieWindowMinutes &&
    a.sharedKeyPolicy === b.sharedKeyPolicy &&
    (a.latencyPreference ?? null) === (b.latencyPreference ?? null) &&
    a.reuseWindowMinutes === b.reuseWindowMinutes
  );
}

/** The tie window's choices, in words. */
function windowLabel(minutes: TieWindowMinutes): string {
  return `${minutes} minutes${minutes === DEFAULT_TIE_WINDOW_MINUTES ? " (default)" : ""}`;
}

/** The latency choices, in words. The empty value sends none, so YouTube's own applies. */
const LATENCY_CHOICES: Array<{ value: LatencyPreference | ""; label: string }> = [
  { value: "", label: "YouTube's default" },
  { value: "normal", label: "Normal" },
  { value: "low", label: "Low" },
  { value: "ultraLow", label: "Ultra-low" },
];

export interface Defaults {
  /** What is saved, or "nothing saved" when it cannot be read (PR #70). */
  saved: DefaultSettings;
  /** Sends only the fields given; true once the server took them. */
  save: (fields: Partial<DefaultSettings>) => Promise<boolean>;
}

/**
 * The defaults every press falls back to (spec 4.16.6), read once for the four sections that show
 * them (Stream key, New broadcasts, Targeting, Going live). Re-read while the page is open, so a
 * change made in another tab or by another operator shows here; if they cannot be read at all they
 * read as "none" (PR #70). A save sends only the field edited, and what is saved or read reaches
 * every other page.
 */
export function useDefaults(): Defaults {
  const d = useDashboard();
  const fresh = useFreshReadout(() => api.settings.get(), { intervalMs: 30_000 });
  const [answer, setAnswer] = useState<{ value: DefaultSettings; at: number } | null>(null);
  const latest = newerReading({ value: fresh.data, at: fresh.readAt }, answer);
  const saved = latest ?? d.settings ?? NONE;

  // The newest record, saved here or read from the server, is the one every page uses.
  const { settings: shared, applySettings } = d;
  useEffect(() => {
    if (!latest) return;
    if (sameSettings(shared, latest)) return;
    applySettings(latest);
  }, [latest, shared, applySettings]);

  const save = async (fields: Partial<DefaultSettings>): Promise<boolean> => {
    try {
      const value = await api.settings.patch(fields);
      // Handed on here, not only by the effect above: leaving the field by clicking another page's
      // link saves it and unmounts this card before the answer arrives.
      applySettings(value);
      setAnswer({ value, at: Date.now() });
      flash("Defaults saved");
      return true;
    } catch (err) {
      flash(messageOf(err), "err");
      return false;
    }
  };

  return { saved, save };
}

/**
 * Stream key (spec 4.16.6), for everyone: the key OBS sends video to, and the one every preset,
 * press and Prepare and go falls back to. Its own section, near the top, because it is the most
 * consequential value on the page (settings proposal 4.1). Changing it asks first.
 */
export function StreamKeyCard({ defaults }: { defaults: Defaults }) {
  const d = useDashboard();
  const readOnly = !useCanChange("stream-key");
  return (
    <SectionCard id="stream-key">
      {readOnly && <AdminOnlyNote />}
      <DefaultBindingField
        saved={defaults.saved.defaultStreamBoundId}
        streams={d.streams}
        help={SETTING_HELP.defaultStreamKey}
        disabled={readOnly}
        onSave={(next) => defaults.save({ defaultStreamBoundId: next })}
      />
    </SectionCard>
  );
}

/**
 * New broadcasts, for everyone: what a broadcast this app makes starts with when a preset or
 * button leaves it blank. Privacy and category are open; latency sits in "More YouTube options",
 * since most installs never change it.
 */
export function NewBroadcastsCard({ defaults }: { defaults: Defaults }) {
  const { saved, save } = defaults;
  const d = useDashboard();
  const id = useId();
  const [savingCategory, setSavingCategory] = useState(false);
  // The category picked but not saved yet: it saves when the field is left, not on each pick.
  const [categoryDraft, setCategoryDraft] = useState<string | null>(null);
  const categoryKnown = saved.defaultCategory === null || d.categories.some((c) => c.id === saved.defaultCategory);
  const readOnly = !useCanChange("new-broadcasts");

  return (
    <SectionCard
      id="new-broadcasts"
      description="What a broadcast this app makes starts with, when its preset or button leaves it blank."
    >
      {readOnly && <AdminOnlyNote />}
      <SelectSetting
        disabled={readOnly}
        label="Privacy for new broadcasts"
        help={SETTING_HELP.defaultPrivacy}
        value={saved.defaultPrivacy ?? "public"}
        note="Where the Schedule form starts, and it asks before Public. A Companion button whose own privacy and preset's are blank uses it too, but is refused rather than made public by this setting alone. It never changes a broadcast that already exists."
        onSave={(next) => save({ defaultPrivacy: next as PrivacyStatus })}
      >
        <NativeSelectOption value="public">Public</NativeSelectOption>
        <NativeSelectOption value="unlisted">Unlisted</NativeSelectOption>
        <NativeSelectOption value="private">Private</NativeSelectOption>
      </SelectSetting>

      <Field>
        <SettingLabel htmlFor={`${id}-category`} help={SETTING_HELP.defaultCategory}>
          Default category
        </SettingLabel>
        <NativeSelect
          id={`${id}-category`}
          className="w-full sm:max-w-sm"
          value={categoryDraft ?? saved.defaultCategory ?? ""}
          disabled={savingCategory || readOnly}
          onChange={(e) => !readOnly && setCategoryDraft(e.target.value)}
          onBlur={async () => {
            // A disabled field takes no input from a person; events fired anyway must not save.
            if (categoryDraft === null || readOnly) return;
            const next = categoryDraft || null;
            if (next !== saved.defaultCategory) {
              setSavingCategory(true);
              await save({ defaultCategory: next });
              setSavingCategory(false);
            }
            setCategoryDraft(null);
          }}
        >
          <NativeSelectOption value="">— none (don't change it) —</NativeSelectOption>
          {/* A saved category the list does not carry (not read yet, or retired) is still shown as saved. */}
          {!categoryKnown && saved.defaultCategory && (
            <NativeSelectOption value={saved.defaultCategory}>Category {saved.defaultCategory}</NativeSelectOption>
          )}
          {d.categories.map((c) => (
            <NativeSelectOption key={c.id} value={c.id}>
              {c.title}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {savingCategory && <FieldDescription>Saving…</FieldDescription>}
      </Field>

      <Disclosure label="More YouTube options" openWhen={saved.latencyPreference !== null}>
        <SelectSetting
          disabled={readOnly}
          label="Latency"
          help={SETTING_HELP.latency}
          value={saved.latencyPreference ?? ""}
          note="Only for broadcasts made from now on. Ultra-low has no captions and nothing above 1080p."
          onSave={(next) => save({ latencyPreference: (next || null) as LatencyPreference | null })}
        >
          {LATENCY_CHOICES.map((c) => (
            <NativeSelectOption key={c.value} value={c.value}>
              {c.label}
              {c.value === "" ? " (default)" : ""}
            </NativeSelectOption>
          ))}
        </SelectSetting>
      </Disclosure>
    </SectionCard>
  );
}

/**
 * Targeting, for everyone: how the app picks the broadcast a press changes when several are
 * scheduled close together, and how far ahead a preset press reuses one rather than creating one
 * (shared/presetPress.ts). A pin on Broadcasts outranks both, and the section says where that is.
 */
export function TargetingCard({ defaults }: { defaults: Defaults }) {
  const { saved, save } = defaults;
  const readOnly = !useCanChange("targeting");
  return (
    <SectionCard id="targeting" description="Which broadcast a button changes when several are scheduled close together.">
      {readOnly && <AdminOnlyNote />}
      <SelectSetting
        disabled={readOnly}
        label="Same-slot window"
        help={SETTING_HELP.tieWindow}
        value={String(saved.tieWindowMinutes ?? DEFAULT_TIE_WINDOW_MINUTES)}
        note={
          <>
            A broadcast pinned on the Broadcasts page wins, unless something is already live.{" "}
            <Link to="/broadcasts" className="text-primary underline underline-offset-4">
              Go to Broadcasts
            </Link>
          </>
        }
        onSave={(next) => save({ tieWindowMinutes: Number(next) as TieWindowMinutes })}
      >
        {TIE_WINDOW_MINUTES.map((m) => (
          <NativeSelectOption key={m} value={String(m)}>
            {windowLabel(m)}
          </NativeSelectOption>
        ))}
      </SelectSetting>
      <ReuseWindowSetting
        disabled={readOnly}
        value={saved.reuseWindowMinutes ?? DEFAULT_REUSE_WINDOW_MINUTES}
        onSave={(next) => save({ reuseWindowMinutes: next })}
      />
    </SectionCard>
  );
}

/**
 * The reuse window: whole minutes, 0 to a day. Saves when the operator leaves it, as the choices
 * do; a value outside the range is not sent, and says what it takes.
 */
function ReuseWindowSetting({
  value,
  onSave,
  disabled,
}: {
  value: number;
  onSave: (next: number) => Promise<boolean>;
  disabled: boolean;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const typed = draft ?? String(value);
  const next = typed.trim() === "" ? NaN : Number(typed);
  const wrong = draft !== null && !isReuseWindowMinutes(next);
  return (
    <Field data-invalid={wrong || undefined}>
      <SettingLabel htmlFor={id} help={SETTING_HELP.reuseWindow}>
        Preset presses reuse a broadcast starting within (minutes)
      </SettingLabel>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={REUSE_WINDOW_MIN_MINUTES}
        max={REUSE_WINDOW_MAX_MINUTES}
        step={1}
        className="w-full sm:max-w-40"
        value={typed}
        disabled={saving || disabled}
        aria-invalid={wrong || undefined}
        aria-describedby={`${id}-desc`}
        onChange={(e) => !disabled && setDraft(e.target.value)}
        onBlur={async () => {
          if (draft === null || disabled || wrong) return;
          if (next !== value) {
            setSaving(true);
            await onSave(next);
            setSaving(false);
          }
          setDraft(null);
        }}
      />
      {wrong ? (
        <FieldError id={`${id}-desc`}>
          Whole minutes from {REUSE_WINDOW_MIN_MINUTES} to {REUSE_WINDOW_MAX_MINUTES}. Nothing was saved.
        </FieldError>
      ) : (
        <FieldDescription id={`${id}-desc`}>
          {saving
            ? "Saving…"
            : `A preset press updates one waiting on its key (the preset's own, else the key OBS uses) that starts within this many minutes; otherwise it creates a new broadcast, starting now. ${DEFAULT_REUSE_WINDOW_MINUTES} by default.`}
        </FieldDescription>
      )}
    </Field>
  );
}

/** Going live, for everyone: what Companion's Prepare and go does when a key is shared. */
export function GoingLiveCard({ defaults }: { defaults: Defaults }) {
  const { saved, save } = defaults;
  const readOnly = !useCanChange("going-live");
  return (
    <SectionCard id="going-live" description="What Companion's Prepare and go does before OBS starts.">
      {readOnly && <AdminOnlyNote />}
      <SelectSetting
        disabled={readOnly}
        label="Two or more prepared broadcasts on one key"
        help={SETTING_HELP.sharedKey}
        value={saved.sharedKeyPolicy ?? "soonest"}
        note="Anything public nobody chose is still refused. It also decides which of them Companion's buttons change. Use the soonest still refuses if the first is more than 90 minutes past its start."
        onSave={(next) => save({ sharedKeyPolicy: next as SharedKeyPolicy })}
      >
        <NativeSelectOption value="soonest">Use the soonest (default)</NativeSelectOption>
        <NativeSelectOption value="refuse">Refuse</NativeSelectOption>
      </SelectSetting>
    </SectionCard>
  );
}

/**
 * A choice that saves when the operator leaves it, as the category does: not on each pick, so
 * stepping through the choices with the arrow keys saves once. Follows the saved value while it is
 * not being changed here. Its (i) explains; the one line under it stays visible, since a safety
 * fact is never only inside the (i).
 */
function SelectSetting({
  label,
  help,
  value,
  note,
  onSave,
  disabled = false,
  children,
}: {
  label: string;
  help: SettingHelpText;
  value: string;
  note?: ReactNode;
  /** Read-only: a non-admin's view. */
  disabled?: boolean;
  onSave: (next: string) => Promise<boolean>;
  children: ReactNode;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const described = note || saving;
  return (
    <Field>
      <SettingLabel htmlFor={id} help={help}>
        {label}
      </SettingLabel>
      <NativeSelect
        id={id}
        className="w-full sm:max-w-sm"
        value={draft ?? value}
        disabled={saving || disabled}
        aria-describedby={described ? `${id}-desc` : undefined}
        onChange={(e) => !disabled && setDraft(e.target.value)}
        onBlur={async () => {
          if (draft === null || disabled) return;
          if (draft !== value) {
            setSaving(true);
            await onSave(draft);
            setSaving(false);
          }
          setDraft(null);
        }}
      >
        {children}
      </NativeSelect>
      {described && <FieldDescription id={`${id}-desc`}>{saving ? "Saving…" : note}</FieldDescription>}
    </Field>
  );
}
