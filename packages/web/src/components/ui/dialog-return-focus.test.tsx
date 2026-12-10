// @vitest-environment jsdom
// A11Y-01 (QA 2026-12-10): every dialog here is controlled and none has a Radix Trigger, so Radix
// had nothing to give focus back to and it fell to the page body. The three dialog wrappers now
// return it to the control that opened the dialog, whichever way the dialog is closed.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { useState, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

afterEach(cleanup);

type Close = (open: (v: boolean) => void) => ReactNode;
const cancel: Close = (setOpen) => (
  <button type="button" onClick={() => setOpen(false)}>
    Cancel
  </button>
);

const KINDS = {
  Dialog: (open: boolean, setOpen: (v: boolean) => void) => (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogTitle>Question</DialogTitle>
        <DialogDescription>Body</DialogDescription>
        {cancel(setOpen)}
      </DialogContent>
    </Dialog>
  ),
  // A field that takes focus itself (autoFocus), as Ad-hoc's title and the preset editor's do:
  // focus is already inside when Radix mounts, so it never asks where focus came from.
  "Dialog with an autoFocus field": (open: boolean, setOpen: (v: boolean) => void) => (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogTitle>Question</DialogTitle>
        <DialogDescription>Body</DialogDescription>
        <input aria-label="Title" autoFocus />
        {cancel(setOpen)}
      </DialogContent>
    </Dialog>
  ),
  AlertDialog: (open: boolean, setOpen: (v: boolean) => void) => (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogContent>
        <AlertDialogTitle>Question</AlertDialogTitle>
        <AlertDialogDescription>Body</AlertDialogDescription>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
      </AlertDialogContent>
    </AlertDialog>
  ),
  Sheet: (open: boolean, setOpen: (v: boolean) => void) => (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent>
        <SheetTitle>Panel</SheetTitle>
        <SheetDescription>Body</SheetDescription>
        {cancel(setOpen)}
      </SheetContent>
    </Sheet>
  ),
};

function Opened({ kind }: { kind: keyof typeof KINDS }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button">Something else</button>
      <button type="button" onClick={() => setOpen(true)}>
        Open it
      </button>
      {KINDS[kind](open, setOpen)}
    </>
  );
}

/** Opens from a menu item, as the preset row's "More" menu does: the item is gone by the close. */
function OpenedFromMenu() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger>More</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem onSelect={() => setOpen(true)}>Delete…</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {KINDS.AlertDialog(open, setOpen)}
    </>
  );
}

const closeBy = {
  Escape: () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }),
  Cancel: () => fireEvent.click(screen.getByRole("button", { name: "Cancel" })),
  "the ✕": () => fireEvent.click(screen.getByRole("button", { name: "Close" })),
};

const cases: [keyof typeof KINDS, keyof typeof closeBy][] = [
  ["Dialog", "Escape"],
  ["Dialog", "Cancel"],
  ["Dialog", "the ✕"],
  ["Dialog with an autoFocus field", "Escape"],
  ["Dialog with an autoFocus field", "Cancel"],
  ["AlertDialog", "Escape"],
  ["AlertDialog", "Cancel"],
  ["Sheet", "Escape"],
  ["Sheet", "Cancel"],
  ["Sheet", "the ✕"],
];

describe("closing a dialog gives focus back to the control that opened it", () => {
  it.each(cases)("%s, closed with %s", async (kind, how) => {
    render(<Opened kind={kind} />);
    const opener = screen.getByRole("button", { name: "Open it" });
    opener.focus();
    fireEvent.click(opener);
    await waitFor(() => expect(document.activeElement).not.toBe(opener));
    closeBy[how]();
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("goes back to the menu's button when a menu item opened it", async () => {
    render(<OpenedFromMenu />);
    const more = screen.getByRole("button", { name: "More" });
    more.focus();
    fireEvent.keyDown(more, { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete…" }));
    await screen.findByRole("alertdialog");
    closeBy.Escape();
    await waitFor(() => expect(document.activeElement).toBe(more));
  });

  // Review of #107: a confirmed delete removes the row whose button opened the question, and focus
  // fell to the page body. The list names a landmark to go to instead (`data-return-focus`).
  it("goes to the list's landmark when the control that opened it has gone", async () => {
    function List() {
      const [rows, setRows] = useState(["a", "b"]);
      const [asking, setAsking] = useState<string | null>(null);
      return (
        <section data-return-focus="list-heading">
          <h2 id="list-heading" tabIndex={-1}>
            Broadcasts
          </h2>
          {rows.map((r) => (
            <button key={r} type="button" onClick={() => setAsking(r)}>
              Delete {r}
            </button>
          ))}
          <AlertDialog open={asking !== null} onOpenChange={(o) => !o && setAsking(null)}>
            <AlertDialogContent>
              <AlertDialogTitle>Delete?</AlertDialogTitle>
              <AlertDialogDescription>Gone for good.</AlertDialogDescription>
              <button
                type="button"
                onClick={() => {
                  setRows((all) => all.filter((x) => x !== asking));
                  setAsking(null);
                }}
              >
                Delete it
              </button>
            </AlertDialogContent>
          </AlertDialog>
        </section>
      );
    }
    render(<List />);
    const opener = screen.getByRole("button", { name: "Delete a" });
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(await screen.findByRole("button", { name: "Delete it" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Broadcasts" })));
  });

  it("covers every dialog: none is built on Radix directly, past the wrappers", () => {
    const root = join(__dirname, "..", "..");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.tsx?$/.test(name) && !path.includes(join("components", "ui"))) {
          const src = readFileSync(path, "utf8");
          if (/import\s*\{[^}]*\b(Dialog|AlertDialog)\b[^}]*\}\s*from\s*"radix-ui"/.test(src)) offenders.push(path);
        }
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});
