/**
 * The dashboard's own copy about YouTube Studio, under PR #83's rule: opening Studio's Stream tab
 * creates a public, auto-start broadcast on the key (PRD-18, Test 4 round 2). So anything this
 * app can do itself (delete, Edit to attach a key or set the privacy) points at the Broadcasts
 * page, and copy that does send the operator to Studio names the page to use and carries the
 * warning. The server and glossary copy follow the same rule (`glossary.test.ts`).
 */

/** #83's sentence, word for word, wherever copy sends the operator into Studio. */
export const STREAM_TAB_WARNING =
  "Opening Studio's Stream tab creates a public broadcast on that key; delete it on the Broadcasts page afterwards.";

/**
 * Where in Studio to make a broadcast when this app may not: Manage → Schedule stream, never the
 * Stream tab, with the warning in the same breath.
 */
export const SCHEDULE_IN_STUDIO = `Schedule it in YouTube Studio (Live Control Room, Manage tab, Schedule stream), with the privacy you want, and this app will follow it. ${STREAM_TAB_WARNING}`;

/** Spec 4.2, reworded to point at this app's own Delete and Edit. Under "Why?" on a leftover row. */
export const LEFTOVER_EXPLANATION =
  "On the key OBS pushes to, and this app did not make it — usually YouTube Studio made it when its Stream tab was opened. If it starts on its own it can air instead of yours. If it is not tonight's show, delete it on the Broadcasts page; if it is, Edit there sets its title and privacy.";

/** The empty list while YouTube refuses to let this app create broadcasts. */
export const RIDING_EMPTY = `YouTube will not let this app create broadcasts for this channel. ${SCHEDULE_IN_STUDIO}`;

/** The Broadcasts page while riding: editing is off here. */
export const RIDING_NO_EDIT = `YouTube will not let this channel change broadcasts, so editing is off. Make the change in YouTube Studio (Live Control Room, Manage tab) and this app will follow it. ${STREAM_TAB_WARNING}`;
