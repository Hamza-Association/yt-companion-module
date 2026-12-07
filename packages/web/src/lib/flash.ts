import { toast } from "sonner";

/**
 * Short outcomes ("Preset saved", a refusal) shown to everyone looking (spec 4.23). Each lasts
 * 3.2 s; a newer one replaces the older and gets its own full 3.2 s. Sonner's region is present
 * from the first render, so each one is announced politely.
 */
export const FLASH_MS = 3200;

export type FlashKind = "ok" | "err";

export function flash(message: string, kind: FlashKind = "ok"): void {
  toast.dismiss();
  if (kind === "err") toast.error(message, { duration: FLASH_MS });
  else toast.success(message, { duration: FLASH_MS });
}

/**
 * What the operator is told when the app could not reach YouTube at all. The server passes the
 * system's own words on ("getaddrinfo ENOTFOUND …"), which mean nothing to the person at the desk.
 */
export const NETWORK_SENTENCE =
  "YouTube could not be reached — usually a network or firewall problem on this computer, not a sign-in one. Try again in a moment.";

/** The message a failed request carries, for a flash or an inline error. */
export function messageOf(err: unknown): string {
  // By the code the server sent (ApiError carries it), so this holds wherever the error was made.
  if (err instanceof Error && (err as Error & { code?: unknown }).code === "NETWORK_ERROR") return NETWORK_SENTENCE;
  return err instanceof Error ? err.message : String(err);
}
