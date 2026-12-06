import type { ReleaseNotes } from "../../api.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { splitScope } from "../../lib/whatsNew.js";

/** What's New for one version (spec 4.17): its sections, each item with its scope set apart. */
export function WhatsNewDialog({
  open,
  onOpenChange,
  notes,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  notes: ReleaseNotes | null;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{notes ? `What's new in v${notes.version}` : "What's new"}</DialogTitle>
          <DialogDescription>
            {notes?.date ? `Released ${notes.date}.` : "No release notes are bundled with this version."}
          </DialogDescription>
        </DialogHeader>
        {notes && (
          <ScrollArea className="max-h-[60svh] pr-3">
            <div className="flex flex-col gap-4 text-sm">
              {notes.sections.map((section) => (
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
              ))}
            </div>
          </ScrollArea>
        )}
      </DialogContent>
    </Dialog>
  );
}
