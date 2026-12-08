import type { PreparedBroadcast } from "../api.js";
import { stamp, whenLabel } from "./broadcastList.js";

/**
 * The words of the "Made here" record (spec 4.7): the ownership record of what this app created,
 * read from the store for free. Removed entries stay listed, with their reason.
 */

const ISO_STAMP = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})\b/g;

/** A reason that quotes a raw timestamp reads it as a day and a 24-hour time instead. */
export function readableStamps(text: string): string {
  return text.replace(ISO_STAMP, (iso) => (Number.isNaN(Date.parse(iso)) ? iso : stamp(iso)));
}

/** One entry's status: removed and why, aired when, its scheduled start, or no start time. */
export function preparedStatus(record: PreparedBroadcast, now: number): string {
  if (record.retiredAt) return readableStamps(record.retiredReason ?? "Removed from YouTube.");
  if (record.airedAt) return `Aired ${stamp(record.airedAt)}`;
  return whenLabel(record.scheduledStartTime, now);
}

/** A removed broadcast's link no longer works, so there is nothing to copy. */
export function canCopyPrepared(record: PreparedBroadcast): boolean {
  return record.retiredAt === null;
}

/** An aired broadcast is a recording, and a removed one is gone: neither is offered for deletion. */
export function canDeletePrepared(record: PreparedBroadcast): boolean {
  return record.retiredAt === null && record.airedAt === null;
}
