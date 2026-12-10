import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import type { SettingHelpText } from "../../lib/settings.js";
import { InlineError } from "./parts.js";
import { SettingLabel } from "./SettingHelp.js";

/** What a save answered: the value now saved, or why it was refused (the saved value stays). */
export type CommitResult = { ok: true; saved: string } | { ok: false; error: string };

/**
 * A text setting that saves when the operator leaves it (spec 4.16.7–4.16.9), or presses Enter.
 * The page says that rule once, at the top; the field says only "Saving…" while it does.
 *
 * - Shows the saved value, and follows it when it changes elsewhere, unless it is being edited.
 * - A refusal stays under the field in the server's words, with the typed text kept so the typo
 *   can be fixed; the saved value is untouched.
 */
export function SaveOnLeaveField({
  label,
  saved,
  onCommit,
  placeholder,
  description,
  type = "text",
  inputMode,
  dirAuto = false,
  disabled = false,
  help,
  hideLabel = false,
}: {
  label: string;
  /** For a field whose block heading already names it: the label is kept for screen readers. */
  hideLabel?: boolean;
  /** The (i) beside the label. */
  help?: SettingHelpText;
  saved: string;
  onCommit: (draft: string) => Promise<CommitResult>;
  placeholder?: string;
  description?: ReactNode;
  type?: "text" | "url";
  inputMode?: "text" | "url";
  /** For text a person writes in any language; URLs and keys stay left to right. */
  dirAuto?: boolean;
  disabled?: boolean;
}) {
  const id = useId();
  const [draft, setDraft] = useState(saved);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const lastSaved = useRef(saved);

  // Follow the saved value while the field holds the last one it showed.
  useEffect(() => {
    setDraft((current) => (current === lastSaved.current ? saved : current));
    lastSaved.current = saved;
  }, [saved]);

  const commit = async () => {
    // A disabled field takes no input from a person; events fired anyway must not save.
    if (busy.current || disabled) return;
    if (draft.trim() === saved) {
      setDraft(saved);
      setError(null);
      return;
    }
    busy.current = true;
    setSaving(true);
    const result = await onCommit(draft);
    busy.current = false;
    setSaving(false);
    if (result.ok) {
      lastSaved.current = result.saved;
      setDraft(result.saved);
      setError(null);
    } else {
      setError(result.error);
    }
  };

  // "Saving…" shows in the description's place, so a field with none still says it is saving.
  const described = description || saving;
  const describedBy = [described ? `${id}-desc` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined;

  return (
    <Field data-invalid={error ? true : undefined}>
      {hideLabel ? (
        <FieldLabel htmlFor={id} className="sr-only">
          {label}
        </FieldLabel>
      ) : help ? (
        <SettingLabel htmlFor={id} help={help}>
          {label}
        </SettingLabel>
      ) : (
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
      )}
      <Input
        id={id}
        type={type}
        inputMode={inputMode}
        value={draft}
        placeholder={placeholder}
        dir={dirAuto ? "auto" : undefined}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        onChange={(e) => !disabled && setDraft(e.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void commit();
          }
        }}
      />
      {described && (
        <FieldDescription id={`${id}-desc`} className="flex items-center gap-1.5">
          {saving && <Spinner aria-hidden className="size-3.5" />}
          {saving ? "Saving…" : description}
        </FieldDescription>
      )}
      {error && <InlineError id={`${id}-error`}>{error}</InlineError>}
    </Field>
  );
}
