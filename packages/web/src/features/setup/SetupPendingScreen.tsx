import { BookOpen, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader } from "@/components/ui/card";
import type { SessionInfo } from "../../api.js";
import { GateFrame, GateHeading, SignedInAs } from "../../boot/GateFrame.js";

/**
 * Setup pending (spec 4.19): a user, on a deployment whose channel is not connected yet. Only an
 * admin can connect it, so nothing is offered here that the server would refuse: what is missing,
 * who can fix it, and something to read meanwhile.
 */
export function SetupPendingScreen({ session }: { session: SessionInfo }) {
  return (
    <GateFrame footer={<SignedInAs session={session} />}>
      <Card>
        <CardHeader>
          <GateHeading eyebrow="Not connected" title="No channel yet" />
          <CardDescription>
            An admin has to connect a YouTube channel before this dashboard can run a show. Once they have, reload this
            page.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <a
            href="/guide"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-2 text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            <BookOpen className="size-4" aria-hidden />
            Read the operator guide while you wait.
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </CardContent>
        <CardFooter>
          <Button variant="outline" size="lg" className="w-full sm:w-auto" onClick={() => location.reload()}>
            <RotateCw data-icon="inline-start" aria-hidden />
            Reload this page
          </Button>
        </CardFooter>
      </Card>
    </GateFrame>
  );
}
