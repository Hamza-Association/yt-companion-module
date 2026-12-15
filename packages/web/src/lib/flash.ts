import { toast } from "sonner";

/**
 * Short outcomes ("Preset saved", a refusal) shown to everyone looking (spec 4.23). Each lasts
 * 3.2 s; a newer one replaces the older and gets its own full 3.2 s. Sonner's region is present
 * from the first render, so each one is announced politely. Only the last flash is replaced: a
 * toast with its own life, such as a Companion fill request with Open, stays (review of #114).
 */
export const FLASH_MS = 3200;

export type FlashKind = "ok" | "err" | "warn";

/**
 * How long a warning stays: one the operator must act on before going live (a broadcast that is
 * not on the OBS key), so longer than a plain outcome (tenth review of #121).
 */
export const WARN_MS = 12_000;

let lastFlash: string | number | undefined;

export function flash(message: string, kind: FlashKind = "ok"): void {
  if (lastFlash !== undefined) toast.dismiss(lastFlash);
  lastFlash =
    kind === "err"
      ? toast.error(message, { duration: FLASH_MS })
      : kind === "warn"
        ? // Rich colours for warnings only: amber from the theme (components/ui/sonner.tsx), so it
          // never reads as a plain success (QA of #121, bug 3).
          toast.warning(message, { duration: WARN_MS, richColors: true })
        : toast.success(message, { duration: FLASH_MS });
}

/**
 * What the operator is told when the app could not reach YouTube at all. The server passes the
 * system's own words on ("getaddrinfo ENOTFOUND …"), which mean nothing to the person at the desk.
 */
export const NETWORK_SENTENCE =
  "Can't reach YouTube. Usually a network or firewall problem, not a sign-in one. Try again in a moment.";

/** The message a failed request carries, for a flash or an inline error. */
export function messageOf(err: unknown): string {
  // By the code the server sent (ApiError carries it), so this holds wherever the error was made.
  if (err instanceof Error && (err as Error & { code?: unknown }).code === "NETWORK_ERROR") return NETWORK_SENTENCE;
  return err instanceof Error ? err.message : String(err);
}
