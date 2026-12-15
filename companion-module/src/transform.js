// @ts-check
// Pure helpers for the YT Companion middleware module. Kept free of the Companion SDK so they
// can be unit-tested directly (see transform.test.js) without a running Companion instance.

/** Arabic (and other right-to-left scripts), which Companion's bundled fonts cannot draw. */
// Ends at U+FEFC, short of U+FEFF: the byte-order mark a label pasted from a document can carry.
const RTL_SCRIPT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/;

/**
 * Whether Companion's own fonts can draw `text` on a key. False for Arabic (and the other
 * right-to-left scripts), which they draw as a row of boxes: the module shows those as the PNGs
 * the server draws instead.
 * @param {string} text
 */
export function companionCanDraw(text) {
  return !RTL_SCRIPT.test(text);
}

/**
 * What a press of Undo would do, for the Undo key's value line: 'nothing' when it would be refused,
 * 'to public' (and so on) when it would also change the broadcast's privacy, 'ready' otherwise. The
 * title it would put back is not used: an Arabic title is a row of boxes on a key.
 * @param {Record<string, any>} s the state frame
 */
function undoState(s) {
  const undo = s.undo;
  if (!undo) return 'nothing';
  const privacy = undo.privacy && undo.privacy !== s.status?.privacyStatus ? `to ${undo.privacy}` : '';
  // A preset press landed on another broadcast after the point: Undo reverts the target's earlier
  // change, not that press (caveat rules, 2026-12-15).
  if (undo.elsewhere) return privacy ? `earlier, ${privacy}` : 'earlier';
  return privacy || 'ready';
}

/**
 * `undo_label`: the title Undo goes back to; after a press on another broadcast, the sentence the
 * dashboard shows (shared `undoElsewhereHint`, hand-aligned: this module cannot import it).
 * @param {Record<string, any>} s the state frame
 */
function undoLabel(s) {
  const undo = s.undo;
  if (!undo) return '';
  if (!undo.elsewhere) return undo.label ?? '';
  const on = undo.targetTitle ? `\u201c${undo.targetTitle}\u201d` : 'the target';
  const back = undo.label && undo.label !== undo.targetTitle ? `, back to \u201c${undo.label}\u201d` : '';
  // The privacy it puts back, when that differs: all a privacy-only change leaves to say (QA of
  // #124, note 6).
  const privacy = undo.privacy && undo.privacy !== s.status?.privacyStatus ? ` (privacy back to ${undo.privacy})` : '';
  const press = undo.elsewhere.title ? `on \u201c${undo.elsewhere.title}\u201d` : 'on another broadcast';
  return `Reverts the earlier change on ${on}${back}${privacy}. The last press, ${press}, can\u2019t be undone here.`;
}

/**
 * Maps the middleware's nested `DashboardState` (as carried by the WebSocket `state` frame) onto
 * Companion variable values. Tolerates a missing/partial state (e.g. an early frame before the
 * server's first push). `presets` is used to resolve `active_preset_title` from `activePresetId`.
 * `link`, when given, is the state socket: while it is down the health reading is the frame's no
 * longer, but `LINK_DOWN_HEALTH` (the frame is as old as the outage).
 * @param {Record<string, any>} state
 * @param {Array<{ id: string, title?: string }>} [presets]
 * @param {unknown} [link]
 */
export function mapVariables(state, presets = [], link = undefined) {
  const s = state ?? {};
  const status = s.status ?? {};
  const quota = s.quota ?? {};
  const num = (/** @type {unknown} */ v) => (typeof v === 'number' ? v : 0);
  const active = (presets ?? []).find((p) => p.id === s.activePresetId);
  return {
    display_label: s.displayLabel ?? '',
    live_title: status.title ?? '',
    active_preset_id: s.activePresetId ?? '',
    active_preset_title: active?.title ?? '',
    is_live: Boolean(status.isLive),
    no_target: Boolean(status.noTarget),
    privacy: status.privacyStatus ?? '',
    ...(link !== undefined && isLinkDown(link)
      ? LINK_DOWN_HEALTH
      : { health: s.health ?? '', health_message: s.healthMessage ?? '' }),
    busy: Boolean(s.busy),
    api_enabled: s.apiEnabled !== false,
    quota_used: num(quota.used),
    quota_limit: num(quota.limit),
    quota_remaining: num(quota.remaining),
    undo_label: undoLabel(s),
    undo_state: undoState(s),
    target_conflict: s.targetConflict?.code ?? '',
    target_conflict_message: s.targetConflict?.message ?? '',
    ...targetVariables(s),
    ...ingestionVariables(s),
    ...preparedVariables(s),
    ...airVariables(s),
    // No link given (an early caller) reads the frame as it is.
    ...pressVariables(s, link === undefined ? 'connected' : link),
  };
}

/** What the press readout reads while it is not known: the link is down, or no frame says. */
export const PRESS_UNKNOWN = Object.freeze({ press_action: 'unknown', press_title: '', press_text: 'Not known' });

/**
 * The server's reasons for a press that would do nothing, shortened for a key. Matched on words
 * the server's sentences carry (shared/presetPress.ts), since this module is bundled standalone and
 * cannot import them; anything else reads "No press", which is still true.
 */
const PRESS_NONE_TEXT = [
  [/paused/i, 'Paused'],
  [/^not known/i, 'Not known'],
  [/will not let this channel create/i, "Can't create"],
  [/no default stream key/i, 'No key set'],
];

/**
 * What the next preset press will do (DashboardState.nextPress), as Companion variables: it
 * updates the broadcast named, creates a new one starting now, or does nothing (`none`). The server
 * decides it with the same rule the press uses. While the link is down the last frame is as old as
 * the outage, so it reads unknown, as health does.
 * @param {Record<string, any> | undefined} state
 * @param {unknown} link
 * @returns {{ press_action: string, press_title: string, press_text: string }}
 */
export function pressVariables(state, link) {
  const next = state?.nextPress ?? null;
  if (isLinkDown(link) || !next) return { ...PRESS_UNKNOWN };
  if (next.action === 'update') {
    const title = typeof next.title === 'string' ? next.title : '';
    // No title in press_text: plain text on a key leaves an Arabic title unshaped and a long one
    // overflowing. The title stays in press_title, and press_title_image draws it Arabic-safe
    // (fifteenth review of #121, item 4).
    return { press_action: 'update', press_title: title, press_text: 'Updates' };
  }
  // Beside a broadcast waiting on its key, briefly why that one is not reused, with no title
  // (QA of #121, UX 1): "Creates new (next in 3d)".
  if (next.action === 'create') {
    const why = typeof next.short === 'string' && next.short ? ` (${next.short})` : '';
    return { press_action: 'create', press_title: '', press_text: `Creates new${why}` };
  }
  if (next.action === 'none') {
    const reason = typeof next.reason === 'string' ? next.reason : '';
    const hit = PRESS_NONE_TEXT.find(([pattern]) => /** @type {RegExp} */ (pattern).test(reason));
    return { press_action: 'none', press_title: '', press_text: hit ? /** @type {string} */ (hit[1]) : 'No press' };
  }
  return { ...PRESS_UNKNOWN };
}

/**
 * What a preset press did, from its answer's `press`: "Created “X” — link" or "Updated “X”" (with
 * ", its start moved to now" when it was), for `$(ytmeta:last_press)` and the log. A press that landed with part of it undone (its broadcast is
 * not on the OBS key, so it won't air) carries the server's warning after it, so the key showing
 * `last_press` never reads as a clean landing (tenth review of #121); `last_error` has it too
 * ({@link lastErrorAfter}). Null for a refusal, or a server that does not say.
 * @param {any} json
 * @returns {string | null}
 */
export function pressAnswer(json) {
  const press = json?.success === true ? json.press : null;
  if (!press || (press.action !== 'created' && press.action !== 'updated')) return null;
  const named = typeof press.title === 'string' && press.title ? `\u201c${press.title}\u201d` : 'the broadcast';
  const warning = typeof json.warning === 'string' && json.warning.trim() ? `. ${json.warning.trim()}` : '';
  // Its start had passed and the same write moved it to now, as the dashboard says it.
  const moved = press.movedStart === true ? ', its start moved to now' : '';
  // Off the target: Undo acts on the target, so it cannot take this press back (caveat rules).
  const off = press.offTarget === true ? ' (not the target, so Undo can\u2019t undo it)' : '';
  if (press.action === 'updated') return `Updated ${named}${moved}${off}${warning}`;
  return `Created ${named}${off}${warning}${typeof press.url === 'string' && press.url ? ` \u2014 ${press.url}` : ''}`;
}

/**
 * "If OBS starts now, what airs?" as Companion variables (PRD-18), plus the broadcasts on the
 * encoder's key that this app did not make. Usually Studio's, created when its Stream tab was
 * opened, with the previous show's title.
 *
 * Taken from the frame as-is, like the target, ingestion and prepared readouts: the middleware
 * words it from the shared glossary, and this module is bundled standalone and cannot import that.
 * Unread leftovers (null, while something is on air) count as none.
 * @param {Record<string, any> | undefined} state
 */
export function airVariables(state) {
  const air = state?.air ?? null;
  const leftovers = Array.isArray(air?.leftovers) ? air.leftovers : [];
  return {
    air_state: air?.state ?? '',
    // Never blank: an empty label left the AIR key with no value line (API off, or no read yet)
    air_label: air?.label || 'Not known',
    air_title: air?.title ?? '',
    studio_leftovers: leftovers.length,
    studio_leftover_title: leftovers[0]?.title ?? '',
  };
}

/** U+2066 LRI, U+2067 RLI, U+2068 FSI, U+2069 PDI. */
const BIDI_ISOLATES = /[⁦-⁩]/g;

/**
 * The variables worded by the server: sentences into which it embeds titles wrapped in
 * U+2068…U+2069, so an Arabic title keeps its quotes in place in a browser. The prepare-and-go
 * answer, action errors, the health message and the target-pick explanation.
 */
const SERVER_SENTENCE_VARIABLES = new Set(['go_message', 'last_error', 'health_message', 'target_conflict_message']);

/**
 * Variable values with the server's bidi isolates taken out of its sentences (PRD-18 review). A
 * Companion key is not a browser: it can draw those invisible characters as boxes, and a message
 * compared against plain text would never match. Only the server-worded messages are touched.
 * Titles and every other value pass through as they came, because an isolate in a title was
 * typed there by an operator, and may be there on purpose.
 * @param {Record<string, any>} values
 * @returns {Record<string, any>}
 */
export function plainVariables(values) {
  /** @type {Record<string, any>} */
  const out = {};
  for (const [key, value] of Object.entries(values)) {
    out[key] = SERVER_SENTENCE_VARIABLES.has(key) && typeof value === 'string' ? value.replace(BIDI_ISOLATES, '') : value;
  }
  return out;
}

/**
 * The "nothing will air" alarm (PRD-18), amber on the key: true only on an explicit "nothing will
 * air". Unknown is not nothing. A key that lights whenever the app has not read the channel yet is
 * a key the operator learns to ignore, and then it is ignored on the night it is right.
 * @param {Record<string, any> | undefined} state
 */
export function nothingWillAir(state) {
  return state?.air?.state === 'nothing';
}

/**
 * True when a broadcast this app did not make sits on the encoder's key (PRD-18).
 * @param {Record<string, any> | undefined} state
 */
export function hasStudioLeftover(state) {
  const leftovers = state?.air?.leftovers;
  return Array.isArray(leftovers) && leftovers.length > 0;
}

/** The GO key at rest: blank until a press, and again whenever the link to the app comes up. */
export const GO_IDLE = Object.freeze({ go_state: '', go_message: '' });

/**
 * What `go_state` becomes when the link to the app comes up (QA 2026-12-10, CMP-11): idle. A
 * `ready` from before says nothing about an app that has restarted since, possibly on a fresh data
 * dir, so the GO key must not keep claiming it. A press still running (or queued) is left to
 * finish: it writes its own answer. Asked of the presses, not of `go_state`, so a `working` no
 * press is behind any more is cleared too (review of #109). null means leave it.
 * @param {boolean} pressInFlight
 */
export function goAfterReconnect(pressInFlight) {
  return pressInFlight ? null : GO_IDLE;
}

/** Set before every prepare-and-go press, so a `ready` from an earlier press can never carry over. */
export const GO_WORKING = Object.freeze({ go_state: 'working', go_message: 'Preparing the broadcast…' });

/**
 * Waits until the host reads back `expected`, polling `read` every `intervalMs`, for up to
 * `timeoutMs`. Answers whether it did.
 *
 * Why prepare-and-go needs it: a module's `setVariableValues` is not applied the moment it is
 * called. Companion 5.1.4 (ChildHandlerLegacy) passes a module's values through a per-connection
 * VariableValueBatcher that commits them up to 20 ms later when values arrived in the last 20 ms,
 * and it answers the action as done when the callback resolves. So a sequential Action Group's
 * Logic: If could read `go_state` before this press's answer was in, and see the last press's
 * instead. Reading the variable back through Companion (`parseVariablesInString` answers from the
 * same store the If reads) before the callback resolves is the only ordering the module can prove.
 *
 * A read that throws counts as "not yet". Each read is raced against the time left, so a read
 * that never answers (a stalled IPC call) cannot hold the press past `timeoutMs`. `stop` ends the
 * wait early, answering false: the value it waits for has been replaced by another.
 * @param {() => Promise<string>} read
 * @param {string} expected
 * @param {{ timeoutMs: number, intervalMs: number, stop?: () => boolean, now?: () => number, sleep?: (ms: number) => Promise<void> }} opts
 * @returns {Promise<boolean>}
 */
export async function untilRead(read, expected, opts) {
  const now = opts.now ?? (() => Date.now());
  const sleep = opts.sleep ?? ((/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + opts.timeoutMs;
  const TIMED_OUT = Symbol('timed out');
  for (;;) {
    if (opts.stop?.()) return false;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    try {
      const left = Math.max(0, deadline - now());
      const got = await Promise.race([
        read(),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(TIMED_OUT), left);
        }),
      ]);
      if (got === TIMED_OUT) return false;
      if (got === expected) return true;
    } catch {
      // Not readable yet: same as not there yet.
    } finally {
      clearTimeout(timer);
    }
    if (now() >= deadline) return false;
    await sleep(opts.intervalMs);
  }
}

const GO_STATES = new Set(['ready', 'refused', 'failed']);

/**
 * The prepare-and-go answer as variables (PRD-18). `go_state` is what a button's next step, OBS
 * Start Streaming, is gated on. So it reads `ready` only when the server says `ready` in so many
 * words. Anything else, a 200 without a readout included, is `failed`: the next step starts the
 * encoder, and the only safe reading of "I do not know" is "do not".
 * @param {number} status
 * @param {Record<string, any> | undefined} json
 */
export function goVariables(status, json) {
  const go = json?.go;
  if (go && GO_STATES.has(go.state)) {
    return { go_state: go.state, go_message: String(go.message ?? '') };
  }
  const message = json?.error?.message ?? `Unexpected answer from the app (HTTP ${status}).`;
  return { go_state: 'failed', go_message: String(message) };
}

/**
 * The target readout as Companion variables (issue 076) — where will the next press land, and was
 * that target known or guessed?
 *
 * On air the answer is not in doubt: the encoder feeds exactly one broadcast, so resolution stops
 * there. Off air it is inference — a stale filter, then four ranking rules over whatever upcoming
 * broadcasts happen to exist — and the write lands on a broadcast the operator never named. The
 * dashboard shows that evidence; without these variables the surface showed none of it, and a
 * press looked identical either way.
 *
 * The state and its words are taken from the frame as-is, for the same reason the ingestion and
 * prepared readouts are: the middleware resolves them from the shared glossary before pushing, and
 * this module is bundled standalone and cannot import that glossary. A classifier re-written here
 * is a copy that drifts the first time the ranking rules are corrected — and those rules are the
 * ones that decide where a write lands.
 * @param {Record<string, any> | undefined} state
 */
export function targetVariables(state) {
  const target = state?.target ?? null;
  return {
    target_state: target?.state ?? '',
    target_title: target?.title ?? '',
    target_label: target?.label ?? '',
  };
}

/**
 * The refusal for a press that asked to happen only on air, while nothing is on air (issue 076) —
 * or `undefined` when the press may go ahead.
 *
 * Why an option and not a rule: off-air presses are the normal way a show is set up, so refusing
 * them by default would break every existing install. The option is how an operator opts into
 * strictness for the keys they press *mid-show*, where "it landed on some other broadcast" is
 * discovered after the fact or never.
 *
 * An unknown state counts as off air. The link can be down, or no frame has arrived yet — either
 * way the module cannot say a broadcast is airing, and a strict key must not press on a guess
 * about whether it is guessing.
 *
 * That is why the link is a parameter and not something inferred from `state`: the last frame is
 * kept as-is when the socket drops, so `isLive` goes on reading true for a show that may have
 * ended minutes ago. A strict key has to refuse on the stale frame, not press on it.
 * @param {{ onAirOnly?: unknown } | undefined} options
 * @param {Record<string, any> | undefined} state
 * @param {unknown} link the state-socket link; anything but `connected` counts as off air
 * @returns {string | undefined}
 */
export function offAirRefusal(options, state, link) {
  if (options?.onAirOnly !== true) return undefined;
  if (isLinkDown(link))
    return 'Not on air \u2014 this key is set to press only while a broadcast is airing, and the link to the app is down, so what it last said about the channel may be minutes old. Wait for the link to come back, or clear "Only when on air" on this key.';
  if (state?.status?.isLive === true) return undefined;
  const target = state?.target ?? null;
  const lead = 'Not on air \u2014 this key is set to press only while a broadcast is airing'
  const clear = 'clear "Only when on air" on this key'
  // A pin is the operator's own answer to "which broadcast": nothing on the dashboard needs
  // settling, the broadcast is simply not live yet.
  if (target?.state === 'pinned') {
    const named = target.title ? `\u201c${target.title}\u201d, the broadcast pinned on the Broadcasts page,` : 'the broadcast pinned on the Broadcasts page'
    return `${lead}, and ${named} is not live yet. Press again once it is on air, or ${clear}.`
  }
  // Before the first refresh the app has not read the channel: it has picked nothing yet.
  if (target?.state === 'unknown') {
    return `${lead}, and the app has not read the channel yet, so where the write would land is not known yet. Wait a moment, or ${clear}.`
  }
  const where =
    target?.state === 'none'
      ? 'there is nothing on the channel to edit'
      : target?.title
        ? `the write would land on \u201c${target.title}\u201d, which the app chose for you`
        : 'the write would land on whichever broadcast the app picks';
  return `${lead}, and ${where}. Settle the target on the dashboard, or ${clear}.`;
}

/**
 * The ingestion readout as Companion variables (issue 059) — is video actually arriving at
 * YouTube on the key OBS pushes to?
 *
 * The state and its label are taken from the frame as-is rather than derived here. The middleware
 * resolves them from the shared glossary before pushing, and a classifier duplicated in this
 * module — which is bundled standalone and cannot import that glossary — is a copy that would
 * drift the first time the mapping is corrected.
 *
 * `ingestion_checked_at` is not decoration: "receiving video" from twenty minutes ago is a fact
 * about twenty minutes ago, and a key that shows the state without the stamp is a key that says
 * the encoder is fine while OBS sits disconnected.
 * @param {Record<string, any> | undefined} state
 */
export function ingestionVariables(state) {
  const ingestion = state?.ingestion ?? null;
  return {
    ingestion_state: ingestion?.state ?? '',
    ingestion_label: ingestion?.label ?? '',
    ingestion_key: ingestion?.streamTitle ?? '',
    ingestion_checked_at: ingestion?.checkedAt ?? '',
  };
}

/**
 * The prepared-broadcast readout as Companion variables (issue 063) — is tonight's broadcast made,
 * and will the encoder reach it?
 *
 * The state and its words are taken from the frame as-is, for the same reason the ingestion
 * readout's are: the middleware resolves them from the shared glossary before pushing, and this
 * module is bundled standalone and cannot import that glossary. A classifier re-written here is a
 * copy that drifts the first time the wording is corrected.
 *
 * `prepared_url` is the one an operator actually asks for mid-setup — the link to send out — so it
 * is a variable a key can print rather than something only the dashboard holds.
 * @param {Record<string, any> | undefined} state
 */
export function preparedVariables(state) {
  const prepared = state?.prepared ?? null;
  return {
    prepared_state: prepared?.state ?? '',
    prepared_label: prepared?.label ?? '',
    prepared_id: prepared?.id ?? '',
    prepared_title: prepared?.title ?? '',
    prepared_url: prepared?.watchUrl ?? '',
    prepared_start: prepared?.scheduledStartTime ?? '',
  };
}

/** How long after a clock time has passed it is still read as today rather than tomorrow. */
const CLOCK_LOOKBACK_MS = 60 * 60 * 1000;

/**
 * Turns what an operator can type on a button option into the ISO instant the middleware needs
 * (issue 063).
 *
 * A key press cannot open a date picker, and YouTube requires a scheduled start on every broadcast
 * it creates — so the start time has to survive being typed once, months ago, into a button that
 * is pressed every week. That rules out an ISO timestamp as the everyday form: it names one date.
 * The forms that keep working are the ones relative to the press.
 *
 *   - `19:30`  — tonight at that time, in the time zone of the machine running Companion. Already
 *                past by less than an hour, it stays today: the operator who presses at 19:33 for
 *                a 19:30 show means tonight, and scheduling that a day out is not a small mistake.
 *                Past by more, it rolls to tomorrow — which is what a morning press for an evening
 *                repeat means.
 *   - `+45`, `+45m`, `+2h` — that far from now.
 *   - `now`    — immediately; the broadcast waits on the encoder.
 *   - a full ISO timestamp, for the one-off scheduled weeks ahead.
 *
 * Returns the instant or the refusal, never both, and the refusal names the forms — there is no
 * second chance to ask.
 * @param {unknown} raw
 * @param {number} nowMs
 * @returns {{ iso?: string, error?: string }}
 */
export function resolveScheduledStart(raw, nowMs) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) {
    return { error: 'No start time — a broadcast needs one. Try 19:30, +45m, now, or a full date and time.' };
  }
  const lower = text.toLowerCase();
  if (lower === 'now') return { iso: new Date(nowMs).toISOString() };

  const relative = /^\+\s*(\d+)\s*([mh]?)$/.exec(lower);
  if (relative) {
    const amount = Number(relative[1]);
    const ms = relative[2] === 'h' ? amount * 60 * 60_000 : amount * 60_000;
    return { iso: new Date(nowMs + ms).toISOString() };
  }

  const clock = /^(\d{1,2}):(\d{2})$/.exec(lower);
  if (clock) {
    const hours = Number(clock[1]);
    const minutes = Number(clock[2]);
    if (hours > 23 || minutes > 59) {
      return { error: `“${text}” is not a time of day — hours run 0-23 and minutes 0-59.` };
    }
    const at = new Date(nowMs);
    at.setHours(hours, minutes, 0, 0);
    // Long past means they mean tomorrow; just past means they are running late.
    if (nowMs - at.getTime() > CLOCK_LOOKBACK_MS) at.setDate(at.getDate() + 1);
    return { iso: at.toISOString() };
  }

  // Bare digits are never a date here, whatever `Date.parse` makes of them: `1930` is the dropped
  // colon in `19:30`, and parsing it to the first of January 1930 would send that as the start
  // time of a real broadcast. Refused, so the typo is a message rather than a ghost on the channel.
  if (!/^\d+$/.test(text)) {
    const parsed = Date.parse(text);
    if (!Number.isNaN(parsed)) return { iso: new Date(parsed).toISOString() };
  }
  return {
    error: `“${text}” is not a start time this understands. Try 19:30, +45m, now, or a full date and time.`,
  };
}

/**
 * Builds the body for POST /api/dashboard/broadcasts/prepare from a button's options (issue 063).
 *
 * Everything refusable is refused here, before the request: creating a broadcast is a write that
 * puts a public link into the world, and an insert that was going to fail anyway is a ghost on the
 * channel somebody has to clean up.
 *
 * Blank options are **omitted, never sent empty**. The server's fallback chain is the option, then
 * the preset's, then the app default — a blank string is a value and would win over both, which is
 * how a key would create an untitled broadcast out of a field nobody filled in.
 *
 * @param {{ presetId?: unknown, vars?: unknown, title?: unknown, description?: unknown, privacyStatus?: unknown, category?: unknown, streamId?: unknown, start?: unknown }} options
 * @param {number} nowMs
 * @returns {{ body?: Record<string, any>, error?: string, warning?: string }}
 */
export function prepareBody(options, nowMs) {
  const text = (/** @type {unknown} */ v) => (typeof v === 'string' ? v.trim() : '');
  const presetId = text(options?.presetId);
  const title = text(options?.title);
  if (!presetId && !title) {
    return { error: 'Nothing to prepare from — choose a preset, or type a title on the button.' };
  }

  const { iso, error } = resolveScheduledStart(options?.start, nowMs);
  if (error) return { error };

  /** @type {Record<string, any>} */
  const body = { scheduledStartTime: iso };
  if (presetId) body.presetId = presetId;
  if (title) body.title = title;
  const description = text(options?.description);
  if (description) body.description = description;
  const privacyStatus = text(options?.privacyStatus);
  if (privacyStatus) body.privacyStatus = privacyStatus;
  const category = text(options?.category);
  if (category) body.category = category;
  const streamId = text(options?.streamId);
  if (streamId) body.streamId = streamId;

  // Bad vars JSON does not cancel the press. The preset's own text is what gets used when a
  // variable is missing, and the server refuses the whole thing if one is genuinely unresolved —
  // so the honest outcome is to send the press without them and say so, not to swallow the button.
  let warning;
  const vars = options?.vars;
  if (vars && typeof vars === 'object') {
    body.vars = vars;
  } else {
    const rawVars = text(vars);
    if (rawVars) {
      try {
        body.vars = JSON.parse(rawVars);
      } catch (err) {
        warning = `Ignoring unreadable template vars JSON: ${err instanceof Error ? err.message : String(err)}`
      }
    }
  }

  return warning ? { body, warning } : { body };
}

/**
 * The prepare-and-go request (PRD-18). The same fields as `prepareBody`, except that neither a
 * preset nor a title is required: a broadcast already prepared and bound is reused without one,
 * and the server refuses, saying why, when there is nothing to reuse and nothing to make one from.
 *
 * A start of `now` is sent as no start time at all: the app then uses its own now. Resolved here,
 * two presses of one key would differ by milliseconds, and the app could not tell a double press
 * (which joins the press already running) from two different requests. An explicit time is sent.
 * @param {Record<string, any>} options
 * @param {number} nowMs
 * @returns {{ body?: Record<string, any>, error?: string, warning?: string }}
 */
export function goBody(options, nowMs) {
  const text = (/** @type {unknown} */ v) => (typeof v === 'string' ? v.trim() : '');
  const isNow = text(options?.start).toLowerCase() === 'now';
  /** @type {{ body?: Record<string, any>, error?: string, warning?: string }} */
  let result;
  if (text(options?.presetId) || text(options?.title)) {
    result = prepareBody(options, nowMs);
  } else {
    const { iso, error } = resolveScheduledStart(options?.start, nowMs);
    if (error) return { error };
    /** @type {Record<string, any>} */
    const body = { scheduledStartTime: iso };
    for (const key of ['privacyStatus', 'category', 'streamId']) {
      const value = text(options?.[key]);
      if (value) body[key] = value;
    }
    result = { body };
  }
  if (isNow && result.body) delete result.body.scheduledStartTime;
  return result;
}

/**
 * Normalises a middleware PNG field into the base64 string Companion's `png64` expects: strips
 * a `data:image/...;base64,` prefix if present and trims whitespace. Returns undefined when
 * there is no usable image, so a feedback can fall through to no override.
 * @param {unknown} value
 * @returns {string | undefined}
 */
export function toPng64(value) {
  if (typeof value !== 'string') return undefined;
  const stripped = value.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '').trim();
  return stripped.length > 0 ? stripped : undefined;
}

/**
 * What an apply key shows once its preset is gone from the app (QA 2026-12-10, PRE-04): the key
 * kept its old label, so it looked like it still applied something. Grey, like a key with nothing
 * behind it, and never the preset's raw id, which means nothing to an operator.
 */
// Colours as numbers (white on rgb(72, 72, 72)): `rgb` is defined further down this file.
export const NO_PRESET_STYLE = Object.freeze({ text: 'NO PRESET', color: 0xffffff, bgcolor: 0x484848 });

/**
 * The `preset_missing` feedback: NO_PRESET_STYLE when the preset list no longer has the key's
 * preset, else nothing. `presets` null means the list could not be read, which says nothing about
 * the preset, so the key is left alone.
 * @param {Array<{ id: string }> | null} presets
 * @param {string} presetId
 */
export function presetMissingStyle(presets, presetId) {
  // No preset chosen yet (a feedback just added by hand): nothing is missing (review of #109).
  if (!presets || !presetId) return {};
  return presets.some((p) => p.id === presetId) ? {} : NO_PRESET_STYLE;
}

/**
 * What the `preset_label_image` feedback puts on an apply key: the preset's label PNG, read from
 * /api/feedback/preset-labels with the preset list. A server too old to send one gets the label as
 * text when Companion can draw it (never an Arabic one). A preset no longer in the list gets
 * NO_PRESET_STYLE. Never the raw id.
 * @param {Record<string, unknown> | undefined} labels preset id → base64 PNG
 * @param {string} presetId
 * @param {Array<{ id: string, slug?: string, title?: string }> | null} presets null while unread
 * @returns {Record<string, any>}
 */
export function presetLabelStyle(labels, presetId, presets) {
  if (!presets || !presetId) return {};
  const preset = presets.find((p) => p.id === presetId);
  if (!preset) return NO_PRESET_STYLE;
  const png64 = toPng64(labels?.[presetId]);
  if (png64) return { png64 };
  // No image (an older server): the label as text, only when Companion can draw it. An Arabic
  // label would be a row of boxes, worse than the key's own text (review of #109).
  const text = preset.slug?.trim() || preset.title || '';
  return text && companionCanDraw(text) ? { text } : {};
}

/**
 * The feedbacks that follow the preset list, not the state frames: re-checked each time the lists
 * are read (on start, on a settings change, when a state push says the presets changed, and on
 * Refresh lists).
 */
export const LIST_FEEDBACK_IDS = Object.freeze(['preset_label_image', 'preset_missing']);

/**
 * The two images the server draws: the state field each comes in, the image feedback that puts
 * it on a whole key, and the variable that carries it for an Image element (Companion 5).
 * @type {ReadonlyArray<{ feedbackId: string, field: string, variableId: string }>}
 */
export const IMAGE_FEEDBACKS = Object.freeze([
  { feedbackId: 'slug_image', field: 'slugPng', variableId: 'slug_png' },
  { feedbackId: 'title_image', field: 'titlePng', variableId: 'title_png' },
  // The title the next preset press updates (fifteenth review of #121, item 4).
  { feedbackId: 'press_title_image', field: 'pressTitlePng', variableId: 'press_title_png' },
]);

/**
 * A middleware PNG as a `data:image/png;base64,` URI, the form Companion's Image element takes
 * from an expression, or '' when there is no image (an Image element given '' draws nothing).
 * @param {unknown} value
 * @returns {string}
 */
export function toPngDataUri(value) {
  const png64 = toPng64(value);
  return png64 ? `data:image/png;base64,${png64}` : '';
}

/**
 * The PNG an image feedback draws, as Companion's `png64` takes it, read from the field
 * `IMAGE_FEEDBACKS` names for it. Undefined when there is no image (or no such image feedback).
 * @param {string} feedbackId
 * @param {Record<string, any> | undefined} state
 * @returns {string | undefined}
 */
export function imageFeedbackPng(feedbackId, state) {
  const entry = IMAGE_FEEDBACKS.find((f) => f.feedbackId === feedbackId);
  return entry ? toPng64(state?.[entry.field]) : undefined;
}

/**
 * Every feedback re-checked on every state frame. The image feedbacks are not in it: they are
 * re-checked only when their PNG changed (`changedImageFeedbacks`). `go_state` is not either: it
 * follows the module's own prepare-and-go answer, not the server's frames, and is re-checked
 * when that answer changes. src/presets.test.js fails if a feedback falls outside all three.
 */
export const STATE_FEEDBACK_IDS = Object.freeze([
  'on_air',
  'busy',
  'api_disabled',
  'target_conflict',
  'target_is_guessed',
  'health_state',
  'health_color',
  'ingestion_state',
  'active_preset',
  'link_down',
  'prepared_state',
  'nothing_will_air',
  'studio_leftover',
  'air_state',
  'press_action',
]);

/**
 * The image feedbacks whose PNG differs between two state frames, so only those are re-checked.
 * The server pushes a frame on every change (a busy flag, a quota count), and each re-check of an
 * image feedback sends a 288 px PNG to Companion. The PNGs are compared as Companion receives them
 * (after `toPng64`), so a data-URI prefix or an empty string versus null is not a change.
 * @param {Record<string, any> | undefined} prev the last frame applied ({} after a restart)
 * @param {Record<string, any> | undefined} next the frame just received
 * @returns {string[]}
 */
export function changedImageFeedbacks(prev, next) {
  return IMAGE_FEEDBACKS.filter(({ field }) => toPng64(prev?.[field]) !== toPng64(next?.[field])).map(
    ({ feedbackId }) => feedbackId,
  );
}

/**
 * The image variables (`slug_png`, `title_png`) whose PNG differs between two state frames, as
 * data URIs. Same comparison as `changedImageFeedbacks`, so a variable and its feedback always
 * change together, and the ~30 KB strings are only sent to Companion when the picture changed.
 * @param {Record<string, any> | undefined} prev the last frame applied ({} after a restart)
 * @param {Record<string, any> | undefined} next the frame just received
 * @returns {Record<string, string>}
 */
export function changedImageVariables(prev, next) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const { field, variableId } of IMAGE_FEEDBACKS) {
    if (toPng64(prev?.[field]) !== toPng64(next?.[field])) out[variableId] = toPngDataUri(next?.[field]);
  }
  return out;
}

/**
 * Joins a base URL and path without doubling or dropping the slash between them.
 * @param {string} base
 * @param {string} path
 */
export function joinUrl(base, path) {
  return `${String(base).replace(/\/+$/, '')}/${String(path).replace(/^\/+/, '')}`;
}

/**
 * Builds the middleware's WebSocket state endpoint from the HTTP base URL, forcing the protocol
 * to `ws:` (from `http:`) or `wss:` (from `https:`).
 * @param {string} base
 * @returns {string}
 */
export function wsUrl(base) {
  const u = new URL(joinUrl(base, '/api/feedback/ws'));
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  return u.toString();
}

/**
 * Builds the `Authorization` header carrying the module's device token, or nothing at all when no
 * token is configured. The hosted middleware issues device tokens (PRD-15 §2) and reads them off
 * `Authorization: Bearer` on both the HTTP requests and the WebSocket upgrade.
 *
 * The empty case is deliberately *no header* rather than a bare `Bearer `: the server refuses a
 * credential that was presented and rejected whatever its grace mode says, while silence is
 * exactly what grace mode admits and records. A LAN install with the field left blank must keep
 * working, so a blank field must look blank on the wire.
 * @param {unknown} token
 * @returns {Record<string, string>}
 */
export function bearerHeaders(token) {
  const trimmed = typeof token === 'string' ? token.trim() : '';
  return trimmed ? { Authorization: `Bearer ${trimmed}` } : {};
}

/**
 * The headers for every HTTP call the module makes: the JSON content type, plus the device-token
 * credential when one is configured.
 * @param {unknown} token
 * @returns {Record<string, string>}
 */
export function apiHeaders(token) {
  return { 'Content-Type': 'application/json', ...bearerHeaders(token) };
}

/**
 * How long the state socket's opening handshake may take. A server that accepts the connection
 * and never answers the upgrade (a frozen process, a stalled proxy) would otherwise hold the
 * module on "connecting" for good, with no retry.
 */
export const WS_HANDSHAKE_TIMEOUT_MS = 10_000;

/**
 * The `ws` client options for the state socket. A WebSocket handshake is an HTTP upgrade, so the
 * same bearer header rides along on it — the server checks both surfaces through one seam, and a
 * token sent on only one of them guards nothing.
 * @param {unknown} token
 * @returns {{ handshakeTimeout: number, headers?: Record<string, string> }}
 */
export function wsHandshakeOptions(token) {
  const headers = bearerHeaders(token);
  return Object.keys(headers).length > 0
    ? { handshakeTimeout: WS_HANDSHAKE_TIMEOUT_MS, headers }
    : { handshakeTimeout: WS_HANDSHAKE_TIMEOUT_MS };
}

/**
 * How long the state socket may stay silent before the link counts as down. The server sends a
 * state frame at least every 25 s (a forced resend with its ping), so this is two missed frames
 * and then some. An open socket with nothing on it is a frozen app process (tester report 4). An
 * old process left behind after a restart is not caught here — it keeps sending its frames — and
 * is fixed in the app, which now closes the socket when it shuts down.
 */
export const WATCHDOG_TIMEOUT_MS = 60_000;

/** How often the module checks the time since the last frame. */
export const WATCHDOG_CHECK_MS = 5_000;

/**
 * Whether the state socket has been silent too long: nothing heard since `lastFrameAt` for
 * `timeoutMs`. Both times come from the same monotonic clock (performance.now in main.js), so a
 * wall-clock step cannot read as silence. False when no frame time is known — there is no silence to measure yet.
 * @param {number | undefined} lastFrameAt
 * @param {number} nowMs
 * @param {number} [timeoutMs]
 * @returns {boolean}
 */
export function frameOverdue(lastFrameAt, nowMs, timeoutMs = WATCHDOG_TIMEOUT_MS) {
  if (typeof lastFrameAt !== 'number') return false;
  return nowMs - lastFrameAt >= timeoutMs;
}

/**
 * What `health` and `health_message` read while the state socket is down. Not the last frame's
 * reading: that one is as old as the outage, and a key bound to health must not stay green over a
 * server nobody can hear. Not `offline` either, which is the server saying it cannot reach YouTube.
 */
export const LINK_DOWN_HEALTH = Object.freeze({
  health: 'unknown',
  health_message: 'No link to the app, so its health is not known.',
});

/**
 * The operator-facing explanation for a refused HTTP status, or `undefined` when the status is not
 * an authentication failure.
 *
 * The `/api/dashboard/*` list routes are *not* covered by the server's grace mode — only the action
 * bus and the state socket are (PRD-15 §4). So a blank or wrong token on a seeded deployment leaves
 * a module whose socket is up and whose dropdowns are empty, which reads as "the server has no
 * presets" unless the refusal is said out loud. Which of the two it is decides the wording: silence
 * needs a token, a rejected token needs a new one.
 * @param {number} status
 * @param {unknown} token
 * @returns {string | undefined}
 */
export function authErrorMessage(status, token) {
  if (status !== 401 && status !== 403) return undefined;
  const configured = typeof token === 'string' && token.trim() !== '';
  return configured
    ? `Device token rejected (HTTP ${status}) — it may be revoked, expired or mistyped. Paste a fresh one from Settings → Machines.`
    : `Device token required (HTTP ${status}) — this server has accounts. Paste a device token from Settings → Machines.`;
}

/**
 * The module's link to the middleware, as the key sees it.
 * @typedef {'connected' | 'connecting' | 'disconnected'} LinkState
 */

/**
 * True whenever the state socket is not up. Anything unrecognised counts as down: a key must
 * never read "fine" because the module forgot to say otherwise.
 * @param {unknown} link
 * @returns {boolean}
 */
export function isLinkDown(link) {
  return link !== 'connected';
}

/**
 * Maps the link state onto its variable values. On a laptop, losing the socket meant the machine
 * was off and the operator could see that. Hosted, it means the internet blinked while the stream
 * carries on perfectly — so the state has to be readable *on the key*, not just in Companion's
 * connections list (PRD-15 §4).
 * @param {unknown} link
 * @returns {{ link: LinkState, link_up: boolean }}
 */
export function linkVariables(link) {
  const known = link === 'connected' || link === 'connecting' ? link : 'disconnected';
  return { link: known, link_up: !isLinkDown(known) };
}

/**
 * Turns the middleware's preset list into Companion dropdown choices. Labels prefer
 * `slug · title`, falling back to the title, then the raw id.
 * @param {Array<{ id: string, title?: string, slug?: string }>} presets
 */
export function presetChoices(presets) {
  return (presets ?? []).map((p) => ({
    id: p.id,
    label: p.slug?.trim() ? `${p.slug} · ${p.title}` : p.title || p.id,
  }));
}

/**
 * Formats a failed action's error into the single string bound to the `last_error` variable, so an
 * operator can put the latest failure (e.g. `INVALID_PRESET`, `MISSING_TEMPLATE_VARS`) on a key for
 * on-stream debugging. Prefers `CODE: message`; falls back to whichever half is present, then a
 * generic label. Tolerates a missing/partial envelope (a transport failure carries only a message).
 * @param {{ code?: unknown, message?: unknown } | undefined | null} error
 * @returns {string}
 */
export function formatLastError(error) {
  const code = typeof error?.code === 'string' ? error.code.trim() : '';
  const message = typeof error?.message === 'string' ? error.message.trim() : '';
  if (code && message) return `${code}: ${message}`;
  return code || message || 'unknown error';
}

/**
 * What a prepare press that the server answered 200 means for the deck: the `last_error` value and
 * the log lines. `warning` is a preparation that only half landed (the broadcast exists with a
 * public link, but, say, its key is not bound), which an operator must not press through, so it
 * goes on `last_error` as PREPARE_INCOMPLETE. `notice` is information about a broadcast that landed
 * whole (the latency YouTube would not take): logged, never an error on a key.
 * @param {{ prepared?: { title?: unknown, watchUrl?: unknown } | null, warning?: unknown, notice?: unknown } | undefined | null} json
 * @returns {{ lastError: string, logs: Array<{ level: 'info' | 'warn', text: string }> }}
 */
export function prepareAnswer(json) {
  const title = typeof json?.prepared?.title === 'string' ? json.prepared.title : 'broadcast';
  const url = typeof json?.prepared?.watchUrl === 'string' ? json.prepared.watchUrl : 'no link returned';
  /** @type {Array<{ level: 'info' | 'warn', text: string }>} */
  const logs = [{ level: 'info', text: `Prepared \u201c${title}\u201d \u2014 ${url}` }];
  const warning = typeof json?.warning === 'string' ? json.warning.trim() : '';
  const notice = typeof json?.notice === 'string' ? json.notice.trim() : '';
  if (notice) logs.push({ level: 'info', text: notice });
  if (warning) logs.push({ level: 'warn', text: warning });
  return { lastError: warning ? formatLastError({ code: 'PREPARE_INCOMPLETE', message: warning }) : '', logs };
}

/**
 * Given the latest DashboardState, returns what the API master switch (kill switch) should become
 * on a toggle: enable when it is currently off, otherwise disable. An unknown/missing state is
 * treated as "on", so a first toggle turns it off.
 * @param {Record<string, any> | undefined} state
 * @returns {boolean}
 */
export function nextApiEnabled(state) {
  return state?.apiEnabled === false;
}

// Local RGB packer — same math as the SDK's combineRgb, kept here so this module stays SDK-free
// and unit-testable. `(r << 16) | (g << 8) | b`.
const rgb = (/** @type {number} */ r, /** @type {number} */ g, /** @type {number} */ b) => (r << 16) | (g << 8) | b;

// Canonical key colour per health state. `offline` (issue 017 / PRD-06 §1.2) is deliberately a
// muted slate — a "no link" grey, distinct from `degraded` amber and `auth_error` red, so a
// firewalled rig no longer reads as an auth failure. Unknown states fall back to a dark neutral.
/** @type {Record<string, number>} */
const HEALTH_COLORS = {
  ok: rgb(0, 140, 0), // green
  degraded: rgb(200, 120, 0), // amber
  offline: rgb(90, 98, 112), // slate grey
  auth_error: rgb(200, 0, 0), // red
};

/**
 * Maps a middleware health state onto its canonical Companion key colour (packed RGB). This is the
 * single source of truth the health feedbacks recolor from, so every state — including `offline` —
 * renders a distinct, consistent colour.
 * @param {string | undefined} status
 * @returns {number}
 */
export function healthColor(status) {
  return HEALTH_COLORS[status ?? ''] ?? rgb(60, 66, 78);
}

// The module's non-health key palette — every colour a key can show, defined once here (packed
// RGB) so main.js, presetButtons() and the guide's layout mocks all derive from the same source
// instead of re-hardcoding literals. Health-state colours live in HEALTH_COLORS / healthColor()
// above; these are the rest a rebrand would touch.
//
// The system is broadcast-console tally logic: every key sits on one dark surface at rest, as
// the ATEM and OBS keys on the same deck do, and colour is reserved for state, one colour per
// meaning. The active-preset highlight is violet, not green — green already means "healthy" on
// the health lamp, and two identical greens meaning different things is how keys get misread
// mid-service.
/** @type {{ onAir: number, busy: number, activePreset: number, apiOff: number, linkDown: number, presetIdle: number, targetGuess: number }} */
export const COMPANION_COLORS = {
  // Live states — saturated, white text
  onAir: rgb(220, 28, 28), // On Air — broadcast is live (tally red)
  busy: rgb(26, 98, 224), // Busy — an action is in flight
  activePreset: rgb(112, 46, 220), // Active-preset highlight (violet — green is the health lamp's)
  apiOff: rgb(232, 164, 12), // Kill switch engaged — amber, pair with black text
  // Server link lost — magenta, and magenta on purpose. Every other alarm colour on a deck is
  // already spoken for by something that is still *working*: tally red is on air, amber is the
  // kill switch, slate is health `offline` (the server saying it cannot reach YouTube). This one
  // means the module is not talking to the server at all, and the key it lights is lying about
  // everything else it shows.
  linkDown: rgb(190, 24, 140),
  // The one surface every key has at rest (cool indigo-charcoal); colour is kept for state
  presetIdle: rgb(24, 27, 38),
  // Target is a guess (issue 076) — muted plum. Deliberately not the amber `target_conflict`
  // wears: a conflict says the app can see evidence its aim is wrong, while a guess is the
  // ordinary off-air state and is usually right. One colour for both would train the operator
  // to ignore the one that matters. Muted, too, because it is not an alarm.
  targetGuess: rgb(96, 84, 140),
};

/**
 * The one text size every preset key uses, in every state. It matches the other Companion modules on
 * the studio's Stream Deck (ATEM auto-switch, OBS multi-RTMP), so keys from all three read as one
 * set; at 10.5 "disconnected" on the link key still fit, at 11 it breaks. A number never shrinks,
 * so anything larger breaks words; 'auto' would size each key differently.
 */
export const PRESET_TEXT_SIZE = 10;

/**
 * Builds Companion **preset buttons** (the drag-drop templates in the Presets tab) — one per
 * middleware preset. Each arrives already labelled with the preset's slug/title, already wired to
 * the `apply_preset` action, and already carrying the `active_preset` highlight feedback, so an
 * operator drops it on a key and it applies + self-labels + lights up when active with no config.
 * Returned in the `CompanionPresetDefinitions` shape expected by `setPresetDefinitions`.
 * @param {Array<{ id: string, title?: string, slug?: string }>} presets
 * @returns {Record<string, any>}
 */
export function presetButtons(presets) {
  /** @type {Record<string, any>} */
  const defs = {};
  for (const p of presets ?? []) {
    // The slug, else the title, else the id. A label Companion's fonts can't draw (Arabic) goes on
    // the key as the server's PNG of it: as text it is a row of boxes, and the id that stood in for
    // it is random (nanoid), no label for an operator
    const label = p.slug?.trim() || p.title || p.id;
    const drawable = companionCanDraw(label);
    defs[`apply_${p.id}`] = {
      type: 'button',
      category: 'Apply preset',
      name: p.title || p.id,
      style: {
        text: drawable ? label : '',
        size: PRESET_TEXT_SIZE,
        color: rgb(255, 255, 255),
        bgcolor: COMPANION_COLORS.presetIdle,
      },
      steps: [{ down: [{ actionId: 'apply_preset', options: { presetId: p.id, vars: '' } }], up: [] }],
      feedbacks: [
        ...(drawable ? [] : [{ feedbackId: 'preset_label_image', options: { presetId: p.id } }]),
        {
          feedbackId: 'active_preset',
          options: { presetId: p.id },
          style: { bgcolor: COMPANION_COLORS.activePreset, color: rgb(255, 255, 255) },
        },
        // Last, so it wins: a deleted preset's key says so instead of keeping its label.
        { feedbackId: 'preset_missing', options: { presetId: p.id } },
      ],
    };
  }
  return defs;
}

/**
 * Category dropdown choices with a leading "inherit default" (empty id) entry so the update
 * action can leave the field unchanged.
 * @param {Array<{ id: string, title?: string }>} categories
 */
export function categoryChoices(categories) {
  return [
    { id: '', label: '— inherit default —' },
    ...(categories ?? []).map((c) => ({ id: c.id, label: c.title ?? c.id })),
  ];
}

/**
 * Stream (bound-broadcast) dropdown choices with a leading "inherit default" entry.
 * @param {Array<{ id: string, title?: string }>} streams
 */
export function streamChoices(streams) {
  return [
    { id: '', label: '— inherit default —' },
    ...(streams ?? []).map((s) => ({ id: s.id, label: s.title ?? s.id })),
  ];
}

/**
 * What a newly added "Privacy: set" action starts on. Private, because a key dragged onto the deck
 * and pressed before anyone opened its options must never be what makes a show public. Companion
 * copies an option's default into an action only when the action is created, so keys already on
 * the deck keep the status they were saved with.
 */
export const PRIVACY_SET_DEFAULT = 'private';

/**
 * The Update action's "keep the key the broadcast has" choice: a marker the module turns into
 * `keepStream: true`, never sent as a stream id.
 */
export const KEEP_CURRENT_KEY = '__keep__';

/**
 * The Update action's key choices: keep the current key (the default for new actions), the
 * default key from Settings, which is what `''` has always meant and what buttons saved before
 * this still hold, then each key by name.
 * @param {Array<{ id: string, title?: string }>} streams
 */
export function updateStreamChoices(streams) {
  return [
    { id: KEEP_CURRENT_KEY, label: 'Keep current key' },
    { id: '', label: 'Default key from Settings (moves the broadcast to it)' },
    ...(streams ?? []).map((s) => ({ id: s.id, label: s.title ?? s.id })),
  ];
}

/**
 * The request fields for the Update action's key choice. Keep → `keepStream: true`, which the
 * server answers by leaving the binding alone. The default choice sends nothing, so the server
 * binds the default key from Settings, as it always has. A key sends its id.
 * @param {unknown} choice
 * @returns {{ keepStream?: true, streamBoundId?: string }}
 */
export function updateStreamFields(choice) {
  if (choice === KEEP_CURRENT_KEY) return { keepStream: true };
  if (typeof choice === 'string' && choice !== '') return { streamBoundId: choice };
  return {};
}

/**
 * The failure an action-bus answer carries, as the `last_error` text, or null when it is not one.
 * The bus always answers HTTP 200 and puts `success:false` in the body, so a press the server
 * refused looks like a success to Companion unless the module says otherwise.
 * @param {any} json
 * @returns {string | null}
 */
export function actionRejection(json) {
  if (!json || json.success !== false) return null;
  return formatLastError(json.error);
}

/**
 * The failure an HTTP answer to a press carries, as the `last_error` text, or null when it is not
 * one. A refusal in the body wins, whatever the status. An error status with no refusal in it — a
 * proxy's 502, an Express 404, an empty body — is a failure too: the press did not land, and
 * reading it as a success would clear `last_error` for nothing.
 * @param {any} json
 * @param {{ ok: boolean, status: number, path: string }} http
 * @returns {string | null}
 */
export function answerRejection(json, http) {
  // Only an error object says why; a bare string or null in its place reads "unknown error", and
  // on an error status the status itself says more.
  const readable = json?.error !== null && typeof json?.error === 'object';
  if (!http.ok) {
    return readable ? formatLastError(json.error) : formatLastError({ message: `${http.path} failed: HTTP ${http.status}` });
  }
  return actionRejection(json);
}

/** `last_error` when an app older than this module took an unlisted toggle to private. */
export const OLD_APP_TOGGLE =
  'The app is older than this module, so the toggle made it private. Update the app.';

/**
 * Whether the app ignored the toggle's `unlistedTo: "public"`: an app from before module 2.16.0
 * drops the field and takes unlisted to private, the opposite of what the key now says (second
 * review of #124, item 2). A newer app echoes `unlistedTo` when it honours it, so a private result
 * with the echo is a stale read (say, a Studio edit just before), not an old app.
 * @param {string | null | undefined} before the privacy the module last read
 * @param {any} json the toggle's answer
 * @returns {string | null} `OLD_APP_TOGGLE`, or null
 */
export function toggleIgnoredByOldApp(before, json) {
  if (before !== 'unlisted' || json?.success !== true) return null;
  if (json.unlistedTo === 'public') return null;
  return json.status?.privacyStatus === 'private' ? OLD_APP_TOGGLE : null;
}

/**
 * What `$(ytmeta:last_error)` reads once an answer to a press is in: the refusal for a refused
 * press (answerRejection), the warning for one that landed with a part left undone (a preset whose
 * description could not be built), and blank for a clean landing — so a failure from an hour ago
 * stops reading as the state of things the moment a press works.
 * @param {any} json
 * @param {{ ok: boolean, status: number, path: string }} [http] the HTTP answer; a 200 when left out
 * @returns {string}
 */
export function lastErrorAfter(json, http = { ok: true, status: 200, path: '' }) {
  const rejection = answerRejection(json, http);
  if (rejection) return rejection;
  return typeof json?.warning === 'string' ? json.warning.trim() : '';
}

/**
 * What `$(ytmeta:last_error)` reads after a Refresh lists press: blank when every list was read,
 * else the lists that could not be — or the authentication failure, when that is why, since it
 * says what to do about it.
 * @param {string[]} failures one `path (reason)` per list that could not be read
 * @param {string | undefined} authError
 * @returns {string}
 */
export function listsLastError(failures, authError) {
  if (authError) return formatLastError({ code: 'UNAUTHENTICATED', message: authError });
  if (failures.length === 0) return '';
  return formatLastError({ message: `Could not read ${failures.join(', ')}` });
}

/**
 * Whether a state push says the app's preset list changed since the last one, so the preset
 * dropdowns must be read again. Only a known version that moves counts: the first frame follows a
 * list read on connect anyway, and an app older than `presetsVersion` sends none.
 * @param {Record<string, any> | undefined} prev
 * @param {Record<string, any> | undefined} next
 */
export function presetsChanged(prev, next) {
  const before = prev?.presetsVersion;
  const after = next?.presetsVersion;
  return typeof before === 'string' && typeof after === 'string' && before !== after;
}

/** Said when a preset key is pressed before anyone chose its preset. */
export const NO_PRESET_CHOSEN = 'No preset on this key yet: edit the button and choose a preset.';

/**
 * Preset choices for an action that starts on none: a newly added key names no preset, so pressing
 * it unconfigured refuses clearly instead of applying whichever preset happened to sort first —
 * which may well be a public one.
 * @param {Array<{ id: string, title?: string, slug?: string }>} presets
 */
export function presetChoicesOrNone(presets) {
  return [{ id: '', label: '— choose a preset —' }, ...presetChoices(presets)];
}

/**
 * The body of an Apply preset press. "Only when on air" goes to the server as `onAirOnly`: the
 * module only knows that a show is live, and only the server knows where the press lands. It
 * refuses (NOT_ON_AIR) a press that would create a broadcast or update one that is not on air
 * (eighth review of #121). The module's own check stays the first gate.
 * @param {{ presetId?: unknown, onAirOnly?: unknown }} options
 * @param {Record<string, unknown> | undefined} vars the parsed template values, if any
 * @returns {{ presetId: unknown, vars?: Record<string, unknown>, onAirOnly?: true }}
 */
export function presetPressBody(options, vars) {
  /** @type {{ presetId: unknown, vars?: Record<string, unknown>, onAirOnly?: true }} */
  const body = { presetId: options.presetId };
  if (vars !== undefined) body.vars = vars;
  if (options.onAirOnly === true) body.onAirOnly = true;
  return body;
}
