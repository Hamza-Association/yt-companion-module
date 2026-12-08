/**
 * The numeric environment settings, read and checked. Apart from config.ts because config.ts
 * loads `.env` when it is imported, and the dev server (scripts/dev-fake-youtube.mjs) must read
 * the same validated values without pulling real credentials into its process.
 */

/**
 * A count or a duration that only means something above zero. Anything else falls back to the
 * default and says so, rather than being honoured: `REFRESH_INTERVAL_SECONDS=0` (or a negative
 * number, which a timer treats the same way) made the poll loop reschedule itself with no delay
 * and spend the day's YouTube quota in minutes, and a threshold or budget of zero is never what
 * the person who typed it meant.
 *
 * Digits only: `parseInt` read `1.5`, `15s` and `1e5` as 1, 15 and 1, a value nobody typed. And
 * `max` caps what a timer can actually wait — see {@link MAX_TIMER_SECONDS}.
 */
export function positiveInt(name: string, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (parsed > max) {
    console.warn(`[config] ${name}=${raw} is more than the largest allowed (${max}) — using the default (${fallback})`);
    return fallback;
  }
  if (parsed > 0) return parsed;
  console.warn(`[config] ${name}=${raw} is not a positive whole number — using the default (${fallback})`);
  return fallback;
}

/**
 * The longest interval, in whole seconds, a timer can wait. `setTimeout` holds a signed 32-bit
 * millisecond count, and anything past 2^31-1 ms fires after 1 ms instead — so a very long poll
 * interval became a loop with no pause that spent the day's quota.
 */
export const MAX_TIMER_SECONDS = Math.floor(2 ** 31 / 1000);

/** `REFRESH_INTERVAL_SECONDS`, checked, in milliseconds. Default 60 s. */
export function refreshIntervalMsFromEnv(): number {
  return positiveInt("REFRESH_INTERVAL_SECONDS", 60, MAX_TIMER_SECONDS) * 1000;
}
