/**
 * A partial update, applied: every field present in `patch` replaces the current value, and every
 * field absent keeps it. That second half is the point — a field the caller never mentioned is not
 * theirs to overwrite, so a stale copy of it can never be written back.
 *
 * Returns the merged record and, apart from it, only the fields whose value actually moved: a
 * field resent unchanged is not a change, and the audit trail should not record it as one.
 *
 * For flat records of primitive values, which is what the config routes hold.
 */
export function applyPatch<T extends object>(
  current: T,
  patch: Partial<T>,
): { next: T; changed: Partial<T> } {
  const next = { ...current };
  const changed: Partial<T> = {};
  for (const key of Object.keys(patch) as Array<keyof T>) {
    const value = patch[key];
    // An optional field parsed from JSON is absent, never undefined; skipped all the same, so an
    // explicit undefined cannot blank what it was never meant to touch.
    if (value === undefined || Object.is(current[key], value)) continue;
    next[key] = value as T[keyof T];
    changed[key] = value;
  }
  return { next, changed };
}
