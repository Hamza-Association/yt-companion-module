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
import { summarizePrepared } from "@app/shared";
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
 *   Schedule or by prepare-and-go, still standing, next due. In riding mode the app makes none, so
 *   only on-air and pinned remain.
 * - `inferred`: none of these. The app ranked the upcoming broadcasts and picked one.
 */
export type TargetNaming = "on-air" | "pinned" | "prepared" | "inferred";

export function namedBy(
  target: { id: string; isLive: boolean },
  state: { targetPin: TargetPin | null; preparedBroadcasts: PreparedBroadcast[] },
  nowMs: number,
): TargetNaming {
  if (target.isLive) return "on-air";
  if (state.targetPin?.id === target.id) return "pinned";
  if (summarizePrepared(state.preparedBroadcasts, nowMs).id === target.id) return "prepared";
  return "inferred";
}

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
