import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { Bidi } from "@/components/bidi";
import { api, type Preset, type PrivacyStatus } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { announce } from "../../lib/announcer.js";
import { flash, messageOf } from "../../lib/flash.js";
import { INHERIT, KEEP, KEEP_LABEL, editorFormOf, presetInputOf, type EditorForm } from "../../lib/presetLibrary.js";
import { upsertPreset } from "../../lib/presetStore.js";
import { bindingLabel, isStaleBinding, streamOptionLabel } from "../../lib/streamBinding.js";
import { detectVars } from "../../lib/template.js";

/** Spec 4.11, the warning for a key id no live stream on the channel carries. */
export const STALE_KEY_WARNING =
  "This key isn't on the channel, so applying will fail. Pick one from the list or clear it.";

/** Under the key choice: what applying the preset does to the broadcast's key. */
export const KEY_HINTS = {
  // What a press of a Keep preset reaches, said where the choice is made (QA of #121, UX 3).
  keep: "A press updates whichever broadcast is next on any key and leaves it on its key, or creates one on the default key when none is waiting. Choosing a key instead keeps the preset to that room.",
  inherit: "A press updates or creates the broadcast on the default key from Settings, and leaves broadcasts on other keys alone.",
  own: "A press updates or creates the broadcast on this key only, and leaves broadcasts on other keys alone.",
} as const;

/**
 * Under the privacy choice: what a press with it does that an operator would not assume (caveats
 * audit, 2026-12-15). The rules are the server's (publicNeedsNamed.ts, the create path in
 * actionRunner.ts); this only says them where the privacy is chosen.
 */
export const PRIVACY_HINTS = {
  public:
    "A broadcast a press creates is public at once (the dashboard asks first). From Companion with nothing on air, it goes public only on a pinned or prepared broadcast; on any other the press is refused.",
  unlisted:
    "Only people with the link can watch. To go public once live, use Toggle privacy on Live, or a Companion Privacy: toggle or Privacy: set → public key.",
  private: "Only you can watch, until someone changes it.",
} as const satisfies Record<PrivacyStatus, string>;

/**
 * "New preset" and "Edit preset" (spec 4.11). Title first and focused; the button label, the
 * fallbacks, then privacy (private for a new one), category and key. The category can follow the
 * default in Settings; the key can too, or stay as the broadcast has it (a new preset's choice), or
 * be one of the channel's. A key no live stream carries is warned about and still saved.
 */
export function PresetEditor({
  open,
  onOpenChange,
  preset,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The preset to edit, or null for a new one. */
  preset: Preset | null;
}) {
  const d = useDashboard();
  const id = useId();
  const [form, setForm] = useState<EditorForm>(() => editorFormOf(preset));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setForm(editorFormOf(preset));
      setError(null);
    }
  }, [open, preset]);

  const field =
    <K extends keyof EditorForm>(key: K) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
      setForm((f) => ({ ...f, [key]: e.target.value as EditorForm[K] }));

  const defaultCategory = d.settings?.defaultCategory ?? null;
  const defaultCategoryName = defaultCategory
    ? (d.categories.find((c) => c.id === defaultCategory)?.title ?? `Category ${defaultCategory}`)
    : null;
  const defaultStream = d.settings?.defaultStreamBoundId ?? null;
  const ownStream = form.streamBoundId === INHERIT || form.streamBoundId === KEEP ? null : form.streamBoundId;
  const keyHint =
    form.streamBoundId === KEEP ? KEY_HINTS.keep : form.streamBoundId === INHERIT ? KEY_HINTS.inherit : KEY_HINTS.own;
  const stale = isStaleBinding(ownStream, d.streams);
  // A saved value the lists do not carry is still offered, by id, so opening the editor never
  // silently changes it.
  const unknownCategory = form.category !== INHERIT && !d.categories.some((c) => c.id === form.category);
  const unknownStream = ownStream !== null && !d.streams.some((s) => s.id === ownStream);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim() || saving) return;
    setSaving(true);
    setError(null);
    try {
      const input = presetInputOf(form);
      const saved = preset ? await api.presets.update(preset.id, input) : await api.presets.create(input);
      upsertPreset(saved);
      flash("Preset saved");
      onOpenChange(false);
    } catch (err) {
      const message = messageOf(err);
      setError(message);
      announce(message, "assertive");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !saving && onOpenChange(o)}>
      <DialogContent className="flex max-h-[calc(100svh-2rem)] flex-col gap-0 p-0 sm:max-w-xl">
        <form onSubmit={save} className="flex min-h-0 flex-col">
          <DialogHeader className="border-b px-6 pt-6 pb-4 pr-12">
            <DialogTitle className="text-base font-semibold">{preset ? "Edit preset" : "New preset"}</DialogTitle>
            <DialogDescription>
              Use <Code>{"{name}"}</Code> for a value to fill in, or <Code>{"{name|default}"}</Code> to give it a
              default. Use <Code>{"{{"}</Code> and <Code>{"}}"}</Code> for braces.
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 overflow-y-auto px-6 py-5">
            <FieldGroup className="gap-6">
              <div className="grid gap-4">
                <Field>
                  <FieldLabel htmlFor={`${id}-title`}>Title</FieldLabel>
                  <Input
                    id={`${id}-title`}
                    dir="auto"
                    required
                    autoFocus
                    value={form.title}
                    onChange={field("title")}
                    aria-describedby={`${id}-title-vars`}
                  />
                  <VariableList id={`${id}-title-vars`} text={form.title} />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`${id}-title-fb`}>Title fallback</FieldLabel>
                  <Input
                    id={`${id}-title-fb`}
                    dir="auto"
                    value={form.titleFallback}
                    onChange={field("titleFallback")}
                    placeholder="Blank: values are required"
                    aria-describedby={`${id}-title-fb-d`}
                  />
                  <FieldDescription id={`${id}-title-fb-d`} className="text-xs">
                    Used if a title value is missing.
                  </FieldDescription>
                </Field>
              </div>
              <div className="grid gap-4">
                <Field>
                  <FieldLabel htmlFor={`${id}-desc`}>Description</FieldLabel>
                  <Textarea
                    id={`${id}-desc`}
                    dir="auto"
                    className="bidi-lines min-h-24"
                    value={form.description}
                    onChange={field("description")}
                    aria-describedby={`${id}-desc-vars`}
                  />
                  <VariableList id={`${id}-desc-vars`} text={form.description} />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`${id}-desc-fb`}>Description fallback</FieldLabel>
                  <Textarea
                    id={`${id}-desc-fb`}
                    dir="auto"
                    className="bidi-lines min-h-16"
                    value={form.descriptionFallback}
                    onChange={field("descriptionFallback")}
                    aria-describedby={`${id}-desc-fb-d`}
                  />
                  <FieldDescription id={`${id}-desc-fb-d`} className="text-xs">
                    Used if a description value is missing.
                  </FieldDescription>
                </Field>
              </div>
              <div className="grid gap-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor={`${id}-privacy`}>Privacy</FieldLabel>
                    <NativeSelect
                      id={`${id}-privacy`}
                      value={form.privacyStatus}
                      onChange={(e) => setForm((f) => ({ ...f, privacyStatus: e.target.value as PrivacyStatus }))}
                      aria-describedby={`${id}-privacy-d`}
                    >
                      <NativeSelectOption value="public">Public</NativeSelectOption>
                      <NativeSelectOption value="unlisted">Unlisted</NativeSelectOption>
                      <NativeSelectOption value="private">Private</NativeSelectOption>
                    </NativeSelect>
                    <FieldDescription id={`${id}-privacy-d`} className="text-xs">
                      {PRIVACY_HINTS[form.privacyStatus]}
                    </FieldDescription>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${id}-cat`}>Category</FieldLabel>
                    <NativeSelect id={`${id}-cat`} value={form.category} onChange={field("category")}>
                      <NativeSelectOption value={INHERIT}>Default ({defaultCategoryName ?? "none set"})</NativeSelectOption>
                      {unknownCategory && (
                        <NativeSelectOption value={form.category}>Category {form.category}</NativeSelectOption>
                      )}
                      {d.categories.map((c) => (
                        <NativeSelectOption key={c.id} value={c.id}>
                          {c.title}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </Field>
                </div>
                <Field data-invalid={stale || undefined}>
                  <FieldLabel htmlFor={`${id}-stream`}>Stream key</FieldLabel>
                  <NativeSelect
                    id={`${id}-stream`}
                    value={form.streamBoundId}
                    onChange={field("streamBoundId")}
                    aria-invalid={stale || undefined}
                    aria-describedby={stale ? `${id}-stale` : `${id}-stream-d`}
                  >
                    <NativeSelectOption value={KEEP}>{KEEP_LABEL}</NativeSelectOption>
                    <NativeSelectOption value={INHERIT}>
                      Default ({defaultStream ? bindingLabel(defaultStream, d.streams) : "none set"})
                    </NativeSelectOption>
                    {unknownStream && (
                      <NativeSelectOption value={ownStream}>{bindingLabel(ownStream, d.streams)}</NativeSelectOption>
                    )}
                    {d.streams.map((s) => (
                      <NativeSelectOption key={s.id} value={s.id}>
                        {streamOptionLabel(s)}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  {stale ? (
                    <FieldDescription id={`${id}-stale`} className="text-xs text-destructive">
                      {STALE_KEY_WARNING}
                    </FieldDescription>
                  ) : (
                    <FieldDescription id={`${id}-stream-d`} className="text-xs">
                      {keyHint}
                    </FieldDescription>
                  )}
                </Field>
              </div>
              <Field>
                <FieldLabel htmlFor={`${id}-slug`}>Button label</FieldLabel>
                <Input
                  id={`${id}-slug`}
                  dir="auto"
                  value={form.slug}
                  onChange={field("slug")}
                  placeholder="e.g. Anwar Al Sahih"
                  aria-describedby={`${id}-slug-d`}
                />
                <FieldDescription id={`${id}-slug-d`} className="text-xs">
                  Shown on the Companion button, where Arabic can show as boxes. Blank uses the preset id.
                </FieldDescription>
              </Field>
            </FieldGroup>
          </div>
          <div className="grid gap-3 border-t px-6 py-4">
            {error && <p className="text-sm text-destructive">{error}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving || !form.title.trim()}>
                {saving && <Spinner data-icon="inline-start" />}
                {saving ? "Saving…" : "Save preset"}
              </Button>
            </DialogFooter>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Code({ children }: { children: React.ReactNode }) {
  return <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground">{children}</code>;
}

/** The variables a field holds, as it is typed (spec 4.11): each one is asked for when applied. */
function VariableList({ id, text }: { id: string; text: string }) {
  const vars = detectVars(text);
  if (vars.length === 0) {
    return <span id={id} hidden />;
  }
  return (
    <FieldDescription id={id} className="text-xs">
      To fill in:{" "}
      {vars.map((v, i) => (
        <span key={v.name}>
          <span className="font-medium text-foreground">
            <Bidi>{v.name}</Bidi>
          </span>
          {v.default !== null ? (
            <>
              {" "}
              = <Bidi>{v.default || "(empty)"}</Bidi>
            </>
          ) : (
            " (no default)"
          )}
          {i < vars.length - 1 && ", "}
        </span>
      ))}
    </FieldDescription>
  );
}
