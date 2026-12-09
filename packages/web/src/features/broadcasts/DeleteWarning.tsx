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
