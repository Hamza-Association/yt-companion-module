import { Fragment, useCallback, useEffect, useState, type ReactNode } from "react";
import type { BaseUrlInfo } from "@app/shared";
import { Separator } from "@/components/ui/separator";
import { api } from "../api.js";
import { useDashboard } from "../app/dashboard.js";
import { AuditCard } from "../features/settings/AuditCard.js";
import { CompanionCard } from "../features/settings/CompanionCards.js";
import { ConnectionCard } from "../features/settings/ConnectionCard.js";
import { CrossSiteCard, useCrossSiteReadout } from "../features/settings/CrossSiteCard.js";
import { GoingLiveCard, NewBroadcastsCard, StreamKeyCard, TargetingCard, useDefaults } from "../features/settings/DefaultsCard.js";
import { MachinesCard } from "../features/settings/MachinesCard.js";
import { AdvancedCard, NotificationsCard, useNotify } from "../features/settings/NotifyCards.js";
import { SectionCard } from "../features/settings/parts.js";
import { PeopleCard } from "../features/settings/PeopleCard.js";
import { SectionNav, useHashFocus } from "../features/settings/SectionNav.js";
import { clearConnectReturn, readConnectReturn } from "../lib/connectReturn.js";
import { flash } from "../lib/flash.js";
import { landingFor, settingsBlocks, settingsSections, type SettingsSectionId } from "../lib/settings.js";

/**
 * Settings (spec 4.16, 7; settings proposal 5.1): ten sections in the order an operator needs
 * them. YouTube, then the stream key every press falls back to, what new broadcasts start with,
 * how a press picks its broadcast and what Prepare and go does, how Companion and phones reach the
 * app and how a fill request reaches a person, then who may use it, its records, and the rest.
 *
 * Opens with a jump list and the one save rule. Each section has an anchor, and the parts that
 * were cards of their own keep theirs (`/settings#companion-address`, `#machines`, …), so every
 * older link still lands. Who sees what is `settingsSections` and `settingsBlocks`: a section or
 * block this session may not use is not rendered at all.
 */
export function SettingsPage() {
  const d = useDashboard();
  const accounts = d.session.authRequired;
  const crossSite = useCrossSiteReadout(d.admin);
  const [baseUrl, rereadBaseUrl] = useReachableAddress(d.baseUrl);
  const defaults = useDefaults();
  const notify = useNotify(rereadBaseUrl);
  // A part this session never sees lands on its section (the fill page links #companion-address).
  useHashFocus((hash) => (hash ? landingFor(hash, { admin: d.admin, accounts }) : hash));
  useConnectReturn();

  const view = { admin: d.admin, accounts, crossSite: crossSite.data !== null };
  const sections = settingsSections(view);
  const blocks = settingsBlocks(view);

  const render: Record<SettingsSectionId, () => ReactNode> = {
    "youtube-connection": () => <ConnectionCard />,
    "stream-key": () => <StreamKeyCard defaults={defaults} />,
    "new-broadcasts": () => <NewBroadcastsCard defaults={defaults} />,
    targeting: () => <TargetingCard defaults={defaults} />,
    "going-live": () => <GoingLiveCard defaults={defaults} />,
    companion: () => <CompanionCard baseUrl={baseUrl} notify={notify} />,
    notifications: () => <NotificationsCard notify={notify} />,
    access: () => (
      <SectionCard id="access" description="Who may use this app, and what it lets through.">
        <Separated>
          {blocks.includes("people") && <PeopleCard baseUrl={baseUrl} />}
          {blocks.includes("machines") && <MachinesCard />}
          {blocks.includes("cross-site") && <CrossSiteCard fresh={crossSite} />}
        </Separated>
      </SectionCard>
    ),
    records: () => (
      <SectionCard id="records">
        <AuditCard />
      </SectionCard>
    ),
    advanced: () => <AdvancedCard />,
  };

  return (
    <div className="flex flex-col gap-4">
      <SectionNav sections={sections} saveRule={d.admin} />
      {sections.map((s) => (
        <Fragment key={s.id}>{render[s.id]()}</Fragment>
      ))}
    </div>
  );
}

/** The parts of a section, a rule between each two that are shown. */
function Separated({ children }: { children: ReactNode[] }) {
  const shown = children.filter(Boolean);
  return (
    <>
      {shown.map((child, i) => (
        <Fragment key={i}>
          {i > 0 && <Separator />}
          {child}
        </Fragment>
      ))}
    </>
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
