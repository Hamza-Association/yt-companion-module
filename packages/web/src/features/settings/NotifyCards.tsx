import { useCallback, useEffect, useState } from "react";
import type { NotifyState } from "@app/shared";
import { FieldGroup } from "@/components/ui/field";
import { api } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { flash, messageOf } from "../../lib/flash.js";
import { fieldCommit } from "../../lib/settings.js";
import { AdminOnlyNote, SectionCard } from "./parts.js";
import { SaveOnLeaveField, type CommitResult } from "./SaveOnLeaveField.js";

/**
 * State webhook (spec 4.16.7): an address every meaningful state change is posted to. Everyone
 * sees it; only an admin (or anyone, without accounts) changes it. Saved when the operator leaves
 * the field; empty clears it; the server refuses anything that
 * is not an http(s) URL, and its words are shown.
 */
export function WebhookCard() {
  const d = useDashboard();
  const readOnly = !d.admin;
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
    <SectionCard
      id="state-webhook"
      description={
        <>
          Optional. Each state change is POSTed here as{" "}
          <code dir="ltr" className="font-mono text-xs">
            {'{ "event": "state", "state": {…} }'}
          </code>
          , so Companion reacts at once.
        </>
      }
    >
      {readOnly && <AdminOnlyNote />}
      <SaveOnLeaveField
        label="Webhook URL"
        type="url"
        inputMode="url"
        saved={saved ?? ""}
        placeholder="http://192.168.1.20:8000/webhook"
        description={
          readOnly
            ? saved
              ? "Only an admin sees the full address."
              : undefined
            : "Saves when you leave the field. Clear it to turn it off."
        }
        onCommit={commit}
        disabled={readOnly}
      />
    </SectionCard>
  );
}

const NTFY_DEFAULT = "https://ntfy.sh";

/**
 * Phone push (spec 4.16.8): an ntfy topic that a Companion "Request fill" key also
 * notifies, so a phone can open the fill page with no dashboard open. Everyone sees it; only an
 * admin (or anyone, without accounts) changes it. Each field saves when left.
 * The Public base URL also decides this app's reachable address, so a save re-reads it.
 */
export function PhonePushCard({ onSaved }: { onSaved: () => void }) {
  const d = useDashboard();
  const readOnly = !d.admin;
  const { applyNotify } = d;
  const [saved, setSavedHere] = useState<NotifyState | null>(d.notify);
  // What is saved or read here is the record the rest of the dashboard holds too.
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

  const commitField =
    (field: keyof NotifyState) =>
    async (draft: string): Promise<CommitResult> => {
      const c = fieldCommit(draft, current[field] || null);
      if (!c.changed) return { ok: true, saved: current[field] };
      try {
        // Only the field left: one whose read failed is never blanked by a stale copy.
        const next = await api.notify.patch({ [field]: c.value ?? "" });
        setSaved(next);
        flash(next.ntfyTopic ? "Phone push saved" : "Phone push disabled");
        onSaved();
        return { ok: true, saved: next[field] };
      } catch (err) {
        flash(messageOf(err), "err");
        return { ok: false, error: messageOf(err) };
      }
    };

  return (
    <SectionCard
      id="phone-push"
      description="Optional. When a Companion “Request fill” key is pressed, your phone gets a notification. Tap it to open the fill page. Subscribe to the same topic in the ntfy app, and keep the topic secret."
    >
      {readOnly && <AdminOnlyNote />}
      <FieldGroup className="gap-5">
        <SaveOnLeaveField
          label="Topic"
          saved={current.ntfyTopic}
          placeholder="masjid-fill-8k2j"
          description={readOnly && current.ntfyTopic ? "Hidden. Only an admin sees the topic." : "Empty turns phone push off."}
          onCommit={commitField("ntfyTopic")}
          disabled={readOnly}
        />
        <SaveOnLeaveField
          label="ntfy server"
          type="url"
          inputMode="url"
          saved={current.ntfyServer}
          placeholder={NTFY_DEFAULT}
          description="Empty uses ntfy.sh."
          onCommit={commitField("ntfyServer")}
          disabled={readOnly}
        />
        <SaveOnLeaveField
          label="Public base URL"
          type="url"
          inputMode="url"
          saved={current.publicBaseUrl}
          description="The address the phone's link opens. Set it when Companion reaches this app through a domain name (such as companion.hamzacami.org): a name is never used for the phone's link, so without this the link uses this computer's local address. Also set it if the phone can't reach that address (Tailscale, another subnet, a reverse proxy). Blank works when the phone is on the same network. A server-wide PUBLIC_ORIGIN, when set, is used instead."
          onCommit={commitField("publicBaseUrl")}
          disabled={readOnly}
        />
      </FieldGroup>
      {!readOnly && <p className="text-xs text-muted-foreground">Each field saves when you leave it.</p>}
    </SectionCard>
  );
}
