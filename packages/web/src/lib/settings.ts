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

/**
 * Spec 7.1, exact, said to an admin or anyone on an install without accounts. The one copy:
 * Settings and the Presets page's Companion details both say it (via {@link noReachableAddress}).
 * The Public base URL lives in Companion & phones, beside this app's address, since that is what
 * it decides.
 */
export const NO_REACHABLE_ADDRESS =
  "Other machines can't reach this app. Set a Public base URL under Companion & phones.";

/**
 * Spec 7.1, exact, for this session. Only an admin changes the Public base URL (owner's decision,
 * 2026-12-10), so anyone else is told who can rather than to do it.
 */
export function noReachableAddress(admin: boolean): string {
  return admin
    ? NO_REACHABLE_ADDRESS
    : "Other machines can't reach this app. Ask an admin to set a Public base URL under Companion & phones.";
}

/**
 * Companion's address is never the Public base URL (that is a phone's way in), so with no network
 * address the server offers none. Companion on this computer reaches the app where this page does.
 */
export const NO_COMPANION_ADDRESS =
  "No network address for Companion. If Companion runs on this computer, use this page's address.";

const SOURCE_LINE: Record<BaseUrlSource, string> = {
  "public-base-url": "Set as the Public base URL below.",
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
// Sections, and the blocks inside them that other screens link to
// ---------------------------------------------------------------------------------------------

/**
 * Who may change a section or block: anyone, an admin (or anyone on an install without accounts),
 * or an admin on an install with accounts. Without `othersRead`, nobody else sees it at all.
 */
type Who = "everyone" | "admin" | "admin-accounts";

/**
 * `othersRead` keeps an admin's section or block on the page for everyone else, read-only with
 * {@link ADMIN_ONLY_CHANGE}: the app's settings, which every operator runs the show on but only an
 * admin changes (owner's decision, 2026-12-10, PR #113). The server refuses anyone else's save too.
 */
interface Access {
  who: Who;
  othersRead?: true;
}

export type SettingsSectionId =
  | "youtube-connection"
  | "stream-key"
  | "new-broadcasts"
  | "targeting"
  | "going-live"
  | "companion"
  | "notifications"
  | "access"
  | "records"
  | "advanced";

/**
 * The parts of a section that keep the anchor they had as cards of their own, so every link into
 * Settings written before the reorganisation still lands (`/settings#companion-address` from the
 * fill page, `#machines` in the guides, `#cross-site`, …).
 */
export type SettingsBlockId = "people" | "machines" | "cross-site" | "audit-log" | "state-webhook" | "phone-push" | "companion-address";

export interface SettingsSection {
  id: SettingsSectionId;
  /** The section's heading. */
  title: string;
  /** Its name in the jump list: short, so the list fits a phone. */
  label: string;
}

// The YouTube connection says for itself who may change it. Companion & phones and Notifications
// are for everyone: the addresses to copy and this device's own pop-ups. The settings inside them
// that are the app's (the Public base URL, phone push) are admin's to change, and read-only to
// everyone else (`canChange`).
const SECTIONS: Array<SettingsSection & Access> = [
  { id: "youtube-connection", title: "YouTube", label: "YouTube", who: "everyone" },
  { id: "stream-key", title: "Stream key", label: "Stream key", who: "admin", othersRead: true },
  { id: "new-broadcasts", title: "New broadcasts", label: "New broadcasts", who: "admin", othersRead: true },
  { id: "targeting", title: "Targeting", label: "Targeting", who: "admin", othersRead: true },
  { id: "going-live", title: "Going live", label: "Going live", who: "admin", othersRead: true },
  { id: "companion", title: "Companion & phones", label: "Companion & phones", who: "everyone" },
  { id: "notifications", title: "Notifications", label: "Notifications", who: "everyone" },
  { id: "access", title: "People & access", label: "People & access", who: "admin" },
  { id: "records", title: "Records", label: "Records", who: "admin-accounts" },
  { id: "advanced", title: "Advanced", label: "Advanced", who: "everyone" },
];

/** Settings that are not a block of their own but follow the same rule. */
export type SettingsFieldId = "public-base-url";

const FIELDS: Array<{ id: SettingsFieldId } & Access> = [{ id: "public-base-url", who: "admin", othersRead: true }];

const BLOCKS: Array<{ id: SettingsBlockId; title: string; section: SettingsSectionId } & Access> = [
  { id: "companion-address", title: "Companion address", section: "companion", who: "admin" },
  { id: "phone-push", title: "Phone push", section: "notifications", who: "admin", othersRead: true },
  { id: "people", title: "People", section: "access", who: "admin-accounts" },
  { id: "machines", title: "Machines and the key requirement", section: "access", who: "admin-accounts" },
  { id: "cross-site", title: "Cross-site protection", section: "access", who: "admin" },
  { id: "audit-log", title: "Audit log", section: "records", who: "admin-accounts" },
  { id: "state-webhook", title: "State webhook", section: "advanced", who: "admin", othersRead: true },
];

/**
 * Old anchors whose card became a whole section under a new name. `#app-defaults` was the card
 * the defaults lived in; they are now spread over four sections, and New broadcasts is the one
 * that keeps its name's meaning.
 */
const ALIASES: Record<string, SettingsSectionId> = {
  "app-defaults": "new-broadcasts",
  "companion-setup": "companion",
};

/** The element a `/settings#…` anchor lands on: itself, or the section an old name became. */
export function anchorTarget(hash: string): string {
  return ALIASES[hash] ?? hash;
}

/**
 * Where a `/settings#…` anchor lands for this session: an old name's section, and a part this
 * session never sees (the Companion address, for a user) on the section it lives in, so a link
 * from the fill page lands somewhere rather than nowhere. Cross-site protection is not counted as
 * never seen: it appears once the server's readout arrives.
 */
export function landingFor(hash: string, o: Pick<SettingsSessionView, "admin" | "accounts">): string {
  const target = anchorTarget(hash);
  const block = BLOCKS.find((b) => b.id === target);
  if (block && !shown(block, { ...o, crossSite: true })) return block.section;
  return target;
}

export interface SettingsSessionView {
  /** An admin, or anyone on an install without accounts. */
  admin: boolean;
  /** Whether the install has accounts. */
  accounts: boolean;
  /** Whether the server answered the cross-site readout (an older server has none). */
  crossSite: boolean;
}

function mayChange(who: Who, o: SettingsSessionView): boolean {
  if (who === "admin") return o.admin;
  if (who === "admin-accounts") return o.admin && o.accounts;
  return true;
}

function shown(a: Access, o: SettingsSessionView): boolean {
  return mayChange(a.who, o) || a.othersRead === true;
}

/** Said on a part a non-admin sees but cannot change. The server refuses the save as well. */
export const ADMIN_ONLY_CHANGE = "Only an admin can change this.";

/**
 * Whether this session may change a section, block or setting it sees. False means it is shown
 * read-only, with {@link ADMIN_ONLY_CHANGE}.
 */
export function canChange(id: SettingsSectionId | SettingsBlockId | SettingsFieldId, o: Pick<SettingsSessionView, "admin" | "accounts">): boolean {
  const entry = [...SECTIONS, ...BLOCKS, ...FIELDS].find((e) => e.id === id);
  return entry ? mayChange(entry.who, { ...o, crossSite: true }) : false;
}

/** The blocks this session sees, in page order. Cross-site waits for the server's readout. */
export function settingsBlocks(o: SettingsSessionView): SettingsBlockId[] {
  return BLOCKS.filter((b) => (b.id === "cross-site" ? o.crossSite && shown(b, o) : shown(b, o))).map((b) => b.id);
}

/**
 * The sections this session sees, in the order an operator needs them (settings proposal 5.1).
 * A section made only of blocks (People & access) shows when at least one of them does, so a user,
 * or an admin on an older server with no accounts, gets no empty card.
 */
export function settingsSections(o: SettingsSessionView): SettingsSection[] {
  const blocks = settingsBlocks(o);
  return SECTIONS.filter((s) => {
    if (!shown(s, o)) return false;
    if (s.id === "access") return BLOCKS.some((b) => b.section === "access" && blocks.includes(b.id));
    return true;
  }).map(({ id, title, label }) => ({ id, title, label }));
}

export function sectionTitle(id: SettingsSectionId): string {
  return SECTIONS.find((s) => s.id === id)!.title;
}

export function blockTitle(id: SettingsBlockId): string {
  return BLOCKS.find((b) => b.id === id)!.title;
}

/** Said once, under the jump list, instead of on every card (settings proposal 4.5). */
export const SAVE_RULE = "Changes save when you leave a field. The stream key asks first.";

// ---------------------------------------------------------------------------------------------
// The (i) help for each setting (settings proposal 6)
// ---------------------------------------------------------------------------------------------

export interface SettingHelpText {
  /** The setting's name: the popover's title, and "About {title}" on its button. */
  title: string;
  /** What it does, in plain words: one to three sentences. */
  body: string;
  /** What it is when nobody changed it, after "Default:". */
  byDefault: string;
}

/**
 * Every (i) on the page, in one place so a test holds the wording. Checked against the code each
 * describes; a safety fact is also said under its field, never only here.
 */
export const SETTING_HELP = {
  youtubeConnection: {
    title: "YouTube connection",
    body: "Links this app to your channel, so it can set titles and privacy and prepare broadcasts. Only an admin can connect or disconnect, and disconnecting stops every Companion button until you connect again.",
    byDefault: "not connected until setup.",
  },
  ownClient: {
    title: "Use my own Google client",
    body: "Signs in through your own Google Cloud project instead of the one built into the app. You only need this if the built-in sign-in is blocked for your channel.",
    byDefault: "the client built into the app.",
  },
  defaultStreamKey: {
    title: "Default stream key",
    body: "The stream key OBS sends video to. Presets on Default, updates that choose the default key and every prepare (Schedule, Prepare, Prepare and go) use it, and it helps decide which broadcast a button changes. A preset or update that keeps the broadcast's key doesn't move a broadcast onto it, but a broadcast with no key gets it. Change it only when you change the key in OBS: the wrong key sends the show where nobody is watching.",
    byDefault: "none. Set it once during setup.",
  },
  defaultPrivacy: {
    title: "Privacy for new broadcasts",
    body: "The privacy a new broadcast starts with when nothing else chooses one; on Schedule the form starts there and asks before Public. A Companion Prepare or Prepare and go button with Privacy blank and with no preset, or whose preset doesn't choose one either, uses it too, but is refused rather than made public by this setting alone: choose Public on the button or the preset instead. It never changes a broadcast that already exists. New presets still start Private.",
    byDefault: "Public.",
  },
  defaultCategory: {
    title: "Default category",
    body: "The YouTube category, such as Education or Nonprofits, given to a broadcast when a preset or update doesn't choose one. Leave it on none to keep whatever YouTube already has.",
    byDefault: "none.",
  },
  latency: {
    title: "Latency",
    body: "How far behind real time viewers see the stream. Low or Ultra-low helps when viewers ask questions in the chat; Normal gives the best picture and the smoothest playback on slow connections. Ultra-low has no captions and nothing above 1080p, so no 1440p or 4K. It is sent only when a broadcast is made, never to one that exists, and if YouTube refuses it the broadcast is made with YouTube's own and the app says so.",
    byDefault: "YouTube's own setting (the app sends none).",
  },
  tieWindow: {
    title: "Same-slot window",
    body: "A broadcast counts as the same slot as the closest one when its start is no more than this many minutes further from now, early or late counted alike. Inside a slot, one attached to a stream key wins, then one on the default key. Make it longer if your shows often start late. A broadcast pinned on the Broadcasts page wins unless something is already live.",
    byDefault: "30 minutes.",
  },
  reuseWindow: {
    title: "Preset presses reuse a broadcast starting within",
    body: "A preset press updates the broadcast that will air when OBS starts: one waiting on its key (the preset's own stream key, else the key OBS uses), with auto-start on, starting no later than this many minutes from now (or up to 12 hours late; more than 5 minutes late, its start moves to now). When none does, the press creates a new broadcast, starting now. A broadcast further ahead, on another key or with auto-start off is left alone. 0 means only one already due. Something live, or a pin on the Broadcasts page, always wins.",
    byDefault: "120 minutes.",
  },
  sharedKey: {
    title: "Two or more prepared broadcasts on one key",
    body: "When two or more broadcasts this app prepared wait on the key OBS uses, YouTube decides which one goes live when OBS starts, and this setting also decides which of them Companion's buttons change. Use the soonest lets Prepare and go go ahead with the one that starts first and names the others, but still refuses if that one is more than 90 minutes past its start; Refuse stops and names them, so you choose. Either way it refuses if a public broadcast nobody chose could go on air, or if the press is for one that wouldn't air.",
    byDefault: "Use the soonest.",
  },
  appAddress: {
    title: "This app's address",
    body: "Paste it into the Companion module's “Middleware base URL”. Phones use it too, unless it is a name (phones then get this computer's network IP) or a Public base URL is set.",
    byDefault: "PUBLIC_ORIGIN on the server if set; otherwise the address this page is open at, or this computer's network address when the page is on localhost.",
  },
  publicBaseUrl: {
    title: "Public base URL",
    body: "The address phones use for fill links, such as a Tailscale address like http://100.64.0.7:8080. Set it only when the address phones get doesn't open on your phone (for example, the phone isn't on this network). Phones never get a name, only an IP. PUBLIC_ORIGIN on the server, when set, is used instead.",
    byDefault: "blank (this computer's network address is used).",
  },
  companionAddress: {
    title: "Companion address",
    body: "The address you type to open Companion, if it is a name like companion.example.org. After you fill in a preset from a link, the app can send you back there, but only to addresses it trusts. Leave it blank if you open Companion by a local address.",
    byDefault: "blank.",
  },
  ntfyTopic: {
    title: "Phone push topic",
    body: "A private name your phone listens to in the ntfy app. When someone presses a “Request fill” button, your phone gets a notification, and tapping it opens the fill page. Treat it like a password.",
    byDefault: "blank (phone notifications off).",
  },
  ntfyServer: {
    title: "ntfy server",
    body: "The service that delivers the phone notification. Change it only if you run your own ntfy server.",
    byDefault: "https://ntfy.sh.",
  },
  fillPopups: {
    title: "Fill pop-ups on this device",
    body: "When a “Request fill” button is pressed, every open dashboard shows the fill form for about 30 seconds. Turn it off on screens where nobody should answer it, like the stream computer. It only changes this browser; phone push is not affected. With it off, a request still shows a short note here with Open.",
    byDefault: "On.",
  },
  machines: {
    title: "Machines and the key requirement",
    body: "When the requirement is on, every Companion machine must connect with its own key, and anything without one stops working at once. Turn it on only when both checks say it is safe, on a night with no show. Turning it off is always one press.",
    byDefault: "Off.",
  },
  crossSite: {
    title: "Cross-site protection",
    body: "Stops other websites open in a browser on your network from changing the stream. Companion and this dashboard are not affected. Turn it off only if it blocked something that should have worked.",
    byDefault: "On.",
  },
  inviteRole: {
    title: "Invite role",
    body: "Admins can also manage people, the YouTube connection, the app's settings and the presets. Users run the show and apply presets.",
    byDefault: "User.",
  },
  webhook: {
    title: "State webhook",
    body: "A web address the app tells about every change: on air or not, privacy, connection health. Only for other tools you've set up to listen. Companion doesn't need it: it gets changes straight from the app.",
    byDefault: "blank (off).",
  },
  serverValues: {
    title: "Set on the server",
    body: "These are set on the server by whoever installed the app, and can't be changed here. Ask them if one needs to change.",
    byDefault: "a check every 60 s, 10,000 units a day, region US, a warning after 3 failed checks.",
  },
} as const satisfies Record<string, SettingHelpText>;

/** The public ntfy server, where a topic is the only lock on who reads the pushes. */
const PUBLIC_NTFY_HOST = "ntfy.sh";
/** Shorter than this, a topic on public ntfy.sh is within reach of guessing. */
const STRONG_TOPIC_LENGTH = 12;
/**
 * The random-looking part a topic needs: a run of at least this many letters and digits, mixing
 * both. Words joined by hyphens ("my-mosque-fill") or a word and a year are guessed by trying
 * likely names; a run like "8k2j7q4m" is not.
 */
const RANDOM_RUN = 8;
/** A letter block longer than this inside the run is a word ("companion12345"). */
const LONGEST_WORD = 8;

/**
 * Whether one run of letters and digits looks random: long enough, mixing both, and not a word
 * with a number joined on (review 2 of #118). That means no letter block over
 * {@link LONGEST_WORD}, no block of one kind making up most of the run ("mosque123456789"), and
 * no year at its end ("hamzacamii2024").
 */
function looksRandom(run: string): boolean {
  if (run.length < RANDOM_RUN || !/[a-z]/i.test(run) || !/[0-9]/.test(run)) return false;
  const blocks = run.match(/[a-z]+|[0-9]+/gi) ?? [];
  const longestLetters = Math.max(0, ...blocks.filter((b) => /[a-z]/i.test(b)).map((b) => b.length));
  const longest = Math.max(...blocks.map((b) => b.length));
  if (longestLetters > LONGEST_WORD || longest * 2 > run.length) return false;
  return !/(?:19|20)\d\d$/.test(run);
}

/**
 * A warning for a phone-push topic anyone could guess, or null (tester report 4). On public ntfy.sh
 * whoever subscribes to a topic reads every fill link pushed to it, and "companion" is the first
 * word anyone would try. Guessable: shorter than {@link STRONG_TOPIC_LENGTH}, or without a run of
 * {@link RANDOM_RUN} letters and digits that mixes both (review of #118). A server of the owner's
 * own is theirs to secure, and an empty topic sends nothing. Only a warning: the owner may choose
 * a topic on purpose, and it is saved either way.
 */
export function weakTopicWarning(topic: string, server: string): string | null {
  const t = topic.trim();
  if (!t) return null;
  let host = PUBLIC_NTFY_HOST;
  try {
    if (server.trim()) host = new URL(server.trim()).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (host !== PUBLIC_NTFY_HOST) return null;
  const randomRun = (t.match(/[a-z0-9]+/gi) ?? []).some(looksRandom);
  if (t.length >= STRONG_TOPIC_LENGTH && randomRun) return null;
  return "This topic is easy to guess on the public ntfy.sh, and anyone who subscribes to it gets every fill link. Use one with a long run of mixed letters and numbers, or generate one.";
}

/**
 * A topic nobody guesses: "yt-fill-" and 16 random letters and digits (about 80 bits). Drawn again
 * in the rare case it would itself be warned about (no digit, a long letter block, a year at the
 * end), so it always passes {@link weakTopicWarning}.
 */
export function randomTopic(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  for (;;) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    // 256 is not a multiple of 36, so the first letters are a little likelier; at 16 of them the
    // topic stays far past guessing.
    const topic = `yt-fill-${Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("")}`;
    if (weakTopicWarning(topic, "") === null) return topic;
  }
}
