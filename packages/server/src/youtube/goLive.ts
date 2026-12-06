/**
 * Prepare-and-go's decision (PRD-18): given what is on the channel, what one press should do.
 *
 * Only a broadcast bound to the key OBS pushes to, with auto-start on, airs when OBS starts (Test
 * 4, 2026-12-06). So a press makes sure exactly that holds, and nothing else:
 *
 * - **On air already**: nothing to prepare.
 * - **Reuse before create**: a broadcast this app made, still standing, bound to the key with
 *   auto-start on, is used as it is. That covers one prepared days ahead for a share link.
 * - **Otherwise insert** one from the preset (the route does that; this only says so).
 * - **Never public by accident.** If what could air is public and nothing asked for public, the
 *   answer is a refusal, and OBS is not started. Test 4's round 2 is the case: opening Studio
 *   made a public, auto-start broadcast on the key, and YouTube rather than this app picks which
 *   of two such broadcasts airs.
 *
 * Pure on purpose, like `listWhatWillAir`: the whole decision is pinned against recorded shapes,
 * with no client and no clock but the one passed in.
 */
import type { youtube_v3 } from "googleapis";
import { isolate, type AirLeftover, type PreparedBroadcast } from "@app/shared";
import { watchUrlFor } from "./prepare.js";

/**
 * How long a just-written ownership record is trusted when YouTube's list does not show its
 * broadcast yet. The list can lag an insert by seconds. Without this, a second press right after
 * the first finished would see "nothing of ours on the key" and make another broadcast. Past it,
 * a record the list does not show is gone, not lagging.
 */
export const FRESH_RECORD_MS = 10 * 60 * 1000;

export interface GoInput {
  active: youtube_v3.Schema$LiveBroadcast[];
  upcoming: youtube_v3.Schema$LiveBroadcast[];
  /** The key OBS pushes to: the press's, else its preset's, else the app default. */
  streamId: string;
  /** Every broadcast this app ever made: the only record of which ones are ours. */
  records: PreparedBroadcast[];
  /** Whether this press, or its preset, chose public. The app-wide default does not count. */
  askedPublic: boolean;
  nowMs: number;
}

export interface GoBroadcast {
  id: string;
  title: string;
  privacyStatus: string | null;
  watchUrl: string;
}

export type GoDecision =
  | { kind: "on-air"; broadcast: GoBroadcast }
  | { kind: "reuse"; broadcast: GoBroadcast; leftovers: AirLeftover[] }
  | { kind: "insert"; leftovers: AirLeftover[] }
  | { kind: "refuse"; reason: "public-leftover" | "public-unasked" | "contested" | "unbound-recent"; message: string };

export function decideGo(input: GoInput): GoDecision {
  const onKey = (b: youtube_v3.Schema$LiveBroadcast) => b.contentDetails?.boundStreamId === input.streamId;
  const autoStart = (b: youtube_v3.Schema$LiveBroadcast) => b.contentDetails?.enableAutoStart === true;

  const live = input.active.find(onKey);
  if (live) return { kind: "on-air", broadcast: fromResource(live) };

  // Only standing records count as ours. A record this app retired, or one that aired, whose
  // broadcast is still on the key is not one it will reuse, so it has to be checked like any other
  // broadcast competing for the key, or a public one would slip past both checks below.
  const standing = new Map(
    input.records.filter((r) => r.airedAt === null && r.retiredAt === null).map((r) => [r.id, r]),
  );

  // Not standing ours, on the key, and starting on its own when OBS does: these compete with ours.
  const leftovers: AirLeftover[] = input.upcoming
    .filter((b) => onKey(b) && autoStart(b) && !standing.has(b.id ?? ""))
    .map((b) => ({
      id: b.id ?? "",
      title: b.snippet?.title ?? b.id ?? "",
      privacyStatus: b.status?.privacyStatus ?? null,
      autoStart: true,
    }));
  const publicLeftover = leftovers.find((l) => l.privacyStatus === "public");
  if (publicLeftover && !input.askedPublic) {
    return {
      kind: "refuse",
      reason: "public-leftover",
      message: `Not going live: “${isolate(publicLeftover.title)}” is public, starts on its own, and is attached to the same key, and it is not a broadcast this app is using. YouTube decides which broadcast on a key airs, so starting OBS could put it on air publicly. Delete it on the Broadcasts page or make it private in Studio, then press again.`,
    };
  }

  const listed = input.upcoming
    .filter((b) => onKey(b) && autoStart(b) && standing.has(b.id ?? ""))
    .sort((a, b) => startKey(a).localeCompare(startKey(b)));
  // Every one of ours on the key can air, not only the soonest, so every one is checked. Public
  // is fine when public is what it was prepared as, or what this press asked for. It is not fine
  // when it turned public somewhere else after the app made it.
  for (const b of listed) {
    const record = standing.get(b.id!)!;
    if (b.status?.privacyStatus === "public" && !input.askedPublic && record.privacyStatus !== "public") {
      return {
        kind: "refuse",
        reason: "public-unasked",
        message: `Not going live: “${isolate(b.snippet?.title ?? b.id)}” is public on YouTube, but it was prepared as ${record.privacyStatus ?? "not public"} and this press did not ask for public. Change it back on the Broadcasts page, or choose public on the button, then press again.`,
      };
    }
  }
  // Two of ours both start when OBS does, and YouTube, not this app, picks which. Going ahead
  // would be a guess about which title airs, so the press says so instead.
  if (listed.length > 1) {
    return {
      kind: "refuse",
      reason: "contested",
      message: `Not going live: ${listed.length} broadcasts this app prepared are attached to the same key and start on their own: ${listed.map((b) => `“${isolate(b.snippet?.title ?? b.id)}”`).join(", ")}. YouTube decides which one airs. Delete the ones you are not using on the Broadcasts page, then press again.`,
    };
  }
  const candidate = listed[0];
  if (candidate) {
    const record = standing.get(candidate.id!)!;
    return { kind: "reuse", broadcast: { ...fromResource(candidate), watchUrl: record.watchUrl }, leftovers };
  }

  // The list may not show a broadcast made seconds ago, or may show it before it shows the bind.
  // Its record, written the moment the insert returned and again once the bind landed, says it
  // exists and is on the key. Listed on a *different* key is not lag: it was moved, and will not
  // air from this one.
  const listedById = new Map([...input.active, ...input.upcoming].map((b) => [b.id, b]));
  const fresh = [...standing.values()]
    .filter((r) => {
      if (r.streamId !== input.streamId || input.nowMs - Date.parse(r.createdAt) >= FRESH_RECORD_MS) return false;
      const shown = listedById.get(r.id);
      return !shown || !shown.contentDetails?.boundStreamId;
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (fresh) {
    return {
      kind: "reuse",
      broadcast: { id: fresh.id, title: fresh.title, privacyStatus: fresh.privacyStatus, watchUrl: fresh.watchUrl },
      leftovers,
    };
  }

  // A press whose bind failed left a broadcast on the channel with a link and no key. Inserting
  // again would put a second link out there, which is the duplicate the prepare warning tells the
  // operator not to make. It needs binding or deleting first.
  const unbound = [...standing.values()].find(
    (r) => r.streamId === null && input.nowMs - Date.parse(r.createdAt) < FRESH_RECORD_MS,
  );
  if (unbound) {
    return {
      kind: "refuse",
      reason: "unbound-recent",
      message: `Not going live: “${isolate(unbound.title)}”, made a few minutes ago, is not attached to the key. Pressing again would make a second one. Delete it on the Broadcasts page, or attach its key there, then press again.`,
    };
  }

  return { kind: "insert", leftovers };
}

function fromResource(b: youtube_v3.Schema$LiveBroadcast): GoBroadcast {
  return {
    id: b.id!,
    title: b.snippet?.title ?? b.id!,
    privacyStatus: b.status?.privacyStatus ?? null,
    watchUrl: watchUrlFor(b.id!),
  };
}

/** Soonest first; a broadcast with no scheduled start sorts last. */
function startKey(b: youtube_v3.Schema$LiveBroadcast): string {
  return b.snippet?.scheduledStartTime ?? "￿";
}
