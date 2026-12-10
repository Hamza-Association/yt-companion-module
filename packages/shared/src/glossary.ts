import type {
  HealthStatus,
  LiveEligibility,
  LiveEligibilityMode,
  TargetConflict,
} from "./schema.js";

/**
 * Canonical user-facing vocabulary — the single source of truth for state names and their
 * plain-language meaning (PRD-07 §2, issue 021). Every surface that names a health state — the
 * dashboard rail, the health explainer, the operator guide — draws its copy from here instead of
 * re-writing it, so "degraded" reads the same everywhere and can never drift.
 *
 * This module is the health-state slice of that glossary. Keep the `meaning` text in lockstep with
 * the guide's health table (packages/server/public/guide/api.html, "Feedback endpoints" →
 * GET /api/feedback/health); the guide is static HTML and can't import this at runtime, so the
 * two are aligned by hand and this map is the authority.
 */

/** Which affordance a degraded/offline/auth_error state routes the operator to for a fix. */
export type HealthRemedy = "none" | "retrying" | "firewall" | "reconnect";

export interface HealthTerm {
  /** The display name shown on the rail and in the guide (e.g. "Offline"). */
  label: string;
  /** One plain-language sentence: what this state means, in the operator's terms. */
  meaning: string;
  /** The Companion key colour this state lights, named for the guide table. */
  keyColor: "Green" | "Yellow" | "Grey" | "Red";
  /** How the operator resolves it: self-heals, retries, or links to a specific panel. */
  remedy: HealthRemedy;
}

/**
 * The broadcast-state slice of the glossary: what the operator's stream is doing right now.
 * Distinct from health (can we reach YouTube) — a healthy app can be idle, an offline app was
 * last seen live. Every surface that names this state — the dashboard tally, the Companion "On Air"
 * feedback, the guide — draws from {@link describeBroadcastState} so "On Air" never drifts back to
 * "on air" / "Standby" / "Live" the way it did before issue 021.
 */
export interface BroadcastState {
  /** Display name for the current state ("On Air", "Idle"). */
  label: string;
  /** Short uppercase tally badge ("LIVE", "IDLE"). */
  badge: string;
}

/** The status flags the dashboard already holds, narrowed to what names the broadcast state. */
export interface BroadcastStatusFlags {
  isLive: boolean;
  noTarget: boolean;
}

/** Canonical broadcast-state names, keyed for anywhere that can't call the resolver at runtime. */
export const BROADCAST_STATE = {
  live: { label: "On Air", badge: "LIVE" },
  idle: { label: "Idle", badge: "IDLE" },
} as const satisfies Record<string, BroadcastState>;

/** Resolve the canonical broadcast state from the cached status flags (issue 021). */
export function describeBroadcastState(status: BroadcastStatusFlags): BroadcastState {
  return status.isLive ? BROADCAST_STATE.live : BROADCAST_STATE.idle;
}

/**
 * Said wherever copy sends an operator into YouTube Studio by a way that can pass through its
 * Stream tab: opening that tab creates a public, auto-start broadcast on the encoder's key (PRD-18,
 * Test 4 round 2). Creating a stream key, ending a broadcast, binding a key and scheduling all go
 * through Live Control Room, which YouTube's help does not say avoids the tab. The cleanup it
 * names works in riding mode too: Studio's Content page deletes a video without the Stream tab
 * (YouTube Help, "Replace or delete your video").
 */
export const STREAM_TAB_WARNING =
  "Opening Studio's Stream tab creates a public broadcast on the encoder's key; delete it afterwards, on the Broadcasts page or in YouTube Studio under Content.";

/**
 * The same warning for riding mode, where YouTube may refuse this app's deletes as well as its
 * creates (its errors page lists two of the three riding reasons on liveBroadcasts.delete), so the
 * only cleanup named is Studio's Content page.
 */
export const STREAM_TAB_WARNING_RIDING =
  "Opening Studio's Stream tab creates a public broadcast on the encoder's key; make it private or delete it afterwards in YouTube Studio under Content.";

/**
 * The action slice of the glossary: the operator actions PRD-07 §2 (#10) enumerates — apply a
 * preset, update metadata, toggle privacy, undo, and the two refreshes the guide is careful to
 * keep apart. `endpoint` is the POST route Companion and the dashboard fire; `refreshLists` is a
 * client-side re-fetch of the picker lists, not a POST, so its endpoint is null. Naming both here
 * is what stops "Refresh from YouTube" / "Refresh cache" / "Refresh" drifting across surfaces.
 */
export interface ActionTerm {
  label: string;
  endpoint: string | null;
}

export const ACTION_GLOSSARY = {
  applyPreset: { label: "Apply preset", endpoint: "/api/action/preset" },
  update: { label: "Update live metadata", endpoint: "/api/action/update" },
  privacyToggle: { label: "Toggle privacy", endpoint: "/api/action/privacy" },
  undo: { label: "Undo last change", endpoint: "/api/action/undo" },
  refreshState: { label: "Refresh from YouTube", endpoint: "/api/action/refresh" },
  refreshLists: { label: "Refresh lists", endpoint: null },
} as const satisfies Record<string, ActionTerm>;

export const HEALTH_GLOSSARY: Record<HealthStatus, HealthTerm> = {
  ok: {
    label: "Healthy",
    meaning: "Reaching YouTube normally — actions and background polling are working.",
    keyColor: "Green",
    remedy: "none",
  },
  degraded: {
    label: "Degraded",
    meaning: "A recent call failed and the app is retrying. This usually clears on the next poll.",
    keyColor: "Yellow",
    remedy: "retrying",
  },
  offline: {
    label: "Offline",
    meaning:
      "Can't reach YouTube at the network layer — a firewall, DNS, or dropped internet, not a sign-in problem.",
    keyColor: "Grey",
    remedy: "firewall",
  },
  auth_error: {
    label: "Auth error",
    meaning:
      "The saved YouTube sign-in stopped working. No retry will fix it — reconnect to resume actions and status.",
    keyColor: "Red",
    remedy: "reconnect",
  },
};

/**
 * The target-conflict slice of the glossary: the app is reaching YouTube fine, but the broadcast
 * it edits may not be the one that airs. Deliberately not a health state — health answers "can we
 * reach YouTube", this answers "are we pointed at the right thing", and folding the two together
 * would make a perfectly-connected app read as broken.
 *
 * `label` names the state; the specific counts and titles ride on the conflict's own `message`,
 * because those are per-channel facts the server discovers rather than fixed vocabulary.
 */
export interface TargetConflictTerm {
  label: string;
  /** What the operator does about it, in one sentence. */
  remedy: string;
}

export const TARGET_CONFLICT_GLOSSARY: Record<TargetConflict["code"], TargetConflictTerm> = {
  SHARED_STREAM_KEY: {
    // The fallback only: the server words the heading with the real count and whose key it is
    // (the conflict's `heading`), so this one names no number.
    label: "Broadcasts share a stream key",
    remedy: "Delete the ones you are not starting, then re-check.",
  },
  MULTIPLE_UPCOMING: {
    label: "More than one broadcast is waiting",
    // One sentence for both modes: the banner that shows it does not know the mode, and riding
    // mode may refuse this app's deletes (two of the three riding reasons are listed on
    // liveBroadcasts.delete).
    remedy: "Delete the extra ones on the Broadcasts page (or, while riding along, in YouTube Studio under Content), then re-check.",
  },
  TARGET_DRIFT: {
    label: "The broadcast being edited changed on its own",
    remedy: "Close Studio's Stream tab, delete the broadcast it made on the Broadcasts page (or, while riding along, in YouTube Studio under Content), then re-check.",
  },
  PINNED_TARGET_GONE: {
    label: "The broadcast you pinned no longer exists",
    remedy: "Pick another broadcast to edit, or choose automatically.",
  },
};

/**
 * The ingestion slice of the glossary: is video actually arriving at YouTube right now?
 * (PRD-16 §3, issue 059.)
 *
 * This is the readout that replaces the single most common mid-show Studio trip — "is it stuck on
 * preparing?" — and it is deliberately its own vocabulary rather than a health state. Health
 * answers "can this app reach YouTube"; this answers "can YouTube see the encoder". The two are
 * independent in both directions: a perfectly healthy app watches a stream nothing is arriving on,
 * and an app that has lost its own connection says nothing at all about what OBS is pushing.
 *
 * It is also not the embedded player (issue 065). That is the audience's delayed view; this is the
 * live signal, and conflating them is how an operator concludes the stream is fine because a
 * twenty-second-old frame is still playing.
 */
export type IngestionState = "receiving" | "problems" | "no-data" | "unknown";

export interface IngestionTerm {
  /** Display name for the state ("Receiving video"). */
  label: string;
  /** One plain-language sentence: what YouTube is seeing, in the operator's terms. */
  meaning: string;
  /** The Companion key colour this state lights, named for the guide table. */
  keyColor: "Green" | "Yellow" | "Grey" | "Red";
  /** What the operator does about it, in one sentence. */
  remedy: string;
}

export const INGESTION_GLOSSARY: Record<IngestionState, IngestionTerm> = {
  receiving: {
    label: "Receiving video",
    meaning: "YouTube is getting video on this key.",
    keyColor: "Green",
    remedy: "Nothing to do.",
  },
  problems: {
    label: "Arriving with problems",
    meaning: "Video is arriving, but with problems: bitrate, frame rate or a dropped connection.",
    keyColor: "Yellow",
    remedy: "Check the encoder's bitrate and network. Viewers may see buffering.",
  },
  "no-data": {
    label: "Nothing arriving",
    meaning: "No video is arriving on this key.",
    keyColor: "Red",
    remedy: "Start the encoder, and check it streams to this key.",
  },
  unknown: {
    label: "Not known",
    meaning: "YouTube hasn't said what it sees on this key yet.",
    keyColor: "Grey",
    remedy: "Re-check. If it stays, check that OBS is sending.",
  },
};

/** The raw ingestion fields, exactly as `liveStreams.list` reports them. */
export interface IngestionStatusFields {
  /** `status.streamStatus`: active | created | error | inactive | ready. */
  streamStatus: string | null;
  /** `status.healthStatus.status`: good | ok | bad | noData. */
  healthStatus: string | null;
}

/**
 * Resolves the canonical ingestion state from YouTube's two raw fields, and hands back the copy
 * for it so a surface needs one call rather than a classify-then-look-up pair.
 *
 * Pure and total: an unrecognised value from either field resolves to `unknown` rather than being
 * quietly bucketed into a state that reads as an answer. YouTube has changed this vocabulary
 * before, and "we do not know" is the only honest thing to print when it does.
 */
export function describeIngestion(
  fields: IngestionStatusFields,
): IngestionTerm & { state: IngestionState } {
  const state = ingestionState(fields);
  return { state, ...INGESTION_GLOSSARY[state] };
}

function ingestionState({ streamStatus, healthStatus }: IngestionStatusFields): IngestionState {
  // An explicit ingestion error outranks whatever health last said: `healthStatus` can still read
  // `good` from before the encoder fell over, and reporting that would be worse than saying
  // nothing.
  if (streamStatus === "error") return "problems";
  if (streamStatus === "active") {
    // `active` is the primary signal — data is arriving — so an absent or unrecognised health
    // reading downgrades the detail, not the answer.
    if (healthStatus === "bad") return "problems";
    // Contradictory, and YouTube does report it in the seconds after the encoder stops: the
    // stream is still marked active while no data is coming in. The absence of data is the fact
    // the operator needs.
    if (healthStatus === "noData") return "no-data";
    if (healthStatus === "good" || healthStatus === "ok" || healthStatus === null) return "receiving";
    return "unknown";
  }
  // Every other state YouTube defines means the same thing to an operator: the key exists and
  // nothing is coming in on it. Why it is idle (never used, previously used, waiting) is detail
  // the panel can show from the raw values; it is not a different answer.
  if (streamStatus === "ready" || streamStatus === "inactive" || streamStatus === "created") {
    return "no-data";
  }
  return "unknown";
}

/**
 * The target slice of the glossary: what an edit is about to land on.
 *
 * This exists to kill "persistent container" [retired] (issue 066). YouTube stopped auto-creating those
 * default containers on 2020-09-01 and deleted the ones that existed, so on any channel enabled
 * for live since then the phrase named nothing — while the app was in fact editing the next
 * upcoming broadcast. Copy that misnames the target is worse than none: an operator who believes
 * edits land on a permanent container has no reason to check which broadcast is actually next.
 *
 * Distinct from {@link BROADCAST_STATE}, which names what the stream is *doing*. This names the
 * *resource* being written, which is the question "will my title land on the right thing?".
 * Distinct again from the dashboard's Target readout, which names how the target was *chosen*
 * (pinned by the operator, or picked automatically).
 */
export type TargetKind = "live" | "upcoming" | "none";

export interface TargetTerm {
  /** Display name for the resource an edit lands on ("The next upcoming broadcast"). */
  label: string;
  /** One plain-language sentence: which broadcast, and why that one. */
  meaning: string;
}

export const TARGET_GLOSSARY: Record<TargetKind, TargetTerm> = {
  live: {
    label: "The broadcast on air",
    meaning: "Edits go to the broadcast on air.",
  },
  upcoming: {
    label: "The next upcoming broadcast",
    meaning: "Nothing is on air, so edits go to the next broadcast: the one you chose, or the app's pick.",
  },
  none: {
    label: "No broadcast",
    meaning: "Nothing is on air or scheduled, so there is nothing to edit. Prepare a broadcast on Schedule, or go live.",
  },
};

/** Resolve what an edit would land on from the cached status flags (issue 066). */
export function describeTarget(
  status: BroadcastStatusFlags,
): TargetTerm & { kind: TargetKind } {
  const kind: TargetKind = status.noTarget ? "none" : status.isLive ? "live" : "upcoming";
  return { kind, ...TARGET_GLOSSARY[kind] };
}

/**
 * How the app arrived at the broadcast the next write will land on (issue 076).
 *
 * `describeTarget` above answers *what kind of thing* is being edited. This answers the question a
 * Companion key actually needs: **was the target known, or inferred?** On air it is known — the
 * encoder feeds exactly one broadcast, so resolution stops there. Idle, it is either the operator's
 * pin or a ranking heuristic run over whatever upcoming broadcasts happen to exist, and the write
 * lands on a broadcast nobody named. The dashboard shows that evidence; the surface showed none of
 * it, and a press looked identical either way.
 */
export type TargetState = "live" | "pinned" | "guessed" | "unknown" | "none";

export interface TargetStateTerm {
  /** Display name for the state, short enough for a key. */
  label: string;
  /** One plain-language sentence: how this target was chosen, and how much to trust it. */
  meaning: string;
}

export const TARGET_STATE_GLOSSARY: Record<TargetState, TargetStateTerm> = {
  live: {
    label: "On air",
    meaning: "A broadcast is on air, so edits go to it.",
  },
  pinned: {
    label: "Pinned",
    meaning: "You chose the broadcast edits go to.",
  },
  guessed: {
    label: "Best guess",
    meaning:
      "Edits go to the broadcast the app thinks is next. It may not be the one you start. Choose it on the Broadcasts page to be sure.",
  },
  unknown: {
    label: "Not known yet",
    meaning: "The app hasn't read the channel yet. Wait before pressing anything that changes YouTube.",
  },
  none: {
    label: "No broadcast",
    meaning: "Nothing is on air or upcoming, so there is nothing to edit.",
  },
};

/** The status fields that decide how the target was chosen. */
export interface TargetStateStatus extends BroadcastStatusFlags {
  title: string | null;
  broadcastId: string | null;
}

/**
 * The target readout carried on every state push (issue 076).
 *
 * Resolved here and pushed already-classified, for the same reason the ingestion and prepared
 * readouts are: one of the consumers is the Companion module, which is bundled standalone and
 * cannot import this package at runtime. A classifier it kept its own copy of would drift the
 * first time these rules were corrected — and these rules are the ones that decide where a write
 * lands.
 */
export interface TargetReadout extends TargetStateTerm {
  state: TargetState;
  /** Title of the broadcast the next write would hit, or null when there is none. */
  title: string | null;
}

/**
 * Resolves how the current target was chosen, from state the app already holds — so it costs no
 * YouTube quota.
 *
 * `pinned` requires the pin to be the broadcast that actually resolved. A pin naming a broadcast
 * that is gone leaves the write landing on the automatic fallback (`PINNED_TARGET_GONE` in
 * `resolveTarget`), and reporting that as `pinned` would tell the operator their answer is still
 * in force while the app quietly went back to guessing.
 */
export function describeTargetState(
  status: TargetStateStatus,
  pin: { id: string } | null | undefined,
): TargetReadout {
  const state = resolveTargetState(status, pin);
  return {
    state,
    ...TARGET_STATE_GLOSSARY[state],
    title: state === "none" || state === "unknown" ? null : (status.title ?? null),
  };
}

function resolveTargetState(
  status: TargetStateStatus,
  pin: { id: string } | null | undefined,
): TargetState {
  if (status.noTarget) return "none";
  if (status.isLive) return "live";
  // Idle with no broadcast resolved is not a guess — it is the state before the first refresh
  // lands (or after a cache written by an older version). Calling it `guessed` would put a
  // standing pin under "you have not pinned anything" for as long as it took to read YouTube,
  // and would name a target with no title to name.
  if (!status.broadcastId) return "unknown";
  if (pin?.id === status.broadcastId) return "pinned";
  return "guessed";
}

/**
 * The live-eligibility slice of the glossary: whether this app is driving the broadcast or riding
 * along with one somebody else made (PRD-16 §6, issue 061).
 *
 * Worded to put the refusal where it belongs. YouTube blocks broadcast creation on channels it
 * considers ineligible, and an operator reading "can't create a broadcast" with no subject
 * reasonably concludes the app is broken and goes looking for a setting to fix — there isn't one.
 * So every sentence here names YouTube, and says plainly what still works.
 */
export interface LiveEligibilityTerm {
  /** Display name for the mode, shown on the connection card. */
  label: string;
  /** One plain-language sentence: what this mode means for the operator. */
  meaning: string;
  /** What the operator does about it — empty when there is nothing to do. */
  remedy: string;
}

export const LIVE_ELIGIBILITY_GLOSSARY: Record<LiveEligibilityMode, LiveEligibilityTerm> = {
  unknown: {
    label: "Not yet known",
    meaning: "The app hasn't created a broadcast on this channel yet.",
    remedy: "Prepare one to find out.",
  },
  driving: {
    label: "Creating broadcasts",
    meaning: "YouTube lets this app create broadcasts on this channel.",
    remedy: "",
  },
  riding: {
    label: "Riding along",
    meaning: "YouTube won't let this channel create broadcasts. That is YouTube's choice, not a sign-in fault.",
    remedy:
      // Riding mode may also refuse this app's edits and deletes (YouTube lists two of the three
      // riding reasons on liveBroadcasts.update and .delete too), so the cleanup here is Studio's
      // Content page, not the Broadcasts page.
      `Schedule the broadcast in YouTube Studio (Live Control Room, Manage tab, Schedule stream) with the privacy you want. ${STREAM_TAB_WARNING_RIDING} Everything else here still works.`,
  },
};

/** Whether broadcast creation and scheduling may be offered at all (issue 061). */
export function canCreateBroadcasts(eligibility: LiveEligibility): boolean {
  return eligibility.mode !== "riding";
}

/**
 * The prepared-broadcast slice of the glossary: is tonight's broadcast made, and will the encoder
 * actually reach it? (PRD-16 §2, issue 063.)
 *
 * Four states, because fewer would hide the ones that matter. "Prepared" and "nothing prepared" are
 * the obvious pair; the third — prepared but not bound — is the half-finished preparation issue
 * 062 deliberately leaves on the channel when the bind fails after the insert. That broadcast has
 * a public link the audience may already hold, and nothing the encoder pushes will ever arrive on
 * it. Folding it into "prepared" would light a green key over exactly the fault the operator has
 * until the show starts to fix.
 */
export type PreparedState = "prepared" | "nextAfter" | "otherKey" | "notEncoderKey" | "airsFirst" | "unbound" | "none";

export interface PreparedTerm {
  /** Display name for the state ("Prepared and bound"). */
  label: string;
  /** One plain-language sentence: what has and has not been done, in the operator's terms. */
  meaning: string;
  /** The Companion key colour this state lights, named for the guide table. */
  keyColor: "Green" | "Yellow" | "Grey" | "Red";
  /** What the operator does about it, in one sentence. */
  remedy: string;
}

export const PREPARED_GLOSSARY: Record<PreparedState, PreparedTerm> = {
  prepared: {
    label: "Prepared and bound",
    meaning: "The next broadcast this app prepared is ready, with its title and link, bound to the stream key it was prepared for.",
    keyColor: "Green",
    remedy: "Nothing to do. Start the encoder when it is time.",
  },
  // Bound, but not to the key the press asked for. Compared with the key it was prepared for, not
  // the default stream key: a broadcast made on purpose for the Vertical key is prepared.
  otherKey: {
    label: "Prepared, on another key",
    meaning: "The next broadcast this app prepared has its title and link, but it is bound to a different stream key from the one it was prepared for, so the encoder meant for it may not reach it.",
    keyColor: "Yellow",
    remedy: "Check its key with Edit on the Broadcasts page and set the one the encoder uses.",
  },
  // Bound to the key it was made for, but that is not the default stream key: starting the
  // encoder on its key does not air it (tester report 4, item 3). Fine for a second encoder on
  // purpose, which is why the remedy offers that before the fix.
  notEncoderKey: {
    label: "Prepared, not on the encoder's key",
    meaning:
      "The next broadcast this app prepared is bound to another key than the encoder's (the default stream key in Settings), so starting the encoder on its key does not air it.",
    keyColor: "Yellow",
    remedy:
      "If a second encoder streams to its key, nothing to do. If not, set the encoder's key with Edit on the Broadcasts page.",
  },
  // As notEncoderKey, and the air readout names the broadcast that does air: the words carry its
  // title (summarizePrepared fills it in), so this generic sentence is what the guide shows.
  airsFirst: {
    label: "Prepared, another airs first",
    meaning:
      "Another broadcast airs first when the encoder starts: it is on the encoder's key, and the next broadcast this app prepared is on another key than the encoder's.",
    keyColor: "Yellow",
    remedy:
      "Check which one should air. Set the prepared one to the encoder's key with Edit on the Broadcasts page, or delete the other on the Broadcasts page if it is not the show.",
  },
  // On the encoder's key, with an earlier broadcast on that key named by the air readout. YouTube
  // airs the soonest on a shared key (sharedKeyPolicy "soonest"), so a prayer at 10 behind a
  // lecture at 9 is the owner's normal evening, not a fault: green.
  nextAfter: {
    label: "Prepared, next after another",
    meaning:
      "Another broadcast on the encoder's key airs first when the encoder starts. The next broadcast this app prepared airs after it, at a later start.",
    keyColor: "Green",
    remedy: "Nothing to do if that order is right. Start the encoder for each show when it is time.",
  },
  unbound: {
    label: "Prepared, not bound",
    meaning: "The broadcast and its link exist, but it has no stream key, so nothing the encoder sends reaches it.",
    keyColor: "Yellow",
    // Edit makes the same bind call, so when YouTube refused the bind (or refuses this channel's
    // live requests: riding along) Edit is refused the same way and Studio is the route.
    remedy: `Set its key with Edit on the Broadcasts page. If YouTube refused the key or this app is riding along, set it in YouTube Studio instead (Live Control Room, Manage tab, then this broadcast). ${STREAM_TAB_WARNING} Or delete it on the Broadcasts page and prepare again. Don't prepare a second one: that makes two links.`,
  },
  none: {
    label: "Nothing prepared",
    meaning: "No broadcast is prepared for the next show.",
    keyColor: "Grey",
    remedy: "Prepare one on the Schedule page, or carry on: the app also follows a broadcast made elsewhere.",
  },
};
