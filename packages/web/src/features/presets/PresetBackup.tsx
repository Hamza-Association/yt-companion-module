import { useId, useRef, useState } from "react";
import { Download, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Bidi } from "@/components/bidi";
import { api } from "../../api.js";
import { announce } from "../../lib/announcer.js";
import { flash, messageOf } from "../../lib/flash.js";
import {
  NO_PRESETS_ARRAY,
  PRESETS_ADMIN_ONLY,
  countOf,
  exportFileName,
  exportedMessage,
  importedMessage,
  parsePresetImport,
  type ImportMode,
} from "../../lib/presetLibrary.js";
import { readPresets, setPresets, usePresets } from "../../lib/presetStore.js";
import { useDashboard } from "../../app/dashboard.js";

/** A file read and understood, waiting on the operator's answer. */
interface PendingImport {
  name: string;
  items: unknown[];
}

/**
 * Export and Import (spec 4.10). Export downloads the library as `presets-YYYY-MM-DD.json`. Import
 * takes a backup or a bare array; when presets already exist it asks Replace, Merge or Cancel —
 * three separate answers, and dismissing the question is Cancel. Nothing is sent until Replace or
 * Merge is chosen.
 *
 * Export is a read, open to anyone who can see the list. Import changes presets, so it is an
 * admin's: anyone else gets the button disabled with {@link PRESETS_ADMIN_ONLY} beneath it.
 */
export function PresetBackup() {
  const { admin } = useDashboard();
  const id = useId();
  const store = usePresets();
  const file = useRef<HTMLInputElement>(null);
  const [exporting, setExporting] = useState(false);
  const [pending, setPending] = useState<PendingImport | null>(null);
  const [importing, setImporting] = useState<ImportMode | null>(null);

  const existing = store.presets?.length ?? 0;
  const known = store.presets !== null;
  const exportReason = !known ? "Waiting for the presets to be read" : existing === 0 ? "No presets to export yet" : null;
  const importReason = !admin ? PRESETS_ADMIN_ONLY : !known ? "Waiting for the presets to be read" : null;

  const exportAll = async () => {
    setExporting(true);
    try {
      const backup = await api.presets.export();
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = exportFileName(new Date());
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      flash(exportedMessage(backup.presets.length));
    } catch (err) {
      flash(messageOf(err), "err");
    } finally {
      setExporting(false);
    }
  };

  const chosen = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0];
    // Cleared so choosing the same file again still fires.
    e.target.value = "";
    if (!picked || !admin) return;
    const items = parsePresetImport(await picked.text());
    if (!items) {
      flash(NO_PRESETS_ARRAY, "err");
      return;
    }
    const job = { name: picked.name, items };
    // Decided on the library as it is now, not as this page last read it: another tab or operator
    // may have added presets since, and a silent replace would delete them.
    const fresh = await readPresets();
    // Not known: added as copies, which deletes nothing. Asking would offer a Replace count it cannot vouch for.
    if (fresh === null) void run(job, "merge");
    // With nothing to replace there is nothing to ask: restore it as it is, ids kept.
    else if (fresh.length === 0) void run(job, "replace");
    else setPending(job);
  };

  const run = async (job: PendingImport, mode: ImportMode) => {
    if (!admin) return;
    setImporting(mode);
    try {
      const res = await api.presets.import(job.items, mode);
      setPresets(res.presets);
      setPending(null);
      flash(importedMessage(res.count, mode));
    } catch (err) {
      setPending(null);
      flash(`Nothing was imported. ${messageOf(err)}`, "err");
    } finally {
      setImporting(null);
    }
  };

  const cancel = () => {
    if (importing) return;
    setPending(null);
    announce("Nothing was imported", "polite");
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 className="text-base font-semibold">Backup</h2>
        </CardTitle>
        <CardDescription>Save presets to a file, or load them from one.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2">
        <div className="grid content-start gap-1.5">
          <Button
            variant="outline"
            className="w-full"
            disabled={!!exportReason || exporting}
            aria-describedby={`${id}-export`}
            onClick={() => void exportAll()}
          >
            {exporting ? <Spinner data-icon="inline-start" /> : <Download data-icon="inline-start" aria-hidden />}
            Export
          </Button>
          <p id={`${id}-export`} className="text-xs text-muted-foreground">
            {exportReason ?? "Download all presets as a file."}
          </p>
        </div>
        <div className="grid content-start gap-1.5">
          <Button
            variant="outline"
            className="w-full"
            disabled={!!importReason || importing !== null}
            aria-describedby={`${id}-import`}
            onClick={() => file.current?.click()}
          >
            {importing && !pending ? <Spinner data-icon="inline-start" /> : <Upload data-icon="inline-start" aria-hidden />}
            Import…
          </Button>
          <p id={`${id}-import`} className="text-xs text-muted-foreground">
            {importReason ?? "Load presets from a file."}
          </p>
          <input
            ref={file}
            type="file"
            accept="application/json,.json"
            className="sr-only"
            disabled={!!importReason}
            tabIndex={-1}
            aria-hidden
            // Hidden and out of the tab order (the Import button opens it), but named anyway: an
            // audit or a screen reader that does reach it should hear what it is for.
            aria-label="Preset backup file to import"
            onChange={(e) => void chosen(e)}
          />
        </div>
      </CardContent>
      <ImportQuestion pending={pending} existing={existing} importing={importing} onAnswer={run} onCancel={cancel} />
    </Card>
  );
}

/**
 * Replace, Merge or Cancel: each answer says what happens and to how many. Cancel has the focus,
 * and Escape or a press outside is Cancel too — never Merge.
 */
function ImportQuestion({
  pending,
  existing,
  importing,
  onAnswer,
  onCancel,
}: {
  pending: PendingImport | null;
  existing: number;
  importing: ImportMode | null;
  onAnswer: (job: PendingImport, mode: ImportMode) => void;
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const incoming = pending?.items.length ?? 0;
  return (
    <Dialog open={pending !== null} onOpenChange={(open) => !open && onCancel()}>
      {pending && (
        <DialogContent
          role="alertdialog"
          showCloseButton={false}
          className="sm:max-w-lg"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            cancelRef.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle className="text-base leading-snug font-semibold">
              Import {countOf(incoming)} from “<Bidi>{pending.name}</Bidi>”?
            </DialogTitle>
            <DialogDescription>
              There {existing === 1 ? "is" : "are"} {countOf(existing)} here already.
            </DialogDescription>
          </DialogHeader>
          <ul className="grid gap-3 text-sm">
            <li className="grid gap-0.5">
              <span className="font-medium">Replace</span>
              <span className="text-muted-foreground">
                Deletes the {countOf(existing)} here and puts the file's {incoming} in their place. For restoring a
                backup.
              </span>
            </li>
            <li className="grid gap-0.5">
              <span className="font-medium">Merge</span>
              <span className="text-muted-foreground">
                Keeps the {countOf(existing)} here and adds the file's {incoming} as copies.
              </span>
            </li>
            <li className="grid gap-0.5">
              <span className="font-medium">Cancel</span>
              <span className="text-muted-foreground">Changes nothing.</span>
            </li>
          </ul>
          <DialogFooter>
            <Button ref={cancelRef} variant="outline" disabled={importing !== null} onClick={onCancel}>
              Cancel
            </Button>
            <Button variant="outline" disabled={importing !== null} onClick={() => onAnswer(pending, "merge")}>
              {importing === "merge" && <Spinner data-icon="inline-start" />}
              Merge: add {incoming} as copies
            </Button>
            <Button variant="destructive" disabled={importing !== null} onClick={() => onAnswer(pending, "replace")}>
              {importing === "replace" && <Spinner data-icon="inline-start" />}
              Replace all {existing} with these {incoming}
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}
