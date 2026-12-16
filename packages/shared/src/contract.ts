import type {
  HealthStatus,
  IngestionSnapshot,
  LiveEligibility,
  PrivacyStatus,
  TargetConflict,
  TargetPin,
} from "./schema.js";
import type { IngestionState, TargetReadout } from "./glossary.js";
import type { PreparedReadout } from "./prepared.js";
import type { AirReadout, AirSnapshot } from "./air.js";
import type { PressReadout } from "./presetPress.js";

/**
 * HTTP/DTO contract types — the response shapes the server produces and the web app consumes.
 * These are not persisted, so they are plain types rather than zod schemas; they live here (not
 * duplicated in `web/src/api.ts`) so the two sides can never drift. Server modules that build
 * these responses import the matching type from here.
 */

/** How a template variable got its value (PRD §4). */
export type VarSource = "provided" | "default" | "fallback";

export interface ResolvedVar {
  name: string;
  /** The value used, or null when the field fell back and the variable had none. */
  value: string | null;
  source: VarSource;
}

/** Result of a preset action, as the client reads it off `/api/dashboard/action/preset`. */
export interface PresetActionResult {
  success: boolean;
  resolvedVars?: ResolvedVar[];
  /** The press landed, but the preset's description could not be built, so the broadcast kept its own. */
  warning?: string;
  /** What the press did: which broadcast it updated or created, with its watch link. */
  press?: PressOutcome;
  error?: { code: string; message: string };
}

/**
 * What a preset press did (presetPress.ts): `updated` an existing broadcast or `created` a new one,
 * starting now. Companion and the fill page say it with the title and the link.
 */
export interface PressOutcome {
  action: "updated" | "created";
  id: string;
  title: string | null;
  /** The public watch link. */
  url: string;
  /** For an update: the title the broadcast had before, when the server knew it (QA of #121, UX 6). */
  was?: string | null;
  /** For an update: its start had passed, and the same write moved it to now. */
  movedStart?: boolean;
  /**
   * It landed on a broadcast other than the target (another key's show, or one created beside it),
   * so Undo, which acts on the target, cannot take it back.
   */
  offTarget?: boolean;
}

/** An assignable YouTube video category (PRD §3.2 category picker). */
export interface Category {
  id: string;
  title: string;
}

/** A channel live stream (ingestion key) used to validate a preset's stream binding. */
export interface StreamInfo {
  id: string;
  title: string;
  /**
   * The last four characters of the stream key, as `…mnop`, to tell similarly named streams apart;
   * null when there is no key or it is too short to hint at safely (see `keyHint`). The key itself
   * is a credential and is never sent.
   */
  keyHint: string | null;
}

/** The cached, Companion-facing status view of the current broadcast. */
export interface FeedbackStatus {
  /**
   * The broadcast this status is about, or null when the channel has none. Carried so a surface
   * can link to the video it is describing (issue 065) rather than inferring one from a title.
   */
  broadcastId: string | null;
  title: string | null;
  privacyStatus: string | null;
  isLive: boolean;
  noTarget: boolean;
}

/**
 * One ingestion reading, with the classification already applied (issue 059).
 *
 * The resolved state travels on the wire rather than being derived per surface, because one of
 * those surfaces is the Companion module — it is bundled standalone and cannot import this
 * package at runtime, so a classifier it had to keep its own copy of would be a copy that drifts.
 */
export interface IngestionReadout extends IngestionSnapshot {
  state: IngestionState;
  /** Display name for the state, from the shared glossary ("Receiving video"). */
  label: string;
  /** One plain-language sentence about what YouTube is seeing. */
  meaning: string;
  /** What the operator does about it, in one sentence. */
  remedy: string;
}

/**
 * The answer `GET /api/dashboard/ingestion` gives (issue 059). Exactly one of `readout` and
 * `unavailable` is set: there is a reading, or there is a sentence saying why there is not.
 * "No key bound" and "no credentials" are ordinary states of this app, not errors, and returning
 * a 4xx for them would put a red banner on a correctly-configured install that simply has not
 * been told which key OBS pushes to yet.
 */
/** Which key "Signal in" reads, and why that one (see DashboardState.signalKey). */
export interface SignalKey {
  streamId: string;
  /** `target`: the target broadcast's bound key. `default`: the default stream key in Settings. */
  source: "target" | "default";
}

export interface IngestionReport {
  readout: IngestionReadout | null;
  /** Why there is nothing to report, in words the operator can act on. Null when there is. */
  unavailable: string | null;
  /** Cost-weighted quota this request actually spent — 0 when it never reached YouTube. */
  quotaUnits: number;
}

/** Health snapshot for Companion feedback endpoints. */
export interface HealthFeedback {
  status: HealthStatus;
  authenticated: boolean;
  message: string | null;
}

/** Cost-weighted YouTube quota snapshot surfaced to the dashboard (PRD quota warnings). */
export interface QuotaSnapshot {
  /** PT calendar day the counter is for (YYYY-MM-DD). */
  date: string;
  used: number;
  limit: number;
  remaining: number;
}

/**
 * A pending "operator, fill this preset" request, raised by a Companion key (which has no
 * keyboard) and answered by whichever open dashboard claims it first — that dashboard pops the
 * fill popup for the preset. Single-slot with a short server-side TTL: unclaimed requests expire
 * rather than popping hours later.
 */
export interface FillRequest {
  /** Server-assigned id — the claim token. */
  id: string;
  presetId: string;
  /** ISO-8601 timestamp of the key press. */
  requestedAt: string;
}

/** How long a fill request lasts from its key press. The server expires it then; a dashboard
 *  with pop-ups off keeps its notice up no longer than that. */
export const FILL_REQUEST_TTL_MS = 30_000;

/**
 * How long the server counts a visible dashboard's event stream as one that shows a fill request
 * ({@link FILL_STREAM_LEASE_MS}), and how often the page opens a new one to stay counted
 * ({@link FILL_STREAM_RENEW_MS}). An event stream answers nothing back, so one whose network died
 * looks open until TCP gives up; the socket has its pong for this. The lease leaves room for one
 * renewal to be lost.
 */
export const FILL_STREAM_RENEW_MS = 20_000;
export const FILL_STREAM_LEASE_MS = 50_000;

/** The full operational state pushed to the dashboard, the SSE stream, and outbound webhooks. */
export interface DashboardState {
  status: FeedbackStatus;
  activePresetId: string | null;
  /**
   * Short button label: the active preset's slug, its title when the slug is unset (its id only
   * when both are blank), or "Custom" when no preset is active (PRD §5.4). A button binds this
   * instead of `status.title`; an Arabic slug or title still draws as boxes as key text, so the
   * label image is the way to show one.
   */
  displayLabel: string;
  /**
   * Base64 PNG (no data-URI prefix) of `displayLabel`, and of the full `status.title`,
   * rendered with an Arabic-capable font so a button can show either as an image — sidestepping
   * Companion's tofu boxes entirely. null when there is no text to draw or rendering is
   * unavailable. A button typically toggles between the two (slug fits; full title may not).
   */
  slugPng: string | null;
  titlePng: string | null;
  /**
   * Base64 PNG of the title the next preset press updates (`nextPress.title`), drawn as `titlePng`
   * is; null for a create, a press that does nothing, or no title. Companion's `press_text` carries
   * no title, since an Arabic one comes out unshaped as key text (fifteenth review of #121, item 4).
   */
  pressTitlePng: string | null;
  health: HealthStatus;
  healthMessage: string | null;
  lastRefreshedAt: string | null;
  busy: boolean;
  quota: QuotaSnapshot;
  /**
   * What Undo would revert, or null when pressing it would be refused: nothing to undo, or the
   * change was made to a broadcast that is no longer the target (undo only lands there).
   * `label` is the title it would put back.
   *
   * `privacy` is the privacy the undo point will write, so the dashboard can say before the press
   * that undoing makes the broadcast public (review item 4). Null only when the undo point
   * captured none, in which case undo leaves privacy alone. Named even when it equals the cached
   * current privacy: the cache can be stale, so whether undo changes anything is the dashboard's
   * call, not a null that would also mean "none captured".
   */
  undo: {
    label: string | null;
    capturedAt: string;
    privacy: PrivacyStatus | null;
    /** The title the change being undone gave the target, when the point recorded it. */
    targetTitle?: string | null;
    /**
     * A preset press landed on another broadcast after this point was saved. Undo still reverts
     * the change above on the target; this press cannot be undone here. Absent or null otherwise.
     */
    elsewhere?: { id: string; title: string | null } | null;
  } | null;
  /** Master API switch — false means the middleware is making no YouTube calls (PRD kill-switch). */
  apiEnabled: boolean;
  /** Unclaimed fill request from a Companion key, or null. Rides the same push as everything else. */
  fillRequest: FillRequest | null;
  /**
   * Set when the broadcast we edit may not be the one that airs — a stray upcoming event, two
   * broadcasts sharing a stream key, or the target changing under us. Independent of `health`:
   * this is "pointed at the wrong thing", not "cannot reach YouTube".
   */
  targetConflict: TargetConflict | null;
  /**
   * The broadcast the operator pinned as the edit target, or null when resolution is inferring
   * it. Surfaced so the dashboard can say which broadcast actions will land on rather than
   * leaving it implicit.
   */
  targetPin: TargetPin | null;
  /**
   * How the target was chosen — on air, pinned, guessed, or nothing at all (issue 076) — and the
   * title of the broadcast the next write would hit.
   *
   * Distinct from `targetConflict`, which fires only when the app can see evidence that the guess
   * might be wrong. This says how the pick was made *whether or not* anything looks wrong, which
   * is the answer a Companion key needs before a press: `targetPin` alone does not give it, since
   * a pin can be standing while resolution has fallen back to inference.
   */
  target: TargetReadout;
  /**
   * What YouTube is seeing on the signal key (`signalKey`), or null when nothing has been read —
   * no key is set, the switch is off, or the app has been idle and deliberately spent nothing
   * (issue 059). `checkedAt` is what makes a stale reading safe to show: an old answer labelled
   * as old is useful, an old answer presented as current is the reason Studio gets opened.
   */
  ingestion: IngestionReadout | null;
  /**
   * The one key "Signal in" asks YouTube about, on the poll loop and on Check now alike: the key
   * the target broadcast is bound to, or the default stream key from Settings when the target has
   * none (or there is no target). Null when neither exists. A surface names this key rather than
   * saying "the default stream key", which was wrong whenever the target was on another key.
   */
  signalKey: SignalKey | null;
  /**
   * Riding mode, carried on the same push as everything else so the dashboard can disable
   * creation and say why without a second fetch (issue 061). Not secret — it says what YouTube
   * allows this channel to do, and the operator is the one who needs to know.
   */
  liveEligibility: LiveEligibility;
  /**
   * Whether a broadcast is prepared for the show ahead, and whether the encoder will reach it
   * (issue 063). Derived from the ownership record, so it costs nothing and rides this push
   * rather than being fetched — which is what lets a Companion key hold the answer without
   * polling, and what keeps that key honest when the broadcast was prepared from the dashboard
   * instead of the deck.
   */
  prepared: PreparedReadout;
  /**
   * If OBS starts now, what airs: on air, will air, contested, nothing, or not known. Also lists
   * the broadcasts on the encoder's key that this app did not create (PRD-18). Computed from the
   * broadcast lists the background refresh already reads, so it costs no extra quota. Null until
   * the first refresh has read the channel, and while the API switch is off.
   */
  air: AirReadout | null;
  /**
   * A title is waiting to land (the "armed" latch): a preset or ad-hoc update was applied while
   * nothing was on air, and the app will re-apply it to the broadcast that goes live. True for as
   * long as the latch would still replay (six hours from the apply), not only the first 30
   * minutes in which the server probes fast for it, and never while the API switch is off or
   * something is already on air.
   *
   * Pushed so the dashboard can tell an operator who is about to go live that nothing will air
   * (spec 5.6, trigger 3) — the latch otherwise lived only inside the server.
   */
  armed: boolean;
  /**
   * What the armed latch will apply, so the dashboard can show it with a Disarm (tester report 4,
   * item 2): the title and privacy written while idle, the broadcast they were written to, and the
   * key the replay waits on. The replay lands on a *different* broadcast that goes live on that
   * key (the one written to already carries the title). Null whenever `armed` is false.
   */
  latch: {
    title: string | null;
    /** The privacy the replay sends: never public, which it leaves out (see `publicLeft`). */
    privacyStatus: PrivacyStatus | null;
    /**
     * The change was public, and the replay leaves that out: the broadcast YouTube starts instead
     * gets the title but keeps its own privacy. Absent from an app before the caveats audit.
     */
    publicLeft?: boolean;
    targetId: string;
    /** That broadcast's title when the app holds it (the target, or one it prepared); else null. */
    targetTitle: string | null;
    /** The stream key a broadcast must go live on to receive it; null when unknown (no replay). */
    streamId: string | null;
    capturedAt: string;
  } | null;
  /**
   * A short fingerprint of the preset list. It moves whenever a preset is added, edited or
   * removed, so a client keeping its own copy (Companion's preset dropdowns) knows to read
   * `GET /api/dashboard/presets` again. Opaque: compare it, never parse it.
   */
  presetsVersion: string;
  /**
   * The pinned broadcast was deleted a moment ago, so edits now go to the broadcast the app picks
   * (LIV-10). The delete clears the pin, so `PINNED_TARGET_GONE` never fires for it; this is how
   * every tab hears it, not only the one that pressed Delete. Null once a broadcast is pinned or
   * automatic is chosen, after about ten minutes, or once the target moves on its own.
   */
  pinGone: PinGoneReadout | null;
  /**
   * What the next preset press will do (presetPress.ts): update the broadcast named, create a new
   * one starting now, or nothing (`none`, with the reason: paused, not known, the channel cannot
   * create here, or no key to create with). Computed from the lists the background refresh already
   * read, with the same function the press decides with, so it costs no quota.
   */
  nextPress: PressReadout;
  /**
   * The same, for each preset by id, read with that preset's own keys (shared `pressSpecOf`): its
   * stream key, else the default key; any key for a Keep preset. What the dashboard and the fill
   * page expect when they press that preset, so they expect what the server decides.
   */
  presetPress: Record<string, PressReadout>;
  /**
   * The newest broadcast a preset press created that has not aired or gone, or null. Undo cannot
   * take a create back, so the dashboard says to delete it on the Broadcasts page instead (QA of
   * #121, UX 7). Optional: a server from before sends none.
   */
  lastPressCreated?: { id: string; title: string | null } | null;
}

/** The deleted pinned broadcast (see DashboardState.pinGone). `at` is the server's time of the delete. */
export interface PinGoneReadout {
  id: string;
  title: string;
  at: string;
}

/**
 * Where other machines reach this app: Companion's "Middleware base URL", and the phone that opens
 * a fill link (spec 7.1). `GET /api/dashboard/base-url`.
 *
 * - `public-base-url`: the Public base URL set under Settings → Companion & phones.
 * - `public-origin`: `PUBLIC_ORIGIN` on a hosted install.
 * - `request-host`: the address this request reached the server on, when it is not loopback.
 * - `lan-address`: the request came over loopback (the desktop window), so the machine's LAN IPv4
 *   stands in, keeping the port.
 *
 * `url` is null when no other machine can reach it: loopback only, and no LAN address detected.
 * A `localhost` link is never offered in its place.
 */
export type BaseUrlSource = "public-base-url" | "public-origin" | "request-host" | "lan-address";

export interface BaseUrlInfo {
  /** The phone-facing address, Public base URL first: what fill links are built from. */
  url: string | null;
  source: BaseUrlSource | null;
  /**
   * The address for Companion's "Middleware base URL" (review item 16). Ranked the same way but
   * never `public-base-url`: that is a phone's route in (a Tailscale name, a proxy), and Companion
   * sits on the desk beside the server. So `public-origin` on a hosted install, else the request
   * host or the LAN address. A request host that is loopback, or the Public base URL's own host
   * (the dashboard opened over that route), gives the LAN address. Both null when only loopback
   * answers.
   */
  companion: { url: string | null; source: BaseUrlSource | null };
}

/**
 * The values set on the server by whoever installed it, shown read-only in Settings → Advanced
 * (settings proposal 2.14). `GET /api/dashboard/server-values`. None is a setting: the poll
 * interval is quota arithmetic, the budget belongs to the Google project, and changing either from
 * a page a stolen session can reach would weaken them.
 */
export interface ServerValues {
  /** `REFRESH_INTERVAL_SECONDS`: how often YouTube is checked when nothing is about to happen. */
  refreshIntervalSeconds: number;
  /** `YT_QUOTA_LIMIT`: YouTube API units a day. */
  quotaLimit: number;
  /** Units spent today (Pacific time, as YouTube counts them). */
  quotaUsed: number;
  /** `YT_REGION_CODE`: whose YouTube categories the category list offers. */
  regionCode: string;
  /** `HEALTH_FAILURE_THRESHOLD`: failed checks in a row before the connection is called degraded. */
  healthFailureThreshold: number;
}

/**
 * What POST /api/dashboard/broadcasts/prepare takes (PRD-16 §2, issue 062).
 *
 * A preset id, or the ad-hoc fields, or both — the fields given win over the preset's, which is
 * how "tonight's usual, but public" is one press rather than a preset edit. `scheduledStartTime`
 * is the one field with no fallback: YouTube requires a scheduled start on every broadcast it
 * creates, and guessing one would schedule somebody's show at a time nobody chose.
 */
export interface PrepareInput {
  presetId?: string | null;
  /** Values for the preset's `{name}` template variables, as the apply path takes them. */
  vars?: Record<string, string>;
  title?: string;
  description?: string;
  privacyStatus?: PrivacyStatus;
  /** Override; absent inherits the preset's, then the app default. */
  category?: string | null;
  /** An **existing** key to bind. Preparing never creates one — OBS already holds it. */
  streamId?: string;
  /** ISO-8601. */
  scheduledStartTime: string;
}

/** Severity of a dashboard activity-log entry (PRD-06 §3). Drives the panel's colour coding. */
export type LogLevel = "info" | "warn" | "error";

/**
 * Which subsystem an activity-log entry came from (PRD-06 §3), so the panel can filter by it.
 * `auth`/`network`/`quota` mirror the failure classification from issue 016; `action` is a
 * Companion/dashboard write; `system` is server lifecycle and unclassified events.
 */
export type LogCategory = "auth" | "network" | "quota" | "action" | "system";

/** One entry in the in-memory activity ring buffer, served by GET /api/dashboard/logs. */
export interface LogEntry {
  /** ISO-8601 timestamp of when the event was recorded. */
  ts: string;
  level: LogLevel;
  category: LogCategory;
  /** The originating error/action code (e.g. an ErrorCode), or null for a bare message. */
  code: string | null;
  message: string;
}

/** Which OAuth credential flow is backing the app (issue 014 Settings connection section). */
export type OAuthFlow = "bundled" | "override" | "env";

/** Setup-screen status: whether credentials are present (booleans only — secrets never leave the server). */
/** How YouTube consent can be run on this host — see {@link SetupStatus.connectMode}. */
export type ConnectMode = "in-app" | "redirect";

export interface SetupStatus {
  configured: boolean;
  hasClientId: boolean;
  hasClientSecret: boolean;
  hasRefreshToken: boolean;
  /** The active credential flow, or null when not configured. Shown on the Settings page. */
  activeFlow: OAuthFlow | null;
  /** A bundled OAuth client shipped with this build, so one-click "Connect YouTube" is offered. */
  hasBundledClient: boolean;
  /**
   * How YouTube consent can be run from here, or null when it cannot be (issue 052).
   *
   * - `in-app`   — the host can drive the system browser (Electron): the server opens consent
   *                itself and holds the request open until it finishes.
   * - `redirect` — the deployment knows its public origin: the server hands the browser a consent
   *                URL and Google redirects it back to the public callback.
   *
   * Not a boolean, because the two are driven differently and a dashboard that could not tell
   * them apart would offer a button that dead-ends on one of the two hosts.
   */
  connectMode: ConnectMode | null;
  /**
   * The redirect URI to register on the Google OAuth client, for whichever flow is live here: the
   * loopback address for `in-app`, the public callback for `redirect`. Copied by hand into the
   * Google console, so it is shown verbatim (PRD-03 §3 override flow, PRD-15 §5).
   */
  redirectUri: string;
  /**
   * Whether YouTube lets this channel create broadcasts (issue 061). Reported here rather than on
   * health on purpose: it is a fact about the channel's permissions, not about the connection, so
   * it must never light the reconnect banner or move `health`.
   */
  liveEligibility: LiveEligibility;
}

/**
 * What the desktop updater is doing right now (PRD-09 §A.1, issue 038). `unsupported` covers every
 * host that has no update feed at all — Docker, the portable exe, a dev run — and means the UI
 * should say nothing about updates.
 */
export type UpdateStatus =
  | "unsupported"
  | "checking"
  | "idle"
  | "downloading"
  | "downloaded"
  | "error";

export interface UpdateState {
  status: UpdateStatus;
  /** The version being offered, once one is known. */
  version?: string;
  /** Why the last check failed. Advisory — the app keeps running on its current version. */
  error?: string;
  /**
   * Download progress, 0–100, while status is "downloading". Omitted before the first progress
   * event fires — the banner shows a bare "downloading" until then.
   */
  percent?: number;
  /**
   * Release notes for the offered version, taken from the update feed itself (plain text). The
   * feed is the only place the newer version's notes exist — the bundled changelog, by
   * construction, cannot describe a version this build predates (PRD-10 §3). Omitted when the
   * feed carried none.
   */
  notes?: string;
}

/** One "### Added"-style group inside a release's notes. */
export interface ReleaseSection {
  title: string;
  items: string[];
}

/** One release's changelog entry, parsed from the bundled CHANGELOG.md (PRD-09 §B.2). */
export interface ReleaseNotes {
  version: string;
  date: string;
  sections: ReleaseSection[];
}

/**
 * GET /api/dashboard/app — what the app is running, what it could run next, and the notes for
 * both. Read from the bundled changelog, so it works offline and always matches the binary.
 */
export interface AppInfo {
  /** Version of the running app. */
  version: string;
  /** Notes for the running version, or null when the changelog has no section for it. */
  notes: ReleaseNotes | null;
  update: UpdateState;
  /**
   * Plain-text notes for the version on offer, so the operator sees what they'd get before
   * installing. Sourced from the update feed (see {@link UpdateState.notes}), not the bundled
   * changelog — the running build cannot ship a newer version's notes (PRD-10 §3). null when the
   * feed carried none or no update is offered.
   */
  updateNotes: string | null;
}

/**
 * One person on this deployment, as `GET /api/dashboard/people` reports them (issue 045). The
 * password hash never appears in this shape — it is the reason the shape exists.
 */
export interface Person {
  id: string;
  name: string;
  role: "admin" | "user";
  createdAt: string;
  /** The account seeded from configuration. It cannot be removed (issue 046). */
  seeded: boolean;
}

/**
 * An outstanding or spent invite, as the People panel lists them (issue 046). The token itself is
 * never in here — it is returned exactly once, from the create call, and is not recoverable
 * afterwards. An admin who loses the link makes another one.
 */
export interface InviteSummary {
  id: string;
  role: "admin" | "user";
  createdAt: string;
  expiresAt: string;
  /** The name of the admin who created it, or null if that account has since been removed. */
  invitedBy: string | null;
  /** `open` is the only one still usable; the other two are shown so the list explains itself. */
  state: "open" | "expired" | "redeemed";
  /** The name of the account it created, once redeemed. */
  redeemedBy: string | null;
}

/**
 * One signed-in browser belonging to an account (issue 046). Enough to tell two devices apart and
 * decide which to cut off — the lost-phone case — and deliberately no more: this list is shown to
 * an admin about somebody else, so it carries no token, no address and no user agent.
 */
export interface DeviceSession {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  absoluteExpiresAt: string;
}

/**
 * What the dashboard knows about its own sign-in state, from `GET /api/auth/me` (issue 043).
 *
 * `authRequired` is the switch: a deployment with no accounts — the desktop and LAN installs the
 * app ships as today — reports false, and the dashboard shows no login screen at all. The hosted
 * deployment seeds an admin at boot and reports true.
 */
export interface SessionInfo {
  authRequired: boolean;
  authenticated: boolean;
  account: { id: string; name: string; role: "admin" | "user" } | null;
  /** Within a week of the 90-day cap: the dashboard offers to re-authenticate before it lapses. */
  expiringSoon: boolean;
  /** When the session's absolute cap falls, so the notice can name the day. Null when signed out. */
  absoluteExpiresAt: string | null;
}

/**
 * One device token as the admin panel lists them (issue 047). The token itself is never in here:
 * it is returned exactly once, from the create call. An admin who loses it revokes and makes
 * another, which is also the only honest thing to offer — the server keeps only a hash.
 */
export interface DeviceTokenSummary {
  id: string;
  name: string;
  createdAt: string;
  /** The name of the admin who created it, or null if that account has since been removed. */
  createdBy: string | null;
  /** Coarse last-use stamp. Null for a token that has never been presented. */
  lastUsedAt: string | null;
  /** Set once revoked; a revoked token is refused and its live socket is dropped. */
  revokedAt: string | null;
}

/**
 * The "Companion address" setting — `GET` and `PUT /api/dashboard/companion-address`, request and
 * response alike (owner's decision, 2026-12-07).
 *
 * The http(s) origin of the operator's Companion: the fill page may return there after applying
 * (`redirect=companion`, or any URL on this origin). Null while unset; on `PUT`, null or `""`
 * clears it. Any session may read it — the fill page checks redirects against it, and it is not a
 * secret. Only an admin may change it (`ADMIN_ONLY` in the server's app.ts); a refused value is
 * a `400 INVALID_REQUEST` whose message says what to fix, and the saved value is kept.
 */
export interface CompanionAddressSetting {
  companionAddress: string | null;
}

/**
 * Whether it is safe to turn grace mode off (issues 042, 047 and 049).
 *
 * Deliberately two counters. `days` alone would let a 14-day off-season read as "met" while the
 * still-tokenless Companion machine sits powered down — grace mode would come off just in time
 * for the next show to go dark. `met` is true only when both halves hold.
 */
export interface GraceReadout {
  /** False while tokenless Companion callers are still accepted. Issue 049 flips it. */
  enforcing: boolean;
  /** Whole days since the last tokenless connection. Null when nothing tokenless has ever connected. */
  daysSinceTokenless: number | null;
  /** The threshold `daysSinceTokenless` is measured against. */
  daysRequired: number;
  /** Go-lives observed since the last tokenless connection. Reset to zero by one. */
  goLivesSinceTokenless: number;
  /** The threshold `goLivesSinceTokenless` is measured against. */
  goLivesRequired: number;
  /** True only when both halves hold. 14 quiet days with no go-live in them is not met. */
  met: boolean;
  /** When something last connected without a token. Null when nothing ever has. */
  lastTokenlessAt: string | null;
  /** Who that was, as far as the server can tell: user agent, address and the route reached. */
  lastTokenlessClient: string | null;
  lastTokenlessFrom: string | null;
  lastTokenlessRoute: string | null;
  /** Total tokenless connections ever seen. Never reset — it is the size of the problem. */
  tokenlessCount: number;
}

/**
 * What the cross-site guard has seen, for the switch that turns it on and off.
 *
 * The evidence sits beside the switch for the same reason grace mode's does: the person deciding
 * whether the guard can stay on needs to see what it refused. Counted since the server started —
 * not persisted, because a hostile page can produce these as fast as it likes and each one would
 * otherwise be a write to the store.
 */
export interface CrossSiteReadout {
  /** True while requests a browser marks as cross-site are refused. False: counted, let through. */
  enforcing: boolean;
  /**
   * True when the server was started with CROSS_SITE_GUARD=off. `enforcing` is then false
   * whatever the switch was last set to, and the switch has no effect until the variable is
   * removed — said here so Settings can explain why nothing is being refused.
   */
  disabledByOperator: boolean;
  /** Requests actually refused since the server started. */
  refusedCount: number;
  /**
   * Requests that would have been refused but were let through, because the guard was switched
   * off (or overridden) when they arrived. A separate number, not one count relabelled by the
   * switch's current state: that mislabels everything counted before the switch last changed.
   */
  letThroughCount: number;
  /** The most recent one. Null when there has been none since the server started. */
  lastRefused: {
    at: string;
    /** The `Origin` the browser reported, or null when it sent none. */
    origin: string | null;
    /** The route it was aimed at. */
    route: string;
    /** `cross-site`: another website. `content-type`: a body that was not sent as JSON. */
    reason: "cross-site" | "content-type";
    /** True when this one was refused; false when it was let through with the guard off. */
    enforced: boolean;
  } | null;
}

/**
 * Who did the thing, as the audit log records them (issue 050, PRD-15 §3).
 *
 * A machine is named by its device token's name, never as "unknown" — a log that cannot tell one
 * Companion box from another answers none of the questions it exists for. `anonymous` is what a
 * caller with no credential looks like: sign-in itself, and — until issue 049 flips the switch —
 * a tokenless Companion request under grace mode.
 */
export interface AuditActor {
  kind: "person" | "machine" | "anonymous";
  /** Account id or device-token id. Null for an anonymous caller. */
  id: string | null;
  /** The name to show. For a machine, the token's name. */
  name: string;
}

/** What happened to the request the entry records. */
/**
 * `ok`: it happened. `refused`: the guard or the app declined it (a sign-in, a role, the API switch,
 * a precondition) and nothing changed. `failed`: the app tried and YouTube or the server failed it.
 */
export type AuditOutcome = "ok" | "refused" | "failed";

/**
 * One line of the durable audit log: **who, what, which target, what happened, when** (PRD-15 §3).
 *
 * Deliberately not a {@link LogEntry}. The activity feed is a 200-entry in-memory ring buffer that
 * wants noise — polls, refreshes, health transitions — and starts fresh on restart. This is the
 * opposite: only what a *person* did, on disk, kept for months. One store cannot serve both.
 */
export interface AuditEntry {
  id: string;
  /** ISO-8601, stamped when the request finished. */
  ts: string;
  actor: AuditActor;
  /** What was done, in words: "made someone an admin". Falls back to "POST /api/…". */
  action: string;
  method: string;
  /** The path as it was called, ids included. */
  path: string;
  /** The specific thing acted on — an account id, a token id — when the route names one. */
  target: string | null;
  outcome: AuditOutcome;
  status: number;
  /**
   * The error code the server answered with (`SERVICE_DISABLED`, `TARGET_CHANGED`, `YOUTUBE_ERROR`…),
   * or null when it succeeded. The action bus answers HTTP 200 with `success: false` in the body,
   * so the status alone recorded a refused press as "ok, 200". Absent on lines written before it.
   */
  code?: string | null;
  /**
   * The title of the broadcast `target` names, when the route acted on a broadcast and the answer
   * said which (the action bus's `target`, a prepared or edited broadcast). Absent on older lines.
   */
  targetTitle?: string | null;
  /**
   * The request body, with every secret-shaped value replaced by `[redacted]`. Null when there
   * was none. A log is the thing most likely to be copied around, so no token, secret or
   * credential value ever reaches it.
   */
  detail: Record<string, unknown> | null;
  /**
   * Role and account changes — the entries someone will actually come looking for. "X changed the
   * title" is routine; "X made Y an admin" is not, and the viewer filters on this.
   */
  notable: boolean;
}

/**
 * One row of the broadcast list that answers "which one will air?" (PRD-16 §1, issue 057).
 *
 * Carries the evidence the *airing* decision is made from — the bound stream and the auto-start
 * flag — because a row that shows a title and a time cannot explain why YouTube will feed one
 * event and not the other. It is also the row the edit target is pinned from (issue 072), so it
 * has to be identifiable as well as explicable: hence the id alongside the title.
 */
export interface BroadcastListEntry {
  id: string;
  title: string;
  /** ISO-8601, or null when the broadcast carries no scheduled start. */
  scheduledStartTime: string | null;
  privacyStatus: string | null;
  /** YouTube's lifecycle: `created` (stub), `ready`/`testing` (encoder-bound), `live`. */
  lifeCycleStatus: string | null;
  /** The ingestion key this broadcast is attached to, or null when it is attached to none. */
  boundStreamId: string | null;
  /** That key's name, falling back to its id when the stream list does not carry it. */
  boundStreamTitle: string | null;
  /** `contentDetails.enableAutoStart` — whether the encoder starting is enough to start it. */
  autoStart: boolean;
  /** True for a broadcast YouTube reports as `active` — already on air. */
  isLive: boolean;
  /**
   * The broadcast that is airing or will air. More than one row carries it only when the app
   * genuinely cannot separate them (`contested` — several auto-start broadcasts on the encoder's
   * key, or several already live), or when a live broadcast and an upcoming one sit on different
   * ingestion keys, where both are true at once.
   */
  willAir: boolean;
  /** Why this row will or will not air, in words an operator can act on. */
  reason: string;
  /**
   * Whether this app created the broadcast — true when an ownership record names it (issue 071).
   *
   * Not a permission. Deleting from the Broadcasts page is offered on every row, because the line
   * is not who created the broadcast but whether a human is deciding. This is what the
   * confirmation reads to know whether it may say anything about where the link has been, and it
   * comes from the store rather than from the API resource because no field on the resource
   * carries it.
   */
  appCreated: boolean;
  /**
   * Upcoming, attached to the encoder's key, and not created by this app (PRD-18). Usually Studio's,
   * made when its Stream tab was opened, with the previous show's title. The list flags it next
   * to the delete button and never removes it on its own.
   */
  leftover: boolean;
}

/** The broadcast list as `GET /api/dashboard/broadcasts` reports it (issue 057). */
export interface BroadcastListing {
  entries: BroadcastListEntry[];
  /**
   * The list's headline answer in plain words — which broadcast airs and why, or that none
   * does. Stated rather than left to be inferred from a highlight: "one row is bolder than the
   * others" is exactly the kind of answer that sends an operator to Studio to check.
   */
  verdict: string;
  /**
   * More than one broadcast qualifies and the app cannot say which YouTube will feed — several
   * upcoming ones on the encoder's key, or several already live at once. All of them are marked
   * rather than one silently winning: pretending otherwise is how a show ends up on the wrong
   * event.
   */
  contested: boolean;
  /** The ingestion key the encoder is understood to push to, or null when it is not known. */
  encoderStreamId: string | null;
  encoderStreamTitle: string | null;
  /**
   * How that key was arrived at. `setting` is the operator's default binding; `only-key` is a
   * channel with exactly one ingestion key, where there is nothing else OBS could be pointed
   * at; `unknown` means several keys exist and none was chosen; `dangling` means the default
   * setting names a key the channel does not have (deleted, or another channel's), which reads
   * as an answer while pointing at nothing. No row is marked under either of the last two.
   */
  encoderSource: "setting" | "only-key" | "unknown" | "dangling";
  /** The same "what airs if OBS starts now" answer the dashboard state carries (PRD-18). */
  air: AirSnapshot;
  /**
   * What this listing cost, in YouTube quota units, measured across the calls it just made
   * rather than assumed. Stated because a list is the kind of thing that gets put on a refresh
   * interval, and the cost of doing that should be visible before someone does.
   */
  quotaUnits: number;
  /**
   * When this listing's YouTube reads came back: ISO 8601, on the server's clock. Stamped after
   * the reads, as `DashboardState.lastRefreshedAt` is, so the dashboard can compare the two on the
   * server's clock alone (never the browser's) and tell whether a pushed `air` answer is newer
   * than the one this listing carries.
   */
  readAt: string;
}


/**
 * One broadcast as the edit form opens on it — `GET /api/dashboard/broadcasts/:id/edit`
 * (issue 070).
 *
 * Most of this the broadcast list has never carried: the description, the scheduled end, every
 * `contentDetails` flag, and the category, which is not a field on the broadcast resource at all.
 * Flat rather than the raw YouTube object on purpose — the dashboard never holds a half-copy of
 * a resource it might send back, because the merge that decides what is written happens on the
 * server against a resource read in the same request as the write.
 */
export interface BroadcastEditView {
  id: string | null;
  title: string;
  description: string;
  scheduledStartTime: string | null;
  scheduledEndTime: string | null;
  privacyStatus: string | null;
  /** What the setup lock turns on. Read from the resource, never from the will-air marker. */
  lifeCycleStatus: string | null;
  boundStreamId: string | null;
  /** `videos.update snippet.categoryId` on the video resource, or null when none is set. */
  category: string | null;
  /**
   * Why `category` may not be the real one, for the form to show beside it; null when it was read
   * off the video. Set when the video read failed and the broadcast's own field stood in.
   */
  categoryNote: string | null;
  enableAutoStart: boolean;
  enableAutoStop: boolean;
  enableDvr: boolean;
  enableClosedCaptions: boolean;
  enableEmbed: boolean;
  recordFromStart: boolean;
  enableMonitorStream: boolean;
  /** Two reads — the broadcast, and the video the category lives on. */
  quotaUnits: number;
}

/**
 * One operator's edit — the body of `PATCH /api/dashboard/broadcasts/:id` (issue 070).
 *
 * Every field optional, and every one meaning "change this to that". Absent is "leave it as
 * YouTube has it", which is not the same as null: `scheduledEndTime: null` is how an end time is
 * removed.
 */
export interface BroadcastEditRequest {
  title?: string;
  description?: string;
  scheduledStartTime?: string;
  scheduledEndTime?: string | null;
  privacyStatus?: PrivacyStatus;
  /**
   * Not a broadcast field — it goes to `videos.update`. Not nullable either: a category cannot
   * be unset, so null could only be ignored, and a request the server ignores is a request it
   * should have refused.
   */
  category?: string;
  /** The key to rebind to — `liveBroadcasts.bind`, never part of the update body. */
  streamId?: string;
  enableAutoStart?: boolean;
  enableAutoStop?: boolean;
  enableDvr?: boolean;
  enableClosedCaptions?: boolean;
  enableEmbed?: boolean;
  recordFromStart?: boolean;
  enableMonitorStream?: boolean;
}
