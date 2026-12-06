import { useCallback, useEffect, useState } from "react";
import type { BaseUrlInfo } from "@app/shared";
import { api } from "../api.js";
import { useDashboard } from "../app/dashboard.js";
import { AuditCard } from "../features/settings/AuditCard.js";
import { CompanionAddressCard, CompanionSetupCard } from "../features/settings/CompanionCards.js";
import { ConnectionCard } from "../features/settings/ConnectionCard.js";
import { CrossSiteCard, useCrossSiteReadout } from "../features/settings/CrossSiteCard.js";
import { DefaultsCard } from "../features/settings/DefaultsCard.js";
import { MachinesCard } from "../features/settings/MachinesCard.js";
import { PeopleCard } from "../features/settings/PeopleCard.js";
import { PhonePushCard, WebhookCard } from "../features/settings/NotifyCards.js";
import { SectionNav, useHashFocus } from "../features/settings/SectionNav.js";
import { clearConnectReturn, readConnectReturn } from "../lib/connectReturn.js";
import { flash } from "../lib/flash.js";
import { settingsSections } from "../lib/settings.js";

/**
 * Settings (spec 4.16, 7): the connection, the people and machines that may use the app, its
 * protections and records, the defaults every action falls back to, and what Companion and phones
 * are told. A long page, so it opens with a jump list; each card has an anchor other screens link
 * to (`/settings#companion-address`). Cards this session may not use are not rendered at all.
 */
export function SettingsPage() {
  const d = useDashboard();
  const accounts = d.session.authRequired;
  const crossSite = useCrossSiteReadout(d.admin);
  const [baseUrl, rereadBaseUrl] = useReachableAddress(d.baseUrl);
  useHashFocus();
  useConnectReturn();

  const sections = settingsSections({ admin: d.admin, accounts, crossSite: crossSite.data !== null });
  const adminWithAccounts = d.admin && accounts;

  return (
    <div className="flex flex-col gap-4">
      <SectionNav sections={sections} />
      <ConnectionCard />
      {adminWithAccounts && <PeopleCard baseUrl={baseUrl} />}
      {adminWithAccounts && <MachinesCard />}
      {d.admin && crossSite.data && <CrossSiteCard fresh={crossSite} />}
      {adminWithAccounts && <AuditCard />}
      <DefaultsCard />
      <WebhookCard />
      <PhonePushCard onSaved={rereadBaseUrl} />
      <CompanionSetupCard baseUrl={baseUrl} />
      {d.admin && <CompanionAddressCard baseUrl={baseUrl} />}
    </div>
  );
}

/**
 * This app's reachable address (spec 7.1): the dashboard's copy to start with, read again after
 * the Public base URL changes, because the server recomputes it on every request.
 */
function useReachableAddress(initial: BaseUrlInfo | null): [BaseUrlInfo | null, () => void] {
  const [value, setValue] = useState<BaseUrlInfo | null>(initial);
  useEffect(() => {
    if (initial) setValue(initial);
  }, [initial]);
  useEffect(() => {
    api.baseUrl().then(setValue, () => {});
  }, []);
  const reread = useCallback(() => {
    api.baseUrl().then(setValue, () => {});
  }, []);
  return [value, reread];
}

/**
 * The hosted connect flow's result, if the browser came back to Settings with one: shown once,
 * then taken out of the address bar so a reload does not replay it.
 */
function useConnectReturn(): void {
  useEffect(() => {
    const result = readConnectReturn(new URL(window.location.href));
    if (!result) return;
    flash(result.ok ? "YouTube connected" : result.message, result.ok ? "ok" : "err");
    clearConnectReturn();
  }, []);
}
