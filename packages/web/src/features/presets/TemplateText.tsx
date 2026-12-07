import { Bidi } from "@/components/bidi";
import { cn } from "@/lib/utils";
import { templateSegments } from "../../lib/template.js";

/**
 * A preset's title or description as written, with each variable shown as one isolated token.
 *
 * Typed as plain text, `{speaker|الشيخ عبد الرحمن}` inside an Arabic title is reordered by the
 * bidi algorithm into something nobody wrote. Isolating each variable keeps the sentence in order
 * whichever script it and the variable name are in. The default is left out here: the fill step
 * shows it where it is used.
 */
export function TemplateText({ text }: { text: string }) {
  return (
    <>
      {templateSegments(text).map((s, i) =>
        "ref" in s ? (
          <Bidi
            key={i}
            className={cn("rounded-sm bg-muted px-1 font-mono text-[0.85em] font-normal text-muted-foreground")}
          >
            {`{${s.ref.name}}`}
          </Bidi>
        ) : (
          <span key={i}>{s.literal}</span>
        ),
      )}
    </>
  );
}
