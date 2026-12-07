import { cloneElement, useId, useState } from "react";
import { Eye, PenLine, Undo2 } from "lucide-react";
import { ACTION_GLOSSARY, isolate } from "@app/shared";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { useDashboard } from "../../app/dashboard.js";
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
  const [confirming, setConfirming] = useState(false);
  const [confirmingUndo, setConfirmingUndo] = useState(false);
  const s = d.state;
  const paused = d.apiKnown && !d.apiEnabled;
  const busy = s?.busy ?? false;
  const noTarget = s?.status.noTarget ?? false;

  const undoReason = !s
    ? "Waiting for the connection…"
    : paused
      ? "YouTube API is paused"
      : busy
        ? "Wait — a change is still being processed"
        : !s.undo
          ? "Nothing to undo yet"
          : null;
  // Undo can put a privacy back (the server says which): back to public asks first, as every
  // other way to go public does, and any other privacy change is said before the press.
  const restores = s?.undo?.restoresPrivacy ?? null;
  const undoGoesPublic = restores === "public";
  const undoHint = s?.undo
    ? `Revert the last change (was “${isolate(s.undo.label ?? "untitled")}”).` +
      (undoGoesPublic
        ? " It makes the target public again, so this asks first."
        : restores
          ? ` It also sets the privacy back to ${restores}.`
          : "")
    : "Nothing to undo yet";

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
            <Button variant="outline" className="w-full" disabled={!!undoReason || d.undoing} onClick={() => (undoGoesPublic ? setConfirmingUndo(true) : void d.undo())}>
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
              onClick={() => (goesPublic ? setConfirming(true) : void d.setPrivacy("private"))}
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
        open={confirming}
        onOpenChange={setConfirming}
        title={s?.target.title ?? s?.status.title ?? null}
        onConfirm={() => d.setPrivacy("public")}
      />
      <ConfirmPublic
        open={confirmingUndo}
        onOpenChange={setConfirmingUndo}
        title={s?.target.title ?? s?.status.title ?? null}
        detail="Undo puts back the privacy it had before the last change, which was public."
        onConfirm={() => d.undo()}
      />
    </Card>
  );
}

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
