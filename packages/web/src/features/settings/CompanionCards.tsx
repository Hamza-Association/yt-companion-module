import { useEffect, useState } from "react";
import { Link } from "react-router";
import { ExternalLink, TriangleAlert } from "lucide-react";
import type { BaseUrlInfo, BaseUrlSource, Preset } from "@app/shared";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Bidi } from "@/components/bidi";
import { api } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { messageOf, flash } from "../../lib/flash.js";
import { buildFillUrl } from "../../lib/fillRoute.js";
import {
  NO_COMPANION_ADDRESS,
  SETTING_HELP,
  noReachableAddress,
  baseUrlSourceLine,
  companionAddressCommit,
  presetApiBody,
} from "../../lib/settings.js";
import { PublicBaseUrlField, type NotifySettings } from "./NotifyCards.js";
import { CopyValue, Disclosure, InlineError, SectionCard, SettingBlock, SubHeading } from "./parts.js";
import { SettingHelp } from "./SettingHelp.js";
import { SaveOnLeaveField, type CommitResult } from "./SaveOnLeaveField.js";
import { SectionLink } from "./SectionNav.js";

const linkClass = "text-primary underline-offset-4 hover:underline";

/**
 * Companion & phones (spec 7), for everyone: the three addresses in one place, one sentence each
 * (settings proposal 4.3): this app's own address, the Public base URL that decides the phones'
 * one, and Companion's (admin only). Then whether the module needs a key, and each preset's fill
 * URL and API body. This app's address comes from the server (7.1), never from the address this
 * page happens to be open at: in the desktop window that is localhost, which no other machine can
 * open.
 */
export function CompanionCard({ baseUrl, notify }: { baseUrl: BaseUrlInfo | null; notify: NotifySettings }) {
  const d = useDashboard();
  const accounts = d.session.authRequired;
  return (
    <SectionCard id="companion" description="What Companion and phones need to reach this app.">
      <section aria-labelledby="companion-app-address" className="grid gap-2">
        <div className="-my-1.5 flex items-center gap-0.5">
          <SubHeading id="companion-app-address">This app's address</SubHeading>
          <SettingHelp help={SETTING_HELP.appAddress} />
        </div>
        <ReachableAddress baseUrl={baseUrl} />
      </section>

      <PublicBaseUrlField notify={notify} />

      {d.admin && <CompanionAddressBlock baseUrl={baseUrl} />}

      <Separator />

      <section aria-labelledby="companion-device-token" className="grid gap-1">
        <SubHeading id="companion-device-token">Device token</SubHeading>
        <p className="text-muted-foreground">
          {!accounts ? (
            "Leave the module's “Device token” blank. This install has no accounts."
          ) : d.admin ? (
            <>
              Each Companion machine needs its own key in the module's “Device token” setting.{" "}
              <SectionLink to="machines">Create one under Machines</SectionLink>
              .
            </>
          ) : (
            "Each Companion machine needs its own key in the module's “Device token” setting. An admin creates them."
          )}
        </p>
      </section>

      <PresetLinks baseUrl={baseUrl} />

      <p className="text-muted-foreground">
        Every step of the Companion setup is in the{" "}
        <a href="/guide" target="_blank" rel="noreferrer" className={`inline-flex items-center gap-1 ${linkClass}`}>
          operator guide
          <ExternalLink aria-hidden className="size-3.5" />
        </a>
        .
      </p>
    </SectionCard>
  );
}

/**
 * This app's address with Copy, or a plain statement that there is none. Companion and phones
 * usually share one; with a Public base URL set (a phone's way in, such as a Tailscale name) they
 * differ, and Companion, on the desk beside the app, is never sent the phones' one.
 */
export function ReachableAddress({ baseUrl }: { baseUrl: BaseUrlInfo | null }) {
  if (!baseUrl) {
    return (
      <p className="flex items-center gap-2 text-muted-foreground">
        <Spinner aria-hidden /> Finding this app's address…
      </p>
    );
  }
  const phones = baseUrl.url && baseUrl.source ? { url: baseUrl.url, source: baseUrl.source } : null;
  const { companion } = baseUrl;
  if (companion.url === baseUrl.url) {
    if (!phones) return <NoPhoneAddress />;
    return (
      <div className="grid gap-1">
        <AddressValue url={phones.url} source={phones.source} what="this app's address" />
        <p className="text-muted-foreground">
          Paste it into the Companion module's “Middleware base URL”. Phones use it too.
        </p>
      </div>
    );
  }
  return (
    <div className="grid gap-4">
      <div className="grid gap-1">
        <p className="text-xs font-medium text-muted-foreground">For Companion</p>
        {companion.url && companion.source ? (
          <>
            <AddressValue url={companion.url} source={companion.source} what="this app's address for Companion" />
            <p className="text-muted-foreground">Paste it into the Companion module's “Middleware base URL”.</p>
          </>
        ) : (
          <p className="flex gap-1.5 text-warning">
            <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span>{NO_COMPANION_ADDRESS}</span>
          </p>
        )}
      </div>
      <div className="grid gap-1">
        <p className="text-xs font-medium text-muted-foreground">For phones</p>
        {phones ? (
          <>
            <AddressValue url={phones.url} source={phones.source} what="this app's address for phones" />
            <p className="text-muted-foreground">For fill links on phones. Not for Companion.</p>
          </>
        ) : (
          <NoPhoneAddress />
        )}
      </div>
    </div>
  );
}

function AddressValue({ url, source, what }: { url: string; source: BaseUrlSource; what: string }) {
  return (
    <>
      <CopyValue
        value={url}
        what={what}
        copiedMessage="Address copied"
        handCopyMessage="Couldn't copy. Select the address above and copy it by hand"
      />
      <p className="text-xs text-muted-foreground">{baseUrlSourceLine(source)}</p>
    </>
  );
}

/** No address a phone can open. The Public base URL that fixes it is the next field down. */
function NoPhoneAddress() {
  const { admin } = useDashboard();
  return (
    <p className="flex gap-1.5 text-warning">
      <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>{noReachableAddress(admin)}</span>
    </p>
  );
}

/** Each preset's fill URL and API body, read when opened. */
function PresetLinks({ baseUrl }: { baseUrl: BaseUrlInfo | null }) {
  return (
    <Disclosure label="Fill URLs and API bodies for each preset">
      <PresetLinkList baseUrl={baseUrl} />
    </Disclosure>
  );
}

function PresetLinkList({ baseUrl }: { baseUrl: BaseUrlInfo | null }) {
  const { admin } = useDashboard();
  const [presets, setPresets] = useState<Preset[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.presets.list().then(setPresets, (err: unknown) => setError(messageOf(err)));
  }, []);

  if (error) return <InlineError>Couldn't read the presets. {error}</InlineError>;
  if (!presets) {
    return (
      <p className="flex items-center gap-2 text-muted-foreground">
        <Spinner aria-hidden /> Reading the presets…
      </p>
    );
  }
  if (presets.length === 0) {
    if (!admin) {
      return <p className="text-muted-foreground">No presets yet. Ask an admin to create one.</p>;
    }
    return (
      <p className="text-muted-foreground">
        No presets yet.{" "}
        <Link to="/presets" className={linkClass}>
          Create one on Presets
        </Link>
        .
      </p>
    );
  }
  const base = baseUrl?.url ?? null;
  return (
    <>
      <p className="text-muted-foreground">
        A key that asks for values opens the fill URL (HTTP GET). A key that applies a preset as it is posts the API body.
      </p>
      <ul className="flex flex-col gap-4">
        {presets.map((p) => (
          <li key={p.id} className="grid gap-2 rounded-lg border bg-card p-3">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Bidi className="min-w-0 font-medium break-words">{p.title}</Bidi>
              <Badge variant="outline" className="font-normal text-muted-foreground">
                Button label: <Bidi>{p.slug || p.id}</Bidi>
              </Badge>
            </div>
            <div className="grid gap-1">
              <p className="text-xs font-medium text-muted-foreground">Fill URL</p>
              {base ? (
                <CopyValue
                  value={buildFillUrl(base, p.id)}
                  what={`fill URL for ${p.title}`}
                  copiedMessage="Fill URL copied"
                  handCopyMessage="Couldn't copy. Select the fill URL above and copy it by hand"
                />
              ) : (
                <p className="text-sm text-warning">{noReachableAddress(admin)}</p>
              )}
            </div>
            <div className="grid gap-1">
              <p className="text-xs font-medium text-muted-foreground">API body</p>
              <CopyValue
                value={presetApiBody(p.id)}
                what={`API body for ${p.title}`}
                copiedMessage="Payload copied"
                handCopyMessage="Couldn't copy. Select the API body above and copy it by hand"
              />
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

/**
 * The Companion address (spec 4.16.9): where the fill page may send the operator back to after
 * applying, and where every fill-page refusal points (`COMPANION_ADDRESS_HELP`, which links to
 * `#companion-address`). Admin only. Saves when left, like the other Settings fields; empty
 * clears. Only an http(s) origin is saved; anything else is refused with the reason, checked here
 * first with the server's own rule, and the saved address is kept. This app's own address is named
 * beside it, and refused as an answer: it is the commonest mix-up.
 */
export function CompanionAddressBlock({ baseUrl }: { baseUrl: BaseUrlInfo | null }) {
  const [saved, setSaved] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);

  useEffect(() => {
    api.companionAddress.get().then(
      (s) => {
        setSaved(s.companionAddress);
        setLoaded(true);
      },
      (err: unknown) => setReadError(messageOf(err)),
    );
  }, []);

  const commit = async (draft: string): Promise<CommitResult> => {
    const c = companionAddressCommit(draft, saved, [baseUrl?.companion.url, baseUrl?.url, window.location.origin]);
    if (c.kind === "unchanged") return { ok: true, saved: saved ?? "" };
    if (c.kind === "invalid") return { ok: false, error: c.reason };
    try {
      const res = await api.companionAddress.save(c.value);
      setSaved(res.companionAddress);
      flash(res.companionAddress ? "Companion address saved" : "Companion address cleared");
      return { ok: true, saved: res.companionAddress ?? "" };
    } catch (err) {
      flash(messageOf(err), "err");
      return { ok: false, error: messageOf(err) };
    }
  };

  // The address Companion reaches this app on; the phones' one if that is all there is.
  const ownAddress = baseUrl?.companion.url ?? baseUrl?.url ?? null;

  return (
    <SettingBlock
      id="companion-address"
      help={SETTING_HELP.companionAddress}
      className="gap-3"
      description={
        <>
          <p>
            Only needed if you open Companion by a domain name, like{" "}
            <code dir="ltr" className="font-mono text-xs">
              http://companion.example.org:8000
            </code>
            . Local and LAN addresses work without it.
          </p>
          <p className="mt-1">
            Enter Companion's address, not this app's
            {ownAddress && (
              <>
                {" ("}
                <code dir="ltr" className="font-mono text-xs">
                  {ownAddress}
                </code>
                {")"}
              </>
            )}
            .
          </p>
        </>
      }
    >
      {readError && !loaded ? (
        <InlineError>Couldn't read the Companion address. {readError}</InlineError>
      ) : (
        <SaveOnLeaveField
          label="Companion address"
          hideLabel
          type="url"
          inputMode="url"
          saved={saved ?? ""}
          disabled={!loaded}
          placeholder="http://companion.local:8000"
          description={
            loaded && saved ? (
              <>
                Saved: <span className="font-mono text-xs text-foreground" dir="ltr">{saved}</span>. Clear the field to
                remove it.
              </>
            ) : loaded ? (
              "Not set."
            ) : (
              "Clear the field to remove it."
            )
          }
          onCommit={commit}
        />
      )}
    </SettingBlock>
  );
}
