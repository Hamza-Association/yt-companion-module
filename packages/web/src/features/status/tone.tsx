import {
  CircleCheck,
  CircleDashed,
  CircleHelp,
  CircleX,
  History,
  OctagonAlert,
  Pin,
  Radio,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import type { AirState, IngestionState, TargetState } from "@app/shared";
import type { HealthStatus } from "../../api.js";
import { cn } from "@/lib/utils";

/**
 * One small vocabulary of tones for every readout. Each state carries a word *and* an icon shape,
 * so two states never differ by colour alone (spec 8, "Text first").
 */
export type Tone = "ok" | "warn" | "danger" | "muted" | "neutral";

export const TONE_TEXT: Record<Tone, string> = {
  ok: "text-success",
  warn: "text-warning",
  danger: "text-destructive",
  muted: "text-muted-foreground",
  neutral: "text-foreground",
};

export const AIR_LOOK: Record<AirState, { tone: Tone; icon: LucideIcon }> = {
  "on-air": { tone: "ok", icon: Radio },
  "will-air": { tone: "ok", icon: CircleCheck },
  contested: { tone: "warn", icon: TriangleAlert },
  nothing: { tone: "danger", icon: OctagonAlert },
  unknown: { tone: "muted", icon: CircleHelp },
};

export const TARGET_LOOK: Record<TargetState, { tone: Tone; icon: LucideIcon }> = {
  live: { tone: "ok", icon: Radio },
  pinned: { tone: "neutral", icon: Pin },
  guessed: { tone: "warn", icon: TriangleAlert },
  unknown: { tone: "muted", icon: CircleDashed },
  none: { tone: "muted", icon: CircleX },
};

export const INGESTION_LOOK: Record<IngestionState, { tone: Tone; icon: LucideIcon }> = {
  receiving: { tone: "ok", icon: CircleCheck },
  problems: { tone: "warn", icon: TriangleAlert },
  "no-data": { tone: "danger", icon: CircleX },
  unknown: { tone: "muted", icon: CircleHelp },
};

export const HEALTH_LOOK: Record<HealthStatus, { tone: Tone; icon: LucideIcon }> = {
  ok: { tone: "ok", icon: CircleCheck },
  degraded: { tone: "warn", icon: TriangleAlert },
  offline: { tone: "danger", icon: CircleX },
  auth_error: { tone: "danger", icon: OctagonAlert },
};

/** An icon in its tone, hidden from assistive technology: the word beside it carries the meaning. */
export function ToneIcon({ icon: Icon, tone, className }: { icon: LucideIcon; tone: Tone; className?: string }) {
  return <Icon aria-hidden className={cn("size-4 shrink-0", TONE_TEXT[tone], className)} />;
}

/**
 * The icon a readout wears while the dashboard cannot vouch for it: one neutral shape for every
 * state, so a last-known "On air" is never green and a last-known "Offline" never red. The word
 * beside it keeps saying what was last known.
 */
export function LastKnownIcon({ className }: { className?: string }) {
  return <History aria-hidden className={cn("size-4 shrink-0 text-muted-foreground", className)} />;
}
