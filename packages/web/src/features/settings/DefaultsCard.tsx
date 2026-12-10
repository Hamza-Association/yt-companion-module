import { useEffect, useId, useState, type ReactNode } from "react";
import {
  DEFAULT_TIE_WINDOW_MINUTES,
  TIE_WINDOW_MINUTES,
  type DefaultSettings,
  type PrivacyStatus,
  type SharedKeyPolicy,
  type TieWindowMinutes,
} from "@app/shared";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { api } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { useFreshReadout } from "../../hooks/use-fresh-readout.js";
import { flash, messageOf } from "../../lib/flash.js";
import { newerReading } from "../../lib/settings.js";
import { DefaultBindingField } from "./DefaultBindingField.js";
import { AdminOnlyNote, SectionCard } from "./parts.js";

/** Nothing saved: no category or key, public, the default tie window, and use the soonest. */
const NONE: DefaultSettings = {
  defaultCategory: null,
  defaultStreamBoundId: null,
  defaultPrivacy: "public",
  tieWindowMinutes: DEFAULT_TIE_WINDOW_MINUTES,
  sharedKeyPolicy: "soonest",
};

/** True when two readings hold the same settings, field by field. */
function sameSettings(a: DefaultSettings | null | undefined, b: DefaultSettings): boolean {
  return (
    !!a &&
    a.defaultCategory === b.defaultCategory &&
    a.defaultStreamBoundId === b.defaultStreamBoundId &&
    a.defaultPrivacy === b.defaultPrivacy &&
    a.tieWindowMinutes === b.tieWindowMinutes &&
    a.sharedKeyPolicy === b.sharedKeyPolicy
  );
}

/** The tie window's choices, in words. */
function windowLabel(minutes: TieWindowMinutes): string {
  return `${minutes} minutes${minutes === DEFAULT_TIE_WINDOW_MINUTES ? " (default)" : ""}`;
}

/**
 * App defaults (spec 4.16.6): the category and stream binding a preset or ad-hoc update falls
 * back to, and the three choices about new broadcasts and the target. Everyone sees them; only an
 * admin (or anyone, on an install without accounts) changes them — everyone else gets them
 * read-only, as the server refuses their save. Re-read while the page is open, so a change made in another tab or by
 * another operator shows here; if they cannot be read at all they read as "none" (PR #70).
 * A save sends only the field edited, and what is saved or read reaches every other page.
 */
export function DefaultsCard() {
  const d = useDashboard();
  const readOnly = !d.admin;
  const id = useId();
  const fresh = useFreshReadout(() => api.settings.get(), { intervalMs: 30_000 });
  const [answer, setAnswer] = useState<{ value: DefaultSettings; at: number } | null>(null);
  const [savingCategory, setSavingCategory] = useState(false);
  // The category picked but not saved yet: it saves when the field is left, not on each pick.
  const [categoryDraft, setCategoryDraft] = useState<string | null>(null);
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

  const categoryKnown = saved.defaultCategory === null || d.categories.some((c) => c.id === saved.defaultCategory);

  return (
    <SectionCard
      id="app-defaults"
      description="Used when a preset, an ad-hoc update or a new broadcast leaves these blank, and to pick the broadcast a press lands on."
    >
      {readOnly && <AdminOnlyNote />}
      <Field>
        <FieldLabel htmlFor={`${id}-category`}>Default category</FieldLabel>
        <NativeSelect
          id={`${id}-category`}
          className="w-full sm:max-w-sm"
          value={categoryDraft ?? saved.defaultCategory ?? ""}
          disabled={savingCategory || readOnly}
          onChange={(e) => !readOnly && setCategoryDraft(e.target.value)}
          onBlur={async () => {
            if (categoryDraft === null) return;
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

      <DefaultBindingField
        saved={saved.defaultStreamBoundId}
        streams={d.streams}
        onSave={(next) => save({ defaultStreamBoundId: next })}
        disabled={readOnly}
      />

      <SelectSetting
        label="Privacy for new broadcasts"
        value={saved.defaultPrivacy ?? "public"}
        disabled={readOnly}
        description="Where a new broadcast starts when no preset sets its privacy: on Schedule, and for Companion's Prepare buttons with Privacy left blank. It never changes a broadcast that already exists, and Public still asks first."
        onSave={(next) => save({ defaultPrivacy: next as PrivacyStatus })}
      >
        <NativeSelectOption value="public">Public</NativeSelectOption>
        <NativeSelectOption value="unlisted">Unlisted</NativeSelectOption>
        <NativeSelectOption value="private">Private</NativeSelectOption>
      </SelectSetting>

      <SelectSetting
        label="Same-slot window"
        value={String(saved.tieWindowMinutes ?? DEFAULT_TIE_WINDOW_MINUTES)}
        disabled={readOnly}
        description="Broadcasts this close together count as the same slot. The one attached to a stream key wins, then the one on the default key. Pinning a broadcast on the Broadcasts page overrides all of this."
        onSave={(next) => save({ tieWindowMinutes: Number(next) as TieWindowMinutes })}
      >
        {TIE_WINDOW_MINUTES.map((m) => (
          <NativeSelectOption key={m} value={String(m)}>
            {windowLabel(m)}
          </NativeSelectOption>
        ))}
      </SelectSetting>

      <SelectSetting
        label="Two or more prepared broadcasts on one key"
        value={saved.sharedKeyPolicy ?? "soonest"}
        disabled={readOnly}
        description="What Companion's Prepare and go does when two or more broadcasts this app prepared wait on the key OBS uses. Use the soonest: go live on the one that starts first, and name the others in its answer; the target is that one too. Refuse: stop and ask you to choose. Anything public nobody chose is still refused."
        onSave={(next) => save({ sharedKeyPolicy: next as SharedKeyPolicy })}
      >
        <NativeSelectOption value="soonest">Use the soonest (default)</NativeSelectOption>
        <NativeSelectOption value="refuse">Refuse</NativeSelectOption>
      </SelectSetting>

      {!readOnly && (
        <p className="text-xs text-muted-foreground">
          The category and the three choices above save when you leave them. The stream key asks first.
        </p>
      )}
    </SectionCard>
  );
}

/**
 * A choice that saves when the operator leaves it, as the category does: not on each pick, so
 * stepping through the choices with the arrow keys saves once. Follows the saved value while it is
 * not being changed here.
 */
function SelectSetting({
  label,
  value,
  description,
  onSave,
  disabled = false,
  children,
}: {
  label: string;
  value: string;
  description: string;
  onSave: (next: string) => Promise<boolean>;
  disabled?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <NativeSelect
        id={id}
        className="w-full sm:max-w-sm"
        value={draft ?? value}
        disabled={saving || disabled}
        aria-describedby={`${id}-desc`}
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
      <FieldDescription id={`${id}-desc`}>{saving ? "Saving…" : description}</FieldDescription>
    </Field>
  );
}
