import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { AuditActor, AuditEntry, AuditOutcome } from "@app/shared";
import { SECRET_DIR_MODE, SECRET_FILE_MODE, tighten, writeSecretFile } from "../storage/secretFiles.js";
import { scrubSecrets } from "../core/secrets.js";

export type { AuditActor, AuditEntry, AuditOutcome } from "@app/shared";

/**
 * The durable audit log (issue 050, PRD-15 §3): a record of what a *person* did that survives a
 * restart, kept deliberately apart from the activity feed in `core/logger.ts`.
 *
 * The two are not the same log wearing different hats. The feed is a 200-entry in-memory ring
 * buffer and wants noise — polls, refreshes, health transitions — so it can be watched live. This
 * wants only human actions, on disk, for months, so it can be searched later. One store serving
 * both gives a feed too quiet to watch and a log too noisy to search, which is why the feed is
 * left exactly as it is.
 *
 * **A file of JSON lines, not a slice of `store.json`.** Every store write rewrites the whole
 * document; appending an audit entry per action there would rewrite the store on every cue of
 * every show. Appending a line does not touch what is already on disk, which is also the closest
 * thing a single file offers to append-only.
 */

/** How long an entry is kept before it is trimmed (PRD-15 §3, "retention ~90 days"). */
export const RETENTION_DAYS = 90;
/**
 * A ceiling on lines regardless of age. Retention alone bounds the log by *time*, and a runaway
 * loop can write a great deal inside ninety days; this bounds it by size as well.
 */
const MAX_ENTRIES = 20_000;
/** Longest string kept in a detail payload. A caller controls these; the log should not grow with them. */
const MAX_STRING = 300;
/** Deepest a detail payload is walked before it is summarised. */
const MAX_DEPTH = 4;
/** Most keys/items kept at one level. */
const MAX_KEYS = 40;
/** How often the retention sweep runs while the process is up. Also runs on the first write. */
const TRIM_INTERVAL_MS = 60 * 60 * 1000;

/** What a caller hands {@link AuditLog.append}; everything else is derived here. */
export interface AuditInput {
  actor: AuditActor;
  method: string;
  /** The path as called, ids and all. Query strings are dropped before this. */
  path: string;
  status: number;
  /** The request body, if any. Redacted here — callers pass it through untouched. */
  body?: unknown;
  /**
   * What the handler answered, if it answered JSON. Read for two facts only, never stored: the
   * error code (the action bus answers 200 with `success: false`), and which broadcast a
   * broadcast route acted on.
   */
  reply?: unknown;
  /** Overrides the derived label, for the rare route whose meaning the path does not carry. */
  action?: string;
  target?: string | null;
  /** The title of `target`, when the caller knows it and the answer does not say it. */
  targetTitle?: string | null;
  notable?: boolean;
}

export class AuditLog {
  private readonly filePath: string;
  private readonly now: () => number;
  private readonly retentionMs: number;
  /** Serializes appends and trims, so a sweep can never interleave with a write. */
  private chain: Promise<unknown> = Promise.resolve();
  private lastTrimAt = 0;
  /** Whether {@link AuditLog.prepareFile} has already run for this process. */
  private prepared = false;

  constructor(filePath: string, opts: { now?: () => number; retentionDays?: number } = {}) {
    this.filePath = filePath;
    this.now = opts.now ?? Date.now;
    this.retentionMs = (opts.retentionDays ?? RETENTION_DAYS) * 24 * 60 * 60 * 1000;
  }

  /** Where the log lives, for the boot banner. */
  get path(): string {
    return this.filePath;
  }

  /**
   * Appends one entry. Returns what was stored, so a caller can assert on it.
   *
   * Failure is reported and swallowed by {@link AuditLog.record} rather than thrown at a caller
   * mid-action — see there for why.
   */
  async append(input: AuditInput): Promise<AuditEntry> {
    const described = describeAction(input.method, input.path);
    const code = errorCodeOf(input.reply);
    const acted = described.broadcast ? broadcastOf(input.reply) : { id: null, title: null };
    const target = input.target !== undefined ? input.target : (described.target ?? acted.id);
    const entry: AuditEntry = {
      id: randomUUID(),
      ts: new Date(this.now()).toISOString(),
      actor: input.actor,
      action: input.action ?? described.action,
      method: input.method,
      path: input.path,
      target,
      targetTitle:
        input.targetTitle !== undefined
          ? input.targetTitle
          : target !== null && (acted.id === null || acted.id === target)
            ? acted.title
            : null,
      // The status decides whenever it says something went wrong; the code decides only when the
      // status says ok but the body says otherwise — the action bus's 200 with `success: false`.
      outcome: code && input.status < 400 ? outcomeOfCode(code, input.status) : outcomeOf(input.status),
      code,
      status: input.status,
      detail: detailOf(input.body),
      notable: input.notable ?? described.notable,
    };

    await this.run(async () => {
      await this.prepareFile();
      await fs.appendFile(this.filePath, `${JSON.stringify(entry)}\n`, {
        encoding: "utf8",
        mode: SECRET_FILE_MODE,
      });
      await this.sweep();
    });
    return entry;
  }

  /**
   * Creates the data directory and tightens both it and the log to secret-material modes — once.
   *
   * The data directory is shared with store.json, so this has to create it as secret material
   * too: an audit write after the directory was recreated would otherwise widen it back to 0755
   * and quietly undo the store's lockdown (issue 067).
   *
   * Once, not per append, because `tighten` warns on a mount this process cannot chmod. Per
   * append that is two console lines for every cue of the evening, which buries the rest of the
   * log in the one situation where the operator most needs to read it. Runs inside the write
   * chain, so it cannot race the append it precedes.
   */
  private async prepareFile(): Promise<void> {
    if (this.prepared) return;
    const dir = path.dirname(this.filePath);
    await fs.mkdir(dir, { recursive: true, mode: SECRET_DIR_MODE });
    await tighten(dir, SECRET_DIR_MODE);
    // Tightens a log left loose by a version that predates issue 067; `appendFile`'s own mode
    // only applies when it creates the file. Marked prepared only once all of it has landed, so
    // a directory that genuinely could not be created is retried on the next append.
    await tighten(this.filePath, SECRET_FILE_MODE);
    this.prepared = true;
  }

  /**
   * Appends without making the failure the caller's problem.
   *
   * The middleware calls this from a response that has already been sent: there is nobody left to
   * tell, and an unhandled rejection would take the process down over a bookkeeping write. A disk
   * that cannot be written to is a real problem, and it belongs in the console, not in a 500 on a
   * cue that otherwise worked.
   */
  record(input: AuditInput): void {
    void this.append(input).catch((err: unknown) => {
      console.error("[audit] failed to record an entry:", err);
    });
  }

  /**
   * Resolves once every append handed over so far has landed on disk.
   *
   * {@link AuditLog.record} deliberately does not make the caller wait — the response has already
   * gone — so there has to be something for a shutdown, or a test, to wait on. Without it the
   * only way to observe a write is to sleep and hope.
   */
  async settled(): Promise<void> {
    await this.chain.catch(() => undefined);
  }

  /**
   * The entries on disk, newest first, capped at `limit`.
   *
   * `notableOnly` narrows *before* the cap, not after. Filtering the newest N would hide a role
   * change that an evening of cues has pushed past the window — exactly the entry the flag exists
   * to surface — while retention is still holding on to it.
   */
  async list(limit = 200, opts: { notableOnly?: boolean } = {}): Promise<AuditEntry[]> {
    const entries = (await this.read()).reverse();
    const matching = opts.notableOnly ? entries.filter((e) => e.notable) : entries;
    return matching.slice(0, Math.max(0, limit));
  }

  /** Drops everything past the retention window (and past the hard cap). Returns what remains. */
  async trim(): Promise<number> {
    let remaining = 0;
    await this.run(async () => {
      remaining = await this.sweep(true);
    });
    return remaining;
  }

  /** Reads and parses the file, oldest first, skipping any line that is not a whole entry. */
  private async read(): Promise<AuditEntry[]> {
    let raw: string;
    try {
      // Scrubbed on the way in as well as on the way out (issue 067). Write-path scrubbing only
      // covers entries this build wrote: a log carried over from before that change, or written
      // in a window where the scrubber had not been told the live token, still holds plaintext,
      // and the retention window is 90 days long. Scrubbing the raw text is safe — the
      // replacement contains no JSON metacharacter — and it reaches `sweep` too, so the next trim
      // rewrites the file without the credential.
      raw = scrubSecrets(await fs.readFile(this.filePath, "utf8"));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    const entries: AuditEntry[] = [];
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        // A crash mid-append leaves a half-written line. Losing it is the cost; losing every
        // entry before it because one line would not parse is not.
        entries.push(JSON.parse(line) as AuditEntry);
      } catch {
        continue;
      }
    }
    return entries;
  }

  /**
   * Applies retention, rewriting the file only when something actually goes. Called inside the
   * write chain, so it never races an append.
   */
  private async sweep(force = false): Promise<number> {
    const now = this.now();
    if (!force && now - this.lastTrimAt < TRIM_INTERVAL_MS) return -1;
    this.lastTrimAt = now;

    const entries = await this.read();
    const cutoff = now - this.retentionMs;
    const kept = entries
      .filter((e) => {
        const ts = Date.parse(e.ts);
        // An unparseable timestamp is kept: dropping an entry because its clock is unreadable is
        // the one deletion an audit log should never make on its own.
        return Number.isNaN(ts) || ts >= cutoff;
      })
      .slice(-MAX_ENTRIES);
    if (kept.length !== entries.length) {
      // Same atomic dance as the store: write beside it, then rename over it, so a crash mid-trim
      // leaves the untrimmed log rather than half a log.
      const tmp = `${this.filePath}.tmp`;
      await writeSecretFile(tmp, kept.map((e) => `${JSON.stringify(e)}\n`).join(""));
      await fs.rename(tmp, this.filePath);
    }
    return kept.length;
  }

  private run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => undefined);
    return next;
  }
}

/** 2xx/3xx is done; 401/403 is the guard saying no; anything else is this server failing. */
function outcomeOf(status: number): AuditOutcome {
  if (status < 400) return "ok";
  if (status === 401 || status === 403) return "refused";
  return "failed";
}

/**
 * The codes that mean the app or YouTube refused and nothing changed: a switch, a guard, a
 * precondition, a confirmation still to be given, or a limit YouTube applies to the channel
 * (BROADCAST_LIMIT_REACHED, LIVE_NOT_ELIGIBLE, BROADCAST_STATE_LOCKED). Every other code — the
 * network, the server, an error YouTube raised mid-write — is a failure of something attempted.
 * RATE_LIMITED and YOUTUBE_QUOTA_EXCEEDED are failures too: a press makes several calls, and the
 * refused one can come after others landed (second review of #124, item 4).
 */
const REFUSAL_CODES = new Set([
  "SERVICE_DISABLED",
  // A request from another website, refused by the cross-site guard (runtime.ts reportCrossSite).
  "CROSS_SITE",
  "TARGET_CHANGED",
  "UNDO_TARGET_CHANGED",
  "UNDO_CHANGED",
  "PUBLIC_NEEDS_NAMED_TARGET",
  "NOT_ON_AIR",
  "NO_UNDO_AVAILABLE",
  "NO_TARGET_FOUND",
  "BUSY_TRY_AGAIN",
  "INVALID_PRESET",
  "MISSING_TEMPLATE_VARS",
  "INVALID_REQUEST",
  "CONFIRMATION_REQUIRED",
  "BROADCAST_LIMIT_REACHED",
  "FILL_NOT_SHOWN",
  "GO_REFUSED",
  "LIVE_NOT_ELIGIBLE",
  "BROADCAST_STATE_LOCKED",
  "BROADCAST_WRITE_UNSAFE",
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "INVALID_CREDENTIALS",
  "TOO_MANY_ATTEMPTS",
  "INVITE_INVALID",
  "UPDATE_UNSUPPORTED",
  "NO_UPDATE_STAGED",
]);

function outcomeOfCode(code: string, status: number): AuditOutcome {
  if (REFUSAL_CODES.has(code)) return "refused";
  // A code the table does not know: the status still says whether the guard refused it.
  return status === 401 || status === 403 ? "refused" : "failed";
}

/**
 * The error code a JSON answer carries (`{ success: false, error: { code } }`, or an error body
 * on a 4xx/5xx), or null when it carries none — a success.
 */
function errorCodeOf(reply: unknown): string | null {
  if (!reply || typeof reply !== "object") return null;
  const r = reply as { success?: unknown; error?: { code?: unknown } | null };
  const code = r.error?.code;
  if (typeof code !== "string" || code === "") return null;
  return code;
}

/**
 * Which broadcast a broadcast route's answer says it acted on: the action bus's `target` with the
 * title from its `status`, a prepared broadcast, a retired or deleted one, or an edited one (its
 * own id and title). Read only for routes the naming table marks as acting on a broadcast, so a preset's id
 * and title are never mistaken for one.
 */
function broadcastOf(reply: unknown): { id: string | null; title: string | null } {
  if (!reply || typeof reply !== "object") return { id: null, title: null };
  const r = reply as Record<string, any>;
  const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
  if (str(r.target?.id)) return { id: r.target.id, title: str(r.status?.title) };
  if (str(r.prepared?.id)) return { id: r.prepared.id, title: str(r.prepared?.title) };
  if (str(r.retired?.id)) return { id: r.retired.id, title: str(r.retired?.title) };
  if (str(r.go?.broadcast?.id)) return { id: r.go.broadcast.id, title: str(r.go.broadcast.title) };
  // A delete names what it removed, made here or not (tester report 4, item 5).
  if (str(r.deleted?.id)) return { id: r.deleted.id, title: str(r.deleted?.title) };
  // An edited broadcast as it now stands, or a pin (whose title is its `label`).
  if (str(r.id)) return { id: r.id, title: str(r.title) ?? str(r.label) };
  return { id: null, title: null };
}

/**
 * Keys whose *value* never reaches the log. Matched on the key, not the value, because a secret
 * is not recognisable by looking at it — and a log is the thing most likely to be copied into a
 * chat window, a ticket, or a support email (PRD-15 §3).
 */
const SECRET_KEY = /token|secret|password|passphrase|credential|authorization|auth_?key|api_?key/i;
const REDACTED = "[redacted]";

/**
 * Keys whose value is a name that works as a password. On a public ntfy server the topic is the
 * only lock: anyone who knows it can subscribe and read every fill link pushed to it.
 *
 * Redacted like a secret, except that an empty value is kept, as an empty URL is: "" is how the
 * route turns the push off, it hides nothing, and it is the one change an admin can still read.
 *
 * Named in full, never a bare "topic": a preset variable called `topic` (the lesson's subject,
 * as in "Lesson {topic}") rides in `vars` on every preset action, and that has to stay readable.
 */
const SECRET_NAME_KEY = /ntfy_?topic/i;

/**
 * Keys whose value is an endpoint somebody can post to — the outbound webhook, the ntfy target.
 * The URL *is* the credential for those: anyone holding it can drive the notification, and the
 * topic or signing path sits in the part after the host.
 *
 * Masked rather than redacted outright, because "pointed the webhook at hooks.example.test"
 * answers the question an admin came with, and the rest of the URL does not.
 */
const URL_KEY = /url|endpoint|webhook|callback|hook/i;

/** An endpoint reduced to scheme and host. A value that is not a URL is redacted whole. */
function maskUrl(value: unknown): unknown {
  if (typeof value !== "string" || isBlank(value)) return value;
  try {
    const parsed = new URL(value);
    return parsed.pathname === "/" && !parsed.search ? parsed.origin : `${parsed.origin}/…`;
  } catch {
    return REDACTED;
  }
}

/** An empty or all-space string: a value cleared, which carries no secret to hide. */
function isBlank(value: unknown): boolean {
  return typeof value === "string" && value.trim() === "";
}

/** A body reduced to something safe and bounded to store. Null when there is nothing worth keeping. */
function detailOf(body: unknown): Record<string, unknown> | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const out = redact(body as Record<string, unknown>);
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Copies a payload with every secret-shaped value replaced, strings truncated, and depth, breadth
 * and cycles bounded. Exported because it is the acceptance criterion this slice is judged on and
 * deserves its own tests.
 */
export function redact(body: Record<string, unknown>): Record<string, unknown> {
  return walk(body, 0, new WeakSet()) as Record<string, unknown>;
}

function walk(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (typeof value === "string") {
    // Redaction by key handles a body whose shape is known. This handles the rest: a live
    // credential echoed back inside a message, or pasted into a field nobody named "token"
    // (issue 067). Scrubbed before truncation, so a token cannot survive as a prefix.
    const safe = scrubSecrets(value);
    return safe.length > MAX_STRING ? `${safe.slice(0, MAX_STRING)}…` : safe;
  }
  if (value === null || typeof value !== "object") return value;
  if (depth >= MAX_DEPTH) return "[…]";
  // A cycle is not a hostile payload, just a shape JSON.stringify would throw on.
  if (seen.has(value as object)) return "[circular]";
  seen.add(value as object);

  if (Array.isArray(value)) {
    return value.slice(0, MAX_KEYS).map((item) => walk(item, depth + 1, seen));
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, MAX_KEYS)) {
    if (SECRET_KEY.test(key)) out[key] = REDACTED;
    else if (SECRET_NAME_KEY.test(key)) out[key] = isBlank(item) ? item : REDACTED;
    else if (URL_KEY.test(key)) out[key] = maskUrl(item);
    else out[key] = walk(item, depth + 1, seen);
  }
  return out;
}

/** What a route is called in the log, what it acted on, and whether anyone will come looking. */
export interface ActionDescription {
  action: string;
  target: string | null;
  notable: boolean;
  /** The route acts on a broadcast, so its answer may say which one (see `broadcastOf`). */
  broadcast: boolean;
}

/**
 * One row of the naming table: the method, a pattern over the path, and what to call it.
 *
 * Ordered, and the order matters — `/people/invites/:id` and `/people/:id` are the same shape, so
 * the specific one has to be asked first or cancelling an invite is recorded as removing a person.
 */
const ROUTES: ReadonlyArray<{
  method: string;
  pattern: RegExp;
  action: string;
  notable: boolean;
  broadcast?: boolean;
}> = [
  // Account and role changes — the entries PRD-15 §3 says matter most.
  { method: "PUT", pattern: /^\/api\/dashboard\/people\/([^/]+)\/role$/i, action: "changed a role", notable: true },
  { method: "POST", pattern: /^\/api\/dashboard\/people\/invites$/i, action: "created an invite", notable: true },
  { method: "DELETE", pattern: /^\/api\/dashboard\/people\/invites\/([^/]+)$/i, action: "cancelled an invite", notable: true },
  { method: "DELETE", pattern: /^\/api\/dashboard\/people\/([^/]+)\/sessions\/([^/]+)$/i, action: "signed a device out", notable: true },
  { method: "DELETE", pattern: /^\/api\/dashboard\/people\/([^/]+)$/i, action: "removed an account", notable: true },
  // Credentials for machines.
  { method: "POST", pattern: /^\/api\/dashboard\/devices$/i, action: "created a device token", notable: true },
  { method: "DELETE", pattern: /^\/api\/dashboard\/devices\/([^/]+)$/i, action: "revoked a device token", notable: true },
  // Sign-in and the invite path into it. The actor on these is anonymous by definition — nobody
  // has a session yet — so the name attempted is carried as the target instead.
  { method: "POST", pattern: /^\/api\/auth\/login$/i, action: "signed in", notable: true },
  { method: "POST", pattern: /^\/api\/auth\/invite$/i, action: "redeemed an invite", notable: true },
  { method: "POST", pattern: /^\/api\/auth\/logout$/i, action: "signed out", notable: false },
  { method: "POST", pattern: /^\/api\/auth\/reauth$/i, action: "renewed a session", notable: true },
  // The YouTube connection. Getting these wrong loses the channel, not one stream.
  { method: "POST", pattern: /^\/api\/setup$/i, action: "changed the YouTube credentials", notable: true },
  { method: "POST", pattern: /^\/api\/setup\/oauth\/start$/i, action: "connected YouTube", notable: true },
  // The hosted flow's two halves (issue 052). Starting it is a click that may go nowhere, so it
  // is recorded and left routine; the callback is where the credentials actually change, and the
  // handler overrides these labels with what really happened — see `noteAudit`.
  { method: "POST", pattern: /^\/api\/setup\/oauth\/authorize$/i, action: "started a browser sign-in for YouTube", notable: false },
  { method: "GET", pattern: /^\/api\/setup\/oauth\/callback$/i, action: "returned from the YouTube sign-in", notable: false },
  { method: "POST", pattern: /^\/api\/setup\/disconnect$/i, action: "disconnected YouTube", notable: true },
  // Running the show: recorded, because "who changed the title" is a real question, but routine.
  { method: "POST", pattern: /^\/api(\/dashboard)?\/action\/preset$/i, action: "ran a preset", notable: false, broadcast: true },
  { method: "POST", pattern: /^\/api(\/dashboard)?\/action\/update$/i, action: "changed the broadcast details", notable: false, broadcast: true },
  { method: "POST", pattern: /^\/api(\/dashboard)?\/action\/privacy$/i, action: "changed the privacy", notable: false, broadcast: true },
  { method: "POST", pattern: /^\/api(\/dashboard)?\/action\/undo$/i, action: "undid the last change", notable: false, broadcast: true },
  { method: "POST", pattern: /^\/api(\/dashboard)?\/action\/refresh$/i, action: "refreshed from YouTube", notable: false },
  { method: "PUT", pattern: /^\/api\/dashboard\/target$/i, action: "changed the go-live target", notable: false, broadcast: true },
  // The handler names the broadcast the waiting title was for (routes/latch.ts).
  { method: "DELETE", pattern: /^\/api\/dashboard\/latch$/i, action: "disarmed the waiting title", notable: false },
  // Notable, unlike the rest of running the show: this one puts a broadcast — and a link people
  // may already hold — into the world, and "who created this" is a question with a wrong answer.
  { method: "POST", pattern: /^\/api\/dashboard\/broadcasts\/prepare$/i, action: "prepared a broadcast", notable: true, broadcast: true },
  // Notable for the same reason, from the other end: these are the only actions in the app that
  // take a broadcast off the channel and break a link people already hold. Nothing undoes them.
  { method: "POST", pattern: /^\/api\/dashboard\/broadcasts\/retire$/i, action: "cleared old broadcasts", notable: true },
  // Any broadcast on the channel since issue 071, not only the ones this app made — so the label
  // no longer promises "prepared", and the id it captures is the whole of who-deleted-what.
  {
    method: "DELETE",
    pattern: /^\/api\/dashboard\/broadcasts\/([^/]+)$/i,
    action: "deleted a broadcast",
    notable: true,
    broadcast: true,
  },
  // Its answer is the broadcast as it now stands, so the entry carries the title it was given.
  { method: "PATCH", pattern: /^\/api\/dashboard\/broadcasts\/([^/]+)$/i, action: "edited a broadcast", notable: false, broadcast: true },
  // Named by the handler when it set something aside or made a broadcast it did not use; this is the
  // plain press, which only made sure tonight's broadcast is on the key.
  { method: "POST", pattern: /^\/api\/dashboard\/broadcasts\/prepare-and-go$/i, action: "made sure a broadcast is ready to go", notable: false, broadcast: true },
  { method: "PUT", pattern: /^\/api\/dashboard\/settings$/i, action: "changed the settings", notable: false },
  { method: "PATCH", pattern: /^\/api\/dashboard\/settings$/i, action: "changed the settings", notable: false },
  { method: "PUT", pattern: /^\/api\/dashboard\/notify$/i, action: "changed the phone push settings", notable: false },
  { method: "PATCH", pattern: /^\/api\/dashboard\/notify$/i, action: "changed the phone push settings", notable: false },
  // The handler notes "set" or "cleared" with the address; this names a refused or failed attempt.
  { method: "PUT", pattern: /^\/api\/dashboard\/companion-address$/i, action: "tried to change the Companion address", notable: true },
  { method: "PUT", pattern: /^\/api\/dashboard\/service$/i, action: "changed the service switch", notable: false },
  { method: "POST", pattern: /^\/api\/dashboard\/presets$/i, action: "created a preset", notable: false },
  { method: "PUT", pattern: /^\/api\/dashboard\/presets\/([^/]+)$/i, action: "changed a preset", notable: false },
  { method: "DELETE", pattern: /^\/api\/dashboard\/presets\/([^/]+)$/i, action: "deleted a preset", notable: false },
  { method: "POST", pattern: /^\/api\/dashboard\/presets\/import$/i, action: "imported presets", notable: false },
  { method: "POST", pattern: /^\/api\/dashboard\/fill-request$/i, action: "requested a fill", notable: false },
  // QA 2026-12-10 (ACT-02): these were recorded as their raw "METHOD /path". Notable where they
  // change who or what can reach the app: the state sent to a URL, the cross-site protection, and
  // whether machines need a key.
  { method: "PUT", pattern: /^\/api\/dashboard\/webhook$/i, action: "changed the webhook", notable: true },
  { method: "PUT", pattern: /^\/api\/dashboard\/cross-site$/i, action: "changed the cross-site protection", notable: true },
  { method: "PUT", pattern: /^\/api\/dashboard\/devices\/grace$/i, action: "changed whether machines need a key", notable: true },
  { method: "POST", pattern: /^\/api\/dashboard\/app\/update\/check$/i, action: "checked for an app update", notable: false },
  { method: "POST", pattern: /^\/api\/dashboard\/app\/update\/install$/i, action: "installed an app update", notable: true },
];

/**
 * Names a request. Anything the table does not know falls back to `METHOD /path` — an unlabelled
 * entry that is still a complete record, which is the right failure for a route added later
 * without anyone remembering this file.
 */
export function describeAction(method: string, requestPath: string): ActionDescription {
  const upper = method.toUpperCase();
  // Trailing slashes are a caller's punctuation, not a different route.
  const clean = requestPath.length > 1 ? requestPath.replace(/\/+$/, "") : requestPath;
  for (const route of ROUTES) {
    if (route.method !== upper) continue;
    const m = route.pattern.exec(clean);
    if (!m) continue;
    // The last capture is the thing acted on: for `/people/:id/sessions/:sessionId` that is the
    // device, which is what was actually cut off.
    const target = m.slice(1).filter((g) => g !== undefined && !g.startsWith("/")).pop() ?? null;
    return { action: route.action, target, notable: route.notable, broadcast: route.broadcast === true };
  }
  return { action: `${upper} ${clean}`, target: null, notable: false, broadcast: false };
}
