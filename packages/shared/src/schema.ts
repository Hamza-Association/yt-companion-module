import { z } from "zod";
import { airSnapshotSchema } from "./air.js";
import { DEFAULT_SHARED_KEY_POLICY, DEFAULT_TIE_WINDOW_MINUTES, SHARED_KEY_POLICIES, TIE_WINDOW_MINUTES } from "./airOrder.js";
import { DEFAULT_REUSE_WINDOW_MINUTES, REUSE_WINDOW_MAX_MINUTES, REUSE_WINDOW_MIN_MINUTES } from "./presetPress.js";

export const privacyStatusSchema = z.enum(["public", "unlisted", "private"]);
export type PrivacyStatus = z.infer<typeof privacyStatusSchema>;

/**
 * A preset. `title`, `description`, `privacyStatus` are always defined.
 * `category` and `streamBoundId` are optional overrides — null means "inherit
 * the app-level default" (PRD §3.2).
 *
 * `keepStream` is the preset's third key choice, "Keep the broadcast's key" (owner's decision,
 * 2026-12-11): applying it leaves the broadcast on the key it is bound to, where a preset with no
 * key of its own binds the default key from Settings. A broadcast with no key has none to keep, so
 * it gets the default key. It goes with `streamBoundId: null` (the
 * routes refuse both). A prepare makes a new broadcast, which has no key to keep, so it takes the
 * default key, as a preset with no key always has. False when absent, so presets saved and backups
 * written before the field keep their meaning; the editor opens a new preset on it.
 */
export const presetSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  // Short display label shown on Companion buttons instead of the (often Arabic) title, which
  // Companion's bundled fonts render as tofu boxes. Free text — may itself be Arabic, in which
  // case the slug PNG carries it. Empty falls back to the preset id on the button (PRD §5.4).
  slug: z.string().default(""),
  description: z.string().default(""),
  privacyStatus: privacyStatusSchema,
  category: z.string().min(1).nullable().default(null),
  streamBoundId: z.string().min(1).nullable().default(null),
  keepStream: z.boolean().default(false),
  // Whole-sentence fallbacks (PRD §1) used when a field has any unresolved variable.
  // Optional + nullable so presets and backups saved before templating still parse.
  titleFallback: z.string().nullable().default(null),
  descriptionFallback: z.string().nullable().default(null),
});
export type Preset = z.infer<typeof presetSchema>;

/** Prepare-and-go with two or more of this app's broadcasts on one key: use the soonest, or refuse. */
export const sharedKeyPolicySchema = z.enum(SHARED_KEY_POLICIES);

/**
 * YouTube's latency modes for a live broadcast (`liveBroadcast.contentDetails.latencyPreference`,
 * developers.google.com/youtube/v3/live/docs/liveBroadcasts): `normal` (best for highest-quality
 * playback and higher resolutions), `low` (near real-time, minimal buffering), `ultraLow` (real-time;
 * no closed captions, no resolutions above 1080p). It "can't be modified once testing or live
 * starts", so this app only ever sends it when it creates a broadcast.
 */
export const LATENCY_PREFERENCES = ["normal", "low", "ultraLow"] as const;
export const latencyPreferenceSchema = z.enum(LATENCY_PREFERENCES);
export type LatencyPreference = z.infer<typeof latencyPreferenceSchema>;

/** The reuse window's rule, in Settings and in the store alike: whole minutes, 0 to a day. */
const REUSE_WINDOW_RULE = `reuseWindowMinutes must be a whole number of minutes from ${REUSE_WINDOW_MIN_MINUTES} to ${REUSE_WINDOW_MAX_MINUTES}.`;
export const reuseWindowMinutesSchema = z
  .number({ error: REUSE_WINDOW_RULE })
  .int({ error: REUSE_WINDOW_RULE })
  .min(REUSE_WINDOW_MIN_MINUTES, { error: REUSE_WINDOW_RULE })
  .max(REUSE_WINDOW_MAX_MINUTES, { error: REUSE_WINDOW_RULE });

/** App-level default settings — the baseline fallback for every update (PRD §3.1). */
export const defaultSettingsSchema = z.object({
  defaultCategory: z.string().min(1).nullable().default(null),
  defaultStreamBoundId: z.string().min(1).nullable().default(null),
  /**
   * The privacy a new broadcast starts on when no preset gives one: the Schedule form's opening
   * value, and the server's fallback for a prepare or prepare-and-go press that names none. Only
   * ever a starting value for something new: it never changes an existing broadcast, and public
   * still asks first (prepare-and-go still refuses a public it was not asked for). Public by
   * default, which is how the app behaved before the setting (issue 074). Strict here: a saved
   * value it cannot read is repaired only when the store loads (`repairUnreadableSettings`), to
   * private, not public, and said so.
   */
  defaultPrivacy: privacyStatusSchema.default("public"),
  /**
   * The tie window for picking the target, in minutes (airOrder.ts): broadcasts whose start is
   * this close to the closest one's count as the same slot. Defaulted, so a store from before the
   * setting loads with it.
   */
  tieWindowMinutes: z.literal(TIE_WINDOW_MINUTES).default(DEFAULT_TIE_WINDOW_MINUTES),
  /**
   * What prepare-and-go does when two or more broadcasts this app prepared wait on the key with
   * auto-start on, all near their start (goLive.ts `judgeContest`): `soonest` goes ahead with the
   * one that starts first and warns about the rest, `refuse` refuses as every build before the
   * setting did. Under `soonest` the target ranks the broadcasts on one key the same way
   * (airOrder.ts), so the press and the target name the same one. Defaulted, so a store from
   * before the setting loads with it.
   */
  sharedKeyPolicy: sharedKeyPolicySchema.default(DEFAULT_SHARED_KEY_POLICY),
  /**
   * The latency a broadcast this app creates asks YouTube for (prepare and prepare-and-go, at
   * insert only). Null, the default, sends nothing, so YouTube's own default applies, as it did
   * before the setting. Never written to a broadcast that already exists: YouTube refuses the
   * change once a broadcast is testing or live, and an existing one is not this setting's to change.
   */
  latencyPreference: latencyPreferenceSchema.nullable().default(null),
  /**
   * The reuse window, in whole minutes (presetPress.ts): a preset press updates a broadcast waiting
   * on the OBS key only when it starts no later than this from now, and leaves alone any starting
   * later (Friday's, its link already shared), creating a new one instead. Defaulted, so a store
   * from before the setting loads with it.
   */
  reuseWindowMinutes: reuseWindowMinutesSchema.default(DEFAULT_REUSE_WINDOW_MINUTES),
});
export type DefaultSettings = z.infer<typeof defaultSettingsSchema>;

/**
 * The fallback for a saved setting the store cannot read, when it loads: never the less safe
 * value. An unreadable privacy becomes private (a missing one is still public, the owner's
 * default), an unreadable shared-key policy becomes refuse, an unreadable window the default, and
 * an unreadable latency none (YouTube's own, as before the setting), an unreadable reuse window
 * the default.
 */
const UNREADABLE_FALLBACK = {
  defaultPrivacy: "private",
  tieWindowMinutes: DEFAULT_TIE_WINDOW_MINUTES,
  sharedKeyPolicy: "refuse",
  latencyPreference: null,
  reuseWindowMinutes: DEFAULT_REUSE_WINDOW_MINUTES,
} as const;

/**
 * Repairs, in a store just read from disk, each of the newer settings that is present but
 * unreadable (a hand edit, a backup from a later build), so one bad value does not stop the whole
 * store loading. Returns the repaired copy and a line per repair, for the caller to log. A field
 * that is missing is left for the schema's default. Load time only: every write still validates
 * strictly.
 */
export function repairUnreadableSettings(raw: unknown): { value: unknown; repaired: string[] } {
  if (typeof raw !== "object" || raw === null) return { value: raw, repaired: [] };
  const defaults = (raw as { defaults?: unknown }).defaults;
  if (typeof defaults !== "object" || defaults === null) return { value: raw, repaired: [] };
  const shape = defaultSettingsSchema.shape;
  const fixed: Record<string, unknown> = { ...(defaults as Record<string, unknown>) };
  const repaired: string[] = [];
  for (const field of Object.keys(UNREADABLE_FALLBACK) as (keyof typeof UNREADABLE_FALLBACK)[]) {
    if (!(field in fixed) || fixed[field] === undefined) continue;
    if (shape[field].safeParse(fixed[field]).success) continue;
    repaired.push(
      `Settings: the saved ${field} (${JSON.stringify(fixed[field])}) could not be read, so it is ${UNREADABLE_FALLBACK[field] ?? "YouTube's own default"} until changed in Settings.`,
    );
    fixed[field] = UNREADABLE_FALLBACK[field];
  }
  return repaired.length === 0 ? { value: raw, repaired } : { value: { ...raw, defaults: fixed }, repaired };
}

export const healthStatusSchema = z.enum(["ok", "degraded", "offline", "auth_error"]);
export type HealthStatus = z.infer<typeof healthStatusSchema>;

/**
 * The owned metadata captured before the most recent change, so it can be restored via
 * /api/action/undo.
 *
 * `category` is present only when that change replaced the category: it is the one to put back,
 * set like any other category write (on the broadcast, `videos.update` as the fallback — PRD-18).
 * A change that left the category alone captures none, so undoing it writes no category at all.
 * Snapshots saved before this field existed simply have none.
 */
export const undoSnapshotSchema = z.object({
  payload: z.object({
    title: z.string().optional(),
    description: z.string().optional(),
    privacyStatus: privacyStatusSchema.optional(),
    streamBoundId: z.string().optional(),
    category: z.string().optional(),
  }),
  /** Title of the state being replaced — shown on the dashboard's undo affordance. */
  label: z.string().nullable().default(null),
  capturedAt: z.string(),
  /**
   * The broadcast this was read from — the one the change then wrote to. Undo lands only there:
   * once something else is the target the point is refused, never applied to whatever resolves
   * next (that turned a private test broadcast public with a show's privacy). Optional only so a
   * store saved before this field still loads; a point without it is not undoable.
   */
  targetId: z.string().optional(),
  /**
   * That broadcast's title once the change landed — what the operator last saw it called, so a
   * refused undo names it by that rather than by `label`, a title it no longer has. Null when
   * the broadcast has no title.
   */
  targetTitle: z.string().nullable().optional(),
  /**
   * True when that change set a category but nothing said which one it replaced (the broadcast
   * did not report one and no video read ran). Undo then restores the rest and says on the
   * activity feed that the category stayed, instead of leaving it standing without a word.
   */
  categoryUnknown: z.boolean().optional(),
  /**
   * The preset that was active on that broadcast before the change: what lights its key, so Undo
   * can light it again. `title` is the text that preset wrote, which the active-preset check
   * compares with the broadcast's title. Null when no preset was active; absent on a point saved
   * before this field, which Undo treats the same.
   */
  activePreset: z
    .object({ id: z.string(), title: z.string().nullable() })
    .nullable()
    .optional(),
  /**
   * Set once an Undo has used this point: Undo is one-shot, so a spent point is "nothing to undo"
   * everywhere (undoablePoint, undoReadout). It is kept rather than cleared because it still names
   * the broadcast, and an edit of that broadcast on the Broadcasts page replaces a point that names
   * it — cleared, the edit after an Undo could not be undone (review of #108).
   */
  spent: z.boolean().optional(),
});
export type UndoSnapshot = z.infer<typeof undoSnapshotSchema>;

/**
 * A warning that the broadcast we are editing may not be the one that goes to air. Kept
 * separate from `health` on purpose: health answers "can we reach YouTube", this answers "are
 * we pointed at the right thing". A channel can be perfectly healthy and still ambiguous —
 * which is exactly the state that makes a pre-live title change silently do nothing.
 */
export const targetConflictSchema = z.object({
  code: z.enum([
    "SHARED_STREAM_KEY",
    "MULTIPLE_UPCOMING",
    "TARGET_DRIFT",
    "PINNED_TARGET_GONE",
  ]),
  message: z.string(),
  ids: z.array(z.string()).prefault([]),
  /**
   * The banner's heading when the server words it from the facts (the count of broadcasts on the
   * key, and whether that key is the encoder's). Absent: the glossary's label for the code.
   */
  heading: z.string().optional(),
  /**
   * The title of each broadcast in `ids`, as the list that raised the conflict read them, so a
   * page that has not read the list names them (Presets, Schedule). The dashboard prefers fresher
   * titles from the state push where it has them.
   */
  titles: z.record(z.string(), z.string()).optional(),
});
export type TargetConflict = z.infer<typeof targetConflictSchema>;

/**
 * Metadata applied while idle, held so it can be re-applied if YouTube goes live on a
 * *different* broadcast than the one we wrote to.
 *
 * This is the fix for "set the title, then go live, and nothing happened": with an auto-start
 * encoder YouTube mints the broadcast that actually airs roughly a minute before air, so at the
 * moment the operator sets the title the real target does not exist yet. Rather than ask them to
 * re-apply mid-show, we remember the intent and land it once the real broadcast appears.
 *
 * `streamBoundId` is deliberately not carried: by the time this replays, the encoder is already
 * feeding the live broadcast and re-binding would interrupt it.
 *
 * Two limits keep the replay on the broadcast it is meant for. It lands only on a live broadcast
 * bound to the same stream key as the one written to (`boundStreamId`), so a test on another key
 * going live gets nothing (and drops this, with a warning). And it never makes a broadcast public: `privacyStatus: "public"` is
 * held here as the operator set it, but dropped when it replays (see `replayablePayload`).
 */
export const pendingMetadataSchema = z.object({
  payload: z.object({
    title: z.string().optional(),
    description: z.string().optional(),
    privacyStatus: privacyStatusSchema.optional(),
    category: z.string().nullable().optional(),
  }),
  /** The broadcast this was written to. A live broadcast with a different id triggers the replay. */
  targetId: z.string(),
  capturedAt: z.string(),
  /**
   * The stream key that broadcast was bound to once the write landed, kept current by refreshes
   * while it is the idle target. The replay lands only on a
   * live broadcast bound to this same key. Null (the broadcast had none) or absent (a latch saved
   * before this field) never replays: an unknown key matches nothing.
   */
  boundStreamId: z.string().nullable().optional(),
});
export type PendingMetadata = z.infer<typeof pendingMetadataSchema>;

/**
 * What YouTube says it is seeing on one ingestion key, read from `liveStreams.list` (issue 059).
 *
 * The raw values are carried rather than the resolved state: the classification is a pure function
 * in the shared glossary ({@link describeIngestion}), and persisting its *output* would freeze
 * yesterday's mapping into the store the first time that function is corrected.
 */
export const ingestionSnapshotSchema = z.object({
  /** The key this reading is about — a reading is meaningless without it. */
  streamId: z.string(),
  streamTitle: z.string().nullable().default(null),
  /** `status.streamStatus`: active | created | error | inactive | ready. */
  streamStatus: z.string().nullable().default(null),
  /** `status.healthStatus.status`: good | ok | bad | noData. */
  healthStatus: z.string().nullable().default(null),
  /** YouTube's own configuration complaints, verbatim — the actionable half of "problems". */
  issues: z
    .array(
      z.object({
        severity: z.string().nullable().default(null),
        reason: z.string().nullable().default(null),
        description: z.string().nullable().default(null),
      }),
    )
    .prefault([]),
  /** When this reading was taken. A stale reading is still worth showing — labelled as stale. */
  checkedAt: z.string(),
});
export type IngestionSnapshot = z.infer<typeof ingestionSnapshotSchema>;

/** Cached status/health state served to Companion feedback endpoints (PRD §5.4). */
export const cacheSchema = z.object({
  status: z
    .object({
      /**
       * The broadcast this status describes, or null when there is none. A watch or Studio link
       * is built from it (issue 065); null the moment the channel goes idle, because a link to
       * last night's show reads as this evening's.
       */
      broadcastId: z.string().nullable().default(null),
      title: z.string().nullable(),
      privacyStatus: z.string().nullable(),
      isLive: z.boolean(),
      // True when the channel has no active or upcoming broadcast (idle, not an error). A store
      // written before PRD-18 may still carry `persistentTarget` here; zod strips it on load.
      noTarget: z.boolean().default(false),
    })
    .prefault({
      broadcastId: null,
      title: null,
      privacyStatus: null,
      isLive: false,
      noTarget: false,
    }),
  activePresetId: z.string().nullable().default(null),
  /**
   * The title the active preset actually wrote (templates already resolved). A refresh compares
   * it against what YouTube reports: once they diverge the metadata was changed somewhere else —
   * YouTube Studio, the mobile app, another operator — so the preset is no longer what is on air
   * and its Companion highlight has to drop. Null means "don't reconcile" (nothing applied, or a
   * store written before this field existed).
   */
  activePresetTitle: z.string().nullable().default(null),
  /**
   * The broadcast `activePresetTitle` was written to. The title comparison above is only evidence
   * of an outside edit when it reads *the same broadcast the preset wrote to*: with an auto-start
   * encoder YouTube mints a fresh broadcast about a minute before air (PRD-12 §2), and reconciling
   * the preset against that new broadcast's placeholder title would drop it while the pending
   * replay is still on its way to landing the preset's own metadata there. Null means "don't
   * reconcile by target" (a store written before this field existed).
   */
  activePresetTargetId: z.string().nullable().default(null),
  undoSnapshot: undoSnapshotSchema.nullable().default(null),
  health: healthStatusSchema.default("ok"),
  healthMessage: z.string().nullable().default(null),
  lastRefreshedAt: z.string().nullable().default(null),
  targetConflict: targetConflictSchema.nullable().default(null),
  pendingMetadata: pendingMetadataSchema.nullable().default(null),
  /** Id of the last resolved target, so a change while idle can be spotted as drift. */
  lastTargetId: z.string().nullable().default(null),
  /**
   * The last preset press that landed on a broadcast other than the target at that moment (another
   * key's show, or one it created), also when that broadcast became the target after it. Undo acts
   * on the target and keeps the point from before, so it cannot take this press back; the undo
   * readout names it while that point is the target's (caveat rules, 2026-12-15). Null: none since
   * the last undo point was saved.
   */
  lastPressElsewhere: z
    .object({ id: z.string(), title: z.string().nullable(), at: z.string() })
    .nullable()
    .default(null),
  /**
   * The last ingestion reading for the signal key (issue 059), or null when none has
   * been taken. Cached rather than read per request so the Companion feedback keeps the zero-quota
   * promise every other feedback makes — the poll loop refreshes it, and only when it can matter.
   */
  ingestion: ingestionSnapshotSchema.nullable().default(null),
  /**
   * What airs if OBS starts now, and the broadcasts on the encoder's key this app did not create
   * (PRD-18). Computed on each full refresh from the lists resolution already read. Null until
   * the first one, which is also what a store written before this field loads as.
   */
  air: airSnapshotSchema.nullable().default(null),
  /**
   * The upcoming broadcasts YouTube last reported with auto-start off (set aside), by id, from the
   * last refresh that read the upcoming list. The target ranks those behind the ones with
   * auto-start on (airOrder.ts); the Prepared readout and the off-air public-press check read the
   * same facts from here, so the three cannot split on a broadcast the operator unticked. Kept
   * from YouTube's own list rather than on each ownership record, so an untick made in Studio
   * counts as much as one made here. Empty in a store from before the field.
   */
  autoStartOff: z.array(z.string()).default([]),
});
export type CacheState = z.infer<typeof cacheSchema>;

/** Persisted daily YouTube quota counter (cost-weighted units, PT reset). */
export const quotaSchema = z.object({
  date: z.string().nullable().default(null),
  used: z.number().default(0),
});
export type QuotaState = z.infer<typeof quotaSchema>;

/**
 * Phone-push config for the Companion fill flow: when `ntfyTopic` is set, every fill request is
 * also pushed to `<ntfyServer>/<ntfyTopic>` as a tap-to-open notification carrying the `/fill`
 * deep link — so a locked phone with the ntfy app can still receive the fill page. Empty topic
 * disables the push. `publicBaseUrl` is the base the *phone* can reach (e.g. the Tailscale
 * hostname); empty falls back to the host the request arrived on.
 */
export const notifySchema = z.object({
  ntfyServer: z.string().url().default("https://ntfy.sh"),
  ntfyTopic: z.string().default(""),
  publicBaseUrl: z.string().default(""),
});
export type NotifyState = z.infer<typeof notifySchema>;

/** Outbound webhook config — POST the state to this URL on every meaningful change. */
export const webhookSchema = z.object({
  url: z.string().url().nullable().default(null),
});
export type WebhookState = z.infer<typeof webhookSchema>;

/**
 * The broadcast the operator explicitly chose to edit.
 *
 * Everything else in target resolution is inference: list the channel's broadcasts and rank them
 * by how much they look like the one going to air. The ranking is good, but it is still a guess,
 * and on a channel carrying strays it is a guess made among candidates the operator can see and
 * we cannot distinguish. A pin replaces the guess with their answer for as long as it holds.
 *
 * It is deliberately not a "default": defaults describe what to write, this describes where. It
 * also never outranks a live broadcast — once the encoder is feeding one, that is what is on air
 * regardless of what was pinned, and PRD-12's latch is what carries the metadata across.
 */
export const targetPinSchema = z.object({
  id: z.string().min(1),
  /** Title as it read when pinned, so the dashboard can name the target without a fetch. */
  label: z.string().nullable().default(null),
  pinnedAt: z.string(),
});
export type TargetPin = z.infer<typeof targetPinSchema>;

/**
 * Master API switch (dashboard kill-switch). When `apiEnabled` is false the middleware
 * makes no YouTube calls at all — the background poll idles and every action is rejected —
 * so an idle service (with Companion still polling) stops burning YouTube quota.
 */
export const serviceSchema = z.object({
  apiEnabled: z.boolean().default(true),
});
export type ServiceState = z.infer<typeof serviceSchema>;

/**
 * YouTube OAuth credentials entered through the desktop setup screen. Persisted here so the
 * app can be configured without editing a .env file. Empty strings mean "not set" — when any
 * is empty the app falls back to the matching environment variable, and if still empty it boots
 * in setup mode. The refresh token never leaves the server (never sent to a client endpoint).
 */
export const credentialsSchema = z.object({
  clientId: z.string().default(""),
  clientSecret: z.string().default(""),
  refreshToken: z.string().default(""),
});
export type CredentialsState = z.infer<typeof credentialsSchema>;

/**
 * A person with access to this deployment (PRD-15 §2, issue 043).
 *
 * `role` is enforced as of issue 045: an admin manages people, roles and the YouTube connection,
 * and a user runs the show. The dividing line is PRD-15 §1's — if getting it wrong means a bad
 * stream it is a user action, if it means losing the channel or the server it is admin. The
 * routes that draw it are listed in `ADMIN_ONLY` in the server's app.ts.
 *
 * `passwordHash` holds the self-describing scrypt form; the plaintext never touches the store.
 */
export const accountSchema = z.object({
  id: z.string().min(1),
  /** Sign-in name, compared case-insensitively. */
  name: z.string().min(1),
  passwordHash: z.string().min(1),
  role: z.enum(["admin", "user"]).default("user"),
  createdAt: z.string(),
  /** True for the account seeded from configuration, so it can never be removed (issue 046). */
  seeded: z.boolean().default(false),
});
export type Account = z.infer<typeof accountSchema>;

/**
 * A server-side session backing one signed-in browser (issue 042's settled policy).
 *
 * Two clocks, both stored, deliberately: `lastSeenAt` moves forward on every authenticated
 * request and expires the session after 30 idle days, while `absoluteExpiresAt` is fixed at
 * creation and caps the session at 90 days no matter how active it has been. Keeping the cap on
 * the record — rather than recomputing it from the last activity — is what makes it a cap:
 * activity cannot extend it, only re-authentication issues a new one.
 *
 * Only a SHA-256 hash of the cookie token is stored. A leaked `store.json` therefore hands over
 * no usable session, the same reasoning PRD-15 applies to the refresh token in issue 067.
 */
export const sessionSchema = z.object({
  id: z.string().min(1),
  accountId: z.string().min(1),
  tokenHash: z.string().min(1),
  createdAt: z.string(),
  lastSeenAt: z.string(),
  absoluteExpiresAt: z.string(),
});
export type Session = z.infer<typeof sessionSchema>;

/**
 * An unredeemed way in (PRD-15 §2, issue 046).
 *
 * This deployment has no mail server and should not grow one, so there is no "email them a link"
 * step: an admin generates one of these, and hands the URL over however they already talk to that
 * person. Password reset is the same act — a fresh invite, never a recovery flow the server has
 * no channel to deliver.
 *
 * Like a session, only a SHA-256 hash of the token is stored: the plaintext exists once, in the
 * link the admin copies. A leaked `store.json` therefore hands over no usable invite.
 *
 * Redeemed invites are kept rather than deleted. `redeemedAt` is what makes the link single-use,
 * and the record is the only durable trace of who let whom in until the audit log lands
 * (issue 050).
 */
export const inviteSchema = z.object({
  id: z.string().min(1),
  tokenHash: z.string().min(1),
  /** The role the redeemed account gets. Chosen when the invite is made, not by the invitee. */
  role: z.enum(["admin", "user"]).default("user"),
  /** The account id of the admin who created it. */
  createdBy: z.string().min(1),
  createdAt: z.string(),
  expiresAt: z.string(),
  /** Set the moment it is used, which is what stops it being used twice. Null while open. */
  redeemedAt: z.string().nullable().default(null),
  /** The account id it created, once redeemed. */
  redeemedBy: z.string().nullable().default(null),
});
export type Invite = z.infer<typeof inviteSchema>;

/**
 * A credential for a machine, not a person (PRD-15 §2, issue 047).
 *
 * The Companion module runs unattended on a shared machine and cannot sign in: its credential
 * lives in a config file that anyone with the desk can read. So a device token buys exactly one
 * thing — running the show — and is refused on every admin-only route no matter how it is
 * presented. There is no `role` field here on purpose: a machine token that could be an admin is
 * a config file that owns the channel.
 *
 * Only a SHA-256 hash of the token is stored, exactly as for sessions and invites. The plaintext
 * exists once, in the response to the create call, and is never retrievable afterwards.
 *
 * Revoked tokens are kept rather than deleted, so `lastUsedAt` still answers "was this the one
 * that was live on the machine we just cut off?" after the fact.
 */
export const deviceTokenSchema = z.object({
  id: z.string().min(1),
  /** What an admin calls it — "companion machine", "booth laptop". Names the thing to revoke. */
  name: z.string().min(1),
  tokenHash: z.string().min(1),
  /** The account id of the admin who created it. */
  createdBy: z.string().min(1),
  createdAt: z.string(),
  /** Coarse (5-minute) last-use stamp, so a live token can be told from a forgotten one. */
  lastUsedAt: z.string().nullable().default(null),
  /** Set when revoked. A stamped token is refused from its next request and its live socket. */
  revokedAt: z.string().nullable().default(null),
});
export type DeviceToken = z.infer<typeof deviceTokenSchema>;

/**
 * Grace mode, and the evidence for ending it (PRD-15 §4, issues 042 and 047).
 *
 * The module in the field carries no token yet (issue 048 gives it one), so the Companion-facing
 * endpoints accept a tokenless caller while `enforcing` is false. That is authentication switched
 * off, and the only thing that keeps "temporary" from becoming permanent is a readout saying when
 * it is safe to turn on.
 *
 * The exit condition is **two counters, not one**. Days alone are not evidence: a 14-day
 * off-season satisfies them while the still-tokenless Companion machine sits powered down, and
 * grace mode comes off just in time for the next show to go dark. So a go-live counter runs
 * beside the clock, and both are reset by any tokenless connection.
 */
export const graceSchema = z.object({
  /**
   * The runtime switch issue 049 flips. False means tokenless Companion callers are accepted
   * (and recorded); true means they are refused. Persisted, so flipping it needs no redeploy.
   */
  enforcing: z.boolean().default(false),
  /** When something last connected without a token. Null once nothing ever has. */
  lastTokenlessAt: z.string().nullable().default(null),
  /** How that caller identified itself — user agent, trimmed. Names the offender in the warning. */
  lastTokenlessClient: z.string().nullable().default(null),
  /** Where it came from, so the warning points at a machine rather than at a mystery. */
  lastTokenlessFrom: z.string().nullable().default(null),
  /** Which endpoint it reached, so "the module" can be told from "somebody's curl". */
  lastTokenlessRoute: z.string().nullable().default(null),
  /** Total tokenless connections ever seen. Never reset — it is the size of the problem. */
  tokenlessCount: z.number().int().min(0).default(0),
  /**
   * Go-lives observed since the last tokenless connection. Reset to zero by one, which is what
   * makes "a show ran tokenless" fail the exit condition rather than quietly satisfying it.
   */
  goLivesSinceTokenless: z.number().int().min(0).default(0),
  /**
   * The broadcast id the go-live counter last counted. The poll loop sees the same live
   * broadcast every few seconds; without this, one show would read as a thousand go-lives.
   */
  lastGoLiveId: z.string().nullable().default(null),
});
export type Grace = z.infer<typeof graceSchema>;

/**
 * The cross-site guard's switch (audit 2026-12-06, finding S1).
 *
 * A browser will send a state-changing request to this server from *any* web page — a bodiless
 * POST needs no permission — so on an install with no accounts, a page open on any PC on the LAN
 * could toggle a live broadcast public or disconnect the channel. The guard refuses requests a
 * browser marks as coming from another site.
 *
 * On by default, and on a switch for the same reason the key requirement is (issue 049): if it
 * refuses a client that should have got through, turning it off is one press in Settings.
 *
 * One press, as long as the dashboard itself still gets through. The switch is a request like
 * any other, so if the guard misjudges the dashboard (a proxy that rewrites Host with no
 * PUBLIC_ORIGIN, and a browser that sends no Sec-Fetch-Site) the press is refused too. The way
 * out then is on the server: CROSS_SITE_GUARD=off and a restart, which outranks this field.
 */
export const crossSiteSchema = z.object({
  /** True means cross-site state-changing requests are refused; false means only counted. */
  enforcing: z.boolean().default(true),
});
export type CrossSite = z.infer<typeof crossSiteSchema>;

/**
 * Whether YouTube lets this channel create broadcasts, or only lets this app ride along with
 * broadcasts somebody made in Studio (PRD-16 §6, issue 061).
 *
 * Detected, never guessed. YouTube refuses `liveBroadcasts.insert` on an ineligible channel with
 * a named reason — the subscriber threshold is the usual cause, but the threshold is not the rule
 * and counting subscribers to predict it would be a second, worse copy of YouTube's policy. The
 * refusal is the answer, so the refusal is what is stored.
 *
 * `unknown` is the honest starting state and is not the same as `riding`: nothing has been
 * refused, so nothing may be disabled on the strength of it.
 *
 * Deliberately not part of `cache`, and deliberately not a health state. Health answers "can we
 * reach YouTube"; this answers "what is this channel allowed to do" — a perfectly healthy
 * connection to an ineligible channel is the normal case here, and folding the two together
 * would light the reconnect banner over a channel whose sign-in is fine.
 */
export const liveEligibilitySchema = z.object({
  mode: z.enum(["unknown", "driving", "riding"]).default("unknown"),
  /** YouTube's own refusal reason code, kept verbatim so the finding can be checked later. */
  reason: z.string().nullable().default(null),
  /** YouTube's own words for the refusal. Shown as evidence, never rewritten. */
  message: z.string().nullable().default(null),
  /** When the mode was first observed. Null while unknown. */
  checkedAt: z.string().nullable().default(null),
});
export type LiveEligibility = z.infer<typeof liveEligibilitySchema>;
export type LiveEligibilityMode = LiveEligibility["mode"];

/**
 * A broadcast **this app created** (PRD-16 §2, issue 062).
 *
 * The ownership record, and the reason it is persisted at all: no field on the YouTube resource
 * distinguishes a broadcast this app inserted from one a human made in Studio, so this list is
 * the only safe basis for ever deleting one (issue 064) — and the only basis for preferring ours
 * when target resolution has candidates it cannot tell apart. A record is written the moment the
 * insert returns, before the bind, so a half-finished preparation is still cleanable.
 *
 * Metadata is a snapshot of what was asked for at insert, not a mirror of YouTube: it names the
 * broadcast in a list without spending a read, and it is never the authority on what is on air.
 */
export const preparedBroadcastSchema = z.object({
  id: z.string().min(1),
  title: z.string().default(""),
  privacyStatus: privacyStatusSchema.nullable().default(null),
  scheduledStartTime: z.string().nullable().default(null),
  /** The existing reusable key it was bound to. Null when the bind never landed. */
  streamId: z.string().nullable().default(null),
  /** The public link — the whole reason preparing ahead of time is worth doing. */
  watchUrl: z.string(),
  createdAt: z.string(),
  /** The preset it came from, or null for an ad-hoc preparation. */
  presetId: z.string().nullable().default(null),
  /**
   * When YouTube first reported this broadcast as having gone to air, or null while it never has
   * (issue 064). Once stamped it is never cleared and the broadcast is never a cleanup candidate
   * again — a broadcast that aired is a recording someone may still be watching.
   */
  airedAt: z.string().nullable().default(null),
  /** When this app deleted it from the channel, or null while it is still there. */
  retiredAt: z.string().nullable().default(null),
  /** Why it was retired, in the operator's words. Null until it is. */
  retiredReason: z.string().nullable().default(null),
  /**
   * The key the press asked for (the form's, else the preset's, else the default stream key), or
   * null on a record from before it was kept. `streamId` is the key that landed; the two differ
   * only when the bind went elsewhere, which is the one case the prepared readout calls
   * "on another key". A broadcast made on purpose for the Vertical key is prepared, not yellow.
   */
  intendedStreamId: z.string().nullable().default(null),
  /**
   * A preset press made it (one-click create), for the key in `intendedStreamId`. Persisted, so the
   * next press reuses it rather than making another, across a restart and whatever its bind did
   * (shared/presetPress.ts, rule 3). Absent on a record from Schedule, prepare-and-go, or before.
   */
  pressMade: z.boolean().optional(),
  /**
   * When a preset press stopped reusing it: a read by id found it complete or revoked, or missing
   * for the sweep's grace while the read answered for something else. Only presses read this; the
   * sweep keeps its own `airedAt` and `retiredAt`, so a wrong finding never hides a broadcast from
   * cleanup, and it is cleared if the broadcast shows on a list again (sixth review of #121).
   */
  pressEndedAt: z.string().nullable().optional(),
});
export type PreparedBroadcast = z.infer<typeof preparedBroadcastSchema>;

export const storeSchema = z.object({
  credentials: credentialsSchema.prefault({ clientId: "", clientSecret: "", refreshToken: "" }),
  liveEligibility: liveEligibilitySchema.prefault({
    mode: "unknown",
    reason: null,
    message: null,
    checkedAt: null,
  }),
  presets: z.array(presetSchema).prefault([]),
  defaults: defaultSettingsSchema.prefault({
    defaultCategory: null,
    defaultStreamBoundId: null,
    defaultPrivacy: "public",
    tieWindowMinutes: DEFAULT_TIE_WINDOW_MINUTES,
    sharedKeyPolicy: "soonest",
    latencyPreference: null,
    reuseWindowMinutes: DEFAULT_REUSE_WINDOW_MINUTES,
  }),
  accounts: z.array(accountSchema).prefault([]),
  sessions: z.array(sessionSchema).prefault([]),
  invites: z.array(inviteSchema).prefault([]),
  deviceTokens: z.array(deviceTokenSchema).prefault([]),
  grace: graceSchema.prefault({}),
  // prefault, like every object default here: zod 4 returns a `.default()` as written without
  // parsing it, so `{}` would leave `enforcing` undefined instead of on.
  crossSite: crossSiteSchema.prefault({}),
  quota: quotaSchema.prefault({ date: null, used: 0 }),
  webhook: webhookSchema.prefault({ url: null }),
  notify: notifySchema.prefault({ ntfyServer: "https://ntfy.sh", ntfyTopic: "", publicBaseUrl: "" }),
  service: serviceSchema.prefault({ apiEnabled: true }),
  targetPin: targetPinSchema.nullable().default(null),
  /**
   * The "Companion address": the http(s) origin of the operator's Companion, where the fill page
   * may send them back after applying (`/fill?redirect=companion`, or any URL on this origin).
   * Null while unset. Validated and normalised by `parseCompanionAddress` on the way in; a plain
   * nullable string, so `.default(null)` is the whole default and there is no object to prefault.
   */
  companionAddress: z.string().nullable().default(null),
  preparedBroadcasts: z.array(preparedBroadcastSchema).prefault([]),
  cache: cacheSchema.prefault({
    status: {
      broadcastId: null,
      title: null,
      privacyStatus: null,
      isLive: false,
      noTarget: false,
    },
    activePresetId: null,
    health: "ok",
    healthMessage: null,
    lastRefreshedAt: null,
  }),
});
export type Store = z.infer<typeof storeSchema>;

export function emptyStore(): Store {
  return storeSchema.parse({});
}
