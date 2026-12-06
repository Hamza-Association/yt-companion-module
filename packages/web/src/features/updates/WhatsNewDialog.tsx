import { useState } from "react";
import { RefreshCw } from "lucide-react";
import type { AppInfo } from "../../api.js";
import { api } from "../../api.js";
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
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { flash } from "../../lib/flash.js";
import { updateErrorMessage } from "../../lib/updateErrors.js";
import { checkOutcome, noteParagraphs, splitScope, versionStamp } from "../../lib/whatsNew.js";

const EMPTY = "No release notes shipped with this version.";

/**
 * What's New (spec 4.17), for the running build ("What's new", its bundled notes by section, and
 * "Check for updates" where the host updates itself) or for the offered update ("In the update",
 * the feed's plain-text notes in paragraphs).
 */
export function WhatsNewDialog({
  open,
  onOpenChange,
  appInfo,
  mode,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  appInfo: AppInfo | null;
  mode: "running" | "offered";
}) {
  const [checking, setChecking] = useState(false);
  const running = mode === "running";
  const notes = appInfo?.notes ?? null;
  const paragraphs = running ? [] : noteParagraphs(appInfo?.updateNotes);
  const stamp = running
    ? versionStamp(notes?.version ?? appInfo?.version, notes?.date)
    : versionStamp(appInfo?.update.version);
  const canCheck = running && !!appInfo && appInfo.update.status !== "unsupported";
  const empty = running ? !notes || notes.sections.length === 0 : paragraphs.length === 0;

  const check = async () => {
    setChecking(true);
    try {
      const outcome = checkOutcome(await api.app.check());
      flash(outcome.message, outcome.ok ? "ok" : "err");
    } catch (err) {
      flash(updateErrorMessage(err, appInfo?.version ?? "", "check"), "err");
    } finally {
      setChecking(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{running ? "What's new" : "In the update"}</DialogTitle>
          <DialogDescription>{stamp || " "}</DialogDescription>
        </DialogHeader>
        {empty ? (
          <p className="text-sm text-muted-foreground">{EMPTY}</p>
        ) : (
          <ScrollArea className="max-h-[60svh] pr-3">
            <div className="flex flex-col gap-4 text-sm">
              {running
                ? notes!.sections.map((section) => (
                    <section key={section.title} className="grid gap-2">
                      <h3 className="font-medium">{section.title}</h3>
                      <ul className="grid list-disc gap-1.5 pl-5 text-muted-foreground">
                        {section.items.map((item, i) => {
                          const { scope, text } = splitScope(item);
                          return (
                            <li key={i} dir="auto" className="bidi-lines">
                              {scope && <span className="font-medium text-foreground">{scope}: </span>}
                              {text}
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                  ))
                : paragraphs.map((p, i) => (
                    <p key={i} dir="auto" className="bidi-lines text-muted-foreground">
                      {p}
                    </p>
                  ))}
            </div>
          </ScrollArea>
        )}
        <DialogFooter className="gap-2 sm:justify-between">
          {canCheck ? (
            <Button variant="outline" onClick={() => void check()} disabled={checking}>
              {checking ? <Spinner data-icon="inline-start" /> : <RefreshCw data-icon="inline-start" aria-hidden />}
              {checking ? "Checking…" : "Check for updates"}
            </Button>
          ) : (
            <span />
          )}
          <DialogClose asChild>
            <Button>Done</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
