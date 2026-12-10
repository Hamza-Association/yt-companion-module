import { useCallback, useEffect, useRef, useState } from "react";
import { Ban, Bot, CircleX, RefreshCw, UserRound } from "lucide-react";
import type { AuditEntry } from "@app/shared";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Bidi } from "@/components/bidi";
import { api } from "../../api.js";
import { useNow } from "../../hooks/use-now.js";
import { useAnnouncement } from "../../lib/announcer.js";
import { messageOf } from "../../lib/flash.js";
import { dayAt } from "../../lib/settings.js";
import { InlineError, SettingBlock } from "./parts.js";

type Filter = "notable" | "all";

/** The latest entries shown; the server keeps 90 days on disk. */
export const AUDIT_LIMIT = 200;

/**
 * The audit log (spec 4.16.5): who did what, kept on disk. Read-only — there is no way to clear
 * it here, by design. Opens on account and role changes, the entries someone comes looking for.
 */
export function AuditCard() {
  const now = useNow(60_000);
  const [filter, setFilter] = useState<Filter>("notable");
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);

  // Only the latest read is shown: a reply for a filter switched away from can land after the
  // one now chosen, and would put the wrong entries under it.
  const latest = useRef(0);
  const read = useCallback(async (which: Filter) => {
    const mine = ++latest.current;
    setReading(true);
    try {
      const res = await api.audit.list({ limit: AUDIT_LIMIT, notable: which === "notable" });
      if (mine !== latest.current) return;
      setEntries(res.entries);
      setError(null);
    } catch (err) {
      if (mine === latest.current) setError(messageOf(err));
    } finally {
      if (mine === latest.current) setReading(false);
    }
  }, []);

  useEffect(() => {
    void read(filter);
  }, [read, filter]);

  const firstRead = entries === null && error === null;
  useAnnouncement(firstRead ? "Reading the audit log…" : null);

  return (
    <SettingBlock
      id="audit-log"
      description="Who did what, kept for 90 days. Activity, unlike this, clears when the server restarts."
      action={
        <Button variant="outline" size="sm" disabled={reading} onClick={() => void read(filter)}>
          {reading ? <Spinner data-icon="inline-start" /> : <RefreshCw data-icon="inline-start" aria-hidden />}
          Read again
        </Button>
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={filter}
          onValueChange={(v) => v && setFilter(v as Filter)}
          aria-label="Which entries to show"
        >
          <ToggleGroupItem value="notable">Account changes</ToggleGroupItem>
          <ToggleGroupItem value="all">Everything</ToggleGroupItem>
        </ToggleGroup>
        <p className="text-xs text-muted-foreground">The latest {AUDIT_LIMIT} are shown.</p>
      </div>

      {firstRead && (
        <div aria-hidden className="flex flex-col gap-2">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      )}
      {error && <InlineError>Could not read the audit log. {error}</InlineError>}
      {entries?.length === 0 && (
        <p className="text-muted-foreground">
          {filter === "notable" ? "No account or role changes recorded yet." : "Nothing recorded yet."}
        </p>
      )}
      {entries && entries.length > 0 && (
        // A plain scrolling box, focusable so the keyboard can scroll it too.
        <div
          tabIndex={0}
          role="region"
          aria-label="Audit entries"
          className="max-h-[28rem] overflow-y-auto overscroll-contain rounded-lg border outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <ol className="divide-y">
            {entries.map((e) => (
              <AuditRow key={e.id} entry={e} now={now} />
            ))}
          </ol>
        </div>
      )}
    </SettingBlock>
  );
}

const OUTCOME: Record<Exclude<AuditEntry["outcome"], "ok">, { word: string; icon: typeof Ban }> = {
  refused: { word: "Refused", icon: Ban },
  failed: { word: "Failed", icon: CircleX },
};

function AuditRow({ entry, now }: { entry: AuditEntry; now: number }) {
  const ActorIcon = entry.actor.kind === "machine" ? Bot : UserRound;
  const outcome = entry.outcome === "ok" ? null : OUTCOME[entry.outcome];
  return (
    <li className="grid gap-1 px-3 py-2.5">
      <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <ActorIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <Bidi className="font-medium">{entry.actor.name}</Bidi>
        {entry.actor.kind === "machine" && <span className="text-xs text-muted-foreground">(machine)</span>}
        <span>{entry.action}</span>
        {entry.target && (
          <span className="text-muted-foreground">
            · on{" "}
            {entry.targetTitle ? (
              <>
                <Bidi className="font-medium text-foreground">{entry.targetTitle}</Bidi>{" "}
                <Bidi dir="auto" className="font-mono text-xs">
                  ({entry.target})
                </Bidi>
              </>
            ) : (
              <Bidi dir="auto" className="font-mono text-xs">
                {entry.target}
              </Bidi>
            )}
          </span>
        )}
      </p>
      <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        <span>{capitalise(dayAt(entry.ts, now))}</span>
        {outcome && (
          <span className="flex items-center gap-1 font-medium text-destructive">
            <outcome.icon aria-hidden className="size-3.5" />
            {outcome.word}
            {entry.code && <span className="font-mono font-normal">({entry.code})</span>}
          </span>
        )}
      </p>
    </li>
  );
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
