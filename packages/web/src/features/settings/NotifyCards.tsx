import { useCallback, useEffect, useState } from "react";
import type { NotifyState } from "@app/shared";
import { FieldGroup } from "@/components/ui/field";
import { api } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { flash, messageOf } from "../../lib/flash.js";
import { fieldCommit } from "../../lib/settings.js";
import { SectionCard } from "./parts.js";
import { SaveOnLeaveField, type CommitResult } from "./SaveOnLeaveField.js";

/**
 * State webhook (spec 4.16.7), for everyone: an address every meaningful state change is posted
 * to. Saved when the operator leaves the field; empty clears it; the server refuses anything that
 * is not an http(s) URL, and its words are shown.
 */
export function WebhookCard() {
  const d = useDashboard();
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
          Optional. When set, every meaningful state change (live/idle, privacy, health, busy) is POSTed here as{" "}
          <code dir="ltr" className="font-mono text-xs">
            {'{ "event": "state", "state": {…} }'}
          </code>{" "}
          — so Companion reacts instantly instead of polling.
        </>
      }
    >
      <SaveOnLeaveField
        label="Webhook URL"
        type="url"
        inputMode="url"
        saved={saved ?? ""}
        placeholder="http://192.168.1.20:8000/webhook"
        description="Saves when you leave the field. Clear it to disable."
        onCommit={commit}
      />
    </SectionCard>
  );
}

const NTFY_DEFAULT = "https://ntfy.sh";

/**
 * Phone push (spec 4.16.8), for everyone: an ntfy topic that a Companion "Request fill" key also
 * notifies, so a phone can open the fill page with no dashboard open. Each field saves when left.
 * The Public base URL also decides this app's reachable address, so a save re-reads it.
 */
export function PhonePushCard({ onSaved }: { onSaved: () => void }) {
  const d = useDashboard();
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
      description="Optional. A Companion “Request fill” key pops the fill dialog in any open dashboard. With a topic set here it also sends an ntfy notification — tap it on your phone to open the fill page, even with no dashboard open. Subscribe to the same topic in the ntfy app; treat the topic name as a secret."
    >
      <FieldGroup className="gap-5">
        <SaveOnLeaveField
          label="Topic"
          saved={current.ntfyTopic}
          placeholder="masjid-fill-8k2j"
          description="Leave it empty to turn the phone push off."
          onCommit={commitField("ntfyTopic")}
        />
        <SaveOnLeaveField
          label="ntfy server"
          type="url"
          inputMode="url"
          saved={current.ntfyServer}
          placeholder={NTFY_DEFAULT}
          description="Leave it empty to use ntfy.sh."
          onCommit={commitField("ntfyServer")}
        />
        <SaveOnLeaveField
          label="Public base URL"
          type="url"
          inputMode="url"
          saved={current.publicBaseUrl}
          description="Leave it blank when the phone is on the same network as this computer: the push uses this machine's LAN address. Set it only when that address won't reach the phone (Tailscale, another subnet, a reverse proxy)."
          onCommit={commitField("publicBaseUrl")}
        />
      </FieldGroup>
      <p className="text-xs text-muted-foreground">Each field saves when you leave it.</p>
    </SectionCard>
  );
}
