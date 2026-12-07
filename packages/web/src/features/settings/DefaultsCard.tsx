import { useEffect, useId, useState } from "react";
import type { DefaultSettings } from "@app/shared";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { api } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { useFreshReadout } from "../../hooks/use-fresh-readout.js";
import { flash, messageOf } from "../../lib/flash.js";
import { newerReading } from "../../lib/settings.js";
import { DefaultBindingField } from "./DefaultBindingField.js";
import { SectionCard } from "./parts.js";

const NONE: DefaultSettings = { defaultCategory: null, defaultStreamBoundId: null };

/**
 * App defaults (spec 4.16.6), for everyone: the category and stream binding a preset or ad-hoc
 * update falls back to. Re-read while the page is open, so a change made in another tab or by
 * another operator shows here; if they cannot be read at all they read as "none" (PR #70).
 * A save sends only the field edited, and what is saved or read reaches every other page.
 */
export function DefaultsCard() {
  const d = useDashboard();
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
    if (shared?.defaultCategory === latest.defaultCategory && shared?.defaultStreamBoundId === latest.defaultStreamBoundId) return;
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
      description="Baseline used whenever a preset or ad-hoc update leaves category or stream binding blank."
    >
      <Field>
        <FieldLabel htmlFor={`${id}-category`}>Default category</FieldLabel>
        <NativeSelect
          id={`${id}-category`}
          className="w-full sm:max-w-sm"
          value={categoryDraft ?? saved.defaultCategory ?? ""}
          disabled={savingCategory}
          onChange={(e) => setCategoryDraft(e.target.value)}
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
          <NativeSelectOption value="">— none (leave untouched) —</NativeSelectOption>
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
      />

      <p className="text-xs text-muted-foreground">The category saves when you leave the field; the stream binding asks first.</p>
    </SectionCard>
  );
}
