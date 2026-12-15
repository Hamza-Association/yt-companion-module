/**
 * "If OBS starts now, what airs?" — as one readout a Companion key can hold (PRD-18).
 *
 * Test 4 (2026-12-06) measured the failure this exists for. YouTube puts video on air only through
 * a broadcast bound to the key OBS pushes to. With nothing bound, OBS reports that it is streaming,
 * YouTube reports that it is receiving, and nothing is on air. Neither side shows an error. The
 * habit that "fixes" it, opening Studio's Stream tab, quietly makes a broadcast on the key with the
 * previous show's title and visibility. That can be public the moment the page loads.
 *
 * The answer is computed by the pure `listWhatWillAir` on the server, over broadcast lists the
 * background refresh already reads, so holding it on a key costs no extra quota. The words travel
 * with the state, the same way the ingestion and prepared readouts do. The Companion module is
 * bundled standalone and cannot import this glossary at runtime.
 */
import { z } from "zod";
import { isolate } from "./bidi.js";

/**
 * - `on-air`: a broadcast on the encoder's key is live now.
 * - `will-air`: exactly one upcoming broadcast is on that key with auto-start on.
 * - `contested`: more than one is, and YouTube rather than this app picks which airs.
 * - `nothing`: none is, so starting OBS airs nothing.
 * - `unknown`: the app cannot tell (no default key, or the lists were not read).
 */
export type AirState = "on-air" | "will-air" | "contested" | "nothing" | "unknown";

/**
 * A broadcast on the encoder's key that this app did not create: no ownership record names it.
 * Usually Studio's, made when its Stream tab was opened. Flagged, never deleted automatically.
 * Only the operator removes a broadcast the app did not make.
 */
export const airLeftoverSchema = z.object({
  id: z.string(),
  title: z.string(),
  privacyStatus: z.string().nullable(),
  /** Whether it starts on its own when OBS does, which is what makes it compete with ours. */
  autoStart: z.boolean(),
  /**
   * Its scheduled start, so the prepared readout can rank it against ours with the target's own
   * order (airOrder.ts). Optional: a snapshot saved before this field still parses.
   */
  scheduledStartTime: z.string().nullable().optional(),
});
export type AirLeftover = z.infer<typeof airLeftoverSchema>;

export const airSnapshotSchema = z.object({
  state: z.enum(["on-air", "will-air", "contested", "nothing", "unknown"]),
  /** The broadcast that is on air or will air. Null unless exactly one answers the question. */
  id: z.string().nullable(),
  title: z.string().nullable(),
  /**
   * Leftovers on the encoder's key, auto-start first. Null when the upcoming list was not read,
   * which happens while something is on air, because resolution stops at the live broadcast.
   */
  leftovers: z.array(airLeftoverSchema).nullable(),
  /**
   * With `will-air`: other auto-start broadcasts on the key that start later. The one named is
   * this app's and starts first, so it airs first and these stay for later (QA of #121, UX 2).
   * Optional: a snapshot saved before this field still parses.
   */
  later: z.array(z.object({ id: z.string().nullable(), title: z.string().nullable() })).optional(),
});
export type AirSnapshot = z.infer<typeof airSnapshotSchema>;

export interface AirTerm {
  /** Short enough for a Companion key. */
  label: string;
  /** One or two sentences an operator can act on. */
  meaning: string;
}

export const AIR_GLOSSARY: Record<AirState, AirTerm> = {
  "on-air": {
    label: "On air",
    meaning: "A broadcast on the encoder's key is live now.",
  },
  "will-air": {
    label: "Will air",
    meaning: "One broadcast is on the encoder's key with auto-start on. Starting OBS airs it.",
  },
  contested: {
    label: "Two could air",
    meaning:
      "Two or more broadcasts are on the encoder's key with auto-start on. YouTube picks which one airs. Delete the ones you are not using.",
  },
  nothing: {
    label: "Nothing will air",
    meaning:
      "No broadcast is on the encoder's key with auto-start on, so starting OBS now airs nothing. Prepare one first.",
  },
  unknown: {
    label: "Not known",
    meaning: "The app can't tell what would air: no default stream key is set, or the channel isn't read yet.",
  },
};

/** The readout with its words attached: what the dashboard state carries. */
export interface AirReadout extends AirSnapshot, AirTerm {
  /** When the channel was last read for it, so a surface can show its age; null if unknown. */
  refreshedAt: string | null;
}

export function describeAir(snapshot: AirSnapshot, refreshedAt: string | null = null): AirReadout {
  const term = AIR_GLOSSARY[snapshot.state];
  // One of ours airs first, others on the key later: said as information (QA of #121, UX 2).
  if (snapshot.state === "will-air" && snapshot.later && snapshot.later.length > 0) {
    const later = snapshot.later.map((b) => `\u201c${isolate(b.title ?? b.id ?? "a broadcast")}\u201d`).join(", ");
    return {
      ...snapshot,
      ...term,
      meaning: `\u201c${isolate(snapshot.title ?? snapshot.id ?? "")}\u201d airs first when OBS starts; ${later} ${snapshot.later.length === 1 ? "stays" : "stay"} for later.`,
      refreshedAt,
    };
  }
  return { ...snapshot, ...term, refreshedAt };
}
