import { useId, type ReactNode } from "react";
import { Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { SettingHelpText } from "../../lib/settings.js";

/**
 * The (i) beside a setting (settings proposal 5.3): a button that opens a short explanation and the
 * default. A Radix popover, not a tooltip, so a tap opens it on a phone as a press does with a mouse
 * or the keyboard; Esc closes it and puts focus back on the button.
 *
 * - Named per setting ("About Same-slot window"), so a list of the page's buttons still reads.
 * - 32 px (`icon-sm`), a target a thumb can hit, and never inside the `<label>`: there a press
 *   would also move focus to the field.
 * - The popover is titled and described for screen readers; it holds no control, so Radix
 *   focuses the box itself and the title and text are read.
 * - It explains. A safety fact also stays as visible text under the field.
 */
export function SettingHelp({ help, className }: { help: SettingHelpText; className?: string }) {
  const id = useId();
  const titleId = `${id}-title`;
  const bodyId = `${id}-body`;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={`About ${help.title}`}
          className={cn("shrink-0 text-muted-foreground hover:text-foreground", className)}
        >
          <Info aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        collisionPadding={16}
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        className="w-80 max-w-[calc(100vw-2rem)] gap-3"
      >
        <PopoverHeader>
          <PopoverTitle id={titleId}>{help.title}</PopoverTitle>
          <PopoverDescription id={bodyId}>{help.body}</PopoverDescription>
        </PopoverHeader>
        <p>
          <span className="font-medium">Default:</span> <span className="text-muted-foreground">{help.byDefault}</span>
        </p>
      </PopoverContent>
    </Popover>
  );
}

/**
 * A field's label with its (i) beside it. The label stays a real `<label>` for the control; the
 * button sits next to it, outside it. The row keeps the label's own height, so fields with and
 * without help line up.
 */
export function SettingLabel({
  htmlFor,
  help,
  children,
}: {
  htmlFor: string;
  help: SettingHelpText;
  children: ReactNode;
}) {
  return (
    <div className="-my-1.5 flex items-center gap-0.5">
      <FieldLabel htmlFor={htmlFor} className="w-auto">
        {children}
      </FieldLabel>
      <SettingHelp help={help} />
    </div>
  );
}
