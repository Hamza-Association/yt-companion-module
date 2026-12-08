/**
 * The stream key (YouTube's `cdn.ingestionInfo.streamName`) is a credential: whoever has it can
 * push video onto the channel. It never leaves the server. What the dashboard shows to tell two
 * similarly named keys apart is this hint: the last four characters, as `…mnop`.
 */

/** Keys shorter than this get no hint: four characters of them would be a real share of the key. */
const MIN_KEY_LENGTH_FOR_HINT = 12;

/** `…` plus the key's last four characters, or null when there is no key or it is too short. */
export function keyHint(streamKey: string | null | undefined): string | null {
  const key = (streamKey ?? "").trim();
  if (key.length < MIN_KEY_LENGTH_FOR_HINT) return null;
  return `…${key.slice(-4)}`;
}
