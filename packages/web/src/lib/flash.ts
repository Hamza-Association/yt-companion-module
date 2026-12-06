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

/** The message a failed request carries, for a flash or an inline error. */
export function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
