import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { Check, CircleCheck, Copy, Info, TriangleAlert } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Bidi } from "@/components/bidi";
import { useDashboard } from "../../app/dashboard.js";
import { useNow } from "../../hooks/use-now.js";
import { privacyWord, whenLabel } from "../../lib/broadcastList.js";
import { copyText } from "../../lib/clipboard.js";
import { streamOptionLabel } from "../../lib/streamBinding.js";
import { useCopied } from "../../lib/useCopied.js";
import type { PrepareOutcome } from "./PrepareForm.js";

/**
 * "Share this" (spec 4.6): what was just created, with its link ready to copy. A partial
 * preparation's warning replaces the details and sits next to the link, because that broadcast is
 * on the channel and must not be created a second time. A notice (the latency YouTube would not
 * take) is information about a broadcast that landed whole, shown beside the details. Shown from
 * the create's own answer, so the
 * link stays even if the made-here record cannot be read.
 */
export function ShareThis({ outcome }: { outcome: PrepareOutcome }) {
  const d = useDashboard();
  const id = useId();
  const now = useNow(30_000);
  const heading = useRef<HTMLHeadingElement>(null);
  const [copied, markCopied] = useCopied();
  const [copyFailed, setCopyFailed] = useState(false);
  const { prepared, warning } = outcome;
  const notice = outcome.notice ?? null;
  const url = prepared.watchUrl;

  // A new outcome takes the reader to it: the form above has just been spent.
  useEffect(() => {
    setCopyFailed(false);
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [prepared.id]);

  const copy = async () => {
    if (await copyText(url)) {
      setCopyFailed(false);
      markCopied(url);
    } else {
      markCopied(null);
      setCopyFailed(true);
    }
  };

  const key = prepared.streamId ? d.streams.find((s) => s.id === prepared.streamId) : undefined;
  const keyName = key ? streamOptionLabel(key) : prepared.streamId ? `id ${prepared.streamId}` : "No stream key";

  return (
    <Card aria-labelledby={`${id}-heading`} className={warning ? "ring-warning/50" : undefined}>
      <CardHeader>
        <CardTitle>
          <h2 id={`${id}-heading`} ref={heading} tabIndex={-1} className="flex items-center gap-2 text-base font-semibold outline-none">
            {warning ? (
              <TriangleAlert aria-hidden className="size-4 text-warning" />
            ) : (
              <CircleCheck aria-hidden className="size-4 text-success" />
            )}
            Share this
          </h2>
        </CardTitle>
        <CardDescription>
          {warning ? "Created, but not everything was saved. Read the warning first." : "Created on YouTube. Its link works now."}
        </CardDescription>
      </CardHeader>
      <CardContent className="gap-4">
        <p className="text-[0.9375rem] leading-snug font-medium break-words">
          <Bidi>{prepared.title}</Bidi>
        </p>
        <div className="grid gap-2">
          <div className="flex flex-col gap-2 rounded-lg border bg-muted/40 p-2 sm:flex-row sm:items-center">
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              className="min-w-0 flex-1 px-1 font-mono text-sm break-all text-foreground underline-offset-4 select-all hover:underline"
            >
              {url}
            </a>
            <Button type="button" size="sm" variant="outline" className="shrink-0" onClick={() => void copy()}>
              {copied === url ? <Check data-icon="inline-start" aria-hidden /> : <Copy data-icon="inline-start" aria-hidden />}
              {copied === url ? "Copied" : "Copy link"}
            </Button>
          </div>
          {copyFailed && (
            <p className="text-sm text-destructive">
              Couldn't copy. Select the link above and copy it by hand.
            </p>
          )}
        </div>
        {warning ? (
          <Alert variant="warning" role={undefined}>
            <TriangleAlert aria-hidden />
            <AlertDescription className="break-words text-foreground">{warning}</AlertDescription>
          </Alert>
        ) : (
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
            <dt className="text-muted-foreground">Starts</dt>
            <dd>{whenLabel(prepared.scheduledStartTime, now)}</dd>
            <dt className="text-muted-foreground">Privacy</dt>
            <dd>{privacyWord(prepared.privacyStatus)}</dd>
            <dt className="text-muted-foreground">Key</dt>
            <dd>
              <Bidi>{keyName}</Bidi>
            </dd>
          </dl>
        )}
        {notice && (
          // Information about a broadcast that landed whole (the latency YouTube would not take).
          <Alert role={undefined}>
            <Info aria-hidden />
            <AlertDescription className="break-words">{notice}</AlertDescription>
          </Alert>
        )}
        <p className="text-sm text-muted-foreground">
          Change or remove it on{" "}
          <Link to="/broadcasts" className="font-medium text-foreground underline underline-offset-4">
            Broadcasts
          </Link>
          .
        </p>
      </CardContent>
    </Card>
  );
}
