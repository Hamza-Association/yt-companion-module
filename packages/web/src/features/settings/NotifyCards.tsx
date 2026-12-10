import { useCallback, useEffect, useId, useState } from "react";
import type { NotifyState, ServerValues } from "@app/shared";
import { Field, FieldDescription, FieldGroup } from "@/components/ui/field";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { api } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { setFillPopups, useFillPopups } from "../../lib/fillPopups.js";
import { flash, messageOf } from "../../lib/flash.js";
import { SETTING_HELP, fieldCommit, randomTopic, weakTopicWarning } from "../../lib/settings.js";
import { Button } from "@/components/ui/button";
import { AdminOnlyNote, ConfirmDialog, InlineError, SectionCard, SettingBlock, SubHeading, useCanChange } from "./parts.js";
import { SaveOnLeaveField, type CommitResult } from "./SaveOnLeaveField.js";
import { SettingHelp, SettingLabel } from "./SettingHelp.js";

const NTFY_DEFAULT = "https://ntfy.sh";

export interface NotifySettings {
  current: NotifyState;
  /** Saves one field when it is left. Only that field is sent. */
  commit: (field: keyof NotifyState) => (draft: string) => Promise<CommitResult>;
}

/**
 * The phone push record (spec 4.16.8), read once for the two sections that show parts of it: the
 * topic and server under Notifications, the Public base URL under Companion & phones. What is
 * saved or read here is the record the rest of the dashboard holds too. The Public base URL also
 * decides this app's reachable address, so a save of it re-reads that (`onAddressChanged`).
 */
export function useNotify(onAddressChanged: () => void): NotifySettings {
  const d = useDashboard();
  const { applyNotify } = d;
  const [saved, setSavedHere] = useState<NotifyState | null>(d.notify);
  const setSaved = useCallback(
    (next: NotifyState) => {
      setSavedHere(next);
      applyNotify(next);
    },
    [applyNotify],
  );

  useEffect(() => {
    api.notify.get().then(setSaved, () => {});
  }, [setSaved]);

  const current: NotifyState = saved ?? { ntfyServer: NTFY_DEFAULT, ntfyTopic: "", publicBaseUrl: "" };

  const commit =
    (field: keyof NotifyState) =>
    async (draft: string): Promise<CommitResult> => {
      const c = fieldCommit(draft, current[field] || null);
      if (!c.changed) return { ok: true, saved: current[field] };
      try {
        // Only the field left: one whose read failed is never blanked by a stale copy.
        const next = await api.notify.patch({ [field]: c.value ?? "" });
        setSaved(next);
        if (field === "publicBaseUrl") {
          flash(next.publicBaseUrl ? "Public base URL saved" : "Public base URL cleared");
          onAddressChanged();
        } else {
          flash(next.ntfyTopic ? "Phone push saved" : "Phone push disabled");
        }
        return { ok: true, saved: next[field] };
      } catch (err) {
        flash(messageOf(err), "err");
        return { ok: false, error: messageOf(err) };
      }
    };

  return { current, commit };
}

/**
 * The Public base URL (spec 7.1): the address phones open fill links on, when this computer's
 * own is not reachable from them. Shown under Companion & phones, beside the address it decides.
 */
export function PublicBaseUrlField({ notify }: { notify: NotifySettings }) {
  const readOnly = !useCanChange("public-base-url");
  return (
    <SaveOnLeaveField
      disabled={readOnly}
      label="Public base URL"
      help={SETTING_HELP.publicBaseUrl}
      type="url"
      inputMode="url"
      saved={notify.current.publicBaseUrl}
      placeholder="http://100.64.0.7:8080"
      description={
        readOnly
          ? "Only an admin can change this. Blank uses this computer's network address."
          : "Only if phones can't open the address above. Blank uses this computer's network address."
      }
      onCommit={notify.commit("publicBaseUrl")}
    />
  );
}

/**
 * Notifications, for everyone: phone push (spec 4.16.8), an ntfy topic a Companion "Request fill"
 * key also notifies, and whether this device pops the fill form at all (kept in this browser).
 */
export function NotificationsCard({ notify }: { notify: NotifySettings }) {
  const readOnly = !useCanChange("phone-push");
  // Read-only callers see the topic masked, so it is not judged for them.
  const weak = readOnly ? null : weakTopicWarning(notify.current.ntfyTopic, notify.current.ntfyServer);
  const [generating, setGenerating] = useState(false);
  const [asking, setAsking] = useState(false);
  const generate = async () => {
    setGenerating(true);
    await notify.commit("ntfyTopic")(randomTopic());
    setGenerating(false);
    setAsking(false);
  };
  // Replacing a topic cuts off every phone on the old one, so that asks first (review of #118).
  const onGenerate = () => (notify.current.ntfyTopic ? setAsking(true) : void generate());
  return (
    <SectionCard id="notifications" description="How a Companion “Request fill” key reaches you.">
      <SettingBlock
        id="phone-push"
        description="Your phone gets a notification, and tapping it opens the fill page. Subscribe to the same topic in the ntfy app."
      >
        {readOnly && <AdminOnlyNote />}
        <FieldGroup className="gap-5">
          <SaveOnLeaveField
            disabled={readOnly}
            label="Topic"
            help={SETTING_HELP.ntfyTopic}
            saved={notify.current.ntfyTopic}
            placeholder="yt-fill-k3j9x2m7q8w4"
            description={
              readOnly && notify.current.ntfyTopic
                ? "Hidden. Only an admin sees the topic."
                : "Keep it secret. Empty turns phone push off."
            }
            onCommit={notify.commit("ntfyTopic")}
          />
          {weak && (
            <p role="note" className="-mt-2 text-sm text-warning">
              {weak}
            </p>
          )}
          {!readOnly && (
            <div className="-mt-2 flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" variant="outline" disabled={generating} onClick={onGenerate}>
                Generate a random topic
              </Button>
              <span className="text-xs text-muted-foreground">Saved at once. Subscribe to the new topic in the ntfy app.</span>
            </div>
          )}
          <SaveOnLeaveField
            disabled={readOnly}
            label="ntfy server"
            help={SETTING_HELP.ntfyServer}
            type="url"
            inputMode="url"
            saved={notify.current.ntfyServer}
            placeholder={NTFY_DEFAULT}
            description="Empty uses ntfy.sh."
            onCommit={notify.commit("ntfyServer")}
          />
        </FieldGroup>
      </SettingBlock>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Replace the phone push topic?"
        consequence="Phones subscribed to the current topic stop getting fill links. Subscribe each one to the new topic in the ntfy app."
        cancelLabel="Keep it"
        actionLabel="Replace the topic"
        busyLabel="Saving…"
        busy={generating}
        onConfirm={() => void generate()}
      />
      <Separator />
      <FillPopupsField />
    </SectionCard>
  );
}

/** "Fill pop-ups on this device": a switch kept in this browser, so it applies the moment it moves. */
function FillPopupsField() {
  const id = useId();
  const on = useFillPopups();
  return (
    <Field>
      <SettingLabel htmlFor={id} help={SETTING_HELP.fillPopups}>
        Fill pop-ups on this device
      </SettingLabel>
      <div className="flex items-center gap-2.5">
        <Switch
          id={id}
          checked={on}
          aria-describedby={`${id}-desc`}
          onCheckedChange={(next) => {
            setFillPopups(next);
            flash(next ? "Fill pop-ups on for this device" : "Fill pop-ups off for this device");
          }}
        />
        <span aria-hidden className="text-sm">
          {on ? "On" : "Off"}
        </span>
      </div>
      <FieldDescription id={`${id}-desc`}>This browser only: other screens and phone push are not affected. With it off, if no other screen is open and phone push is off, a Request fill press reaches nobody.</FieldDescription>
    </Field>
  );
}

/**
 * Advanced, for everyone: the state webhook (spec 4.16.7), for other tools, and the values set on
 * the server, read-only (settings proposal 2.14).
 */
export function AdvancedCard() {
  return (
    <SectionCard id="advanced" description="For other tools, and the values set on the server.">
      <WebhookBlock />
      <Separator />
      <ServerValuesPart />
    </SectionCard>
  );
}

/**
 * State webhook (spec 4.16.7): an address every meaningful state change is posted to. Saved when
 * the operator leaves the field; empty clears it; the server refuses anything that is not an
 * http(s) URL, and its words are shown. Companion does not need it: the module hears changes over
 * the app's WebSocket push.
 */
function WebhookBlock() {
  const d = useDashboard();
  const readOnly = !useCanChange("state-webhook");
  const [saved, setSaved] = useState<string | null>(d.webhookUrl);

  // Read fresh on arrival: the copy loaded with the dashboard may predate a save made here.
  useEffect(() => {
    api.webhook.get().then(
      (w) => setSaved(w.url),
      () => {},
    );
  }, []);

  const commit = async (draft: string): Promise<CommitResult> => {
    const c = fieldCommit(draft, saved);
    if (!c.changed) return { ok: true, saved: saved ?? "" };
    try {
      const res = await api.webhook.save(c.value);
      setSaved(res.url);
      flash(res.url ? "Webhook saved" : "Webhook cleared");
      return { ok: true, saved: res.url ?? "" };
    } catch (err) {
      flash(messageOf(err), "err");
      return { ok: false, error: messageOf(err) };
    }
  };

  return (
    <SettingBlock
      id="state-webhook"
      description={
        <>
          Optional, for other tools. Each change is POSTed as{" "}
          <code dir="ltr" className="font-mono text-xs">
            {'{ "event": "state", "state": {…} }'}
          </code>
          . Companion doesn't need it.
        </>
      }
    >
      {readOnly && <AdminOnlyNote />}
      <SaveOnLeaveField
        disabled={readOnly}
        label="Webhook URL"
        help={SETTING_HELP.webhook}
        type="url"
        inputMode="url"
        saved={saved ?? ""}
        placeholder="http://192.168.1.20:8000/webhook"
        description={readOnly ? (saved ? "Only an admin sees the full address." : undefined) : "Clear it to turn it off."}
        onCommit={commit}
      />
    </SettingBlock>
  );
}

/** The values set on the server's environment, read-only: what an operator can see without a shell. */
function ServerValuesPart() {
  const id = useId();
  const [values, setValues] = useState<ServerValues | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.serverValues().then(setValues, (err: unknown) => setError(messageOf(err)));
  }, []);

  const n = (v: number) => v.toLocaleString("en-US");
  const rows: Array<[string, string]> = values
    ? [
        ["Background check", `every ${n(values.refreshIntervalSeconds)} s`],
        ["Daily YouTube budget", `${n(values.quotaLimit)} units (today: ${n(values.quotaUsed)} used)`],
        ["Category region", values.regionCode],
        ["Health warning after", `${n(values.healthFailureThreshold)} failed ${values.healthFailureThreshold === 1 ? "check" : "checks"}`],
      ]
    : [];

  return (
    <section aria-labelledby={`${id}-heading`} className="flex flex-col gap-3">
      <div className="grid gap-1">
        <div className="-my-1.5 flex items-center gap-0.5">
          <SubHeading id={`${id}-heading`}>Set on the server</SubHeading>
          <SettingHelp help={SETTING_HELP.serverValues} />
        </div>
        <p className="text-muted-foreground">Read-only. Whoever installed the app can change these.</p>
      </div>
      {error && !values ? (
        <InlineError>Couldn't read the server's values. {error}</InlineError>
      ) : !values ? (
        <Skeleton aria-hidden className="h-24 w-full sm:max-w-md" />
      ) : (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-1.5 sm:max-w-md">
          {rows.map(([term, value]) => (
            <div key={term} className="contents">
              <dt className="text-muted-foreground">{term}</dt>
              <dd className="min-w-0 break-words">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
