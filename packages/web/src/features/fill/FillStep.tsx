import { Fragment, useEffect, useId, useRef, useState } from "react";
import { CircleAlert, TriangleAlert } from "lucide-react";
import { isolate, type PressOutcome } from "@app/shared";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Bidi, BidiLines } from "@/components/bidi";
import { cn } from "@/lib/utils";
import { api, type Preset } from "../../api.js";
import { PRESS_NOT_READ, type DecidedPress } from "../../lib/decidedTarget.js";
import { announce } from "../../lib/announcer.js";
import { messageOf } from "../../lib/flash.js";
import { readLastFill, rememberFill, typedValues } from "../../lib/fillMemory.js";
import { fillStepView, plainTemplate, templateParts } from "../../lib/fillStep.js";

/**
 * What an apply came to:
 * - `"applied"`: it worked. The step remembers the values; the caller closes it or moves on.
 * - `{ error }`: it failed. The step shows the sentence and stays, with the values kept. `code` is
 *   the server's, when it was the server that refused.
 * - `"cancelled"`: nothing was sent (a confirm question was declined). No error; Apply is offered again.
 *
 * A thrown error counts as `{ error }` with its message.
 */
export type FillApplyOutcome = "applied" | "cancelled" | { error: string; code?: string };

export interface FillStepProps {
  /** The preset being filled. */
  preset: Preset;
  /**
   * Sends the fill. Gets only the values actually typed, so blanks fall to their defaults. Use
   * {@link applyPresetVars} unless something has to happen around the send.
   */
  apply: (vars: Record<string, string>) => Promise<FillApplyOutcome>;
  /**
   * Asked after "Apply now" and before `apply`, while the step shows no "Applying…" (the
   * dashboard's confirm-before-public question). False sends nothing and offers Apply again.
   */
  confirmApply?: () => Promise<boolean>;
  /** The step's own Cancel. Escape and a press outside are the surrounding dialog's to handle. */
  onCancel: () => void;
  /** Called on every edit, so a step Companion opened is never closed under someone typing. */
  onDirty?: () => void;
  /** Why Apply is unavailable right now, shown under it; null or absent when it is available. */
  unavailable?: string | null;
  /** Where the write lands, stated first. */
  landing?: React.ReactNode;
  /** An id for the note, so a dialog can point `aria-describedby` at it. */
  noteId?: string;
  /** Larger inputs and buttons, for the phone-first fill page. */
  roomy?: boolean;
  /**
   * The press creates a new broadcast rather than updating one (shared/presetPress.ts): the
   * button reads "Create broadcast" instead of "Apply now".
   */
  creates?: boolean;
}

/** `Fill “{title}”`, the title isolated: the heading a dialog or the fill page puts above the step. */
export function FillTitle({ title }: { title: string }) {
  // "Fill" on its own line above the title, as on the /fill page. The title is a paragraph of its
  // own with its direction from its content and no quotes round it: wrapped, a right-to-left title
  // inside quotes set left to right strands a quote mark and a dash at the wrong ends of its lines.
  return (
    <span className="grid gap-1">
      <span className="text-sm font-medium text-muted-foreground">Fill</span>{" "}
      <Bidi className="block text-lg leading-snug font-semibold">
        <TemplateText text={title} />
      </Bidi>
    </span>
  );
}

/** The same heading as a string, for an accessible name or an announcement. */
export function fillTitleText(title: string): string {
  return `Fill “${isolate(plainTemplate(title))}”`;
}

/**
 * A preset's raw title or description with each variable shown as its name in a small tag, rather
 * than as `{name|default}`, whose braces and pipe land in the wrong places in right-to-left text.
 * Put it inside a `Bidi`. The tag is a plain inline, not an inline-block: an inline-block allows a
 * line break on either side, which strands a closing quote on a line of its own.
 */
export function TemplateText({ text }: { text: string }) {
  return (
    <>
      {templateParts(text).map((part, i) =>
        "text" in part ? (
          <Fragment key={i}>{part.text}</Fragment>
        ) : (
          <bdi
            key={i}
            dir="auto"
            className="mx-0.5 rounded-sm bg-muted px-1.5 py-0.5 font-mono text-[0.75em] font-medium whitespace-nowrap text-muted-foreground"
          >
            {part.variable}
          </bdi>
        ),
      )}
    </>
  );
}

/**
 * Applies a preset with the values typed, and reads the answer. The action routes answer 200 with
 * `success: false` for a refusal, so a resolved request is not yet a success.
 */
export async function applyPresetVars(
  presetId: string,
  vars: Record<string, string>,
  /**
   * What the press was decided on (shared/presetPress.ts): the broadcast it updates, sent as
   * `expectTargetId`, or null for a press that creates. The server refuses if its own decision
   * differs. A press decided on `none` sends nothing, and says why (recheck of #85, item 2).
   */
  press: DecidedPress,
  /**
   * Hears what the press did, when it landed: updated or created, and which broadcast, with the
   * server's warning when part of it did not land (the broadcast is not on the OBS key).
   */
  onPress?: (outcome: PressOutcome, warning: string | null) => void,
): Promise<FillApplyOutcome> {
  if (press.action === "none") return { error: press.reason ?? PRESS_NOT_READ };
  try {
    const res = await api.action.preset(presetId, vars, press.action === "update" ? press.id : null);
    if (res.success) {
      if (res.press) onPress?.(res.press, res.warning ?? null);
      return "applied";
    }
    return { error: res.error?.message ?? "The preset was not applied.", code: res.error?.code };
  } catch (err) {
    return { error: messageOf(err) };
  }
}

/** How long the preview waits after the last keystroke before it is read out. */
const PREVIEW_ANNOUNCE_MS = 900;

/**
 * The fill step (spec 4.12): one input per variable, a live preview, and Apply. A plain form, with
 * no title bar or close button, so the fill page shows it inline and the dashboard wraps it in a
 * dialog.
 */
export function FillStep({
  preset,
  apply,
  confirmApply,
  onCancel,
  onDirty,
  unavailable = null,
  landing = null,
  noteId,
  roomy = false,
  creates = false,
}: FillStepProps) {
  const id = useId();
  const note = noteId ?? `${id}-note`;
  const [values, setValues] = useState<Record<string, string>>(() => readLastFill(preset.id));
  const [phase, setPhase] = useState<"idle" | "asking" | "applying">("idle");
  const [error, setError] = useState<string | null>(null);
  // A required value is marked invalid once it has been left empty, or Apply was pressed: not
  // the moment the step opens, before the operator has had a chance to type.
  const [left, setLeft] = useState<ReadonlySet<string>>(() => new Set());
  const [attempted, setAttempted] = useState(false);
  const view = fillStepView(preset, values);
  const marked = (v: { name: string; invalid: boolean }) => v.invalid && (attempted || left.has(v.name));
  const busy = phase !== "idle";

  usePreviewAnnouncement(view.title, view.description);

  const edit = (name: string, value: string) => {
    setValues((prev) => ({ ...prev, [name]: value }));
    onDirty?.();
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || unavailable) return;
    setAttempted(true);
    setError(null);
    // The server refuses a fill whose title is missing a value, so nothing is sent: every box the
    // title still needs is marked, and one sentence says what is missing and that nothing was
    // applied. A value only the description needs stops nothing: the description is kept.
    if (view.missingWarning) {
      announce(view.missingWarning, "assertive");
      return;
    }
    if (confirmApply) {
      setPhase("asking");
      const go = await confirmApply().catch(() => false);
      if (!go) {
        setPhase("idle");
        return;
      }
    }
    setPhase("applying");
    const typed = typedValues(values);
    let outcome: FillApplyOutcome;
    try {
      outcome = await apply(typed);
    } catch (err) {
      outcome = { error: messageOf(err) };
    }
    setPhase("idle");
    if (outcome === "applied") {
      rememberFill(preset.id, typed);
    } else if (outcome !== "cancelled") {
      setError(outcome.error);
      announce(outcome.error, "assertive");
    }
  };

  const applyHint = `${id}-apply-hint`;
  return (
    <form onSubmit={(e) => void submit(e)} className="grid gap-5" aria-busy={phase === "applying" || undefined}>
      <div className="grid gap-1.5">
        {landing && <p className="text-sm font-medium">{landing}</p>}
        <p id={note} className="text-sm text-muted-foreground">
          {view.note}
        </p>
      </div>

      <FieldGroup className="gap-4">
        {view.vars.map((v, i) => (
          <Field key={v.name} data-invalid={marked(v) || undefined}>
            <FieldLabel htmlFor={`${id}-var-${i}`}>
              <Bidi>{v.name}</Bidi>
            </FieldLabel>
            <Input
              id={`${id}-var-${i}`}
              dir="auto"
              autoComplete="off"
              autoFocus={i === 0}
              className={cn(roomy && "h-11")}
              placeholder={v.placeholder}
              value={values[v.name] ?? ""}
              disabled={busy}
              aria-invalid={marked(v) || undefined}
              aria-describedby={`${id}-var-${i}-note`}
              onFocus={(e) => e.currentTarget.select()}
              onBlur={() => setLeft((prev) => (prev.has(v.name) ? prev : new Set(prev).add(v.name)))}
              onChange={(e) => edit(v.name, e.target.value)}
            />
            <FieldDescription id={`${id}-var-${i}-note`} className={cn("text-xs", marked(v) && "text-destructive")}>
              {v.note}
            </FieldDescription>
          </Field>
        ))}
      </FieldGroup>

      <section aria-labelledby={`${id}-preview`} className="grid gap-3 rounded-lg border bg-muted/40 p-3">
        <h3 id={`${id}-preview`} className="sr-only">
          Preview
        </h3>
        <dl className="grid gap-3 text-sm">
          <div className="grid gap-1">
            <dt className="text-xs font-medium text-muted-foreground">Title preview</dt>
            <dd className="font-medium">
              {view.title ? <Bidi className="block">{view.title}</Bidi> : <Empty missing={view.titleMissing} />}
            </dd>
          </div>
          <div className="grid gap-1">
            <dt className="text-xs font-medium text-muted-foreground">Description preview</dt>
            <dd>{view.description ? (
                <BidiLines className="text-foreground">{view.description}</BidiLines>
              ) : (
                <Empty missing={view.descriptionMissing} kept />
              )}</dd>
          </div>
        </dl>
      </section>

      {attempted && view.missingWarning && (
        <Alert variant="warning" role={undefined}>
          <TriangleAlert aria-hidden />
          <AlertDescription className="text-foreground">{view.missingWarning}</AlertDescription>
        </Alert>
      )}

      {error && (
        <Alert variant="destructive" role={undefined}>
          <CircleAlert aria-hidden />
          <AlertDescription>
            <span className="font-medium">The preset was not applied.</span> {error}
          </AlertDescription>
        </Alert>
      )}

      <div className="grid gap-1.5">
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" size={roomy ? "lg" : "default"} onClick={onCancel}>
            Cancel
          </Button>
          <Button
            type="submit"
            size={roomy ? "lg" : "default"}
            disabled={busy || !!unavailable}
            aria-describedby={unavailable ? applyHint : undefined}
          >
            {phase === "applying" && <Spinner data-icon="inline-start" role={undefined} aria-hidden />}
            {phase === "applying" ? (creates ? "Creating…" : "Applying…") : creates ? "Create broadcast" : "Apply now"}
          </Button>
        </div>
        {unavailable && (
          <p id={applyHint} className="text-xs text-muted-foreground sm:text-right">
            {unavailable}
          </p>
        )}
      </div>
    </form>
  );
}

function Empty({ missing, kept = false }: { missing: boolean; kept?: boolean }) {
  const text = !missing ? "None" : kept ? "Stays as it is: a value above is blank." : "Nothing yet: a value above is missing.";
  return <span className="text-muted-foreground">{text}</span>;
}

/** Reads the preview out once typing pauses, never on the first render. */
function usePreviewAnnouncement(title: string, description: string) {
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const t = setTimeout(() => {
      announce(title ? `Title preview: ${isolate(title)}` : "Title preview: nothing yet, a value is missing.");
    }, PREVIEW_ANNOUNCE_MS);
    return () => clearTimeout(t);
    // The description is part of the preview, but reading it out on every keystroke is noise.
  }, [title, description]);
}
