import { LIVE_ELIGIBILITY_GLOSSARY, TARGET_GLOSSARY } from "@app/shared";

import { scrubSecrets } from "./secrets.js";

/** Error codes from PRD §7. Action endpoints always return HTTP 200 with these in the body. */
export type ErrorCode =
  | "NO_TARGET_FOUND"
  | "YOUTUBE_AUTH_ERROR"
  | "YOUTUBE_QUOTA_EXCEEDED"
  | "RATE_LIMITED"
  | "FILL_NOT_SHOWN"
  | "INVALID_PRESET"
  | "MISSING_TEMPLATE_VARS"
  | "BUSY_TRY_AGAIN"
  | "NO_UNDO_AVAILABLE"
  | "TARGET_CHANGED"
  | "UNDO_TARGET_CHANGED"
  | "UNDO_CHANGED"
  | "PUBLIC_NEEDS_NAMED_TARGET"
  | "NOT_ON_AIR"
  | "SERVICE_DISABLED"
  | "YOUTUBE_ERROR"
  | "NETWORK_ERROR"
  | "INVALID_REQUEST"
  | "OAUTH_FAILED"
  | "OAUTH_NO_REFRESH_TOKEN"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "INVALID_CREDENTIALS"
  | "TOO_MANY_ATTEMPTS"
  | "INVITE_INVALID"
  | "BROADCAST_WRITE_UNSAFE"
  | "LIVE_NOT_ELIGIBLE"
  | "BROADCAST_LIMIT_REACHED"
  | "BROADCAST_STATE_LOCKED"
  | "CONFIRMATION_REQUIRED"
  | "GO_REFUSED"
  | "UPDATE_UNSUPPORTED"
  | "NO_UPDATE_STAGED"
  | "UPDATE_CHECK_FAILED"
  | "SERVER_ERROR";

const DEFAULT_MESSAGES: Record<ErrorCode, string> = {
  // Worded once, in the glossary. The old text named a "persistent container" [retired] — a resource
  // YouTube stopped creating on 2020-09-01 and deleted, so the error sent the operator looking
  // for a thing that cannot exist instead of at the real cause: nothing is scheduled (issue 066).
  NO_TARGET_FOUND: TARGET_GLOSSARY.none.meaning,
  YOUTUBE_AUTH_ERROR: "YouTube API rejected the request due to token issues",
  // Says when it comes back and what still works, since "try again later" left the operator
  // pressing again all evening (caveats audit, 2026-12-15).
  YOUTUBE_QUOTA_EXCEEDED:
    "YouTube's daily quota for this app is used up, so YouTube refused this. It resets at midnight Pacific time; until then, edit the broadcast under Content in YouTube Studio.",
  // YouTube limiting how fast the app may call it, which passes on its own: its own code, so a key
  // or a log filter does not read it as the day's quota (caveat rules, 2026-12-15).
  RATE_LIMITED:
    "YouTube is limiting how fast this app can make changes, so it refused this one. Wait a minute, then press again.",
  // A Request fill key with nothing to show the request: no dashboard open, no phone push set up
  // (caveat rules, 2026-12-15). Says both ways to fix it.
  FILL_NOT_SHOWN:
    "Nothing would show this fill request: no dashboard is open on screen (a window closed to the tray or a tab in the background does not count) and phone push is not set up. Open the dashboard, or set up phone push in Settings → Notifications, then press again.",
  INVALID_PRESET: "Preset not found",
  MISSING_TEMPLATE_VARS: "One or more template variables are unresolved and have no fallback",
  // Raised before the press joins the queue: one change is running and another already waits.
  BUSY_TRY_AGAIN: "Busy: one change is running and another is waiting. Nothing was sent. Press again in a moment.",
  NO_UNDO_AVAILABLE: "Nothing to undo",
  // The caller said which broadcast it meant (`expectTargetId`) and the fresh resolution before
  // the write named another, so nothing was written (review item 2). Worded for the dashboard,
  // which shows it as it is: the operator looks at the new target and presses again if it is
  // right.
  TARGET_CHANGED: "The target changed — check and press again.",

  // The undo point belongs to a broadcast that is no longer the target. Refused rather than
  // applied to whatever resolves now: the point holds that broadcast's privacy, and a show's
  // "public" written onto a private test broadcast is exactly what must never happen.
  UNDO_TARGET_CHANGED: "Undo was for a broadcast that is no longer the target — nothing changed",
  // The caller said which undo point it showed (`expectUndoAt`) and the point is now another: a
  // press that landed in between replaced it. Undoing that press instead could put a show back to
  // public with nobody asked, so nothing is written; the operator looks again and presses again.
  UNDO_CHANGED: "Undo now points at a newer change — check what it would undo and press again.",
  // A press that named no broadcast (Companion's) would make one public while nothing is on air,
  // and the target is only the app's guess: not pinned, not the one prepared here. The whole press
  // is refused, so nothing of it lands. Read on a Companion key, so short and says what to do.
  PUBLIC_NEEDS_NAMED_TARGET:
    "Not made public: nothing is on air and no broadcast is chosen. Choose one on Broadcasts, or go live first.",
  // A preset press Companion sent with "Only when on air" that would not update the broadcast on
  // air: it would create one, or update another. The runner words the full refusal, naming what
  // the press would have done (eighth review of #121).
  NOT_ON_AIR: "Not on air: this press only updates the broadcast on air. Nothing was sent.",
  // Neutral on who switched it off: the dashboard and Companion both have the switch (tester
  // report 4, item 17).
  SERVICE_DISABLED: "The API is switched off. Switch it back on from the dashboard or Companion.",
  YOUTUBE_ERROR: "YouTube API request failed",
  NETWORK_ERROR:
    "Could not reach YouTube — likely a firewall or network problem, not a login problem",
  INVALID_REQUEST: "Invalid request payload",
  OAUTH_FAILED: "The YouTube sign-in flow did not complete",
  OAUTH_NO_REFRESH_TOKEN:
    "Google returned no refresh token — revoke the app at myaccount.google.com/permissions and reconnect",
  UNAUTHENTICATED: "Sign in to continue",
  // Distinct from UNAUTHENTICATED on purpose: the caller is known, and signing in again as the
  // same person would change nothing (issue 045).
  FORBIDDEN: "Your account cannot do that — ask an admin",
  // Deliberately says nothing about which half was wrong — see routes/auth.ts.
  INVALID_CREDENTIALS: "Incorrect username or password",
  TOO_MANY_ATTEMPTS: "Too many sign-in attempts — try again later",
  // The invite link is unknown, spent or past its expiry. The three are not distinguished to the
  // caller by code, only by message: all three mean "ask an admin for a new link" (issue 046).
  INVITE_INVALID: "That invite link cannot be used — ask an admin for a new one",
  // Raised before the write leaves the process, never by YouTube: the update body had lost a
  // field the fetched broadcast had, and sending it would have deleted that field (issue 056).
  BROADCAST_WRITE_UNSAFE:
    "Refused to write the broadcast — the update would have deleted fields it should have preserved",
  // YouTube refusing the channel, not the app failing and not the sign-in expiring (issue 061).
  // Named as YouTube's decision because the operator's first instinct on any refusal here is to
  // reconnect, and reconnecting the same channel changes nothing.
  LIVE_NOT_ELIGIBLE: LIVE_ELIGIBILITY_GLOSSARY.riding.meaning,
  // The channel already holds as many live and scheduled broadcasts as YouTube allows (issue
  // 064). It is a 403 with a permission-shaped reason like every other refusal here, and before
  // it was named it read as a login problem — so the operator reconnected an account that was
  // never the trouble, while the one thing that fixes it went unsaid.
  BROADCAST_LIMIT_REACHED:
    "YouTube will not create another broadcast — the channel already holds as many live and " +
    "scheduled ones as it allows. Delete the broadcasts you are not going to use, then try again.",
  // YouTube will not change this part of a broadcast in the state it is in — the contentDetails
  // flags and the ingestion key, once an encoder has bound (issue 070). Named apart from
  // YOUTUBE_AUTH_ERROR because `liveBroadcastBindingNotAllowed` is a 403 with a permission-shaped
  // reason, and read as one it sends the operator to reconnect an account that was never the
  // trouble. It is a state, and the operator's next step is about the broadcast, not the login.
  BROADCAST_STATE_LOCKED:
    "YouTube will not change how this broadcast is set up in the state it is in — an encoder has " +
    "already bound to it. Stop the encoder, or change the fields that stay editable.",
  // The act is destructive and outward-facing, and the request did not say it was meant (issue
  // 064). The refusal carries the confirmation text itself, so a caller that is not the dashboard
  // can still put the same question to a person.
  CONFIRMATION_REQUIRED: "This needs to be confirmed before it is done",
  // Prepare-and-go would not start OBS (PRD-18): something public could air, and nothing asked
  // for public. Never a fault; the message names the broadcast and what to change.
  GO_REFUSED: "Not going live: starting OBS now could air something public that nothing asked to be public",
  // The update routes (spec 5.9). Worded for the operator, because these reach the update notice
  // as they are.
  UPDATE_UNSUPPORTED: "This version of the app does not update itself.",
  NO_UPDATE_STAGED: "There is no downloaded update to install. Check for updates first.",
  UPDATE_CHECK_FAILED: "Could not check for updates. You are still on the current version; try again later.",
  SERVER_ERROR: "The server could not complete the request",
};

/**
 * RATE_LIMITED for a read nobody pressed (the background refresh): the same limit, without telling
 * anyone to press again (QA of #124, note 4).
 */
export const RATE_LIMITED_READ =
  "YouTube is limiting how fast this app can call it, so it refused a read of the channel. The app reads again on its own in a minute.";

export class AppError extends Error {
  readonly code: ErrorCode;
  /**
   * YouTube's own refusal reason, carried through the mapping so a caller can still tell *which*
   * refusal this was (issue 061).
   *
   * Needed because every YouTube call in this repo maps its error at the call site — by the time
   * the poll loop sees a failure, the Gaxios body it came from is gone. The eligibility reasons
   * are the one case where the code alone is not enough: they are recorded verbatim as the
   * evidence for putting a channel in riding mode, and inventing a reason from the code would
   * defeat the point of detecting rather than guessing.
   */
  readonly reason?: string;
  /**
   * Every entry of YouTube's `errors[]` (reason and location), carried for the same reason as
   * `reason`: a caller that has to tell refusals apart after the call site mapped the error (the
   * category retry, PRD-18) has nothing else to read. Empty when the error did not come from
   * YouTube.
   */
  readonly youtubeErrors: ReadonlyArray<YouTubeErrorDetail>;
  /**
   * The HTTP status YouTube answered with, or null when there was no answer (a dropped
   * connection) or the error is the app's own. Carried for the same reason as `youtubeErrors`:
   * whether a refusal will repeat (prepare's warnings) turns on 429 against 400, and both map to
   * YOUTUBE_ERROR.
   */
  readonly status: number | null;
  constructor(
    code: ErrorCode,
    message?: string,
    opts?: { reason?: string; youtubeErrors?: ReadonlyArray<YouTubeErrorDetail>; status?: number | null },
  ) {
    super(message ?? DEFAULT_MESSAGES[code]);
    this.name = "AppError";
    this.code = code;
    this.reason = opts?.reason;
    this.youtubeErrors = opts?.youtubeErrors ?? [];
    this.status = opts?.status ?? null;
  }
}

/** One entry of a YouTube error body's `errors[]`. */
export interface YouTubeErrorDetail {
  reason: string;
  location: string | null;
}

export interface ErrorBody {
  success: false;
  error: { code: ErrorCode; message: string };
}

export function toErrorBody(err: unknown): ErrorBody {
  if (err instanceof AppError) {
    return { success: false, error: { code: err.code, message: scrubSecrets(err.message) } };
  }
  // Scrubbed because this branch is the one that carries text this repo did not write: a message
  // from googleapis or from Node, which can quote the request it failed on — credentials and all
  // (issue 067).
  const message = scrubSecrets(err instanceof Error ? err.message : String(err));
  return { success: false, error: { code: "YOUTUBE_ERROR", message } };
}
