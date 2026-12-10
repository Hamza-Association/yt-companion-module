import { useEffect, useId, useRef, useState } from "react";
import { describeTarget, isolate, type DashboardState } from "@app/shared";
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
import type { PrivacyStatus } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { NO_BROADCAST_HINT, decidedTarget, type DecidedTarget } from "../../lib/decidedTarget.js";
import { isStaleBinding, streamOptionLabel } from "../../lib/streamBinding.js";
import { privacyWord } from "../../lib/broadcastList.js";
import { ConfirmPublic } from "./ConfirmPublic.js";
import { makesPublic } from "../../lib/presetLibrary.js";

const INHERIT = "__inherit__";
/** Privacy and key: leave the broadcast's own as it is. Neither is sent. */
const KEEP = "__keep__";

/**
 * Where an ad-hoc write lands, stated first and never promising a write it cannot make (spec 4.13):
 * the broadcast by its title, and how the app chose it — on air, pinned, or its best guess, which
 * may not be the broadcast the operator means to start.
 */
export function adHocLanding(state: DashboardState): string {
  const t = describeTarget(state.status);
  if (t.kind === "none") return t.meaning;
  const title = state.target?.title ?? state.status.title;
  if (!title) return `Will update ${t.label.charAt(0).toLowerCase()}${t.label.slice(1)}`;
  const named = `Will update “${isolate(title)}”`;
  if (t.kind === "live") return `${named} (the broadcast on air)`;
  if (state.target?.state === "pinned") return `${named} (pinned)`;
  if (state.target?.state === "guessed") return `${named} (the app's best guess: pin it on Broadcasts to be sure)`;
  return named;
}

/**
 * "Keep as it is (Private)", or without the brackets while the privacy is not known: none read,
 * or a cached one that may be stale because the connection is not live.
 */
export function keepPrivacyLabel(current: string | null | undefined, fresh = true): string {
  return fresh && (current === "public" || current === "unlisted" || current === "private")
    ? `Keep as it is (${privacyWord(current)})`
    : "Keep as it is";
}

/** A one-off metadata write without a preset (spec 4.13). */
export function AdHocDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const d = useDashboard();
  const id = useId();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  // Privacy and key open on the broadcast's own, so a title-only push leaves them as they are (the
  // default category from Settings still applies: the server has no "keep the category"). Opening
  // on Public asked "Make public?" of a private broadcast, and opening on the default key moved the
  // broadcast to the encoder's key without a word.
  const [privacy, setPrivacy] = useState<PrivacyStatus | typeof KEEP>(KEEP);
  const [category, setCategory] = useState(INHERIT);
  const [stream, setStream] = useState(KEEP);
  const [pushing, setPushing] = useState(false);
  // The target's title, prefilled: a one-word fix should not mean retyping the whole title (tester
  // report 4, item 19). Until the operator edits the field it follows the target, so a target that
  // moves while the dialog is open never receives the title prefilled for the one before (review
  // of #118); once edited, what was typed stays.
  const prefill = d.state?.status.noTarget ? "" : (d.state?.target?.title ?? d.state?.status.title ?? "");
  const prefillRef = useRef(prefill);
  prefillRef.current = prefill;
  const titleTouched = useRef(false);

  useEffect(() => {
    if (open) {
      titleTouched.current = false;
      setTitle(prefillRef.current);
      setDescription("");
      setPrivacy(KEEP);
      setCategory(INHERIT);
      setStream(KEEP);
    }
  }, [open]);

  useEffect(() => {
    if (open && !titleTouched.current) setTitle(prefill);
  }, [open, prefill]);

  const defaultCategory = d.categories.find((c) => c.id === d.settings?.defaultCategory)?.title ?? null;
  const defaultStreamId = d.settings?.defaultStreamBoundId ?? null;
  const defaultStream = d.streams.find((s) => s.id === defaultStreamId);
  const staleDefault = isStaleBinding(defaultStreamId, d.streams);
  const landing = d.state ? adHocLanding(d.state) : null;

  const [confirming, setConfirming] = useState(false);
  // The broadcast the push was decided for, captured at submit: the question names it, and the
  // push carries its id, so a target that moves meanwhile is refused rather than written to.
  const [decided, setDecided] = useState<DecidedTarget>({ id: null, title: null });
  // Pushing "public" asks first, by the same rule as Apply now (lib/presetLibrary.ts).
  const chosenPrivacy = privacy === KEEP ? undefined : privacy;
  const asks = makesPublic(chosenPrivacy, d.state, d.liveness);

  // No broadcast (known, or not read yet): nothing to push to, so Push is off and says why. The
  // dialog can be open when the target goes away; it stays, values kept, without offering a write.
  const noBroadcast = !d.state?.status.broadcastId || d.state.status.noTarget;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || noBroadcast) return;
    const target = decidedTarget(d.state);
    setDecided(target);
    if (asks) setConfirming(true);
    else void push(target);
  };

  // One push at a time: a double press lands before React re-renders.
  const pushingRef = useRef(false);
  const push = async (target: DecidedTarget) => {
    if (pushingRef.current) return;
    pushingRef.current = true;
    setPushing(true);
    const ok = await d.pushAdHoc(
      {
        title: title.trim(),
        description: description || undefined,
        ...(chosenPrivacy ? { privacyStatus: chosenPrivacy } : {}),
        ...(category !== INHERIT ? { category } : {}),
        // Keep: the server leaves the key alone. Default: nothing named, so it binds the default key.
        ...(stream === KEEP ? { keepStream: true } : stream !== INHERIT ? { streamBoundId: stream } : {}),
      },
      target.id,
    );
    pushingRef.current = false;
    setPushing(false);
    if (ok) onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="grid gap-5">
          <DialogHeader>
            <DialogTitle>Ad-hoc update</DialogTitle>
            <DialogDescription className="font-medium text-foreground">{landing}</DialogDescription>
          </DialogHeader>
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor={`${id}-title`}>Title</FieldLabel>
              <Input
                id={`${id}-title`}
                dir="auto"
                required
                autoFocus
                value={title}
                onChange={(e) => {
                  titleTouched.current = true;
                  setTitle(e.target.value);
                }}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-desc`}>Description</FieldLabel>
              <Textarea
                id={`${id}-desc`}
                dir="auto"
                className="bidi-lines min-h-24"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor={`${id}-privacy`}>Privacy</FieldLabel>
                <NativeSelect
                  id={`${id}-privacy`}
                  value={privacy}
                  onChange={(e) => setPrivacy(e.target.value as PrivacyStatus | typeof KEEP)}
                >
                  <NativeSelectOption value={KEEP}>{keepPrivacyLabel(d.state?.status.privacyStatus, d.liveness.kind === "live")}</NativeSelectOption>
                  <NativeSelectOption value="public">Public</NativeSelectOption>
                  <NativeSelectOption value="unlisted">Unlisted</NativeSelectOption>
                  <NativeSelectOption value="private">Private</NativeSelectOption>
                </NativeSelect>
              </Field>
              <Field>
                <FieldLabel htmlFor={`${id}-cat`}>Category</FieldLabel>
                <NativeSelect id={`${id}-cat`} value={category} onChange={(e) => setCategory(e.target.value)}>
                  <NativeSelectOption value={INHERIT}>
                    Default{defaultCategory ? ` (${defaultCategory})` : " (none set)"}
                  </NativeSelectOption>
                  {d.categories.map((c) => (
                    <NativeSelectOption key={c.id} value={c.id}>
                      {c.title}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            </div>
            <Field data-invalid={stream === INHERIT && staleDefault ? true : undefined}>
              <FieldLabel htmlFor={`${id}-stream`}>Stream key</FieldLabel>
              <NativeSelect
                id={`${id}-stream`}
                value={stream}
                onChange={(e) => setStream(e.target.value)}
                aria-invalid={stream === INHERIT && staleDefault ? true : undefined}
                aria-describedby={stream === INHERIT && staleDefault ? `${id}-stale` : undefined}
              >
                <NativeSelectOption value={KEEP}>Keep current key</NativeSelectOption>
                <NativeSelectOption value={INHERIT}>
                  Default{defaultStream ? ` (${streamOptionLabel(defaultStream)})` : defaultStreamId ? ` (id ${defaultStreamId})` : " (none set)"}
                </NativeSelectOption>
                {d.streams.map((s) => (
                  <NativeSelectOption key={s.id} value={s.id}>
                    {streamOptionLabel(s)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              {stream === INHERIT && staleDefault && (
                <FieldDescription id={`${id}-stale`} className="text-destructive">
                  The default key (id {defaultStreamId}) isn't on this channel. Pick one here, or{" "}
                  {d.admin ? "fix the default in Settings." : "ask an admin to fix the default in Settings."}
                </FieldDescription>
              )}
            </Field>
          </FieldGroup>
          {noBroadcast && (
            <p id={`${id}-no-broadcast`} className="text-sm text-muted-foreground">
              {NO_BROADCAST_HINT} Nothing will be sent.
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={pushing || !title.trim() || noBroadcast}
              aria-describedby={noBroadcast ? `${id}-no-broadcast` : undefined}
            >
              {pushing && <Spinner data-icon="inline-start" />}
              {pushing ? "Pushing…" : "Push update"}
            </Button>
          </DialogFooter>
        </form>
        <ConfirmPublic
          open={confirming}
          onOpenChange={setConfirming}
          title={decided.title}
          onConfirm={() => push(decided)}
        />
      </DialogContent>
    </Dialog>
  );
}
