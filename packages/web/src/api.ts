// The API contract lives in @app/shared — the single source of truth the server validates
// against (PRD-04 §2). These types are re-exported so the web components' existing
// `import ... from "../api.js"` sites keep resolving; adding a field to a shared schema is now
// a type error here until the UI handles it. Do not hand-redeclare these interfaces.
export type {
  PrivacyStatus,
  HealthStatus,
  Preset,
  DefaultSettings,
  VarSource,
  ResolvedVar,
  PresetActionResult,
  Category,
  StreamInfo,
  FeedbackStatus,
  HealthFeedback,
  QuotaSnapshot,
  DashboardState,
  SetupStatus,
  LogEntry,
  LogLevel,
  LogCategory,
  AppInfo,
  ReleaseNotes,
  ReleaseSection,
  UpdateState,
  UpdateStatus,
  FillRequest,
  NotifyState,
  CompanionAddressSetting,
  TargetPin,
  BroadcastListing,
  BroadcastListEntry,
  BroadcastEditView,
  BroadcastEditRequest,
  IngestionReadout,
  IngestionReport,
  IngestionState,
  SessionInfo,
  Person,
  InviteSummary,
  DeviceSession,
  DeviceTokenSummary,
  GraceReadout,
  CrossSiteReadout,
  AuditEntry,
  AuditActor,
  AuditOutcome,
  LiveEligibility,
  PreparedBroadcast,
  PrepareInput,
  BaseUrlInfo,
} from "@app/shared";

import { FILL_STREAM_RENEW_MS } from "@app/shared";
import type {
  BaseUrlInfo,
  ServerValues,
  PreparedBroadcast,
  PrepareInput,
  Preset,
  DefaultSettings,
  PresetActionResult,
  Category,
  StreamInfo,
  DashboardState,
  PrivacyStatus,
  SetupStatus,
  CredentialsState,
  LogEntry,
  AppInfo,
  NotifyState,
  CompanionAddressSetting,
  TargetPin,
  BroadcastListing,
  BroadcastEditView,
  BroadcastEditRequest,
  IngestionReport,
  SessionInfo,
  Person,
  InviteSummary,
  DeviceSession,
  DeviceTokenSummary,
  GraceReadout,
  CrossSiteReadout,
  AuditEntry,
} from "@app/shared";

/** Preset payload for create/update — the full preset minus its server-assigned id. */
export type PresetInput = Omit<Preset, "id">;

/**
 * Told whenever the server refuses a call for want of a session (issue 044). Every dashboard
 * route is behind the guard now, so an expired session turns *every* panel into "Request failed
 * (401)" with no way back to the login screen short of a manual reload — unless something
 * notices. `main.tsx` subscribes and shows the login screen.
 *
 * Sign-in's own 401 (a wrong password) is not a lost session and never fires this.
 */
const sessionLostHandlers = new Set<() => void>();

export function onSessionLost(handler: () => void): () => void {
  sessionLostHandlers.add(handler);
  return () => sessionLostHandlers.delete(handler);
}

/**
 * A refusal, with the server's own error code kept alongside its message (issue 064).
 *
 * An `Error` is what every caller already handles, so nothing has to change; the code is there
 * for the few refusals the UI can offer to *act* on — a channel too full to take another
 * broadcast is one press away from being fixed, and a bare message cannot carry that press.
 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly code: string | null,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * Told whenever a request never reached the app at all — the network refused it, or nothing was
 * listening (spec 2.3). The dashboard uses it to say it has lost contact with the app, rather than
 * go on showing the last state it received as if it were current.
 *
 * A refusal *from* the app (any HTTP status) is an answer, so it never fires this.
 */
const networkFailureHandlers = new Set<() => void>();

export function onNetworkFailure(handler: () => void): () => void {
  networkFailureHandlers.add(handler);
  return () => networkFailureHandlers.delete(handler);
}

/** The sentence a request that never reached the app fails with, in place of "Failed to fetch". */
export const UNREACHABLE_MESSAGE =
  "Can't reach the app. Check it is running and this device is on its network.";

/** Whether anyone can see this page (Page Visibility API). Without a document, visible. */
export function pageVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { "Content-Type": "application/json" },
      ...init,
    });
  } catch (err) {
    // An aborted request was cancelled on purpose; it says nothing about the app.
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    for (const handler of networkFailureHandlers) handler();
    throw new ApiError(UNREACHABLE_MESSAGE, "NETWORK_UNREACHABLE");
  }
  const text = await res.text();
  // Parsed defensively, because not every reply on this URL comes from our server: a reverse
  // proxy's 502 page, a captive portal, a stale dev server serving index.html for an unknown
  // route — all of them arrive as HTML. Parsing them unguarded threw the parser's own words
  // ("JSON.parse: unexpected character at line 1 column 1") into a panel, which tells the
  // operator nothing about what failed or what to do next.
  let body: { error?: { message?: string; code?: string } } | null = null;
  let parsed = true;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      parsed = false;
    }
  }
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith("/api/auth/")) {
      for (const handler of sessionLostHandlers) handler();
    }
    const message = body?.error?.message ?? `Request failed (${res.status})`;
    throw new ApiError(message, body?.error?.code ?? null);
  }
  // A 200 that is not JSON is a reply from something other than this API, and returning it as
  // `T` would fail later, somewhere with no idea a request was involved. Say it here instead.
  if (!parsed) {
    throw new ApiError(
      `The app sent an unexpected reply (${res.status}). Check it is reachable, then try again.`,
      null,
    );
  }
  return body as T;
}

/** Credentials the setup screen submits — structurally the persisted credentials schema. */
export type CredentialsInput = CredentialsState;

export const api = {
  /** Sign-in, sign-out and "who am I" (issue 043). Dormant on a deployment with no accounts. */
  auth: {
    me: () => req<SessionInfo>("/api/auth/me"),
    login: (name: string, password: string) =>
      req<{ account: NonNullable<SessionInfo["account"]> }>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ name, password }),
      }),
    logout: () => req<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
    /** Trades a session nearing its 90-day cap for a fresh one, without retyping a password. */
    reauth: () => req<{ ok: boolean }>("/api/auth/reauth", { method: "POST" }),
  },
  setup: {
    status: () => req<SetupStatus>("/api/setup/status"),
    save: (creds: CredentialsInput) =>
      req<{ ok: boolean; restarting: boolean }>("/api/setup", {
        method: "POST",
        body: JSON.stringify(creds),
      }),
    /**
     * Runs the in-app OAuth flow: the server opens the system browser and waits for consent, so
     * this request stays open until the user finishes (or the flow errors). No token is returned.
     * Pass an override client (the operator's own ID/secret) to run against it instead of the
     * bundled client; omit it for the one-click bundled path.
     */
    connect: (override?: { clientId: string; clientSecret: string }) =>
      req<{ ok: boolean }>("/api/setup/oauth/start", {
        method: "POST",
        body: JSON.stringify(override ?? {}),
      }),
    /**
     * Starts the hosted (redirect) flow: returns the Google consent URL for *this* browser to
     * visit (issue 052). Unlike `connect`, the request does not stay open — the browser leaves
     * the app, consents at Google, and comes back through the server's callback. Pass an override
     * client to consent against the operator's own; nothing but the URL comes back.
     */
    authorize: (override?: { clientId: string; clientSecret: string }) =>
      req<{ url: string }>("/api/setup/oauth/authorize", {
        method: "POST",
        body: JSON.stringify(override ?? {}),
      }),
    /**
     * Disconnects the channel: the server discards the stored refresh token and reboots into setup
     * mode. No secret is sent or returned — only the ok/restarting acknowledgement.
     */
    disconnect: () =>
      req<{ ok: boolean; restarting: boolean }>("/api/setup/disconnect", { method: "POST" }),
  },
  /**
   * Who is on this deployment, and what each of them may do (issue 045). Admin-only on the
   * server, so the dashboard only ever calls it for an admin.
   */
  people: {
    list: () => req<{ accounts: Person[] }>("/api/dashboard/people"),
    setRole: (id: string, role: Person["role"]) =>
      req<{ account: Person }>(`/api/dashboard/people/${id}/role`, {
        method: "PUT",
        body: JSON.stringify({ role }),
      }),
    /** Cuts an account off. Its sessions stop working on their very next request (issue 046). */
    remove: (id: string) =>
      req<{ account: Person }>(`/api/dashboard/people/${id}`, { method: "DELETE" }),
    /** The devices one person is signed in on, so the lost one can be cut off by itself. */
    sessions: (id: string) =>
      req<{ sessions: DeviceSession[] }>(`/api/dashboard/people/${id}/sessions`),
    revokeSession: (id: string, sessionId: string) =>
      req<{ ok: boolean }>(`/api/dashboard/people/${id}/sessions/${sessionId}`, {
        method: "DELETE",
      }),
    invites: () => req<{ invites: InviteSummary[] }>("/api/dashboard/people/invites"),
    /**
     * Creates an invite. `token` and `path` come back **once** — there is no way to ask for them
     * again, so the caller has to show the link before it navigates away.
     */
    invite: (role: Person["role"]) =>
      req<{ token: string; path: string; invite: InviteSummary }>(
        "/api/dashboard/people/invites",
        { method: "POST", body: JSON.stringify({ role }) },
      ),
    cancelInvite: (id: string) =>
      req<{ ok: boolean }>(`/api/dashboard/people/invites/${id}`, { method: "DELETE" }),
  },
  /**
   * Keys for machines, and the evidence for ending grace mode (issue 047). Admin-only on the
   * server, for the reason the admin guard exists: a credential that can mint credentials is an
   * admin with extra steps.
   */
  machines: {
    list: () => req<{ tokens: DeviceTokenSummary[] }>("/api/dashboard/devices"),
    /**
     * Mints a key. `token` comes back **once** — the server keeps only a hash, so there is
     * nothing to ask for a second time and the caller has to show it before navigating away.
     */
    create: (name: string) =>
      req<{ token: string; device: DeviceTokenSummary }>("/api/dashboard/devices", {
        method: "POST",
        body: JSON.stringify({ name }),
      }),
    revoke: (id: string) =>
      req<{ device: DeviceTokenSummary }>(`/api/dashboard/devices/${id}`, { method: "DELETE" }),
    /** Both halves of the exit condition, and the verdict that needs both of them. */
    grace: () => req<GraceReadout>("/api/dashboard/devices/grace"),
    /**
     * Turns the key requirement on, or back off (issue 049). The rollback is this same call with
     * `false` — deliberately, so recovering from a flip that took the show off air is one control
     * on this page rather than an environment variable and a restart.
     */
    setEnforcing: (enforcing: boolean) =>
      req<GraceReadout>("/api/dashboard/devices/grace", {
        method: "PUT",
        body: JSON.stringify({ enforcing }),
      }),
  },
  /**
   * Cross-site protection: whether requests a browser marks as coming from another website are
   * refused, and what has been refused so far. On by default; the switch is the rollback if it
   * ever refuses something it should not. Works on an install with no accounts.
   */
  crossSite: {
    readout: () => req<CrossSiteReadout>("/api/dashboard/cross-site"),
    setEnforcing: (enforcing: boolean) =>
      req<CrossSiteReadout>("/api/dashboard/cross-site", {
        method: "PUT",
        body: JSON.stringify({ enforcing }),
      }),
  },
  /**
   * Who did what, and when (issue 050). Admin-only on the server: the log names every account and
   * every machine on the deployment, and it is the record of the admin actions themselves.
   *
   * Read-only by design. There is no clear call to add later — a log with a clear button is a log
   * an admin can edit after the fact, and retention already keeps it from growing without bound.
   */
  audit: {
    list: (opts: { limit?: number; notable?: boolean } = {}) => {
      const query = new URLSearchParams();
      if (opts.limit) query.set("limit", String(opts.limit));
      if (opts.notable) query.set("notable", "1");
      const suffix = query.toString();
      return req<{ entries: AuditEntry[] }>(
        `/api/dashboard/audit${suffix ? `?${suffix}` : ""}`,
      );
    },
  },
  /**
   * Redeeming an invite (issue 046). Deliberately outside `people`: these two are the only calls
   * in the app made by somebody who has no session yet, which is the whole point of an invite.
   */
  invite: {
    inspect: (token: string) =>
      req<{ ok: boolean; role: Person["role"]; expiresAt: string }>(
        `/api/auth/invite?token=${encodeURIComponent(token)}`,
      ),
    redeem: (token: string, name: string, password: string) =>
      req<{ account: { id: string; name: string; role: Person["role"] } }>(
        `/api/auth/invite?token=${encodeURIComponent(token)}`,
        { method: "POST", body: JSON.stringify({ name, password }) },
      ),
  },
  presets: {
    list: () => req<Preset[]>("/api/dashboard/presets"),
    create: (input: PresetInput) =>
      req<Preset>("/api/dashboard/presets", { method: "POST", body: JSON.stringify(input) }),
    update: (id: string, input: PresetInput) =>
      req<Preset>(`/api/dashboard/presets/${id}`, { method: "PUT", body: JSON.stringify(input) }),
    remove: (id: string) =>
      req<{ success: boolean }>(`/api/dashboard/presets/${id}`, { method: "DELETE" }),
    export: () =>
      req<{ version: number; exportedAt: string; presets: Preset[] }>(
        "/api/dashboard/presets/export",
      ),
    import: (presets: unknown[], mode: "replace" | "merge") =>
      req<{ success: boolean; count: number; presets: Preset[] }>(
        "/api/dashboard/presets/import",
        { method: "POST", body: JSON.stringify({ presets, mode }) },
      ),
  },
  settings: {
    get: () => req<DefaultSettings>("/api/dashboard/settings"),
    /** Replaces the whole record, writing back every field — prefer {@link patch}. */
    save: (s: DefaultSettings) =>
      req<DefaultSettings>("/api/dashboard/settings", { method: "PUT", body: JSON.stringify(s) }),
    /**
     * Changes only the fields given (`null` clears the category or the stream key; the other three
     * always hold a value) and answers with the full record. Send
     * just what the operator edited: a field left out keeps its value, so another tab's save is
     * never written over with this tab's stale copy.
     */
    patch: (fields: Partial<DefaultSettings>) =>
      req<DefaultSettings>("/api/dashboard/settings", { method: "PATCH", body: JSON.stringify(fields) }),
  },
  categories: {
    list: () => req<Category[]>("/api/dashboard/categories"),
  },
  streams: {
    list: () => req<StreamInfo[]>("/api/dashboard/streams"),
  },
  /** The read-only answer to "which broadcast will actually air?" (issue 057). */
  broadcasts: {
    list: () => req<BroadcastListing>("/api/dashboard/broadcasts"),
    /** What this app created, newest first. Free — an ownership record, not a YouTube read. */
    prepared: () => req<PreparedBroadcast[]>("/api/dashboard/broadcasts/prepared"),
    /** Creates tonight's broadcast and binds it to the existing key — 2 quota units (issue 062, PRD-18). */
    prepare: (input: PrepareInput) =>
      req<{ prepared: PreparedBroadcast; quotaUnits: number; warning: string | null; notice?: string | null }>(
        "/api/dashboard/broadcasts/prepare",
        { method: "POST", body: JSON.stringify(input) },
      ),
    /**
     * Removes the broadcasts this app created that never aired and whose time has passed
     * (issue 064) — one read, plus a write per one actually removed.
     */
    retire: () =>
      req<{
        retired: PreparedBroadcast[];
        aired: PreparedBroadcast[];
        gone: PreparedBroadcast[];
        failed: Array<{ id: string; title: string; message: string }>;
        quotaUnits: number;
      }>("/api/dashboard/broadcasts/retire", { method: "POST" }),
    /**
     * Everything the edit form opens on — two reads (the broadcast, and the video the category
     * lives on). Its own call because most of these fields the list has never carried, and a
     * form opened without them would be offering to blank what it cannot show (issue 070).
     */
    editable: (id: string) =>
      req<BroadcastEditView>(`/api/dashboard/broadcasts/${encodeURIComponent(id)}/edit`),
    /**
     * Changes one broadcast. Only what moved is sent: the server re-reads and re-sends the whole
     * resource around it, so a body carrying unchanged fields buys nothing and a category-only
     * edit must not spend a broadcast write.
     */
    edit: (id: string, edit: BroadcastEditRequest) =>
      req<{ id: string; quotaUnits: number }>(
        `/api/dashboard/broadcasts/${encodeURIComponent(id)}`,
        { method: "PATCH", body: JSON.stringify(edit) },
      ),
    /**
     * Deletes one broadcast from the channel — any broadcast, not only the ones this app made
     * (issue 071). `confirm` is not optional in practice: the server refuses without it, and the
     * dashboard asks the question first.
     *
     * One write for a broadcast the app created, plus a read for one it did not — the server has
     * to ask YouTube what it is and whether it has already aired.
     */
    remove: (id: string) =>
      req<{
        /** The ownership record, now stamped retired — null for a broadcast the app never made. */
        retired: PreparedBroadcast | null;
        appCreated: boolean;
        /** True when this broadcast was the edit target, and the pin has just been cleared. */
        pinCleared: boolean;
        quotaUnits: number;
        /**
         * Present only when YouTube deleted the broadcast but the app's own bookkeeping after it
         * failed (the record not stamped removed, or a waiting title or Undo not cleared). The
         * delete itself worked; this says what did not, in the server's words.
         */
        warning?: string;
      }>(`/api/dashboard/broadcasts/${encodeURIComponent(id)}`, {
        method: "DELETE",
        body: JSON.stringify({ confirm: true }),
      }),
  },
  /** What YouTube is seeing on the signal key (the target broadcast's bound key, else the default), read live — 1 quota unit (issue 059). */
  ingestion: {
    read: () => req<IngestionReport>("/api/dashboard/ingestion"),
  },
  /** Which broadcast actions edit — the operator's choice, or null to choose automatically. */
  target: {
    pin: (id: string | null, label: string | null) =>
      req<TargetPin | null>("/api/dashboard/target", {
        method: "PUT",
        body: JSON.stringify({ id, label }),
      }),
  },
  /** The go-live latch: a title applied while idle, waiting for the broadcast that goes live. */
  latch: {
    /** Drops it. `disarmed: false` when nothing was waiting. Nothing is sent to YouTube. */
    disarm: () => req<{ disarmed: boolean }>("/api/dashboard/latch", { method: "DELETE" }),
  },
  /**
   * `watching`: the dashboard's own reads (first paint, and its polls while the push is down), so
   * the server knows a page would pop a fill request (caveat rules, 2026-12-15). Only while the
   * page is visible: a hidden page shows nobody the pop-up (third review of #124, item 3).
   */
  state: (opts?: { watching?: boolean }) =>
    req<DashboardState>(opts?.watching ? "/api/dashboard/state?watching=1" : "/api/dashboard/state"),
  /**
   * The address other machines reach this app on, and where it came from (spec 7.1). What fill
   * links are built from, never `location.origin`: in the desktop window that is localhost.
   */
  baseUrl: () => req<BaseUrlInfo>("/api/dashboard/base-url"),
  /** The values set on the server's environment, read-only in Settings → Advanced. */
  serverValues: () => req<ServerValues>("/api/dashboard/server-values"),
  /** The activity ring buffer (newest-first) for the dashboard Activity panel (PRD-06 §3). */
  logs: () => req<LogEntry[]>("/api/dashboard/logs"),
  /**
   * Where the fill page may return to after applying. Any session reads it; only an admin saves
   * it, and a refused value rejects with the server's reason (what to fix) as the message.
   */
  companionAddress: {
    get: () => req<CompanionAddressSetting>("/api/dashboard/companion-address"),
    save: (companionAddress: string | null) =>
      req<CompanionAddressSetting>("/api/dashboard/companion-address", {
        method: "PUT",
        body: JSON.stringify({ companionAddress } satisfies CompanionAddressSetting),
      }),
  },
  notify: {
    get: () => req<NotifyState>("/api/dashboard/notify"),
    /** Replaces the whole record, writing back every field — prefer {@link patch}. */
    save: (n: NotifyState) =>
      req<NotifyState>("/api/dashboard/notify", { method: "PUT", body: JSON.stringify(n) }),
    /**
     * Changes only the fields given and answers with the full record. Send just what the operator
     * edited: a field left out keeps its value, so a card whose read failed cannot blank the topic
     * and silence the phone push.
     */
    patch: (fields: Partial<NotifyState>) =>
      req<NotifyState>("/api/dashboard/notify", { method: "PATCH", body: JSON.stringify(fields) }),
  },
  webhook: {
    get: () => req<{ url: string | null }>("/api/dashboard/webhook"),
    save: (url: string | null) =>
      req<{ url: string | null }>("/api/dashboard/webhook", {
        method: "PUT",
        body: JSON.stringify({ url: url ?? "" }),
      }),
  },
  service: {
    get: () => req<{ apiEnabled: boolean }>("/api/dashboard/service"),
    save: (apiEnabled: boolean) =>
      req<{ apiEnabled: boolean }>("/api/dashboard/service", {
        method: "PUT",
        body: JSON.stringify({ apiEnabled }),
      }),
  },
  /**
   * Subscribe to live state. Prefers a WebSocket (the transport Bitfocus Companion favours);
   * if the socket drops or never opens, falls back to SSE, which itself auto-reconnects. When
   * SSE also errors, `onError` fires so the caller can fall back to 5s polling. Returns an
   * unsubscribe function that tears down whichever transport is active.
   */
  /*
   * The page also says whether anyone can see it: on connect (`?visible=0|1`), then on each change,
   * a frame on the socket or a new event stream (which carries nothing back). The server counts
   * only a visible dashboard as one that shows a fill pop-up: the desktop window closed to the tray
   * or a phone tab in the background keeps its push open with nobody looking (third review of
   * #124, item 3).
   *
   * It counts an event stream only for a while, since a stream cannot answer a ping, so a visible
   * page opens a new one every FILL_STREAM_RENEW_MS and lets go of the old one once the new one is
   * open: never uncounted in between, and the new one starts with the full state, so nothing is
   * missed (fourth review of #124, item 3). `streams` holds every one not closed yet, so a renewal
   * that neither opens nor fails leaves none behind (fifth review of #124, item 1).
   */
  streamState: (onState: (s: DashboardState) => void, onError: () => void): (() => void) => {
    let closed = false;
    let active: (() => void) | null = null;
    /** What to do when the page is shown or hidden, for the transport open now. */
    let onVisibility: (() => void) | null = null;
    const visibilityChanged = () => onVisibility?.();
    document.addEventListener("visibilitychange", visibilityChanged);

    /** Every event stream not closed yet: the one that delivers, and the renewal beside it. */
    const streams = new Set<EventSource>();
    /** The stream that opened last and has not failed since; null when none delivers. */
    let live: EventSource | null = null;
    let newest: EventSource | null = null;
    let newestFailed = false;
    let renew: ReturnType<typeof setTimeout> | undefined;
    const closeStreams = (keep: EventSource | null) => {
      for (const es of streams) {
        if (es === keep) continue;
        es.close();
        streams.delete(es);
      }
    };
    const stopSSE = () => {
      clearTimeout(renew);
      closeStreams(null);
      live = null;
    };

    const startSSE = () => {
      if (closed) return;
      clearTimeout(renew);
      closeStreams(live);
      const es = new EventSource(`/api/dashboard/stream?visible=${pageVisible() ? 1 : 0}`);
      streams.add(es);
      newest = es;
      newestFailed = false;
      es.addEventListener("state", (e) => {
        try {
          onState(JSON.parse((e as MessageEvent).data));
        } catch {
          /* ignore malformed frame */
        }
      });
      es.addEventListener("open", () => {
        if (!streams.has(es)) return;
        live = es;
        if (es !== newest) return;
        newestFailed = false;
        closeStreams(es);
      });
      // The link is lost when the newest failed and no other delivers, whichever went last. An old
      // one's failure alone waits for the renewal beside it to answer.
      es.addEventListener("error", () => {
        if (!streams.has(es)) return;
        if (es === live) live = null;
        if (es === newest) newestFailed = true;
        if (newestFailed && live === null) onError();
      });
      renew = setTimeout(() => {
        if (!pageVisible()) return;
        // Nothing delivers and the newest never answered: said here, as it may never fail by itself.
        if (live === null && !newestFailed) onError();
        startSSE();
      }, FILL_STREAM_RENEW_MS);
      active = stopSSE;
      onVisibility = () => {
        stopSSE();
        startSSE();
      };
    };

    const startWS = () => {
      if (closed) return;
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      let ws: WebSocket;
      let told = pageVisible();
      try {
        ws = new WebSocket(`${proto}//${location.host}/api/dashboard/ws?visible=${told ? 1 : 0}`);
      } catch {
        startSSE();
        return;
      }
      const tell = () => {
        const visible = pageVisible();
        if (visible === told || ws.readyState !== WebSocket.OPEN) return;
        told = visible;
        ws.send(JSON.stringify({ visible }));
      };
      // A change before the socket opened is said once it opens.
      ws.addEventListener("open", tell);
      onVisibility = tell;
      ws.addEventListener("message", (e) => {
        try {
          const frame = JSON.parse((e as MessageEvent).data);
          if (frame?.event === "state" && frame.state) onState(frame.state as DashboardState);
        } catch {
          /* ignore malformed frame */
        }
      });
      // A drop (or a socket that never opened) falls through to SSE.
      ws.addEventListener("close", () => {
        if (!closed) startSSE();
      });
      active = () => ws.close();
    };

    startWS();
    return () => {
      closed = true;
      document.removeEventListener("visibilitychange", visibilityChanged);
      onVisibility = null;
      active?.();
    };
  },
  action: {
    /**
     * `expectTargetId` is what the operator decided the press does (shared/presetPress.ts): the
     * broadcast it updates, or null for a press that creates one. The server refuses with
     * TARGET_CHANGED, writing nothing, when its own decision at write time is another. Left out
     * (undefined), the press goes wherever the server decides, as a Companion press does.
     */
    preset: (presetId: string, vars?: Record<string, string>, expectTargetId?: string | null) =>
      req<PresetActionResult>("/api/dashboard/action/preset", {
        method: "POST",
        body: JSON.stringify({
          presetId,
          ...(vars && Object.keys(vars).length > 0 ? { vars } : {}),
          ...(expectTargetId !== undefined ? { expectTargetId } : {}),
        }),
      }),
    update: (payload: {
      title: string;
      description?: string;
      privacyStatus?: PrivacyStatus;
      category?: string | null;
      streamBoundId?: string | null;
      /** Leave the broadcast on the key it has, instead of binding the default key. */
      keepStream?: boolean;
      expectTargetId?: string;
    }) =>
      req<{ success: boolean; error?: { message: string } }>("/api/dashboard/action/update", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    /**
     * Sets an explicit privacy, never the server's toggle: the dashboard asks about the privacy it
     * will set, so it sends that one. On success the reply carries the broadcast as it now stands.
     */
    privacy: (status: PrivacyStatus, expectTargetId?: string | null) =>
      req<{
        success: boolean;
        error?: { message: string };
        status?: { title: string | null; privacyStatus: string | null; isLive: boolean };
      }>("/api/dashboard/action/privacy", {
        method: "POST",
        body: JSON.stringify({ status, ...(expectTargetId ? { expectTargetId } : {}) }),
      }),
    /**
     * Restores the undo point. `expectTargetId` is the broadcast the operator decided on and
     * `expectUndoAt` the `capturedAt` of the undo point they were shown; the server refuses
     * (`TARGET_CHANGED`, `UNDO_CHANGED`) rather than restoring onto another broadcast or
     * restoring a newer point.
     */
    undo: (expectTargetId?: string | null, expectUndoAt?: string | null) =>
      req<{ success: boolean; error?: { code?: string; message: string } }>("/api/dashboard/action/undo", {
        method: "POST",
        body: JSON.stringify({
          ...(expectTargetId ? { expectTargetId } : {}),
          ...(expectUndoAt ? { expectUndoAt } : {}),
        }),
      }),
    /** Force a live re-fetch of the YouTube session (title/status/etc.) into the cache. */
    refresh: () =>
      req<DashboardState & { success: boolean; error?: { message: string } }>(
        "/api/dashboard/action/refresh",
        { method: "POST" },
      ),
  },
  /** Version, bundled release notes, and what the desktop updater is doing (PRD-09 §B.2). */
  app: {
    info: () => req<AppInfo>("/api/dashboard/app"),
    /**
     * Installs the staged update and restarts. Only ever called from an explicit operator click,
     * after they have confirmed it — the server refuses the request without `confirm: true`, and
     * only an admin may send it.
     */
    install: () =>
      req<{ installing: boolean }>("/api/dashboard/app/update/install", {
        method: "POST",
        body: JSON.stringify({ confirm: true }),
      }),
    /**
     * Operator-triggered update re-check; resolves once the check settles. `checked` is false when
     * the request was a no-op (a check or download was already running).
     */
    check: () =>
      req<{ update: import("@app/shared").UpdateState; checked: boolean }>(
        "/api/dashboard/app/update/check",
        { method: "POST" },
      ),
  },
};
