import { Link } from "react-router";
import { TriangleAlert } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { BaseUrlInfo, BaseUrlSource } from "@app/shared";
import type { Preset } from "../../api.js";
import { useDashboard } from "../../app/dashboard.js";
import { buttonLabel, presetApiBody, presetFillUrl } from "../../lib/presetLibrary.js";
import { Bidi } from "@/components/bidi";
import { NO_COMPANION_ADDRESS } from "../../lib/settings.js";
import { CopyField } from "./CopyField.js";

/** Spec 7.1, the sentence for an app nothing else can reach. */
export const NO_REACHABLE_ADDRESS =
  "This app has no address other machines can reach. Set a Public base URL under Phone push.";

const SOURCE: Record<BaseUrlSource, string> = {
  "public-base-url": "The Public base URL set under Phone push in Settings.",
  "public-origin": "This install's public address.",
  "request-host": "The address this page reached the app on.",
  "lan-address": "This computer's address on the local network.",
};

/**
 * This app's address for Companion and phones (spec 7.1), shown above the fill links that are built
 * from it. Never the address this page is open at: in the desktop window that is localhost. With a
 * Public base URL set the two differ (review of #85, item 16): Companion gets its own, and the
 * Public base URL is the phones' only.
 */
export function AppAddress() {
  const { baseUrl } = useDashboard();
  if (!baseUrl) {
    return <p className="text-sm text-muted-foreground">This app's address is not known yet, so fill links are not shown.</p>;
  }
  const phonesHint = (
    <>
      {baseUrl.source ? SOURCE[baseUrl.source] : null} Fill links below are built from it.
    </>
  );
  if (baseUrl.companion.url === baseUrl.url) {
    if (!baseUrl.url) return <Unreachable />;
    return (
      <CopyField label="This app's address, for Companion and phones" value={baseUrl.url} copyLabel="Copy" copiedMessage="Address copied" hint={phonesHint} />
    );
  }
  return (
    <div className="grid gap-3">
      {baseUrl.companion.url ? (
        <CopyField
          label="Companion's “Middleware base URL”"
          value={baseUrl.companion.url}
          copyLabel="Copy"
          copiedMessage="Address copied"
          hint={baseUrl.companion.source ? SOURCE[baseUrl.companion.source] : undefined}
        />
      ) : (
        <p className="text-sm text-muted-foreground">{NO_COMPANION_ADDRESS}</p>
      )}
      {baseUrl.url ? (
        <CopyField label="This app's address for phones" value={baseUrl.url} copyLabel="Copy" copiedMessage="Address copied" hint={phonesHint} />
      ) : (
        <Unreachable />
      )}
    </div>
  );
}

function Unreachable() {
  return (
    <Alert variant="warning" role={undefined}>
      <TriangleAlert aria-hidden />
      <AlertTitle>{NO_REACHABLE_ADDRESS}</AlertTitle>
      <AlertDescription>
        Until then, fill links are not shown: a localhost link opens nothing on another machine.{" "}
        <Link to="/settings" className="text-foreground underline underline-offset-3">
          Open Settings
        </Link>
      </AlertDescription>
    </Alert>
  );
}

/** What a Companion key needs for one preset: the fill link and the direct-API body (spec 4.10, 7.2). */
export function CompanionDetails({ preset, baseUrl }: { preset: Preset; baseUrl: BaseUrlInfo | null }) {
  const fillUrl = presetFillUrl(baseUrl, preset.id);
  const label = buttonLabel(preset);
  return (
    <div className="grid gap-3 rounded-lg bg-muted/40 p-3">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
        <dt className="text-muted-foreground">Button label</dt>
        <dd className="min-w-0 break-words">
          {label.fromId ? (
            <>
              <span className="font-medium">Not set</span>
              <span className="text-muted-foreground"> · the button shows the preset id</span>
            </>
          ) : (
            <span className="font-medium">
              <Bidi>{label.text}</Bidi>
            </span>
          )}
        </dd>
        <dt className="text-muted-foreground">Preset id</dt>
        <dd className="min-w-0 font-mono break-all select-all">{preset.id}</dd>
      </dl>
      {fillUrl ? (
        <CopyField
          label="Fill link"
          value={fillUrl}
          copyLabel="Copy URL"
          copiedMessage="Fill URL copied"
          hint="Paste into a Companion HTTP GET action. The device that opens it is asked for the values, then applies the preset."
        />
      ) : (
        <p className="text-xs text-muted-foreground">
          Fill link: not shown until this app has an address other machines can reach (see above).
        </p>
      )}
      <CopyField
        label="API body"
        value={presetApiBody(preset.id)}
        copyLabel="Copy JSON"
        copiedMessage="Payload copied"
        hint={
          <>
            The JSON body for a Companion HTTP POST to <span className="font-mono">/api/action/preset</span>.
          </>
        }
      />
    </div>
  );
}
