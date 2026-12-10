import { useEffect, useId, useRef, useState } from "react";
import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import type { StreamInfo } from "../../api.js";
import type { SettingHelpText } from "../../lib/settings.js";
import { describeBindingChange, isStaleBinding, streamOptionLabel, type BindingChange } from "../../lib/streamBinding.js";
import { SettingLabel } from "./SettingHelp.js";

/** Spec 4.16.6, exact. */
export const BINDING_REASON =
  "Every action falls back to this key. The wrong key sends the show where nobody is watching, and nothing here will look broken.";
export const STALE_BINDING =
  "This key isn't on the channel, so updates that use the default will fail.";

/**
 * The default stream binding (spec 4.16.6, issue 051). A key id, typed or chosen from the channel's
 * keys, saved only after a question that names From and To — a wrong binding sends the show where
 * nobody is watching, and nothing on screen looks broken.
 *
 * - Leaving the input with a changed value, or pressing Enter, asks. So does choosing a key.
 * - The question is a dialog that a press outside or Escape cancels. The press that left the input
 *   opens it, and lands on its backdrop, so it neither answers it nor activates what was behind.
 * - Cancel, or a failed save, puts the saved value back. A saved value changed elsewhere is
 *   followed, unless the field is being edited.
 */
export function DefaultBindingField({
  saved,
  streams,
  help,
  onSave,
  disabled = false,
}: {
  saved: string | null;
  streams: StreamInfo[];
  help: SettingHelpText;
  onSave: (next: string | null) => Promise<boolean>;
  /** Read-only: the saved key shows, and nothing can ask or save (a non-admin's view). */
  disabled?: boolean;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(saved ?? "");
  const [pending, setPending] = useState<{ to: string | null; change: BindingChange } | null>(null);
  const [saving, setSaving] = useState(false);
  const lastSaved = useRef(saved ?? "");

  useEffect(() => {
    const next = saved ?? "";
    setDraft((current) => (current === lastSaved.current ? next : current));
    lastSaved.current = next;
  }, [saved]);

  const ask = (value: string) => {
    // A disabled field takes no input from a person; events fired anyway must not ask or save.
    if (pending || disabled) return;
    const to = value.trim() === "" ? null : value.trim();
    const change = describeBindingChange(saved, to, streams);
    if (!change) {
      setDraft(saved ?? "");
      return;
    }
    setPending({ to, change });
  };

  const cancel = () => {
    setPending(null);
    setDraft(saved ?? "");
  };

  const confirm = async () => {
    if (!pending) return;
    setSaving(true);
    const ok = await onSave(pending.to);
    setSaving(false);
    setPending(null);
    // Saved: the parent's value arrives as `saved`. Refused: the saved value shows again.
    if (ok) {
      lastSaved.current = pending.to ?? "";
      setDraft(pending.to ?? "");
    } else {
      setDraft(saved ?? "");
    }
  };

  const shown = draft.trim() === "" ? null : draft.trim();
  const stale = isStaleBinding(shown, streams);
  const toStale = pending ? isStaleBinding(pending.to, streams) : false;

  return (
    <Field>
      <SettingLabel htmlFor={`${id}-input`} help={help}>
        Default stream key
      </SettingLabel>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          ref={input}
          id={`${id}-input`}
          value={draft}
          placeholder="Stream key ID"
          autoComplete="off"
          spellCheck={false}
          dir="ltr"
          className="font-mono text-sm sm:max-w-sm"
          disabled={disabled}
          aria-describedby={`${id}-desc${stale ? ` ${id}-stale` : ""}`}
          onChange={(e) => !disabled && setDraft(e.target.value)}
          onBlur={() => ask(draft)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              ask(draft);
            }
          }}
        />
        {streams.length > 0 && !disabled && (
          <>
            <label htmlFor={`${id}-pick`} className="sr-only">
              Choose from this channel's stream keys
            </label>
            <NativeSelect
              id={`${id}-pick`}
              value=""
              className="w-full sm:w-auto sm:max-w-xs"
              onChange={(e) => {
                const value = e.target.value;
                if (!value) return;
                setDraft(value);
                ask(value);
              }}
            >
              <NativeSelectOption value="">Choose a key…</NativeSelectOption>
              {streams.map((s) => (
                <NativeSelectOption key={s.id} value={s.id}>
                  {streamOptionLabel(s)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </>
        )}
      </div>
      <FieldDescription id={`${id}-desc`}>
        {saving ? "Saving…" : disabled ? "The key OBS sends video to." : "The key OBS sends video to. Changing it asks first."}
      </FieldDescription>
      {stale && (
        <p id={`${id}-stale`} className="flex gap-1.5 text-sm text-warning">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          {STALE_BINDING}
        </p>
      )}

      <Dialog open={pending !== null} onOpenChange={(open) => !open && !saving && cancel()}>
        <DialogContent
          role="alertdialog"
          showCloseButton={false}
          onOpenAutoFocus={(e) => {
            // The safe answer has the focus, as in every question here.
            e.preventDefault();
            document.getElementById(`${id}-cancel`)?.focus();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            input.current?.focus({ preventScroll: true });
          }}
        >
          <DialogHeader>
            <DialogTitle>Change the default stream key?</DialogTitle>
            <DialogDescription>{BINDING_REASON}</DialogDescription>
          </DialogHeader>
          {pending && (
            <div className="grid gap-3">
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 rounded-lg bg-muted/50 px-3 py-2.5">
                <dt className="text-muted-foreground">From</dt>
                <dd dir="auto" className="min-w-0 break-words">
                  {pending.change.from}
                </dd>
                <dt className="text-muted-foreground">To</dt>
                <dd dir="auto" className="min-w-0 break-words font-medium">
                  {pending.change.to}
                </dd>
              </dl>
              {pending.change.clearing && (
                <p className="flex gap-1.5 text-warning">
                  <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                  Clearing it leaves presets and ad-hoc updates with no key to fall back on.
                </p>
              )}
              {toStale && (
                <p className="flex gap-1.5 text-warning">
                  <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                  {STALE_BINDING}
                </p>
              )}
            </div>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button id={`${id}-cancel`} variant="outline" disabled={saving}>
                Cancel
              </Button>
            </DialogClose>
            <Button disabled={saving} onClick={() => void confirm()}>
              {saving && <Spinner data-icon="inline-start" />}
              Change the binding
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Field>
  );
}
