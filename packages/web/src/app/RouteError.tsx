import { RotateCw } from "lucide-react";
import { useRouteError } from "react-router";
import { Button } from "@/components/ui/button";
import { messageOf } from "../lib/flash.js";

/**
 * What the router shows when a page could not be loaded or crashed, instead of a blank screen.
 * The usual cause is an update while the tab stayed open: the page's code is from the old build.
 * Reloading gets the current one. Nothing on the server is touched by this, so it says so.
 */
export function RouteError() {
  return <PageDidNotLoad error={useRouteError()} reload={() => window.location.reload()} />;
}

/** The message itself, apart from the router, so it can be shown and tested on its own. */
export function PageDidNotLoad({ error, reload }: { error: unknown; reload: () => void }) {
  return (
    <main className="mx-auto flex min-h-svh max-w-lg flex-col justify-center gap-4 p-6">
      <h1 className="text-xl font-semibold">This page did not load</h1>
      <p className="text-sm text-muted-foreground">
        The app may have been updated since this tab was opened, or the connection dropped while the page was loading.
        Reload to get the current version. Nothing on YouTube or in the app was changed.
      </p>
      <div>
        <Button onClick={reload}>
          <RotateCw data-icon="inline-start" />
          Reload
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">Details: {messageOf(error)}</p>
    </main>
  );
}
