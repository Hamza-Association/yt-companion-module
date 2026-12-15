import { useId, useState } from "react";
import { ChevronDown, Copy, Globe, Link2, Lock, MoreHorizontal, Pencil, Play, Trash2, TriangleAlert } from "lucide-react";
import type { BaseUrlInfo } from "@app/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { Bidi } from "@/components/bidi";
import { cn } from "@/lib/utils";
import type { Category, DefaultSettings, Preset, PrivacyStatus, StreamInfo } from "../../api.js";
import { categoryLine, streamLine } from "../../lib/presetLibrary.js";
import { extractVars, templateLabel } from "../../lib/template.js";
import { CompanionDetails } from "./CompanionDetails.js";
import { TemplateText } from "../fill/FillStep.js";

const PRIVACY: Record<PrivacyStatus, { label: string; Icon: typeof Globe }> = {
  public: { label: "Public", Icon: Globe },
  unlisted: { label: "Unlisted", Icon: Link2 },
  private: { label: "Private", Icon: Lock },
};

/**
 * One preset (spec 4.10): its title and description as written, privacy, and where its category
 * and key come from; then Apply now and Edit, with Duplicate and Delete under "More". What a
 * Companion key needs — the button label, fill link and API body — is folded under "Companion
 * setup" until someone sets up a key. Without `canChange` (not an admin) the row offers Apply now
 * and Companion setup only.
 */
export function PresetRow({
  preset,
  settings,
  categories,
  streams,
  baseUrl,
  applying,
  applyBlocked,
  applyBlockedId,
  pressNote = null,
  busy,
  canChange,
  onApply,
  onEdit,
  onDuplicate,
  onDelete,
}: {
  preset: Preset;
  settings: DefaultSettings | null;
  categories: Category[];
  streams: StreamInfo[];
  baseUrl: BaseUrlInfo | null;
  applying: boolean;
  /** Why this preset cannot be applied now; said above the list under `applyBlockedId`, or in `pressNote`. */
  applyBlocked: string | null;
  applyBlockedId: string;
  /**
   * What this preset's press does, when it differs from the line above the list (its own key, or
   * Keep): "This preset's press creates …", or "Can't apply: …". Null when it does the same.
   */
  pressNote?: string | null;
  /** Duplicating is in flight. */
  busy: boolean;
  /** May edit, duplicate and delete: an admin, or anyone on an install without accounts. */
  canChange: boolean;
  onApply: () => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const vars = extractVars(preset);
  const category = categoryLine(preset, settings, categories);
  const stream = streamLine(preset, settings, streams);
  const privacy = PRIVACY[preset.privacyStatus];
  // Accessible names carry the title as one line, each variable isolated.
  const name = templateLabel(preset.title);

  return (
    <li className="grid rounded-lg border">
      <div className="grid gap-3 px-3.5 pt-3 pb-3">
        <div className="grid gap-1.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="min-w-0 text-[0.9375rem] leading-snug font-medium break-words">
              <Bidi>
                <TemplateText text={preset.title} />
              </Bidi>
            </h3>
            <Badge variant="outline">
              <privacy.Icon data-icon="inline-start" aria-hidden />
              {privacy.label}
            </Badge>
            {vars.length > 0 && (
              <Badge variant="secondary">{vars.length === 1 ? "1 value to fill" : `${vars.length} values to fill`}</Badge>
            )}
          </div>
          {preset.description && (
            <p dir="auto" className="bidi-lines line-clamp-3 text-sm text-muted-foreground">
              <TemplateText text={preset.description} />
            </p>
          )}
        </div>

        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
          <Fact term="Category" value={category.value} note={category.note} />
          <Fact
            term="Stream key"
            value={stream.value}
            note={stream.note}
            warning={stream.stale ? "This key isn't on the channel, so applying will fail." : null}
          />
        </dl>

        {pressNote && (
          <p id={`${id}-press`} className="text-sm text-muted-foreground">
            {pressNote}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!!applyBlocked || applying}
            aria-describedby={pressNote ? `${id}-press` : applyBlocked ? applyBlockedId : undefined}
            aria-label={`${applying ? "Applying…" : "Apply now"}: ${name}`}
            onClick={onApply}
          >
            {applying ? <Spinner data-icon="inline-start" /> : <Play data-icon="inline-start" aria-hidden />}
            {applying ? "Applying…" : "Apply now"}
          </Button>
          {canChange && (
            <>
              <Button size="sm" variant="outline" aria-label={`Edit: ${name}`} onClick={onEdit}>
                <Pencil data-icon="inline-start" aria-hidden />
                Edit
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="icon-sm" variant="ghost" aria-label={`More for ${name}`}>
                    {busy ? <Spinner /> : <MoreHorizontal aria-hidden />}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem disabled={busy} onSelect={onDuplicate}>
                    <Copy aria-hidden />
                    Duplicate
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onSelect={onDelete}>
                    <Trash2 aria-hidden />
                    Delete…
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )}
        </div>
      </div>

      <div className="border-t">
        <Button
          variant="ghost"
          size="sm"
          className="h-9 w-full justify-start rounded-none rounded-b-lg px-3.5 text-muted-foreground aria-expanded:bg-transparent aria-expanded:text-foreground"
          aria-expanded={open}
          aria-controls={open ? `${id}-companion` : undefined}
          aria-label={`Companion setup: ${name}`}
          onClick={() => setOpen((o) => !o)}
        >
          Companion setup
          <ChevronDown data-icon="inline-end" aria-hidden className={cn("transition-transform", open && "rotate-180")} />
        </Button>
        {open && (
          <div id={`${id}-companion`} className="px-3.5 pb-3.5">
            <CompanionDetails preset={preset} baseUrl={baseUrl} />
          </div>
        )}
      </div>
    </li>
  );
}

function Fact({
  term,
  value,
  note,
  warning = null,
}: {
  term: string;
  value: string;
  note: string;
  warning?: string | null;
}) {
  return (
    <>
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="min-w-0">
        <span className={cn("font-medium break-words", warning && "text-destructive")}>
          <Bidi>{value}</Bidi>
        </span>
        <span className="text-muted-foreground"> · {note}</span>
        {warning && (
          <span className="mt-0.5 flex items-start gap-1.5 text-xs text-destructive">
            <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
            {warning}
          </span>
        )}
      </dd>
    </>
  );
}
