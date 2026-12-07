import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  api,
  type AppInfo,
  type Category,
  type DashboardState,
  type DefaultSettings,
  type NotifyState,
  type PrivacyStatus,
  type SessionInfo,
  type SetupStatus,
  type StreamInfo,
} from "../api.js";
import type { BaseUrlInfo } from "@app/shared";
import { privacyChangedMessage } from "../lib/broadcastList.js";
import { decidedUndo, NO_BROADCAST, NO_UNDO_POINT, type DecidedUndo } from "../lib/decidedTarget.js";
import { flash, messageOf } from "../lib/flash.js";
import { canAdminister } from "../lib/session.js";
import { refusalMessage } from "../lib/refusal.js";
import type { Liveness } from "../lib/liveness.js";
import { useLiveState } from "./live-state.js";

/** How often app info (version, update progress) is re-read: it is free (spec 2.3). */
const APP_INFO_MS = 60_000;

export type AdHocPayload = Parameters<typeof api.action.update>[0];

/**
 * Everything the dashboard pages share: live state and how current it is, who is signed in, the
 * once-loaded lists, and the actions that go back to the server. One provider holds it, so a page is
 * a view of it and never a second copy.
 */
export interface Dashboard {
  state: DashboardState | null;
  liveness: Liveness;
  applyState: (next: DashboardState) => void;

  session: SessionInfo;
  setup: SetupStatus | null;
  /** May see admin affordances: an admin, or anyone on an install without accounts. */
  admin: boolean;
  appInfo: AppInfo | null;
  baseUrl: BaseUrlInfo | null;

  /** The API switch as shown: on until state says otherwise; the pending flip shows at once. */
  apiEnabled: boolean;
  /** The switch's real value is not known yet (no state), so it is locked. */
  apiKnown: boolean;
  apiPending: boolean;
  setApiEnabled: (next: boolean) => void;

  refreshing: boolean;
  /** Re-reads YouTube and applies the answer; resolves to the new state, or null on failure. */
  refreshFromYouTube: (opts?: { quiet?: boolean }) => Promise<DashboardState | null>;
  undoing: boolean;
  /**
   * Restores the undo point the operator was shown, on the broadcast they decided on (`decided`,
   * captured when they pressed or when the question about it opened; left out, the state as it is
   * now). Both are sent, so the server refuses an undo whose point or broadcast has changed since.
   * With no broadcast or no undo point decided on, nothing is sent.
   */
  undo: (decided?: DecidedUndo) => Promise<void>;
  togglingPrivacy: boolean;
  /**
   * Sets the target's privacy to `status`, the one the operator was asked about. Sends the
   * broadcast they decided on (`expectTargetId`, captured when the question opened; left out, the
   * target as it is now), so the server refuses rather than writing to another one. With no
   * broadcast decided on (null), nothing is sent: the dashboard says there is none.
   */
  setPrivacy: (status: PrivacyStatus, expectTargetId?: string | null) => Promise<boolean>;
  /** Pushes an ad-hoc update to the broadcast the operator decided on; see `setPrivacy`. */
  pushAdHoc: (payload: AdHocPayload, expectTargetId?: string | null) => Promise<boolean>;

  categories: Category[];
  streams: StreamInfo[];
  /**
   * The server's words when it refused reading the category or stream-key list as a cross-site
   * request (#71). Null otherwise: other failures leave the lists empty and belong to the offline
   * and connection notices.
   */
  listsRefused: string | null;
  /** Reads the category and stream-key lists again. */
  rereadLists: () => void;
  settings: DefaultSettings | null;
  /** Takes a defaults record the Settings page saved or read, so every page uses it at once. */
  applySettings: (settings: DefaultSettings) => void;
  notify: NotifyState | null;
  /** Takes a phone push record the Settings page saved or read. */
  applyNotify: (notify: NotifyState) => void;
  webhookUrl: string | null;
}

const Ctx = createContext<Dashboard | null>(null);

export function useDashboard(): Dashboard {
  const value = useContext(Ctx);
  if (!value) throw new Error("useDashboard must be used inside <DashboardProvider>");
  return value;
}

/** For tests: a fixed value, no network. */
export const DashboardContext = Ctx;

/** An action's answer: success, or an error body. A thrown request error is a failure too. */
async function run<R extends { success: boolean; error?: { message: string } }>(
  call: () => Promise<R>,
  ok: string | ((res: R) => string),
): Promise<boolean> {
  try {
    const res = await call();
    if (res.success) {
      flash(typeof ok === "function" ? ok(res) : ok);
      return true;
    }
    flash(res.error?.message ?? "The action did not complete.", "err");
  } catch (err) {
    flash(messageOf(err), "err");
  }
  return false;
}

export function DashboardProvider({
  session,
  setup,
  children,
}: {
  session: SessionInfo;
  setup: SetupStatus | null;
  children: ReactNode;
}) {
  const { state, liveness, apply } = useLiveState();
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [baseUrl, setBaseUrl] = useState<BaseUrlInfo | null>(null);
  const [apiOverride, setApiOverride] = useState<boolean | null>(null);
  const [apiSaving, setApiSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [togglingPrivacy, setTogglingPrivacy] = useState(false);
  const [categories, setCategories] = useState<Category[]>([]);
  const [streams, setStreams] = useState<StreamInfo[]>([]);
  const [listsRefused, setListsRefused] = useState<string | null>(null);
  const [settings, setSettings] = useState<DefaultSettings | null>(null);
  const [notify, setNotify] = useState<NotifyState | null>(null);
  const [webhookUrl, setWebhookUrl] = useState<string | null>(null);

  // App info: on load, then every 60 s. Free.
  useEffect(() => {
    let live = true;
    const read = () =>
      api.app.info().then(
        (info) => live && setAppInfo(info),
        () => {},
      );
    void read();
    const t = setInterval(read, APP_INFO_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);

  // The two lists that cost a unit each. A cross-site refusal is kept, in the server's words.
  const rereadLists = useCallback(() => {
    setListsRefused(null);
    const refused = (err: unknown) => {
      const message = refusalMessage(err);
      if (message) setListsRefused(message);
    };
    api.categories.list().then(setCategories, refused);
    api.streams.list().then(setStreams, refused);
  }, []);

  // Once, on load: the free reads, and the two lists.
  useEffect(() => {
    api.settings.get().then(setSettings, () => {});
    api.notify.get().then(setNotify, () => {});
    api.webhook.get().then((w) => setWebhookUrl(w.url), () => {});
    rereadLists();
    api.baseUrl().then(setBaseUrl, () => {});
  }, [rereadLists]);

  const apiKnown = state !== null;
  const apiEnabled = apiOverride ?? state?.apiEnabled ?? true;

  const setApiEnabled = useCallback((next: boolean) => {
    // Shown at once; held until the pushed state agrees (the effect below), so the switch never
    // flickers back to the old value between the server's answer and the next push.
    setApiOverride(next);
    setApiSaving(true);
    api.service.save(next).then(
      () => {
        setApiSaving(false);
        flash(next ? "YouTube API enabled" : "YouTube API paused — no quota in use");
      },
      (err: unknown) => {
        setApiSaving(false);
        setApiOverride(null);
        flash(messageOf(err), "err");
      },
    );
  }, []);

  const refreshFromYouTube = useCallback(
    async (opts: { quiet?: boolean } = {}): Promise<DashboardState | null> => {
      setRefreshing(true);
      try {
        const res = await api.action.refresh();
        let next: DashboardState | null = null;
        if ("status" in res && res.status) {
          const { success: _s, error: _e, ...rest } = res;
          next = rest as DashboardState;
          apply(next);
        }
        if (!opts.quiet) {
          if (res.success) flash("Session refreshed from YouTube");
          else flash(res.error?.message ?? "Refresh did not complete.", "err");
        }
        return next;
      } catch (err) {
        if (!opts.quiet) flash(messageOf(err), "err");
        return null;
      } finally {
        setRefreshing(false);
      }
    },
    [apply],
  );

  // The broadcast the operator decided on: sent with each write so the server refuses one that
  // would land somewhere else (the target can move between the read and the write). A caller that
  // asked a question passes the id it captured when the question opened; otherwise it is the
  // target as the dashboard shows it at the press. None decided means no write: sent without an
  // id, the server would pick whatever resolves by then (recheck of #85, item 2).
  const stateRef = useRef(state);
  stateRef.current = state;
  const expectTarget = (decided: string | null | undefined) =>
    decided !== undefined ? decided : (stateRef.current?.status.broadcastId ?? null);

  // A write already on its way is not sent again: a double press lands before React re-renders.
  const inFlight = useRef({ undo: false, privacy: false, adHoc: false });
  const once = useCallback(
    async <T,>(key: keyof typeof inFlight.current, fallback: T, call: () => Promise<T>): Promise<T> => {
      if (inFlight.current[key]) return fallback;
      inFlight.current[key] = true;
      try {
        return await call();
      } finally {
        inFlight.current[key] = false;
      }
    },
    [],
  );

  const undo = useCallback(
    (decided?: DecidedUndo) =>
      once("undo", undefined, async () => {
        const { targetId, undoAt } = decided ?? decidedUndo(stateRef.current);
        if (!targetId) return void flash(NO_BROADCAST, "err");
        if (!undoAt) return void flash(NO_UNDO_POINT, "err");
        setUndoing(true);
        try {
          await run(() => api.action.undo(targetId, undoAt), "Reverted to previous state");
        } finally {
          setUndoing(false);
        }
      }),
    [once],
  );

  const setPrivacy = useCallback(
    (status: PrivacyStatus, expectTargetId?: string | null) =>
      once("privacy", false, async () => {
        const target = expectTarget(expectTargetId);
        if (!target) {
          flash(NO_BROADCAST, "err");
          return false;
        }
        setTogglingPrivacy(true);
        try {
          // Say the result and the broadcast, not that something was toggled.
          return await run(() => api.action.privacy(status, target), (res) => privacyChangedMessage(res.status ?? null));
        } finally {
          setTogglingPrivacy(false);
        }
      }),
    [once],
  );

  const pushAdHoc = useCallback(
    (payload: AdHocPayload, expectTargetId?: string | null) =>
      once("adHoc", false, () => {
        const target = expectTarget(expectTargetId);
        if (!target) {
          flash(NO_BROADCAST, "err");
          return Promise.resolve(false);
        }
        return run(() => api.action.update({ ...payload, expectTargetId: target }), "Ad-hoc update pushed");
      }),
    [once],
  );

  // Keep the override honest: once the pushed value matches it, it has done its job.
  useEffect(() => {
    if (!apiSaving && apiOverride !== null && state?.apiEnabled === apiOverride) setApiOverride(null);
  }, [apiSaving, apiOverride, state?.apiEnabled]);

  const value = useMemo<Dashboard>(
    () => ({
      state,
      liveness,
      applyState: apply,
      session,
      setup,
      admin: canAdminister(session),
      appInfo,
      baseUrl,
      apiEnabled,
      apiKnown,
      apiPending: apiSaving,
      setApiEnabled,
      refreshing,
      refreshFromYouTube,
      undoing,
      undo,
      togglingPrivacy,
      setPrivacy,
      pushAdHoc,
      categories,
      streams,
      listsRefused,
      rereadLists,
      settings,
      applySettings: setSettings,
      notify,
      applyNotify: setNotify,
      webhookUrl,
    }),
    [
      state,
      liveness,
      apply,
      session,
      setup,
      appInfo,
      baseUrl,
      apiEnabled,
      apiKnown,
      apiSaving,
      setApiEnabled,
      refreshing,
      refreshFromYouTube,
      undoing,
      undo,
      togglingPrivacy,
      setPrivacy,
      pushAdHoc,
      categories,
      streams,
      listsRefused,
      rereadLists,
      settings,
      notify,
      webhookUrl,
    ],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export type { PrivacyStatus };
