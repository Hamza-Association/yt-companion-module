import { useId, useState } from "react";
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
 */
export function DefaultsCard() {
  const d = useDashboard();
  const id = useId();
  const fresh = useFreshReadout(() => api.settings.get(), { intervalMs: 30_000 });
  const [answer, setAnswer] = useState<{ value: DefaultSettings; at: number } | null>(null);
  const [savingCategory, setSavingCategory] = useState(false);
  const saved = newerReading({ value: fresh.data, at: fresh.readAt }, answer) ?? d.settings ?? NONE;

  const save = async (next: DefaultSettings): Promise<boolean> => {
    try {
      const value = await api.settings.save(next);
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
          value={saved.defaultCategory ?? ""}
          disabled={savingCategory}
          onChange={async (e) => {
            setSavingCategory(true);
            await save({ ...saved, defaultCategory: e.target.value || null });
            setSavingCategory(false);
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
        onSave={(next) => save({ ...saved, defaultStreamBoundId: next })}
      />

      <p className="text-xs text-muted-foreground">The category saves when you leave the field; the stream binding asks first.</p>
    </SectionCard>
  );
}
