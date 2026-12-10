/**
 * Whether a press may make a broadcast public (the owner's rule, after #85 and #87).
 *
 * On air the target is exact: the encoder feeds one broadcast, and making it public is the
 * operator's "go public a little after going live". Off air the target may be inference: the
 * stale filter, then a ranking among broadcasts nobody named. A public preset, the privacy key or
 * an Undo landing on such a guess can make a stray test broadcast public. So off air, a press that
 * names no broadcast (Companion's: no `expectTargetId`) makes public only a broadcast the operator
 * named some other way: the one pinned on Broadcasts, or the one prepared here.
 *
 * The dashboard names its broadcast on every press (`expectTargetId`), so this never applies to it.
 */
import { AUTO_START_MINT_MS, sharedKeyPolicyOf, summarizePrepared, tieWindowMs } from "@app/shared";
import type { PreparedBroadcast, TargetPin } from "../storage/schema.js";
import type { BroadcastResource, MetadataPayload } from "./resolve.js";
import { AppError } from "./errors.js";

/**
 * How the broadcast a press resolved to was chosen:
 * - `on-air`: live, from the active list (`isLive`). Exact. A broadcast in testing is listed as
 *   upcoming, so it is not this.
 * - `pinned`: the pin on the Broadcasts page, and the pin is that broadcast (a pin whose broadcast
 *   is gone makes resolveTarget fall back to a guess, which is not this).
 * - `prepared`: the broadcast the prepared readout names (`summarizePrepared`): made by this app on
 *   Schedule or by prepare-and-go, still standing, next due — and not yet past its start (by more
 *   than the auto-start mint's five minutes). Past it, the readout still names a broadcast that
 *   never aired, and that is how a "TEST delete me" due at 18:00 became the target at 18:30 next to
 *   the 21:00 show. A test left behind is exactly the broadcast a stray public press must not
 *   reach, so once overdue it takes a pin. In riding mode the app makes none, so only on-air and
 *   pinned remain.
 * - `inferred`: none of these. The app ranked the upcoming broadcasts and picked one.
 */
export type TargetNaming = "on-air" | "pinned" | "prepared" | "inferred";

export function namedBy(
  target: {
    id: string;
    isLive: boolean;
    /**
     * The start YouTube reports for it now (the press's fresh GET). Studio can move a start after
     * the app recorded it, and "past its start" is about the broadcast as it is. Absent: the
     * recorded start is all there is.
     */
    scheduledStartTime?: string | null;
  },
  state: {
    targetPin: TargetPin | null;
    preparedBroadcasts: PreparedBroadcast[];
    defaults?: { defaultStreamBoundId: string | null; tieWindowMinutes?: number; sharedKeyPolicy?: string } | null;
    /**
     * The ids YouTube reports with auto-start off, as the target was ranked with them: the press's
     * own fresh list, else the cache's `autoStartOff`. Without them a set-aside broadcast could
     * stay the readout's while the target moved on, and count as "prepared" for a public press.
     */
    autoStartOff?: Iterable<string> | null;
  },
  nowMs: number,
): TargetNaming {
  if (target.isLive) return "on-air";
  if (state.targetPin?.id === target.id) return "pinned";
  // Ranked with the default key, the tie window and the shared-key policy as the target and the
  // Prepared readout rank. Under `soonest` a lecture 20 minutes late is the readout's broadcast
  // ahead of a prayer due in 10 on its key, and past its start, so it still takes a pin.
  const readout = summarizePrepared(
    state.preparedBroadcasts,
    nowMs,
    state.defaults?.defaultStreamBoundId ?? null,
    tieWindowMs(state.defaults),
    sharedKeyPolicyOf(state.defaults),
    state.autoStartOff,
  );
  const start = target.scheduledStartTime !== undefined ? target.scheduledStartTime : readout.scheduledStartTime;
  if (readout.id === target.id && !pastStart(start, nowMs)) return "prepared";
  return "inferred";
}

/**
 * Past its start by the auto-start mint's window or more. An undated record is not past anything:
 * the prepare route always dates one, so only a hand-edited store has none.
 */
function pastStart(scheduledStartTime: string | null, nowMs: number): boolean {
  const start = Date.parse(scheduledStartTime ?? "");
  return !Number.isNaN(start) && nowMs - start >= PAST_START_MS;
}

/** The auto-start mint's window: a show starting about now is not yet past its start. */
const PAST_START_MS = AUTO_START_MINT_MS;

/**
 * True when writing `payload` onto `current` makes it public: the payload sets public and the
 * broadcast, as the fresh GET read it, is not public already. Every undo point carries the
 * broadcast's privacy and a public preset always carries public, so the payload alone would refuse
 * a title fix's Undo on a broadcast that was public all along. A privacy the GET did not report
 * counts as not public.
 */
export function makesPublic(payload: MetadataPayload, current: BroadcastResource): boolean {
  return payload.privacyStatus === "public" && current.status?.privacyStatus !== "public";
}

/** The refusal, worded once in errors.ts. The whole press is refused, so nothing of it lands. */
export function publicNeedsNamedTarget(): AppError {
  return new AppError("PUBLIC_NEEDS_NAMED_TARGET");
}

export const PUBLIC_NEEDS_NAMED_TARGET_MESSAGE = publicNeedsNamedTarget().message;
