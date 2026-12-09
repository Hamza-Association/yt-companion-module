import type { DeleteAftermath } from "../../lib/broadcastList.js";

/**
 * What a delete left to say (`deleteAftermath`): the cleared pin, and the server's warning when the
 * deletion landed on YouTube but the app's own bookkeeping after it did not.
 */
export function DeleteAftermathNote({ aftermath }: { aftermath: DeleteAftermath | null }) {
  if (!aftermath) return null;
  return (
    <>
      {aftermath.line && <p className="text-sm font-medium">{aftermath.line}</p>}
      {aftermath.warning && <p className="text-sm break-words text-destructive">{aftermath.warning}</p>}
    </>
  );
}

/**
 * The shared delete warning (`deleteConfirmation().warning`), word for word, with the link that
 * stops working set on a line of its own: run into the sentence after it, a long watch URL reads as
 * part of that sentence.
 */
export function DeleteWarning({ text, url }: { text: string; url: string | null | undefined }) {
  const at = url ? text.indexOf(url) : -1;
  if (!url || at < 0) return <>{text}</>;
  return (
    <>
      <span className="block">{text.slice(0, at).trimEnd()}</span>
      <span className="my-1 block font-mono text-xs break-all text-foreground">{url}</span>
      <span className="block">{text.slice(at + url.length).trim()}</span>
    </>
  );
}
