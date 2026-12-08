import { z } from "zod";
import { privacyStatusSchema } from "../storage/schema.js";

/**
 * Request fields with short messages, for the bodies Companion sends (#73 review): the action
 * routes, fill-request, service, prepare and prepare-and-go.
 *
 * Companion shows `error.message` as it stands, in its log and on button-sized variables, and
 * zod 4's own wording ("Invalid input: expected string, received undefined") is long and does not
 * say which field. These name the field and say what it takes, through zod 4's per-schema `error`
 * parameter. Deliberately not a global error map: every other body keeps zod's wording.
 */

/** Text that must be sent and not be empty. */
export function requiredText(field: string) {
  return z
    .string({
      error: (iss) => (iss.input === undefined ? `${field} is required.` : `${field} must be text.`),
    })
    .min(1, { error: `${field} is required.` });
}

/** Text that may be left out, but must not be empty when sent. */
export function nonEmptyText(field: string) {
  return z.string({ error: `${field} must be text.` }).min(1, { error: `${field} must not be empty.` });
}

/** Text that may be anything, the empty string included. */
export function text(field: string) {
  return z.string({ error: `${field} must be text.` });
}

/** One of YouTube's three privacy values. */
export function privacy(field: string) {
  return z.enum(privacyStatusSchema.options, {
    error: `${field} must be public, unlisted or private.`,
  });
}

/** Values for a preset's `{name}` template variables. */
export function templateVars() {
  return z.record(z.string(), z.string({ error: "Each var must be text." }), {
    error: "vars must be an object of names to text.",
  });
}
