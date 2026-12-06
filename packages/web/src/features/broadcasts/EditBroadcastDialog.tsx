import type { BroadcastListEntry } from "@app/shared";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Bidi } from "@/components/bidi";

/** Edit a broadcast (spec 4.4). Interim shell; the form lands with the second checkpoint. */
export function EditBroadcastDialog({
  open,
  onOpenChange,
  entry,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entry: BroadcastListEntry;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Edit “<Bidi>{entry.title}</Bidi>”
          </DialogTitle>
          <DialogDescription>The edit form is being rebuilt as part of the dashboard redesign.</DialogDescription>
        </DialogHeader>
      </DialogContent>
    </Dialog>
  );
}
