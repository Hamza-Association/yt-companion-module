import { useId, useState } from "react";
import { CircleAlert, ListPlus, Plus } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Bidi } from "@/components/bidi";
import { api, type Preset } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { useAnnouncement } from "../../lib/announcer.js";
import { flash, messageOf } from "../../lib/flash.js";
import {
  PRESETS_ADMIN_ONLY,
  applyBlockedReason,
  applyHeldReason,
  duplicateOf,
  nextPressLine,
  presetPressNote,
} from "../../lib/presetLibrary.js";
import { removePreset, upsertPreset, usePresets } from "../../lib/presetStore.js";
import { templateLabel } from "../../lib/template.js";
import { ConfirmPublic } from "../live/ConfirmPublic.js";
import { AdminOnlyNote } from "../settings/parts.js";
import { AppAddress } from "./CompanionDetails.js";
import { PresetEditor } from "./PresetEditor.js";
import { PresetRow } from "./PresetRow.js";
import { useApplyPreset } from "./useApplyPreset.js";

/** Spec 4.10, exact meaning. */
export const READ_FAILED = "Couldn't read the presets. Reload the page. Nothing is lost.";

/**
 * The preset library (spec 4.10): every one-press update, each mapped to a Companion key. "New
 * preset" is the card's action; each preset applies, edits, duplicates and deletes from its row.
 *
 * Changing presets is an admin's (owner's decision, 2026-12-10): anyone else — a user on an install
 * with accounts — sees the library and applies from it, fill step included, with no New, Edit,
 * Duplicate or Delete and {@link PRESETS_ADMIN_ONLY} in their place. The server refuses their
 * writes too; the guards below only keep a stray event from sending one.
 */
export function PresetLibrary() {
  const d = useDashboard();
  const canChange = d.admin;
  const store = usePresets();
  const headingId = useId();
  const blockedId = useId();
  // Open and which preset are kept apart: the preset stays while the dialog animates out, so its
  // title does not flip from "Edit preset" to "New preset" on the way out (as DeletePreset keeps its own).
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditingPreset] = useState<Preset | null>(null);
  const setEditing = (preset: Preset | "new") => {
    if (!canChange) return;
    setEditingPreset(preset === "new" ? null : preset);
    setEditorOpen(true);
  };
  const [deleting, setDeleting] = useState<Preset | null>(null);
  const [duplicating, setDuplicating] = useState<string | null>(null);
  const apply = useApplyPreset();

  const presets = store.presets;
  const firstRead = presets === null && !store.error;
  useAnnouncement(firstRead ? "Reading the presets…" : null, "polite");
  // While one preset is being applied no other Apply is offered: pressing one would be refused.
  const held = applyHeldReason(d.state, d) ?? (apply.applyingId !== null ? "Another preset is still being applied" : null);
  // The line above the list reads as a preset on the default key (nextPress). A preset whose own
  // press differs (its own key, or Keep) says so on its row, and is held or offered by its own.
  const blocked = held ?? applyBlockedReason(d.state, d);
  const nextLine = nextPressLine(d.state?.nextPress);
  const noteOf = (p: Preset) => (held ? null : presetPressNote(d.state, p.id));
  const someDiffer = !held && (presets ?? []).some((p) => noteOf(p) !== null);

  const duplicate = async (preset: Preset) => {
    if (!canChange) return;
    setDuplicating(preset.id);
    try {
      upsertPreset(await api.presets.create(duplicateOf(preset)));
      flash("Preset duplicated");
    } catch (err) {
      flash(messageOf(err), "err");
    } finally {
      setDuplicating(null);
    }
  };

  return (
    // A deleted preset's row goes with it, so focus comes back to the heading.
    <Card aria-labelledby={headingId} data-return-focus={headingId}>
      <CardHeader>
        <CardTitle>
          <h2 id={headingId} tabIndex={-1} className="text-base font-semibold">
            Presets
          </h2>
        </CardTitle>
        <CardDescription>
          One press updates the broadcast that will air, or creates one starting now when none will. Each preset is a
          Companion key.
        </CardDescription>
        {canChange && (
          <CardAction>
            <Button size="sm" onClick={() => setEditing("new")}>
              <Plus data-icon="inline-start" aria-hidden />
              New preset
            </Button>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!canChange && <AdminOnlyNote>{PRESETS_ADMIN_ONLY}</AdminOnlyNote>}
        <AppAddress />
        {firstRead ? (
          <ListSkeleton />
        ) : presets === null ? (
          <Alert variant="destructive" role={undefined}>
            <CircleAlert aria-hidden />
            <AlertTitle>{READ_FAILED}</AlertTitle>
            {store.error && <AlertDescription>{store.error}</AlertDescription>}
          </Alert>
        ) : presets.length === 0 ? (
          <Empty className="border p-8">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <ListPlus aria-hidden />
              </EmptyMedia>
              <EmptyTitle className="text-base">No presets yet</EmptyTitle>
              <EmptyDescription>
                {canChange ? "Create one to map it to a Stream Deck button." : "Ask an admin to create one."}
              </EmptyDescription>
            </EmptyHeader>
            {canChange && (
              <EmptyContent>
                <Button size="sm" onClick={() => setEditing("new")}>
                  <Plus data-icon="inline-start" aria-hidden />
                  New preset
                </Button>
              </EmptyContent>
            )}
          </Empty>
        ) : (
          <>
            {!blocked && nextLine && (
              <p className="text-sm font-medium" aria-live="polite">
                {nextLine}
              </p>
            )}
            {blocked && (
              <p id={blockedId} className="text-sm text-muted-foreground">
                Can't apply now: {blocked}
                {/[.…!?]$/.test(blocked) ? "" : "."}
                {someDiffer && " A preset that says otherwise below still can."}
                {canChange && " Editing still works."}
              </p>
            )}
            <ul aria-label="Presets" className="grid gap-3">
              {presets.map((p) => (
                <PresetRow
                  key={p.id}
                  preset={p}
                  settings={d.settings}
                  categories={d.categories}
                  streams={d.streams}
                  baseUrl={d.baseUrl}
                  applying={apply.applyingId === p.id}
                  applyBlocked={held ?? applyBlockedReason(d.state, d, p.id)}
                  applyBlockedId={blockedId}
                  pressNote={noteOf(p)}
                  busy={duplicating === p.id}
                  canChange={canChange}
                  onApply={() => apply.start(p)}
                  onEdit={() => setEditing(p)}
                  onDuplicate={() => void duplicate(p)}
                  onDelete={() => setDeleting(p)}
                />
              ))}
            </ul>
          </>
        )}
      </CardContent>

      {canChange && (
        <>
          <PresetEditor open={editorOpen} onOpenChange={setEditorOpen} preset={editing} />
          <DeletePreset preset={deleting} onDone={() => setDeleting(null)} />
        </>
      )}
      <ConfirmPublic
        open={apply.question.open}
        onOpenChange={(open) => !open && apply.dismiss()}
        title={apply.question.title}
        creates={apply.question.creates}
        createsOn={apply.question.createsOn}
        actsOn={apply.question.actsOn}
        onConfirm={apply.confirm}
      />
    </Card>
  );
}

/** Delete asks first, naming the preset (spec 4.10). "Keep it" has the focus. */
function DeletePreset({
  preset,
  onDone,
}: {
  preset: Preset | null;
  onDone: () => void;
}) {
  const d = useDashboard();
  const [removing, setRemoving] = useState(false);
  // Kept while the dialog animates out, so the title does not vanish mid-fade.
  const [shown, setShown] = useState<Preset | null>(preset);
  if (preset && preset !== shown) setShown(preset);

  const remove = async () => {
    if (!preset || !d.admin) return;
    setRemoving(true);
    let removed = false;
    try {
      await api.presets.remove(preset.id);
      removed = true;
      removePreset(preset.id);
      flash("Preset deleted");
      onDone();
    } catch (err) {
      onDone();
      flash(messageOf(err), "err");
    } finally {
      setRemoving(false);
    }
    // The server clears the active-preset fields when it was the active one; show that now. Apart
    // from the delete, so a failed read does not report the delete as failed; the push follows.
    if (removed && d.state?.activePresetId === preset.id) api.state().then(d.applyState, () => {});
  };

  return (
    <AlertDialog open={preset !== null} onOpenChange={(open) => !open && !removing && onDone()}>
      {/* Focus goes back to the row's "More" button, or to the heading once the row is deleted. */}
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Delete preset “<Bidi>{shown ? templateLabel(shown.title) : ""}</Bidi>”?
          </AlertDialogTitle>
          <AlertDialogDescription>
            A Companion key that applies it will stop working until it is set to another preset. This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={removing}>Keep it</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={removing}
            onClick={(e) => {
              e.preventDefault();
              void remove();
            }}
          >
            {removing && <Spinner data-icon="inline-start" />}
            {removing ? "Deleting…" : "Delete preset"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Stands in for the list the first time only; hidden from assistive technology (spec 8). */
function ListSkeleton() {
  return (
    <div aria-hidden className="grid gap-3" data-testid="preset-skeleton">
      {[0, 1, 2].map((i) => (
        <div key={i} className="grid gap-2.5 rounded-lg border px-3.5 py-3">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-3 w-1/2" />
          <Skeleton className="h-3 w-1/3" />
          <div className="flex gap-2 pt-1">
            <Skeleton className="h-8 w-24" />
            <Skeleton className="h-8 w-16" />
          </div>
        </div>
      ))}
    </div>
  );
}
