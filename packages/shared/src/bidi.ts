/**
 * Wraps text that carries its own direction, such as a broadcast title or a key name (often
 * Arabic on this channel), in U+2068 FIRST STRONG ISOLATE … U+2069 POP DIRECTIONAL ISOLATE.
 *
 * Without the isolate, an RTL title embedded in an English sentence pulls the neighbouring quotes
 * and punctuation onto its side when the message renders: `“صلاة العشاء”,` reads with the comma
 * and a quote in the wrong place. The isolate makes the title one unit to the sentence around it,
 * whatever its direction. Put it inside the quotes: `“${isolate(title)}”`.
 */
export function isolate(text: string | null | undefined): string {
  return `⁨${text ?? ""}⁩`;
}
