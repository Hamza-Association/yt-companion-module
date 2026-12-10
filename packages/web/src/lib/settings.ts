import {
  isolate,
  parseCompanionAddress,
  type BaseUrlInfo,
  type BaseUrlSource,
  type CrossSiteReadout,
  type DeviceSession,
  type DeviceTokenSummary,
  type GraceReadout,
  type InviteSummary,
} from "@app/shared";
import { messageOf } from "./flash.js";

/**
 * What the Settings page says, worked out without a DOM (spec 4.16). The cards are views of
 * these; every sentence the spec marks exact is written here once, so a test holds it.
 */

// ---------------------------------------------------------------------------------------------
// Days
// ---------------------------------------------------------------------------------------------

const DAY_MS = 86_400_000;

function startOfDay(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** "today", "yesterday", "tomorrow", or "on Mon 7 Dec" (with the year when it is not this one). */
export function onDay(iso: string, now: number = Date.now()): string {
  const ms = Date.parse(iso);
  const diff = Math.round((startOfDay(ms) - startOfDay(now)) / DAY_MS);
  if (diff === 0) return "today";
  if (diff === -1) return "yesterday";
  if (diff === 1) return "tomorrow";
  const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear();
  const day = new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  })
    .format(new Date(ms))
    .replace(/,/g, "");
  return `on ${day}`;
}

/** "today at 20:04", "on Tue 1 Dec at 09:30". */
export function dayAt(iso: string, now: number = Date.now()): string {
  const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
  return `${onDay(iso, now)} at ${time}`;
}

// ---------------------------------------------------------------------------------------------
// The key requirement (4.16.3)
// ---------------------------------------------------------------------------------------------

/** Each half of the exit condition, read the way the server reads it (`auth/grace.ts`). */
export function graceHalves(g: GraceReadout): { daysHold: boolean; goLivesHold: boolean } {
  return {
    // No keyless connection ever: there is no clock to run down.
    daysHold: g.daysSinceTokenless === null || g.daysSinceTokenless >= g.daysRequired,
    goLivesHold: g.goLivesSinceTokenless >= g.goLivesRequired,
  };
}

/** What is happening now. Never the verdict: that reads both counts together. */
export function graceLead(g: GraceReadout): string {
  if (g.enforcing) return "A key is required. Anything without one is refused.";
  if (g.daysSinceTokenless !== null && g.daysSinceTokenless < g.daysRequired) {
    return "Something is still connecting without a key.";
  }
  return "Nothing has connected without a key.";
}

/** The quiet-days count as shown beside its threshold. */
export function quietDays(g: GraceReadout): string {
  return g.daysSinceTokenless === null ? "none seen" : String(g.daysSinceTokenless);
}

/** Spec 4.16.3, exact. "Safe" only on the server's word that both halves hold. */
export function graceVerdict(g: GraceReadout): string {
  if (g.enforcing) return "A key is required on every Companion connection.";
  if (g.met) {
    return "Both checks pass. It is safe to require a key. Do it on a night with no show, with the operator there.";
  }
  const { daysHold, goLivesHold } = graceHalves(g);
  if (goLivesHold && !daysHold) {
    return "Not yet: a show has run on a key, but something connected without one more recently.";
  }
  if (daysHold && !goLivesHold) {
    return "Not yet: quiet days prove nothing, since a keyless machine may just be switched off. Waiting for a go-live.";
  }
  return "Not yet. Give every machine a key, then wait. Anything that connects without one resets both counts.";
}

/** "Last on Sat 5 Dec at 19:30 · Companion/3.4.0 · 192.168.1.40 · /api/action · 37 in total". */
export function lastKeylessLine(g: GraceReadout, now: number = Date.now()): string | null {
  if (!g.lastTokenlessAt) return null;
  const parts = [
    `Last ${dayAt(g.lastTokenlessAt, now)}`,
    g.lastTokenlessClient ? isolate(g.lastTokenlessClient) : "unnamed client",
    g.lastTokenlessFrom?.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, ""),
    g.lastTokenlessRoute,
    `${g.tokenlessCount} in total`,
  ];
  return parts.filter((p): p is string => !!p).join(" · ");
}

/** The consequence line of "Require a key on every Companion connection?" (exact). */
export function requireKeyConsequence(g: GraceReadout, now: number = Date.now()): string {
  if (!g.lastTokenlessAt) return "Anything still connecting without one stops working at once.";
  const who = g.lastTokenlessClient ? isolate(g.lastTokenlessClient) : "An unnamed client";
  return `${who} last connected without one ${dayAt(g.lastTokenlessAt, now)}. It stops working at once.`;
}

// ---------------------------------------------------------------------------------------------
// Cross-site protection (4.16.4, PR #71)
// ---------------------------------------------------------------------------------------------

/** Why a press of the switch did nothing: the server's own setting outranks it. */
export const CROSS_SITE_OVERRIDDEN =
  "Turned off on the server (CROSS_SITE_GUARD=off). This switch does nothing until that is removed and the app restarts.";

export function crossSiteStateLine(r: CrossSiteReadout): string {
  if (r.disabledByOperator) return "Turned off on the server (CROSS_SITE_GUARD=off)";
  return r.enforcing ? "On. Requests from other websites are refused." : "Off. Requests from other websites are let through.";
}

/**
 * What the guard has seen since the app started. Each count is labelled for what happened to
 * those requests, never by where the switch stands now: the switch may have moved since.
 */
export function crossSiteEvidence(r: CrossSiteReadout, now: number = Date.now()): { summary: string; last: string | null } {
  const parts: string[] = [];
  if (r.refusedCount > 0) parts.push(`${r.refusedCount} refused`);
  if (r.letThroughCount > 0) parts.push(`${r.letThroughCount} let through while off`);
  const summary = parts.length === 0 ? "Nothing refused since the app started." : `${parts.join(" and ")} since the app started.`;
  const l = r.lastRefused;
  const last = l
    ? [
        `${l.enforced ? "Last refused" : "Last let through"}: ${l.origin ?? "no origin"} → ${l.route}`,
        l.reason === "content-type" ? "body not sent as JSON" : "from another website",
        dayAt(l.at, now),
      ].join(" · ")
    : null;
  return { summary, last };
}

/** A failed flip, in words. A bare 409, or the server's override refusal, is the override. */
export function crossSiteFlipError(err: unknown): string {
  const message = messageOf(err);
  if (/^Request failed \(409\)$/.test(message) || message.includes("CROSS_SITE_GUARD")) return CROSS_SITE_OVERRIDDEN;
  return message;
}

// ---------------------------------------------------------------------------------------------
// Readouts with a write that answers with the new value
// ---------------------------------------------------------------------------------------------

/**
 * The newer of a periodic read and a write's answer. The switches answer with the readout as it
 * now stands; showing that at once, and the next read after it, keeps the card from flicking back.
 */
export function newerReading<T>(
  read: { value: T | null; at: number | null },
  answer: { value: T; at: number } | null,
): T | null {
  if (!answer) return read.value;
  if (read.value === null || read.at === null) return answer.value;
  return read.at > answer.at ? read.value : answer.value;
}

// ---------------------------------------------------------------------------------------------
// People, invites, devices, keys (4.16.2, 4.16.3)
// ---------------------------------------------------------------------------------------------

/** Only an open invite whose time has not run out still works. */
export function inviteIsOpen(inv: InviteSummary, now: number = Date.now()): boolean {
  return inv.state === "open" && Date.parse(inv.expiresAt) > now;
}

export function inviteStatus(inv: InviteSummary, now: number = Date.now()): string {
  if (inv.state === "redeemed") return `used by ${inv.redeemedBy ? isolate(inv.redeemedBy) : "someone since removed"}`;
  if (!inviteIsOpen(inv, now)) return "expired";
  return `expires ${dayAt(inv.expiresAt, now)}`;
}

/** The whole invite link, from the address other devices reach this app on. */
export function inviteLink(base: BaseUrlInfo | null, path: string, fallbackOrigin: string): string {
  return `${(base?.url ?? fallbackOrigin).replace(/\/+$/, "")}${path}`;
}

export function deviceSessionLine(s: DeviceSession, now: number = Date.now()): string {
  return `Signed in ${onDay(s.createdAt, now)} · last used ${onDay(s.lastSeenAt, now)}`;
}

export function keyStatus(k: DeviceTokenSummary, now: number = Date.now()): string {
  if (k.revokedAt) return `revoked ${onDay(k.revokedAt, now)}`;
  if (k.lastUsedAt) return `last used ${onDay(k.lastUsedAt, now)}`;
  return "never used";
}

export const MACHINE_NAME_MAX = 120;

/** Why a key cannot be made with this name yet, or null. */
export function machineNameProblem(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed === "") return "Name the machine, so you can revoke its key later.";
  if (trimmed.length > MACHINE_NAME_MAX) return `Keep the name to ${MACHINE_NAME_MAX} characters or fewer.`;
  return null;
}

// ---------------------------------------------------------------------------------------------
// Fields that save when the operator leaves them (4.16.7, 4.16.8, 4.16.9)
// ---------------------------------------------------------------------------------------------

export type FieldCommit = { changed: false } | { changed: true; value: string | null };

/** Trimmed; empty clears; nothing is sent when nothing changed. */
export function fieldCommit(draft: string, saved: string | null): FieldCommit {
  const value = draft.trim();
  if (value === (saved ?? "")) return { changed: false };
  return { changed: true, value: value === "" ? null : value };
}

export type CompanionAddressCommit =
  | { kind: "unchanged" }
  | { kind: "invalid"; reason: string }
  | { kind: "save"; value: string | null };

/** Why the Companion address may not be this app's own address. */
export const OWN_ADDRESS_REFUSAL = "That's this app's address. Enter Companion's.";

/**
 * The server's own check, run first: a refused address is never sent, and the saved one stays.
 * `ownAddresses` are this app's addresses (the ones Companion and phones reach it on, and the
 * page's own origin). Saving one of those is the commonest mix-up, so it is refused here too,
 * compared as an origin. Anything in the list that is not a URL is ignored.
 */
export function companionAddressCommit(
  draft: string,
  saved: string | null,
  ownAddresses: ReadonlyArray<string | null | undefined> = [],
): CompanionAddressCommit {
  const parsed = parseCompanionAddress(draft);
  if (!parsed.ok) return { kind: "invalid", reason: parsed.reason };
  if (parsed.value === saved) return { kind: "unchanged" };
  if (parsed.value !== null && ownAddresses.some((a) => originOf(a) === parsed.value)) {
    return { kind: "invalid", reason: OWN_ADDRESS_REFUSAL };
  }
  return { kind: "save", value: parsed.value };
}

function originOf(address: string | null | undefined): string | null {
  if (!address) return null;
  try {
    return new URL(address).origin;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// What Companion is told (spec 7)
// ---------------------------------------------------------------------------------------------

/** Spec 7.1, exact: said to an admin, or anyone on an install without accounts. */
export const NO_REACHABLE_ADDRESS =
  "Other machines can't reach this app. Set a Public base URL under Phone push.";

/**
 * Spec 7.1, exact, for this session. Only an admin changes Phone push (owner's decision,
 * 2026-12-10), so anyone else is told who can rather than to do it.
 */
export function noReachableAddress(admin: boolean): string {
  return admin
    ? NO_REACHABLE_ADDRESS
    : "Other machines can't reach this app. Ask an admin to set a Public base URL under Phone push.";
}

/**
 * Companion's address is never the Public base URL (that is a phone's way in), so with no network
 * address the server offers none. Companion on this computer reaches the app where this page does.
 */
export const NO_COMPANION_ADDRESS =
  "No network address for Companion. If Companion runs on this computer, use this page's address.";

const SOURCE_LINE: Record<BaseUrlSource, string> = {
  "public-base-url": "Set as the Public base URL under Phone push.",
  "public-origin": "Set by PUBLIC_ORIGIN on the server.",
  "request-host": "The address this page uses.",
  "lan-address": "This computer's address on the local network.",
};

export function baseUrlSourceLine(source: BaseUrlSource): string {
  return SOURCE_LINE[source];
}

/** The body a Companion key posts to apply a preset: `{ "presetId": "…" }`. */
export function presetApiBody(presetId: string): string {
  return `{ "presetId": ${JSON.stringify(presetId)} }`;
}

// ---------------------------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------------------------

export type SettingsSectionId =
  | "youtube-connection"
  | "people"
  | "machines"
  | "cross-site"
  | "audit-log"
  | "app-defaults"
  | "state-webhook"
  | "phone-push"
  | "companion-setup"
  | "companion-address";

export interface SettingsSection {
  id: SettingsSectionId;
  /** The card's heading. */
  title: string;
  /** Its name in the jump list: short, so the list fits a phone. */
  label: string;
}

/**
 * Who may use each section. `who` is who may change it: `admin` is an admin, or anyone on an
 * install without accounts; `admin-accounts` needs accounts as well. `othersRead` keeps an admin
 * section on the page for everyone else, read-only with {@link ADMIN_ONLY_CHANGE} — for the app's
 * settings, which every operator runs the show on but only an admin changes (owner's decision,
 * 2026-12-10). Without it an admin section is not shown at all.
 */
const SECTIONS: Array<SettingsSection & { who: "everyone" | "admin" | "admin-accounts"; othersRead?: true }> = [
  { id: "youtube-connection", title: "YouTube connection", label: "YouTube", who: "everyone" },
  { id: "people", title: "People", label: "People", who: "admin-accounts" },
  { id: "machines", title: "Machines and the key requirement", label: "Machines", who: "admin-accounts" },
  { id: "cross-site", title: "Cross-site protection", label: "Cross-site", who: "admin" },
  { id: "audit-log", title: "Audit log", label: "Audit log", who: "admin-accounts" },
  { id: "app-defaults", title: "App defaults", label: "Defaults", who: "admin", othersRead: true },
  { id: "state-webhook", title: "State webhook", label: "Webhook", who: "admin", othersRead: true },
  { id: "phone-push", title: "Phone push (ntfy)", label: "Phone push", who: "admin", othersRead: true },
  { id: "companion-setup", title: "Companion setup", label: "Companion setup", who: "everyone" },
  { id: "companion-address", title: "Companion address", label: "Companion address", who: "admin" },
];

/**
 * The sections this session sees, in the spec's order (4.16, 1.3). `admin` is an admin, or anyone
 * on an install without accounts; `accounts` is whether the install has them. Cross-site
 * protection shows only once the server has answered its readout, so an older server shows none.
 */
export function settingsSections(o: { admin: boolean; accounts: boolean; crossSite: boolean }): SettingsSection[] {
  return SECTIONS.filter((s) => {
    if (s.id === "cross-site" && !o.crossSite) return false;
    if (s.who === "admin") return o.admin || s.othersRead === true;
    if (s.who === "admin-accounts") return o.admin && o.accounts;
    return true;
  }).map(({ id, title, label }) => ({ id, title, label }));
}

/** Said on a section a non-admin sees but cannot change. The server refuses the save as well. */
export const ADMIN_ONLY_CHANGE = "Only an admin can change this.";

export function sectionTitle(id: SettingsSectionId): string {
  return SECTIONS.find((s) => s.id === id)!.title;
}
