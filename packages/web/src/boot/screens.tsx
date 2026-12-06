import { RadioTower } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import type { Gate } from "./gate.js";

/** The page frame every pre-dashboard screen shares: product mark, then one centred card. */
export function GateFrame({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-6 bg-muted p-4 md:p-10">
      <div className="flex items-center gap-2 font-medium">
        <span className="flex size-7 items-center justify-center rounded-md bg-primary text-primary-foreground">
          <RadioTower className="size-4" aria-hidden />
        </span>
        Broadcast Control
      </div>
      <div className="w-full max-w-md">{children}</div>
    </main>
  );
}

export function StartingScreen() {
  return (
    <GateFrame>
      <p className="flex items-center justify-center gap-2 text-sm text-muted-foreground" role="status">
        <Spinner aria-hidden /> Starting…
      </p>
    </GateFrame>
  );
}

const TITLES: Record<Exclude<Gate["kind"], "starting" | "dashboard">, string> = {
  invite: "Invite",
  "sign-in": "Sign in",
  fill: "Fill in the preset",
  setup: "Connect your YouTube channel",
  "setup-pending": "Setup pending",
};

/** Placeholder for the screens rebuilt at checkpoint 2 (sign-in, invite, setup, fill). */
export function GateScreen({ gate }: { gate: Gate }) {
  const title = gate.kind in TITLES ? TITLES[gate.kind as keyof typeof TITLES] : "";
  return (
    <GateFrame>
      <Card>
        <CardHeader>
          <CardTitle>
            <h1>{title}</h1>
          </CardTitle>
          <CardDescription>This screen is being rebuilt as part of the dashboard redesign.</CardDescription>
        </CardHeader>
        <CardContent />
      </Card>
    </GateFrame>
  );
}
