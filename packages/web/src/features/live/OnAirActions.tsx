import { cloneElement, useId, useState } from "react";
import { Eye, PenLine, Undo2 } from "lucide-react";
import { ACTION_GLOSSARY, isolate } from "@app/shared";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { useDashboard } from "../../app/dashboard.js";
import { decidedTarget, decidedUndo, type DecidedTarget, type DecidedUndo } from "../../lib/decidedTarget.js";
import { makesPublic } from "../../lib/presetLibrary.js";
import { AdHocDialog } from "./AdHocDialog.js";
import { ConfirmPublic } from "./ConfirmPublic.js";

/**
 * Undo, Toggle privacy and Ad-hoc update (spec 4.14). Each says why when it is unavailable — a
 * locked control is never left greyed in silence.
 */
export function OnAirActions() {
  const d = useDashboard();
  const id = useId();
  const [adHoc, setAdHoc] = useState(false);
  // Each question keeps the broadcast it was opened about: its title stays and its answer carries
  // that id, so a target that moves while it is open is refused rather than written to.
  const [privacyQuestion, setPrivacyQuestion] = useState<Question>(CLOSED);
  const [undoQuestion, setUndoQuestion] = useState<Question & { undo: DecidedUndo }>({ ...CLOSED, undo: { targetId: null, undoAt: null } });
  const s = d.state;
  const paused = d.apiKnown && !d.apiEnabled;
  const busy = s?.busy ?? false;
  // No id is "no broadcast" too, known or not yet read (the cache before its first refresh).
  const noTarget = !s?.status.broadcastId || s.status.noTarget;

  const undoReason = !s
    ? "Waiting for the connection…"
    : paused
      ? "YouTube API is paused"
      : busy
        ? "Wait — a change is still being processed"
        : !s.undo
          ? "Nothing to undo on this broadcast"
          : null;
  // Undo writes the privacy its undo point captured (the server says which). Writing public asks
  // by the same rule as every other way to go public — not by comparing with the cached privacy,
  // which can be stale — and any other privacy it writes is said before the press.
  const undoPrivacy = s?.undo?.privacy ?? null;
  const undoGoesPublic = makesPublic(undoPrivacy ?? undefined, s, d.liveness);
  const undoHint = s?.undo
    ? `Revert the last change (was “${isolate(s.undo.label ?? "untitled")}”).` +
      (undoGoesPublic
        ? " It makes the target public again, so this asks first."
        : undoPrivacy
          ? ` It also sets the privacy back to ${undoPrivacy}.`
          : "")
    : "Nothing to undo on this broadcast";
  // The undo point shown is the one undone: its capturedAt is sent with the broadcast, so an undo
  // queued behind another change is refused rather than undoing that change (recheck, item 1).
  const pressUndo = () => {
    const target = decidedTarget(s);
    const undo = decidedUndo(s);
    if (undoGoesPublic) setUndoQuestion({ open: true, target, undo });
    else void d.undo(undo);
  };

  const privacyReason = !s
    ? "Waiting for the connection…"
    : paused
      ? "YouTube API is paused"
      : busy
        ? "Wait — a change is still being processed"
        : noTarget
          ? "No broadcast to change — prepare one on Schedule, or go live"
          : null;
  // The privacy the press sets, decided here and sent as such: public becomes private, anything
  // else (or not known) becomes public, which asks first. The server's own toggle is never used.
  const privacyNow = s?.status.privacyStatus ?? null;
  const goesPublic = privacyNow !== "public";
  const pressPrivacy = () => {
    const target = decidedTarget(s);
    if (goesPublic) setPrivacyQuestion({ open: true, target });
    else void d.setPrivacy("private", target.id);
  };

  const adHocReason = !s
    ? "Waiting for the connection…"
    : paused
      ? "YouTube API is paused"
      : noTarget
        ? "No broadcast to update — prepare one on Schedule, or go live"
        : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 className="text-base font-semibold">On-air actions</h2>
        </CardTitle>
        <CardDescription>
          These write straight to the broadcast above, without a preset. Undo reverts the last change this app made.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-3">
        <Action
          id={`${id}-undo`}
          reason={undoReason}
          hint={undoHint}
          button={
            <Button variant="outline" className="w-full" disabled={!!undoReason || d.undoing} onClick={pressUndo}>
              {d.undoing ? <Spinner data-icon="inline-start" /> : <Undo2 data-icon="inline-start" aria-hidden />}
              {ACTION_GLOSSARY.undo.label}
            </Button>
          }
        />
        <Action
          id={`${id}-privacy`}
          reason={privacyReason}
          hint={
            goesPublic
              ? privacyNow
                ? "Makes the target public. It is not public now, so this asks before making it public."
                : "Makes the target public. Its privacy is not known yet, so this asks before making it public."
              : "Makes the target private. It is public now."
          }
          button={
            <Button
              variant="outline"
              className="w-full"
              disabled={!!privacyReason || d.togglingPrivacy}
              onClick={pressPrivacy}
            >
              {d.togglingPrivacy ? <Spinner data-icon="inline-start" /> : <Eye data-icon="inline-start" aria-hidden />}
              {ACTION_GLOSSARY.privacyToggle.label}
            </Button>
          }
        />
        <Action
          id={`${id}-adhoc`}
          reason={adHocReason}
          hint="Set a title and description now, without a preset."
          button={
            <Button variant="outline" className="w-full" disabled={!!adHocReason} onClick={() => setAdHoc(true)}>
              <PenLine data-icon="inline-start" aria-hidden />
              Ad-hoc update…
            </Button>
          }
        />
      </CardContent>
      <AdHocDialog open={adHoc} onOpenChange={setAdHoc} />
      <ConfirmPublic
        open={privacyQuestion.open}
        onOpenChange={(open) => setPrivacyQuestion((q) => ({ ...q, open }))}
        title={privacyQuestion.target.title}
        onConfirm={() => d.setPrivacy("public", privacyQuestion.target.id)}
      />
      <ConfirmPublic
        open={undoQuestion.open}
        onOpenChange={(open) => setUndoQuestion((q) => ({ ...q, open }))}
        title={undoQuestion.target.title}
        detail="Undo puts back the privacy it had before the last change, which was public."
        onConfirm={() => d.undo(undoQuestion.undo)}
      />
    </Card>
  );
}

/** An open-or-closed question; the target stays after it closes, so the title does not blank mid-fade. */
interface Question {
  open: boolean;
  target: DecidedTarget;
}
const CLOSED: Question = { open: false, target: { id: null, title: null } };

function Action({
  id,
  reason,
  hint,
  button,
}: {
  id: string;
  reason: string | null;
  hint: string;
  button: React.ReactElement<{ "aria-describedby"?: string }>;
}) {
  return (
    <div className="grid content-start gap-1.5">
      {cloneElement(button, { "aria-describedby": id })}
      <p id={id} className="text-xs text-muted-foreground">
        {reason ?? hint}
      </p>
    </div>
  );
}
