import { useEffect, useState } from "react";
import { Link } from "react-router";
import { ExternalLink, TriangleAlert } from "lucide-react";
import type { BaseUrlInfo, Preset } from "@app/shared";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { Bidi } from "@/components/bidi";
import { api } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { messageOf, flash } from "../../lib/flash.js";
import { buildFillUrl } from "../../lib/fillRoute.js";
import { NO_REACHABLE_ADDRESS, baseUrlSourceLine, companionAddressCommit, presetApiBody } from "../../lib/settings.js";
import { CopyValue, Disclosure, InlineError, SectionCard, SubHeading } from "./parts.js";
import { SaveOnLeaveField, type CommitResult } from "./SaveOnLeaveField.js";
import { SectionLink } from "./SectionNav.js";

const linkClass = "text-primary underline-offset-4 hover:underline";

/**
 * What Companion and phones are told (spec 7), for everyone: this app's own address, whether the
 * module needs a key, and each preset's fill URL and API body. The address comes from the server
 * (7.1), never from the address this page happens to be open at — in the desktop window that is
 * localhost, which no other machine can open.
 */
export function CompanionSetupCard({ baseUrl }: { baseUrl: BaseUrlInfo | null }) {
  const d = useDashboard();
  const accounts = d.session.authRequired;
  return (
    <SectionCard id="companion-setup" description="What to type into Companion and phones so they reach this app.">
      <section aria-labelledby="companion-setup-address" className="grid gap-2">
        <SubHeading id="companion-setup-address">This app's address</SubHeading>
        <ReachableAddress baseUrl={baseUrl} />
        <p className="text-muted-foreground">
          Paste it into the Companion module's “Middleware base URL” setting. Phones open fill links on it too.
        </p>
      </section>

      <section aria-labelledby="companion-setup-key" className="grid gap-1">
        <SubHeading id="companion-setup-key">Device token</SubHeading>
        <p className="text-muted-foreground">
          {!accounts ? (
            "Leave the module's “Device token” blank. This install has no accounts, so Companion needs no key."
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

/** This app's reachable address with Copy, or a plain statement that there is none. */
export function ReachableAddress({ baseUrl }: { baseUrl: BaseUrlInfo | null }) {
  if (!baseUrl) {
    return (
      <p className="flex items-center gap-2 text-muted-foreground">
        <Spinner aria-hidden /> Finding this app's address…
      </p>
    );
  }
  if (!baseUrl.url || !baseUrl.source) {
    return (
      <p className="flex gap-1.5 text-warning">
        <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
        <span>
          {NO_REACHABLE_ADDRESS}{" "}
          <SectionLink to="phone-push">Go to Phone push</SectionLink>
        </span>
      </p>
    );
  }
  return (
    <div className="grid gap-1">
      <CopyValue
        value={baseUrl.url}
        what="this app's address"
        copiedMessage="Address copied"
        handCopyMessage="Could not reach the clipboard — select the address above and copy it by hand"
      />
      <p className="text-xs text-muted-foreground">{baseUrlSourceLine(baseUrl.source)}</p>
    </div>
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
  const [presets, setPresets] = useState<Preset[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.presets.list().then(setPresets, (err: unknown) => setError(messageOf(err)));
  }, []);

  if (error) return <InlineError>Could not read the presets. {error}</InlineError>;
  if (!presets) {
    return (
      <p className="flex items-center gap-2 text-muted-foreground">
        <Spinner aria-hidden /> Reading the presets…
      </p>
    );
  }
  if (presets.length === 0) {
    return (
      <p className="text-muted-foreground">
        No presets yet.{" "}
        <Link to="/presets" className={linkClass}>
          Create one on Presets
        </Link>{" "}
        to map it to a Stream Deck button.
      </p>
    );
  }
  const base = baseUrl?.url ?? null;
  return (
    <>
      <p className="text-muted-foreground">
        A key that needs typed input opens the fill URL with an HTTP GET. A key that applies a preset as it is posts the API body.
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
                  handCopyMessage="Could not reach the clipboard — select the fill URL above and copy it by hand"
                />
              ) : (
                <p className="text-sm text-warning">{NO_REACHABLE_ADDRESS}</p>
              )}
            </div>
            <div className="grid gap-1">
              <p className="text-xs font-medium text-muted-foreground">API body</p>
              <CopyValue
                value={presetApiBody(p.id)}
                what={`API body for ${p.title}`}
                copiedMessage="Payload copied"
                handCopyMessage="Could not reach the clipboard — select the API body above and copy it by hand"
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
 * applying. Admin only. Only an http(s) origin is saved; anything else is refused with the reason,
 * checked here first with the server's own rule, and the saved address is kept.
 */
export function CompanionAddressCard({ baseUrl }: { baseUrl: BaseUrlInfo | null }) {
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
    const c = companionAddressCommit(draft, saved);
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

  return (
    <SectionCard id="companion-address" description="Where the fill page may send you back to after applying: your Companion's web address.">
      {readError && !loaded ? (
        <InlineError>Could not read the Companion address. {readError}</InlineError>
      ) : (
        <SaveOnLeaveField
          label="Companion address"
          type="url"
          inputMode="url"
          saved={saved ?? ""}
          disabled={!loaded}
          placeholder="http://companion.local:8000"
          description="Optional. Only the address: http or https, the host, and a port if it has one. Saves when you leave the field; clear it to remove it."
          onCommit={commit}
        />
      )}
      {loaded && (
        <p className="text-muted-foreground">
          Saved: {saved ? <span className="font-mono text-xs text-foreground" dir="ltr">{saved}</span> : "none"}
        </p>
      )}
      <p className="text-muted-foreground">
        Needed only when you reach Companion through a name that points at this network, such as companion.hamzacami.org. The fill
        page never looks names up, so a name like that works only once it is saved here. Local addresses (localhost, 192.168…,
        *.local) work without it.
      </p>
      <p className="text-muted-foreground">
        This is Companion's address, not this app's.{" "}
        {baseUrl?.url ? (
          <>
            This app is reached at{" "}
            <span dir="ltr" className="font-mono text-xs text-foreground">
              {baseUrl.url}
            </span>{" "}
            (see{" "}
            <SectionLink to="companion-setup">Companion setup</SectionLink>
            ).
          </>
        ) : (
          <>
            This app's own address is under{" "}
            <SectionLink to="companion-setup">Companion setup</SectionLink>
            .
          </>
        )}
      </p>
    </SectionCard>
  );
}
