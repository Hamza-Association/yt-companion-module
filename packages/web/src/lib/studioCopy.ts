import type { LiveEligibility } from "@app/shared";

/**
 * The dashboard's own copy about YouTube Studio, under PR #83's rule: opening Studio's Stream tab
 * creates a public, auto-start broadcast on the key (PRD-18, Test 4 round 2). So anything this
 * app can do itself (delete, Edit to attach a key or set the privacy) points at the Broadcasts
 * page, and copy that does send the operator to Studio names a page that is not the Stream tab
 * (Content) or carries the warning. The server and shared copy follow the same rule, guarded by
 * #83's `studioGuard.test.ts`; this file's guard is `studioCopy.test.ts`.
 *
 * Every Studio sentence here is riding-mode copy, and riding mode can refuse this app's edits and
 * deletes too (`changesRefused`). So the cleanup it names is Studio's Content page, which deletes
 * a video or makes it private without the Stream tab — #83's riding wording, word for word.
 */

/** #83's riding warning, word for word. */
export const STREAM_TAB_WARNING =
  "Opening Studio's Stream tab creates a public broadcast on the encoder's key; if it is not the one you want, make it private or delete it in YouTube Studio under Content.";

/**
 * Where in Studio to make a broadcast when this app may not: Manage → Schedule stream, never the
 * Stream tab, with the warning in the same breath.
 */
export const SCHEDULE_IN_STUDIO = `Schedule it in YouTube Studio (Live Control Room, Manage tab, Schedule stream), with the privacy you want, and this app will follow it. ${STREAM_TAB_WARNING}`;

/**
 * Whether YouTube refuses this app's Edit and Delete as well as creating broadcasts. YouTube's live
 * errors page lists `insufficientLivePermissions` and `liveStreamingNotEnabled` on
 * liveBroadcasts.insert, .update and .delete, but `livePermissionBlocked` on insert alone. A riding
 * channel with no reason recorded, or one this app does not know, is locked too: offering Delete
 * only for YouTube to refuse it is the worse mistake.
 */
export function changesRefused(eligibility: LiveEligibility): boolean {
  return eligibility.mode === "riding" && eligibility.reason !== "livePermissionBlocked";
}

/** Beside a locked Edit or Delete: why, and where it can be done instead. */
export const CHANGES_REFUSED_REASON =
  "YouTube will not let this channel change or delete broadcasts. Make it private or delete it in YouTube Studio under Content.";

/** The Broadcasts page while YouTube refuses this channel's edits and deletes. */
export const CHANGES_REFUSED_NOTE =
  "YouTube will not let this channel change or delete broadcasts, so Edit and Delete are off here. To take one off the channel, make it private or delete it in YouTube Studio under Content; this app follows what Studio does.";

/** The Broadcasts page while riding for a reason that still allows edits and deletes. */
export const RIDING_CAN_CHANGE =
  "YouTube will not let this channel create broadcasts, but it still lets this app edit and delete them.";

/** Spec 4.2, reworded to point at this app's own Delete and Edit where YouTube allows them. Under "Why?" on a leftover row. */
export function leftoverExplanation(refused: boolean): string {
  const what =
    "On the key OBS pushes to, and this app did not make it — usually YouTube Studio made it when its Stream tab was opened. If it starts on its own it can air instead of yours.";
  return refused
    ? `${what} If it is not tonight's show, make it private or delete it in YouTube Studio under Content: YouTube will not let this app change or delete it.`
    : `${what} If it is not tonight's show, delete it on the Broadcasts page; if it is, Edit there sets its title and privacy.`;
}

/** Under a target conflict whose remedy is a delete, while YouTube refuses this app's deletes. */
export const STRAYS_IN_STUDIO =
  "YouTube will not let this channel delete broadcasts from this app, so make the strays private or delete them in YouTube Studio under Content.";

/** The empty list while YouTube refuses to let this app create broadcasts. */
export const RIDING_EMPTY = `YouTube will not let this app create broadcasts for this channel. ${SCHEDULE_IN_STUDIO}`;
