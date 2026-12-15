# Dashboard redesign: parity with the functional spec

Every item of §11 of `docs/design/dashboard-functional-spec.md` (PR #78), with where the redesign does it. Paths are under `packages/web/src/` unless they say otherwise.

Status: **Done**; **Done, tested** (a component or unit test asserts it); **Changed** (a decision changed it, see the note); **Superseded** (a later `[REDESIGN]` item replaces it); **Server** (no dashboard part); **Out of scope**.

Items the old app tested (`[T]`) are tested here too, most by porting the old component tests' assertions (files named `*.ported.test.tsx`). Three are not: 115 and 272 rest on Radix dialog behaviour that jsdom does not model, and 339 is two separately labelled buttons.

Totals: Done, tested 261, Done 49, Changed 15, Server 16, Superseded 4, Out of scope 1 (346 in all).

## Decisions that change the spec

- **On air reads in the present.** With one broadcast live, the verdict is "On air now: “{title}”, which viewers are watching.", not the spec's "“{title}” will air. On air now — this is what viewers are watching." (a live broadcast is not something that will air); idle reads "Nothing on air", with no title or privacy (owner, checkpoint 1). The server's `willAir.ts` produces the verdict.
- **Live leads with the show.** What will air, On-air actions, Signal in, Where edits land, Audience view. Management stays on Broadcasts (owner, checkpoint 1).
- **Compact rows.** Title, badges and one facts line; the reason shows on the target and live rows and under "Why?" on others, and screen readers always get it (owner, checkpoint 1).
- **No Studio remedy for strays.** The MULTIPLE_UPCOMING glossary remedy points at this app's Delete on Broadcasts. Only the web reads that text; Companion reads the code and message (grepped). While YouTube refuses this channel's deletes, the dashboard says instead to make the strays private or delete them in Studio under Content.
- **Going public always asks first.** Toggle privacy, Undo, Ad-hoc, Apply now, the fill dialog, Prepare and Edit, with the safe choice focused. A payload that sets public asks unless the cache can vouch for where it lands: live contact, the broadcast on air as the target, and it already public. Each question acts once and stays open until the write settles. Each keeps the broadcast it was opened about, title and id, and every dashboard write (Undo included) sends that id as `expectTargetId`, so the server refuses one the target moved away from (reviews of #85). The `/fill` page asks too: it has no live contact to vouch, so a public preset always asks there. It names the broadcast it will update and sends its id, and with no broadcast it applies nothing (recheck of #85). A write with no decided broadcast is never sent, anywhere.
- **Companion has its own address.** Companion setup and Presets give Companion `BaseUrlInfo.companion`, never the Public base URL, which is the phones' way in (review of #85).
- **The default category saves when left** (item 267), like every other Settings field, and each Settings save sends only the field edited (#86).
- **Fill refusals lead to the real field.** `COMPANION_ADDRESS_HELP` in `@app/shared` now reads "Settings → Companion address (/settings#companion-address)".
- **Network faults in words.** `messageOf` puts `NETWORK_ERROR` in a sentence instead of the system's text (item 338).
- **A needed value says Required once**, under its box, and is marked invalid once left empty or Apply is pressed (item 215). **Apply with a value missing sends nothing** and says once what is missing (item 218).
- **Stream keys are never shown.** The server sends `keyHint` ("…mnop", #82) instead of the key; every key picker and label shows the title and that hint.
- **Last known looks last known.** While contact is lost, readouts keep their words but lose their live, green and red colour, and say as of when they were true (item 24).
- **No casual Studio advice in the dashboard's own copy** (#83's rule). Riding copy names Live Control Room, Manage tab, Schedule stream and carries #83's riding warning; cleanup goes to Studio under Content, which riding mode cannot refuse.
- **Riding locks follow YouTube's reason** (#83's findings, YouTube's live errors page). insufficientLivePermissions, liveStreamingNotEnabled or no recorded reason lock Edit and Delete; livePermissionBlocked locks neither (items 91, 96).



## Shell, gates and state

| # | Item | Status | Where | Note |
|---|---|---|---|---|
| 1 | Invite links open the invite screen ahead of sign-in and setup. [T] | Done, tested | `boot/gate.ts`, `boot/screens.tsx`; `boot/gate.test.ts` |  |
| 2 | A "Starting…" state shows until who-am-I and setup status have both answered. | Done, tested | `StartingScreen` in `boot/screens.tsx`; `boot/gate.test.ts` |  |
| 3 | A failed who-am-I is treated as no sign-in. A failed setup probe is treated as connected. | Done, tested | `boot/Boot.tsx`; `boot/gate.test.ts` |  |
| 4 | Sign-in is required on deployments with accounts and never shown on ones without. [T] | Done, tested | `boot/gate.ts`, `boot/screens.tsx`; `boot/gate.test.ts` |  |
| 5 | Any 401 from a guarded route, at any time, brings back the sign-in screen. | Done, tested | `api.ts` 401 handler, `boot/Boot.tsx`; `boot/gate.test.ts` | "Your sign-in has ended" shows only when someone was signed in. |
| 6 | After sign-in the page reloads, so every part of the dashboard re-fetches with the new session. [T] | Done, tested | `features/auth/SignInScreen.tsx` (reloads after sign-in); `SignInScreen.test.tsx` |  |
| 7 | Fill links skip the setup gate but not sign-in. | Done, tested | `boot/gate.ts`; `boot/gate.test.ts` |  |
| 8 | Unconnected: setup for an admin or an install without accounts; "setup pending" for a user. [T] | Done, tested | `boot/gate.ts`, `boot/screens.tsx`; `boot/gate.test.ts` |  |
| 9 | A user never sees admin controls, not even before the role is known. | Done | `app/dashboard.tsx` (`admin` from `canAdminister`); admin cards not rendered for users |  |
| 10 | Six pages, each with its own URL: Live, Presets, Schedule, Broadcasts, Activity, Settings. [T] | Done, tested | `app/routes.tsx`, `lib/nav.ts`; `lib/nav.test.ts` |  |
| 11 | The current page is indicated. Live counts as current only on Live. [T] | Done, tested | `app/shell/AppSidebar.tsx` (NavLink `end` on Live); `features/status/StatusShell.ported.test.tsx` (old NavBar and StatusRail assertions) |  |
| 12 | The on-air state is perceivable from every page through the page list. [T] | Done, tested | LIVE badge on the Live entry (`AppSidebar.tsx`) and the tally in the top bar on every page (`SiteHeader.tsx`); `features/status/StatusShell.ported.test.tsx` (old NavBar and StatusRail assertions) |  |
| 13 | Unknown paths go to Live, replacing the URL. | Done | `app/routes.tsx` (`<Navigate to="/" replace/>`) |  |
| 14 | A new page starts at its beginning; back and forward restore scroll. | Done | `<ScrollRestoration/>` in `app/shell/AppShell.tsx` |  |
| 15 | State is seeded on load, then arrives by WebSocket, then SSE, then a 5 s poll. | Done, tested | `app/live-state.ts`; `app/live-state.test.ts` | A stream quiet past the stale mark also starts the 5 s read and is opened again; its first frame stops the reads (review of #85). |
| 16 | App info is read on load and every 60 s. | Done | `app/dashboard.tsx` (60 s) |  |
| 17 | Presets, defaults, webhook, phone push, categories and keys are read once on load. A failed defaults or webhook read leaves "none" without an error. [PR #70] | Done | `app/dashboard.tsx`; presets by `lib/presetStore.ts` | A cross-site refusal (#71) of the category or key list raises a notice with the server's words. |
| 18 | Transient messages last 3.2 s; a new one replaces the old with its own full time. [PR #70] | Done | `lib/flash.ts` (`FLASH_MS`, replaces the previous one) |  |
| 19 | Transient messages are announced from a region that stays present. [PR #70] | Done, tested | `lib/announcer.tsx` (and sonner's region); `lib/announcer.test.tsx` | Sentences queue per region, at least 1.5 s apart, urgent first, so a second one never replaces the first unread. A status that changes again before it is read is read as it now stands (review of #85). |
| 20 | Error messages use the server's text, or "Request failed ({status})", or the non-data-reply sentence. [T] | Done, tested | `api.ts` `req`; `lib/flash.ts` `messageOf`; `lib/flash.test.ts` | A network fault (`NETWORK_ERROR`) is put in words instead of the system's text (item 338). |
| 21 | Titles inside server sentences are isolated, so an Arabic title cannot reorder the sentence around it. [PR #76] | Done | server sentences shown as sent |  |
| 22 | Titles inside sentences the dashboard builds itself are isolated the same way (`isolate()`). [REDESIGN] | Done, tested | `isolate()` throughout; `lib/broadcastList.test.ts` |  |
| 23 | Losing the server, or no state for 60 s, is told plainly as an alert. It is never a silent display of old state. [REDESIGN] | Done, tested | `lib/liveness.ts`, `LostAppNotice` in `features/notices/Notices.tsx`; `features/safety.test.tsx` |  |
| 24 | While the server is lost or stale, every pushed readout is marked out of date, with the time of the last state. [REDESIGN] | Done, tested | `lib/lastKnown.ts`, `features/status/readouts.tsx`, `StatusPanel.tsx`, `app/shell/SiteHeader.tsx`, `AppSidebar.tsx`, `BroadcastList.tsx` (verdict), `features/live/SignalIn.tsx`; `features/status/LastKnown.test.tsx`, `lib/lastKnown.test.ts` | Checkpoint 2 review: last-known values keep their words but lose the live, green and red colour (one neutral icon) and say "as of HH:MM:SS": the top-bar tally and chips, the Status panel (the time once, in its banner), the verdict, Signal in and the sidebar LIVE. "If OBS starts" is also dated while health is not ok: from #80's `air.refreshedAt`, or until #80 lands from the state's `lastRefreshedAt`. Restored when contact returns. |
| 25 | Recovery is automatic and announced as status. Refresh from YouTube is never offered as the fix. [REDESIGN] | Done | `LostAppNotice` (polite recovery line) |  |

## Persistent status summary

| # | Item | Status | Where | Note |
|---|---|---|---|---|
| 26 | Product name, the "Companion → YouTube Live" line and the operator guide link (new tab). | Done | `AppSidebar.tsx` |  |
| 27 | API switch "YouTube API", with "Live" or "Paused" and its note. [T] | Done, tested | `features/status/StatusPanel.tsx`; `features/safety.test.tsx` |  |
| 28 | The API switch is locked and shown on until the first state arrives. [T] | Done, tested | `features/status/StatusPanel.tsx`; `features/safety.test.tsx` |  |
| 29 | The API switch flips at once, rolls back on failure, and reports with a message. | Done | `app/dashboard.tsx` (`apiOverride`) |  |
| 30 | On-air state "On Air"/"LIVE" or "Idle"/"IDLE" from the glossary. [T] | Changed | `StatusPanel.tsx`, `OnAirTally` | Owner, checkpoint 1: idle reads "Nothing on air" (not "IDLE Idle"); on air shows the LIVE badge. |
| 31 | No target: "No broadcast — create or go live on YouTube". [T] | Changed | `StatusPanel.tsx` | Owner, checkpoint 1: idle names no broadcast. "No broadcast" is the Target readout's glossary state. |
| 32 | The cached title, with direction from content. [PR #70] | Done | On air readout while live (`Bidi` block) |  |
| 33 | Target readout today: None, Live broadcast, the pin label (or id), or Chosen automatically. [T] | Superseded | — | Replaced by 34. |
| 34 | The target readout shows the target-state glossary ("On air", "Pinned", "Best guess", "Not known yet", "No broadcast") with meanings. "Best guess" and "Not known yet" are told apart. [REDESIGN] | Done | `StatusPanel.tsx` readouts with glossary meanings |  |
| 35 | The prepared readout is shown ("Prepared and bound", "Prepared, not bound", "Nothing prepared"), with its meaning. [REDESIGN] | Done | `StatusPanel.tsx` readouts with glossary meanings |  |
| 36 | "If OBS starts" readout: one of "On air", "Will air", "Two could air", "Nothing will air", "Not known", with the glossary meaning. Absent until the server has an answer. [PR #76] [T] | Done, tested | `StatusPanel.tsx` readouts with glossary meanings; `features/status/StatusShell.ported.test.tsx` (old StatusRail and HealthExplainer assertions) |  |
| 37 | The readout adds "· {n} not made here" when leftovers stand on the key. [PR #76] [T] | Done, tested | `airSuffix` in `lib/statusSummary.ts`; `lib/statusSummary.test.ts` |  |
| 38 | "Not known" never reads as "Nothing will air". [PR #76] | Done | distinct label, icon and tone (`AIR_LOOK`) |  |
| 39 | "If OBS starts" is visible on every page whenever state exists, as a status. [REDESIGN] | Done | top-bar glance below 1280 px, Status column at 1280 px and wider |  |
| 40 | Privacy readout. | Changed | `StatusPanel.tsx` | Owner, checkpoint 1: privacy shown with the on-air broadcast, not while idle. |
| 41 | Health label from the glossary, expandable to its meaning. [T] | Done, tested | `StatusPanel.tsx`; health links to the `#firewall` / `#reauth` notices; `features/status/StatusShell.ported.test.tsx` (old StatusRail and HealthExplainer assertions) |  |
| 42 | Health remedy: "See firewall steps" for offline, "Reconnect YouTube" for auth error, none otherwise. [T] | Done, tested | `StatusPanel.tsx`; health links to the `#firewall` / `#reauth` notices; `features/status/StatusShell.ported.test.tsx`, `lib/healthExplainer.test.ts` |  |
| 43 | The server's health message is shown when sent. [T] | Done, tested | `StatusPanel.tsx`; health links to the `#firewall` / `#reauth` notices; `features/status/StatusShell.ported.test.tsx` (old StatusRail and HealthExplainer assertions) |  |
| 44 | Pipeline: Processing or Ready. | Done | `StatusPanel.tsx`; health links to the `#firewall` / `#reauth` notices |  |
| 45 | Quota used/limit with levels at 75 % and 90 %, no divide by zero, never above 100 %. [T] | Done, tested | `quotaReadout` in `lib/statusSummary.ts`; `lib/statusSummary.test.ts` |  |
| 46 | "Refresh from YouTube" with "Refreshing…", locked while running and while paused. [T] | Done, tested | `StatusPanel.tsx`; health links to the `#firewall` / `#reauth` notices; `features/status/StatusShell.ported.test.tsx` (old StatusRail and HealthExplainer assertions) |  |
| 47 | "Cache updated {time}" or "Awaiting first refresh…". | Done | `StatusPanel.tsx`; health links to the `#firewall` / `#reauth` notices |  |
| 48 | API console link to `/docs`. | Done | `AppSidebar.tsx` |  |
| 49 | Account name and "Sign out" when signed in; absent without accounts. [T] | Done, tested | `AppSidebar.tsx`; `features/status/StatusShell.ported.test.tsx` (old NavBar and StatusRail assertions) |  |
| 50 | Version marker that opens What's New; absent with no version. [T] | Done, tested | `AppSidebar.tsx`; `features/status/StatusShell.ported.test.tsx` (old NavBar and StatusRail assertions) |  |
| 51 | The on-air signal is used for nothing but being on air. [PR #70] | Done | the live colour only on the tally, LIVE badges and the On air row marker |  |

## Live page

| # | Item | Status | Where | Note |
|---|---|---|---|---|
| 52 | Live shows the read-only broadcast list, the on-air actions, Signal in and Audience view, in that order. | Changed | `pages/LivePage.tsx` | Owner, checkpoint 1: What will air (verdict), On-air actions, Signal in, Where edits land (rows), Audience view. |
| 53 | On-air actions note: "These write straight to the broadcast above, without a preset. Undo reverts the last change this app made." | Done | `features/live/OnAirActions.tsx` |  |
| 54 | Undo is unavailable while busy, paused or with nothing to undo, and names the change it would revert. | Done, tested | `OnAirActions.tsx` (reason via `aria-describedby`); `features/safety.test.tsx` |  |
| 55 | Undo restores the category too, through the guarded broadcast update, with the `videos.update` fallback. [REDESIGN] | Server | PR #79 (server); `OnAirActions.tsx`, `features/PublicOnce.test.tsx`, `features/QuestionLocked.test.tsx` | Undo asks before writing public, by the privacy its undo point will write (`undo.privacy`) and the same rule as every other way to go public; its hint names any other privacy it writes. It sends the broadcast it was decided on, so a target that moved is refused (second review of #85). |
| 56 | Toggle privacy is unavailable while busy, paused or with no target, and says why. | Done, tested | `OnAirActions.tsx`, `app/dashboard.tsx` (`setPrivacy`); `features/PublicOnce.test.tsx`, `features/safety.test.tsx`, `features/QuestionLocked.test.tsx` | Toggle privacy sends the privacy it asked about (public becomes private, anything else public, which asks), never the server's toggle. The question keeps the broadcast it was opened about and sends that id, so a target that moved is refused (reviews of #85). |
| 57 | Ad-hoc update is unavailable while paused, and with no target. [PR #70] [T] | Done, tested | `OnAirActions.tsx`; `features/status/StatusShell.ported.test.tsx` (old AdHocModal assertions) |  |
| 58 | The Live list offers no per-broadcast actions (copy, edit, delete). [T] | Done, tested | `TargetList` in `features/broadcasts/BroadcastList.tsx` (no row actions); `features/broadcasts/BroadcastList.ported.test.tsx` (old BroadcastList assertions) |  |

## Broadcast list

| # | Item | Status | Where | Note |
|---|---|---|---|---|
| 59 | One fetch per browser session, shared by Live and Broadcasts; never polled. [T] | Done, tested | `lib/broadcastStore.ts`; `features/broadcasts/BroadcastList.ported.test.tsx` (old BroadcastList assertions) |  |
| 60 | "Refresh list" re-reads; "Reading…" while running. [T] | Done, tested | `features/broadcasts/BroadcastList.tsx` (`ListState`, `RefreshButton`); `features/broadcasts/BroadcastList.ported.test.tsx` (old BroadcastList assertions) |  |
| 61 | The read's cost is stated in quota units. [T] | Done, tested | `features/broadcasts/BroadcastList.tsx` (`ListState`, `RefreshButton`); `features/broadcasts/BroadcastList.ported.test.tsx` (old BroadcastList assertions) |  |
| 62 | Nothing is read while paused or before the paused state is known. [T] | Done, tested | `BroadcastList.tsx`, `pausedLines`; `BroadcastList.test.tsx` |  |
| 63 | Paused text names the pin actions will resume onto, or says it will choose automatically. [T] | Done, tested | `BroadcastList.tsx`, `pausedLines`; `BroadcastList.test.tsx` |  |
| 64 | Unknown API state: "Waiting for the connection…". | Done, tested | `features/broadcasts/BroadcastList.tsx` (`ListState`, `RefreshButton`); `features/broadcasts/BroadcastList.ported.test.tsx` (old BroadcastList assertions) |  |
| 65 | First-read placeholder announces "Reading the channel…" once. [T] | Done, tested | `features/broadcasts/BroadcastList.tsx` (`ListState`, `RefreshButton`); `features/broadcasts/BroadcastList.ported.test.tsx` (old BroadcastList assertions) |  |
| 66 | A refresh keeps the broadcasts shown; a failure keeps them and shows the error. [T] | Done, tested | `features/broadcasts/BroadcastList.tsx` (`ListState`, `RefreshButton`); `features/broadcasts/BroadcastList.ported.test.tsx` (old BroadcastList assertions) |  |
| 67 | The placeholder gives way to the failure, and never returns after a later press. [T] | Done, tested | `features/broadcasts/BroadcastList.tsx` (`ListState`, `RefreshButton`); `features/broadcasts/BroadcastList.ported.test.tsx` (old BroadcastList assertions) |  |
| 68 | The session copy is dropped after a create, retire or delete elsewhere. [PR #70] [T] | Done, tested | `invalidateBroadcasts()` after delete, prepare, edit and retire; `features/broadcasts/BroadcastList.ported.test.tsx` | Tested for a delete; create and retire call the same `invalidateBroadcasts()`. |
| 69 | The verdict comes first, in the server's words, with a warning tone when contested, unknown, dangling or nothing airs. [T] | Done, tested | `Verdict`, `verdictTone` (calm while one broadcast is on air uncontested); `lib/broadcastList.test.ts`; `BroadcastList.test.tsx` | Always says "Read at HH:MM:SS". Marked out of date, pointing to Refresh list, only when the state refreshed after the list was read, by the server's clock, and its answer differs (reviews of #85). |
| 70 | Verdict for no default key: "No default ingestion key is set, so the app cannot say which broadcast will air. Set the default stream in Settings to the key OBS pushes to." [PR #76] | Done | server text, shown verbatim |  |
| 71 | Verdict for nothing bound: "Nothing will air. No upcoming broadcast is both attached to “{key}” and set to auto-start, …. Prepare one first." [PR #76] | Done | server text, shown verbatim |  |
| 72 | Exactly the broadcast that will air is marked, and says so in its own entry. [T] | Done, tested | "Will air" / "On air" badges; reason on target and live rows; `features/broadcasts/BroadcastList.ported.test.tsx` (old BroadcastList assertions) |  |
| 73 | Entries show the evidence: start, key, auto-start and privacy. [T] | Done, tested | one facts line per row; `features/broadcasts/BroadcastList.ported.test.tsx` (old BroadcastList assertions) |  |
| 74 | Competing broadcasts are all flagged; no single winner is shown. [T] | Done, tested | `lib/broadcastList.ts`; `lib/broadcastList.test.ts` |  |
| 75 | "Read against “{title}”, the channel's only ingestion key." when that is how the key is known. | Done, tested | `lib/broadcastList.ts`; `lib/broadcastList.test.ts` |  |
| 76 | One where-actions-land sentence: on air, or the pin disagreement, never both. [T] | Done, tested | `lib/broadcastList.ts`; `lib/broadcastList.test.ts` |  |
| 77 | Disagreement: the pin no longer listed; live elsewhere; another broadcast will air. [T] | Done, tested | `lib/broadcastList.ts`; `lib/broadcastList.test.ts` |  |
| 78 | No disagreement sentence when the pin and the airing broadcast agree. [T] | Done, tested | `lib/broadcastList.ts`; `lib/broadcastList.test.ts` |  |
| 79 | "You are on air…" shows even with nothing pinned, and not when idle. [T] | Done, tested | `lib/broadcastList.ts`; `lib/broadcastList.test.ts` |  |
| 80 | The target picker is always present with "Choose automatically", even when empty or failed. [T] | Done, tested | `Rows` / `AutoRow` in `BroadcastList.tsx`, `api.target.pin`; `features/broadcasts/BroadcastList.ported.test.tsx` (old BroadcastList assertions) |  |
| 81 | "Choose automatically" is chosen when nothing is pinned. [T] | Done, tested | `Rows` / `AutoRow` in `BroadcastList.tsx`, `api.target.pin`; `features/broadcasts/BroadcastList.ported.test.tsx` (old BroadcastList assertions) |  |
| 82 | Picking a broadcast pins it (`PUT /target`); choosing automatic clears it. [T] | Done, tested | `Rows` / `AutoRow` in `BroadcastList.tsx`, `api.target.pin`; `features/broadcasts/BroadcastList.ported.test.tsx` (old BroadcastList assertions) |  |
| 83 | The chosen entry comes from pushed state, not local memory. [T] | Done, tested | `Rows` / `AutoRow` in `BroadcastList.tsx`, `api.target.pin`; `features/broadcasts/BroadcastList.ported.test.tsx` (old BroadcastList assertions) |  |
| 84 | A live broadcast cannot be picked, and the reason is given. [T] | Done, tested | `Rows` / `AutoRow` in `BroadcastList.tsx`, `api.target.pin`; `features/broadcasts/BroadcastList.ported.test.tsx` (old BroadcastList assertions) |  |
| 85 | No picking while paused. [T] | Done, tested | "Where edits land" is not offered while paused; `features/broadcasts/BroadcastList.ported.test.tsx` (old BroadcastList assertions) |  |
| 86 | A failed pin write keeps the list and gives the reason. [T] | Done, tested | `Rows` / `AutoRow` in `BroadcastList.tsx`, `api.target.pin`; `features/broadcasts/BroadcastList.ported.test.tsx` (old BroadcastList assertions) |  |
| 87 | Entry title has direction from content. [PR #70] | Done | `Rows` / `AutoRow` in `BroadcastList.tsx`, `api.target.pin` |  |
| 88 | Entry reason sentence and id are shown. | Changed | `BroadcastRow` | Owner, checkpoint 1: the reason is visible on the target and live rows, under "Why?" on others, and is always the radio's description; the id is under "Why?". |
| 89 | Empty-list text, different on Live and on Broadcasts. | Superseded | — | Replaced by 90. |
| 90 | The empty-list text on both pages points to Prepare on the Schedule page in this app, never to YouTube Studio (except in riding mode). [REDESIGN] | Done, tested | `EmptyList` (points to Prepare on Schedule), `lib/studioCopy.ts`; `lib/studioCopy.test.ts` | In riding mode it names Live Control Room, Manage tab, Schedule stream, and carries #83's Stream tab warning. |
| 91 | Riding on Broadcasts: one sentence saying editing is off. | Changed | `BroadcastList`, `lib/studioCopy.ts`; `features/broadcasts/RidingLocks.test.tsx` | By YouTube's reason: for insufficientLivePermissions, liveStreamingNotEnabled or no reason, Edit and Delete are off and the sentence points at Studio under Content; for livePermissionBlocked it says only creating is refused. |

## Broadcasts page and per-broadcast actions

| # | Item | Status | Where | Note |
|---|---|---|---|---|
| 92 | Headed "Broadcasts", with the same verdict and evidence as Live. [T] | Done, tested | `pages/BroadcastsPage.tsx`, `BroadcastList`; `features/broadcasts/BroadcastList.ported.test.tsx` (old BroadcastList assertions) |  |
| 93 | Copy link copies the watch URL of that broadcast; "Copied" for 2.5 s on that broadcast only. [T] | Done, tested | `features/broadcasts/RowActions.tsx`, `lib/clipboard.ts`; `features/broadcasts/BroadcastList.ported.test.tsx` (old BroadcastList assertions) |  |
| 94 | Copy failure puts the URL on screen to copy by hand. [T] | Done, tested | `features/broadcasts/RowActions.tsx`, `lib/clipboard.ts`; `features/broadcasts/BroadcastList.ported.test.tsx` (old BroadcastList assertions) |  |
| 95 | Copy works over plain HTTP through the fallback. [PR #70] | Done | `features/broadcasts/RowActions.tsx`, `lib/clipboard.ts` |  |
| 96 | Edit is unavailable in riding mode, with the reason. | Changed | `RowActions.tsx`, `changesRefused` in `lib/studioCopy.ts`; `features/broadcasts/RidingLocks.test.tsx` | Delete is locked with Edit for the two reasons YouTube also refuses update and delete for (#83's findings); livePermissionBlocked locks neither. The reason shows in a tooltip and in an always-present description. |
| 97 | Delete is offered on broadcasts the app did not create. [T] | Done, tested | `canDelete`; `features/safety.test.tsx`, `lib/broadcastList.test.ts` |  |
| 98 | Delete is never offered for on-air or aired broadcasts, including test-starting ones. [T] | Done, tested | `canDelete`; `features/safety.test.tsx`, `lib/broadcastList.test.ts` |  |
| 99 | Deleting the pinned broadcast says the target is gone and actions now choose automatically. [T] | Done, tested | `RowActions.tsx`, `pinClearedLine`; `features/broadcasts/BroadcastList.ported.test.tsx` (old BroadcastList assertions) |  |
| 100 | The list re-reads after a delete. [T] | Done, tested | `RowActions.tsx`, `pinClearedLine`; `features/broadcasts/BroadcastList.ported.test.tsx` (old BroadcastList assertions) |  |
| 101 | A refused delete keeps the broadcast listed and gives the reason. [T] | Done, tested | `RowActions.tsx`, `pinClearedLine`; `features/broadcasts/BroadcastList.ported.test.tsx` (old BroadcastList assertions) |  |
| 102 | "Not made here" marker, with its explanation, on exactly the upcoming broadcasts bound to the encoder's key that this app did not make; on Live and on Broadcasts. [PR #76] [T] | Done, tested | "Not made here" badge, `leftoverExplanation` (`lib/studioCopy.ts`) under "Why?"; `BroadcastList.test.tsx`, `RidingLocks.test.tsx` | The explanation points at Delete and Edit on Broadcasts, or at Studio under Content while YouTube refuses this app's deletes (#83's rule). |
| 103 | A leftover is deleted only by hand, through the usual delete confirmation; never automatically. [PR #76] | Done | no automatic path |  |

## Edit a broadcast

| # | Item | Status | Where | Note |
|---|---|---|---|---|
| 104 | Opens with a read of the broadcast; "Reading this broadcast…"; an error replaces the form. | Done, tested | `features/broadcasts/EditBroadcastDialog.tsx`, `lib/broadcastEditForm.ts`; `EditBroadcastDialog.test.tsx`, `broadcastEditForm.test.ts` |  |
| 105 | Part 1: title, description, starts, ends, privacy, category ("as YouTube has it"). | Done, tested | `features/broadcasts/EditBroadcastDialog.tsx`, `lib/broadcastEditForm.ts`; `EditBroadcastDialog.test.tsx`, `broadcastEditForm.test.ts` |  |
| 106 | Start-time hint that moving it can change which broadcast airs. | Done, tested | `features/broadcasts/EditBroadcastDialog.tsx`, `lib/broadcastEditForm.ts`; `EditBroadcastDialog.test.tsx`, `broadcastEditForm.test.ts` | Hint sits under Starts. |
| 107 | Part 2: the seven run settings plus the ingestion key. | Done, tested | `features/broadcasts/EditBroadcastDialog.tsx`, `lib/broadcastEditForm.ts`; `EditBroadcastDialog.test.tsx`, `broadcastEditForm.test.ts` |  |
| 108 | Part 2 locks by lifecycle, and every locked control references its reason. [T] | Done, tested | `features/broadcasts/EditBroadcastDialog.tsx`, `lib/broadcastEditForm.ts`; `EditBroadcastDialog.test.tsx`, `broadcastEditForm.test.ts` |  |
| 109 | Cost line before the press, or "Nothing has changed yet.": 1 read, 1 write with the category, 1 rebind, and the 51-unit category fallback named. [PR #68] [T] | Done, tested | `features/broadcasts/EditBroadcastDialog.tsx`, `lib/broadcastEditForm.ts`; `EditBroadcastDialog.test.tsx`, `broadcastEditForm.test.ts` | Going public from Edit asks first (dashboard rule). |
| 110 | Save is unavailable until something changes. [T] | Done, tested | `features/broadcasts/EditBroadcastDialog.tsx`, `lib/broadcastEditForm.ts`; `EditBroadcastDialog.test.tsx`, `broadcastEditForm.test.ts` |  |
| 111 | Only changed fields are sent; times compared to the minute. [T] | Done, tested | `features/broadcasts/EditBroadcastDialog.tsx`, `lib/broadcastEditForm.ts`; `EditBroadcastDialog.test.tsx`, `broadcastEditForm.test.ts` |  |
| 112 | Success re-reads the list and closes. | Done, tested | `features/broadcasts/EditBroadcastDialog.tsx`, `lib/broadcastEditForm.ts`; `EditBroadcastDialog.test.tsx`, `broadcastEditForm.test.ts` |  |
| 113 | Failure shows the error, re-reads the list and re-reads the form. [T] | Done, tested | `features/broadcasts/EditBroadcastDialog.tsx`, `lib/broadcastEditForm.ts`; `EditBroadcastDialog.test.tsx`, `broadcastEditForm.test.ts` |  |
| 114 | Escape closes the calendar first, then the form. [T] | Done, tested | `features/broadcasts/EditBroadcastDialog.tsx`, `lib/broadcastEditForm.ts`; `EditBroadcastDialog.test.tsx`, `broadcastEditForm.test.ts` |  |
| 115 | Focus stays inside while open. [T] | Done | Radix Dialog focus trap |  |
| 116 | Title and description have direction from content. [PR #70] | Done | `dir="auto"` inputs |  |

## Delete a broadcast

| # | Item | Status | Where | Note |
|---|---|---|---|---|
| 117 | The question names the broadcast and the link that stops working. [T] | Done, tested | `RowActions.tsx` AlertDialog, shared `deleteConfirmation`, `DeleteWarning.tsx`; `features/broadcasts/BroadcastList.ported.test.tsx` (old BroadcastList assertions) | The link that stops working sits on a line of its own; the shared text is word for word. |
| 118 | The warning differs for app-created private, app-created not private, and not app-created. [T] | Done, tested | `RowActions.tsx` AlertDialog, shared `deleteConfirmation`, `DeleteWarning.tsx`; `packages/shared/src/retire.test.ts` (the shared `deleteConfirmation`) | The link that stops working sits on a line of its own; the shared text is word for word. |
| 119 | "This cannot be undone — the broadcast is gone from the channel." | Done | `RowActions.tsx` AlertDialog, shared `deleteConfirmation`, `DeleteWarning.tsx` | The link that stops working sits on a line of its own; the shared text is word for word. |
| 120 | "Keep it" has focus; Escape and a press outside keep it. [T] | Done, tested | Radix AlertDialog, `api.broadcasts.remove`; `features/safety.test.tsx` |  |
| 121 | Nothing is deleted until confirmed; the request carries `confirm: true`. [T] | Done, tested | Radix AlertDialog, `api.broadcasts.remove`; `features/safety.test.tsx` |  |
| 122 | Server refusal texts for aired, not found, and already removed. | Done | server text, shown verbatim |  |
| 123 | The pin is cleared when its broadcast is deleted; app-created ones are recorded as removed. | Server | server; the aftermath line in the list |  |

## Schedule: prepare

| # | Item | Status | Where | Note |
|---|---|---|---|---|
| 124 | The opening text differs for riding, paused, and ready. [T] | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` |  |
| 125 | Riding today: no creation controls. [T] | Superseded | — | Replaced by 126. |
| 126 | Riding: the creation controls are shown unavailable, each with the riding reason, not hidden (issue 061). [REDESIGN] | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` | Controls shown unavailable, each with the riding reason. |
| 127 | Paused: creation is unavailable. [T] | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` |  |
| 128 | From preset, or one-off with a typed title. | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` |  |
| 129 | With a preset, the title shows as it will be created, variables resolved. [T] | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` |  |
| 130 | One input per template variable; required ones marked; reset on preset change. [T] | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` |  |
| 131 | The variable values are sent, so the broadcast is not made under fallback text. [T] | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` |  |
| 132 | Start time is required (date and time input). [T] | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` |  |
| 133 | Privacy opens on the Settings default (public unless changed), follows the preset, and returns to the Settings default when the preset clears, while the operator has not chosen one; a chosen privacy stays. [T] | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` | Making it public asks first (dashboard rule). |
| 134 | Category and key, each with "the preset's, then the app default". | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` |  |
| 135 | Hint that preparing never makes a new key. | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` |  |
| 136 | The terms are stated before the press: starts and ends with OBS. [T] | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` |  |
| 137 | The cost is stated before the press ("Costs 2 …"), naming the 51-unit category fallback when a category applies, inherited or not. [PR #68] [T] | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` |  |
| 138 | Create is available only when on, not riding, idle, start valid, title present and no variable missing. [T] | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` |  |
| 139 | Sends preset or title, variables, privacy, key, category and start. [T] | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` |  |
| 140 | Success shows "Share this": title, link, Copy link. [T] | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` |  |
| 141 | Success shows what was created: start, privacy as YouTube left it, key. [T] | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` |  |
| 142 | A partial warning replaces the details and sits next to the link. [T] | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` |  |
| 143 | Success links to Broadcasts. [T] | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` |  |
| 144 | The link stays shown even if the record reload fails. [T] | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` |  |
| 145 | "Copied" appears only on the link actually copied. [T] | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` |  |
| 146 | Copy failure puts the link on screen. [PR #70] | Done | `ShareThis.tsx`, `lib/clipboard.ts` |  |
| 147 | After create, title, start and variables clear; preset, privacy, category and key stay. [PR #70] [T] | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` |  |
| 148 | A refusal is shown in the app's words. [T] | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` |  |
| 149 | Channel full offers "Clear old broadcasts". [T] | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` |  |
| 150 | Cleanup that finds nothing says the broadcasts were not made by this app. [T] | Done, tested | `features/schedule/PrepareForm.tsx`, `ShareThis.tsx`, `lib/prepareForm.ts`; `PrepareForm.test.tsx`, `prepareForm.test.ts` |  |
| 151 | Server: insert with auto-start and auto-stop on, made-for-kids off, monitor stream off [PR #68]. | Server | server (PR #68) |  |
| 152 | Creation is only ever an explicit press: Prepare, or Companion's Prepare or Prepare and go. Nothing else creates a broadcast. | Done | no other creation path in the dashboard |  |

## Prepare and go (Companion-facing endpoint)

| # | Item | Status | Where | Note |
|---|---|---|---|---|
| 153 | `POST /api/dashboard/broadcasts/prepare-and-go` takes the Prepare inputs; key from the request, then the preset, then the default; refuses with no key. [PR #76] | Server | server (PR #76); no dashboard control, by the spec | Its effects show in the list, Made here and Activity. |
| 154 | Already on air on the key: ready, nothing done. [PR #76] | Server | server (PR #76); no dashboard control, by the spec | Its effects show in the list, Made here and Activity. |
| 155 | Reuses an app-made broadcast standing on the key with auto-start on, or one made in the last 10 minutes that the list does not show bound yet; creates only when there is none. [PR #76] | Server | server (PR #76); no dashboard control, by the spec | Its effects show in the list, Made here and Activity. |
| 156 | Refuses when a public auto-start leftover stands on the key and public was not asked for. [PR #76] | Server | server (PR #76); no dashboard control, by the spec | Its effects show in the list, Made here and Activity. |
| 157 | Refuses to create a public broadcast that neither the button nor its preset chose; the app-wide public default does not count. [PR #76] | Server | server (PR #76); no dashboard control, by the spec | Its effects show in the list, Made here and Activity. |
| 158 | Refuses a reused broadcast that turned public on YouTube when public was not asked for, and a recent one not attached to the key. [PR #76] | Server | server (PR #76); no dashboard control, by the spec | Its effects show in the list, Made here and Activity. |
| 159 | Names other leftovers on the key in a ready answer. [PR #76] | Server | server (PR #76); no dashboard control, by the spec | Its effects show in the list, Made here and Activity. |
| 160 | Concurrent presses join the one in flight; never two inserts. [PR #76] | Server | server (PR #76); no dashboard control, by the spec | Its effects show in the list, Made here and Activity. |
| 160a | Two or more of ours near their start on the key: the soonest with a warning (default) or a refusal, by Settings; under the soonest, refused when any is public and not asked for, when the first by start is more than 90 minutes overdue, or when the press names another; the target ranks one key by start too. [T] | Server | server (`goLive.ts` `judgeContest`, `airOrder.ts`); `goLive.test.ts`, `sharedKey.test.ts`; the choice is on Settings | Its effects show in the list, Made here and Activity. |
| 160b | Refuses to reuse or wake a public broadcast for a press that did not ask for public, when it was prepared from another preset or the press set its own Privacy to private or unlisted. [T] | Server | server (`goLive.ts`); `goLive.test.ts`, `prepareAndGo.test.ts` | Its effects show in the list, Made here and Activity. |
| 160c | Under the soonest, refuses when a broadcast this app did not make starts first on the key; a set-aside broadcast ranks behind its key's auto-start ones in the target, the readout and the public-press check. [T] | Server | server (`goLive.ts`, `airOrder.ts`, cache `autoStartOff`); `sharedKey.test.ts`, `stateCache.test.ts` | Its effects show in the list, the shared-key banner, Made here and Activity. |
| 160d | A press that names one of ours (by its start among all of ours on the key, else by its preset among those within 3 hours of their start) never goes ahead on another: refused, naming each with its start, when the named one is set aside or a fresh record and others of ours on the key have auto-start on; woken when nothing else is on, by its start whatever its distance; each refusal's advice, followed, holds. [T] | Server | server (`goLive.ts`); `goLive.test.ts` | Its effects show in the list, Made here and Activity. |
| 161 | Never starts OBS. Answers `go: {state, message, reused, broadcast, leftovers}` with ready, refused or failed, and logs each to Activity. [PR #76] | Server | server (PR #76); no dashboard control, by the spec | Its effects show in the list, Made here and Activity. |

## Made here

| # | Item | Status | Where | Note |
|---|---|---|---|---|
| 162 | Lists app-created broadcasts, newest first, free. [T] | Done, tested | `features/schedule/MadeHere.tsx`, `lib/preparedList.ts`; `MadeHere.test.tsx`, `features/broadcasts/RidingLocks.test.tsx` | Delete is off, with the reason, while YouTube refuses this channel's changes (review of #85). |
| 163 | First-read placeholder; nothing at all when empty; a failure sentence when it cannot be read. [T] | Done, tested | `features/schedule/MadeHere.tsx`, `lib/preparedList.ts`; `MadeHere.test.tsx`, `features/broadcasts/RidingLocks.test.tsx` |  |
| 164 | Removed entries stay with their reason. [T] | Done, tested | `features/schedule/MadeHere.tsx`, `lib/preparedList.ts`; `MadeHere.test.tsx`, `features/broadcasts/RidingLocks.test.tsx` |  |
| 165 | Aired entries say "Aired {stamp}" and offer no delete. [T] | Done, tested | `features/schedule/MadeHere.tsx`, `lib/preparedList.ts`; `MadeHere.test.tsx`, `features/broadcasts/RidingLocks.test.tsx` |  |
| 166 | Copy link on each entry that is not removed. [T] | Done, tested | `features/schedule/MadeHere.tsx`, `lib/preparedList.ts`; `MadeHere.test.tsx`, `features/broadcasts/RidingLocks.test.tsx` |  |
| 167 | Delete uses the same confirmation; Escape cancels. [T] | Done, tested | `features/schedule/MadeHere.tsx`, `lib/preparedList.ts`; `MadeHere.test.tsx`, `features/broadcasts/RidingLocks.test.tsx` |  |
| 168 | Titles have direction from content. [PR #70] | Done, tested | `Bidi`, `features/broadcasts/RidingLocks.test.tsx` |  |

## Signal in

| # | Item | Status | Where | Note |
|---|---|---|---|---|
| 169 | States what YouTube is seeing, and on which key. [T] | Done, tested | `features/live/SignalIn.tsx`, `lib/signal.ts`; `SignalIn.test.tsx` (the old IngestionReadout assertions, ported) | A check's explanation yields only to a push the server read later: server times only (review of #85). |
| 170 | The three live states are told apart at a glance. [T] | Done, tested | `features/live/SignalIn.tsx`, `lib/signal.ts`; `SignalIn.test.tsx` (the old IngestionReadout assertions, ported) |  |
| 171 | YouTube's own issues are shown when video arrives badly. [T] | Done, tested | `features/live/SignalIn.tsx`, `lib/signal.ts`; `SignalIn.test.tsx` (the old IngestionReadout assertions, ported) |  |
| 172 | The reading's age is stated. [T] | Done, tested | `features/live/SignalIn.tsx`, `lib/signal.ts`; `SignalIn.test.tsx` (the old IngestionReadout assertions, ported) |  |
| 173 | "Nothing read yet…" invitation rather than an empty or loading state. [T] | Done, tested | `features/live/SignalIn.tsx`, `lib/signal.ts`; `SignalIn.test.tsx` (the old IngestionReadout assertions, ported) |  |
| 174 | "Check now" costs 1 unit and says so. [T] | Done, tested | `features/live/SignalIn.tsx`, `lib/signal.ts`; `SignalIn.test.tsx` (the old IngestionReadout assertions, ported) |  |
| 175 | The server's explanation shows when there is no key, replacing a stale reading. [T] | Done, tested | `features/live/SignalIn.tsx`, `lib/signal.ts`; `SignalIn.test.tsx` (the old IngestionReadout assertions, ported) |  |
| 176 | Paused: nothing is read, and it says so. [T] | Done, tested | `features/live/SignalIn.tsx`, `lib/signal.ts`; `SignalIn.test.tsx` (the old IngestionReadout assertions, ported) |  |
| 177 | Unknown API state: "Waiting for the connection…". [T] | Done, tested | `features/live/SignalIn.tsx`, `lib/signal.ts`; `SignalIn.test.tsx` (the old IngestionReadout assertions, ported) |  |
| 178 | The newer of pushed and on-demand readings wins. [T] | Done, tested | `features/live/SignalIn.tsx`, `lib/signal.ts`; `SignalIn.test.tsx` (the old IngestionReadout assertions, ported) |  |
| 179 | A placeholder shows only for the very first check; later checks keep the reading. [T] | Done, tested | `features/live/SignalIn.tsx`, `lib/signal.ts`; `SignalIn.test.tsx` (the old IngestionReadout assertions, ported) |  |
| 180 | The standing cost sentence about once-a-minute reads while live, or in the first 30 minutes of an armed latch. | Done, tested | `features/live/SignalIn.tsx`, `lib/signal.ts`; `SignalIn.test.tsx` (the old IngestionReadout assertions, ported) |  |

## Audience view

| # | Item | Status | Where | Note |
|---|---|---|---|---|
| 181 | No player when not on air. [T] | Done, tested | `features/live/AudienceView.tsx`, `lib/watch.ts`; `AudienceView.test.tsx` (the old WatchPanel assertions, ported), `watch.test.ts` |  |
| 182 | On air without an id: say it will appear, and do not call the channel idle. [T] | Done, tested | `features/live/AudienceView.tsx`, `lib/watch.ts`; `AudienceView.test.tsx` (the old WatchPanel assertions, ported), `watch.test.ts` |  |
| 183 | Private: explain YouTube refuses the embed; offer Studio. [T] | Done, tested | `features/live/AudienceView.tsx`, `lib/watch.ts`; `AudienceView.test.tsx` (the old WatchPanel assertions, ported), `watch.test.ts` |  |
| 184 | Privacy unknown: not embedded; offer Studio. | Done, tested | `features/live/AudienceView.tsx`, `lib/watch.ts`; `AudienceView.test.tsx` (the old WatchPanel assertions, ported), `watch.test.ts` |  |
| 185 | The player loads only on press, and plays from that press. [T] | Done, tested | `features/live/AudienceView.tsx`, `lib/watch.ts`; `AudienceView.test.tsx` (the old WatchPanel assertions, ported), `watch.test.ts` |  |
| 186 | Delay and encoder-machine caveats sit by the play action, and stay while playing. [T] | Done, tested | `features/live/AudienceView.tsx`, `lib/watch.ts`; `AudienceView.test.tsx` (the old WatchPanel assertions, ported), `watch.test.ts` |  |
| 187 | The caveats are not shown on the Studio branch. [T] | Done, tested | `features/live/AudienceView.tsx`, `lib/watch.ts`; `AudienceView.test.tsx` (the old WatchPanel assertions, ported), `watch.test.ts` |  |
| 188 | "Open on YouTube" and "Stop playing" while playing. | Done, tested | `features/live/AudienceView.tsx`, `lib/watch.ts`; `AudienceView.test.tsx` (the old WatchPanel assertions, ported), `watch.test.ts` |  |
| 189 | The player is dropped when the broadcast ends. [T] | Done, tested | `features/live/AudienceView.tsx`, `lib/watch.ts`; `AudienceView.test.tsx` (the old WatchPanel assertions, ported), `watch.test.ts` |  |

## Presets

| # | Item | Status | Where | Note |
|---|---|---|---|---|
| 190 | First-read placeholder, failure sentence and empty invitation. [T] | Done, tested | `features/presets/*`, `lib/presetLibrary.ts`; `PresetsPage.test.tsx`, `presetLibrary.test.ts` |  |
| 191 | Export to `presets-YYYY-MM-DD.json`; unavailable when empty. | Done, tested | `features/presets/*`, `lib/presetLibrary.ts`; `PresetsPage.test.tsx`, `presetLibrary.test.ts` |  |
| 192 | Import accepts `{presets}` or a bare array; rejects others. | Done, tested | `features/presets/*`, `lib/presetLibrary.ts`; `PresetsPage.test.tsx`, `presetLibrary.test.ts` |  |
| 193 | Import today asks replace or merge when presets exist; cancelling means merge. | Superseded | — | Replaced by 194. |
| 194 | Import offers three separate answers: Replace, Merge and Cancel. Cancel, Escape or a press outside imports nothing. [REDESIGN] | Done, tested | `PresetBackup.tsx` (Cancel focused); `PresetsPage.test.tsx` | Reads the library again before deciding; when it cannot, the file is added as copies, so nothing is replaced unseen (review of #85). |
| 195 | Each preset shows title, description, privacy, category source and key source. | Done, tested | `features/presets/*`, `lib/presetLibrary.ts`; `PresetsPage.test.tsx`, `presetLibrary.test.ts` |  |
| 196 | Fill URL with Copy URL. | Done, tested | `features/presets/*`, `lib/presetLibrary.ts`; `PresetsPage.test.tsx`, `presetLibrary.test.ts` |  |
| 197 | The fill URL is built from the server's reachable base URL, never from the address the dashboard is open at. [REDESIGN] | Done, tested | `CompanionDetails.tsx`, `lib/presetLibrary.ts`; `PresetsPage.test.tsx`, `presetLibrary.test.ts` | Fill links stay on the phones' address; Companion's own address (`BaseUrlInfo.companion`) is shown apart when it differs (review of #85). |
| 198 | API body with Copy JSON. | Done, tested | `features/presets/*`, `lib/presetLibrary.ts`; `PresetsPage.test.tsx`, `presetLibrary.test.ts` |  |
| 199 | Copy works over plain HTTP, and failure says so. [PR #70] | Done, tested | `features/presets/*`, `lib/presetLibrary.ts`; `PresetsPage.test.tsx`, `presetLibrary.test.ts` |  |
| 200 | Apply now is unavailable while busy or paused. | Done, tested | `features/presets/*`, `lib/presetLibrary.ts`; `PresetsPage.test.tsx`, `presetLibrary.test.ts` |  |
| 201 | Duplicate makes "{title} (copy)". | Done, tested | `features/presets/*`, `lib/presetLibrary.ts`; `PresetsPage.test.tsx`, `presetLibrary.test.ts` |  |
| 202 | Delete asks first; deleting the active preset clears the active fields. | Done, tested | `features/presets/*`, `lib/presetLibrary.ts`; `PresetsPage.test.tsx`, `presetLibrary.test.ts` | Changing presets (New, Edit, Duplicate, Delete, Import) became admin only on 2026-12-10 (owner's decision): a user sees the library read-only with "Only an admin can change presets." and still applies, fills and exports (`PresetsPage.test.tsx`), and the server refuses the write (`api.integration.test.ts`). |
| 203 | Descriptions take direction per line. [PR #70] | Done, tested | `features/presets/*`, `lib/presetLibrary.ts`; `PresetsPage.test.tsx`, `presetLibrary.test.ts` |  |

## Preset editor

| # | Item | Status | Where | Note |
|---|---|---|---|---|
| 204 | Title required, focused, direction from content. | Done, tested | `features/presets/PresetEditor.tsx`; `PresetEditor.test.tsx` |  |
| 205 | Live list of detected variables with defaults. | Done, tested | `features/presets/PresetEditor.tsx`; `PresetEditor.test.tsx` |  |
| 206 | Button label (slug) with its reason (Arabic renders as boxes on buttons). | Done, tested | `features/presets/PresetEditor.tsx`; `PresetEditor.test.tsx` |  |
| 207 | Title fallback and description fallback. | Done, tested | `features/presets/PresetEditor.tsx`; `PresetEditor.test.tsx` |  |
| 208 | Privacy default private. | Done, tested | `features/presets/PresetEditor.tsx`; `PresetEditor.test.tsx` |  |
| 209 | Category and key inherit the default when blank. | Done, tested | `features/presets/PresetEditor.tsx`; `PresetEditor.test.tsx` |  |
| 210 | A stale key id is warned about but not blocked. | Done, tested | `features/presets/PresetEditor.tsx`; `PresetEditor.test.tsx` |  |
| 211 | Save, Cancel, Escape and a press outside. A named dialog with focus kept inside. [PR #70] | Done, tested | `features/presets/PresetEditor.tsx`; `PresetEditor.test.tsx` |  |

## Apply and fill

| # | Item | Status | Where | Note |
|---|---|---|---|---|
| 212 | A preset without variables applies at once; a preset with variables opens the fill step. | Done, tested | `features/fill/FillStep.tsx`, `features/presets/PresetFillHost.tsx`, `lib/presetFill.ts`, `lib/fillMemory.ts`; `FillStep.test.tsx`, `PresetFillHost.test.tsx` |  |
| 213 | A preset press updates the broadcast that will air, or creates one (2026-12-13). | Done | `shared/presetPress.ts`, decided in the action queue |  |
| 214 | One input per variable. [T] | Done, tested | `features/fill/FillStep.tsx`, `features/presets/PresetFillHost.tsx`, `lib/presetFill.ts`, `lib/fillMemory.ts`; `FillStep.test.tsx`, `PresetFillHost.test.tsx` |  |
| 215 | The default shown as example text; a bare variable marked required. [T] | Changed | `features/fill/FillStep.tsx`, `features/presets/PresetFillHost.tsx`, `lib/presetFill.ts`, `lib/fillMemory.ts`; `FillStep.test.tsx`, `PresetFillHost.test.tsx` | Checkpoint 2 review: a needed box has one hint, "Required", and no example text; it is marked invalid once left empty or Apply is pressed. Needed is judged per field, as the server does. |
| 216 | A variable with a whole-sentence fallback counts as optional. [T] | Done, tested | `features/fill/FillStep.tsx`, `features/presets/PresetFillHost.tsx`, `lib/presetFill.ts`, `lib/fillMemory.ts`; `FillStep.test.tsx`, `PresetFillHost.test.tsx` |  |
| 217 | Live resolved title and description. [T] | Done, tested | `features/fill/FillStep.tsx`, `features/presets/PresetFillHost.tsx`, `lib/presetFill.ts`, `lib/fillMemory.ts`; `FillStep.test.tsx`, `PresetFillHost.test.tsx` |  |
| 218 | Missing-value warning before applying, removed once answered. [T] | Changed | `features/fill/FillStep.tsx`, `features/presets/PresetFillHost.tsx`, `lib/presetFill.ts`, `lib/fillMemory.ts`; `FillStep.test.tsx`, `PresetFillHost.test.tsx` | Checkpoint 2 review: the summary shows only after Apply is pressed with values missing; Apply then sends nothing (the server refuses such a fill with MISSING_TEMPLATE_VARS), and the summary goes once they are filled. |
| 219 | Only typed values are sent. [T] | Done, tested | `features/fill/FillStep.tsx`, `features/presets/PresetFillHost.tsx`, `lib/presetFill.ts`, `lib/fillMemory.ts`; `FillStep.test.tsx`, `PresetFillHost.test.tsx` |  |
| 220 | Closes on success. [T] | Done, tested | `features/fill/FillStep.tsx`, `features/presets/PresetFillHost.tsx`, `lib/presetFill.ts`, `lib/fillMemory.ts`; `FillStep.test.tsx`, `PresetFillHost.test.tsx` |  |
| 221 | Stays open with values on failure; reports network errors; allows retry. [T] | Done, tested | `features/fill/FillStep.tsx`, `features/presets/PresetFillHost.tsx`, `lib/presetFill.ts`, `lib/fillMemory.ts`; `FillStep.test.tsx`, `PresetFillHost.test.tsx` |  |
| 222 | Prefill from this preset's last success; per preset; tolerant of blocked storage. [T] | Done, tested | `features/fill/FillStep.tsx`, `features/presets/PresetFillHost.tsx`, `lib/presetFill.ts`, `lib/fillMemory.ts`; `FillStep.test.tsx`, `PresetFillHost.test.tsx` |  |
| 223 | Escape, a press outside and Cancel close without applying. [T] | Done, tested | `features/fill/FillStep.tsx`, `features/presets/PresetFillHost.tsx`, `lib/presetFill.ts`, `lib/fillMemory.ts`; `FillStep.test.tsx`, `PresetFillHost.test.tsx` |  |
| 224 | Every edit is reported, so a Companion-opened fill is not closed under someone typing. [T] | Done, tested | `features/fill/FillStep.tsx`, `features/presets/PresetFillHost.tsx`, `lib/presetFill.ts`, `lib/fillMemory.ts`; `FillStep.test.tsx`, `PresetFillHost.test.tsx` |  |
| 225 | Works for a preset with no variables. [T] | Done, tested | `features/fill/FillStep.tsx`, `features/presets/PresetFillHost.tsx`, `lib/presetFill.ts`, `lib/fillMemory.ts`; `FillStep.test.tsx`, `PresetFillHost.test.tsx` |  |
| 226 | Fill requests open the step once per request id in every open dashboard. | Done, tested | `features/fill/FillStep.tsx`, `features/presets/PresetFillHost.tsx`, `lib/presetFill.ts`, `lib/fillMemory.ts`; `FillStep.test.tsx`, `PresetFillHost.test.tsx` |  |
| 227 | Unknown preset in a request: re-read presets, then report it if still unknown. | Done, tested | `features/fill/FillStep.tsx`, `features/presets/PresetFillHost.tsx`, `lib/presetFill.ts`, `lib/fillMemory.ts`; `FillStep.test.tsx`, `PresetFillHost.test.tsx` |  |
| 228 | A superseded request does not open. | Done, tested | `features/fill/FillStep.tsx`, `features/presets/PresetFillHost.tsx`, `lib/presetFill.ts`, `lib/fillMemory.ts`; `FillStep.test.tsx`, `PresetFillHost.test.tsx` |  |
| 229 | A request-opened step closes on expiry or replacement only if untouched; an operator-opened one never auto-closes. | Done, tested | `features/fill/FillStep.tsx`, `features/presets/PresetFillHost.tsx`, `lib/presetFill.ts`, `lib/fillMemory.ts`; `FillStep.test.tsx`, `PresetFillHost.test.tsx` |  |
| 230 | Variable inputs and preview have direction from content. [PR #70] | Done, tested | `features/fill/FillStep.tsx`, `features/presets/PresetFillHost.tsx`, `lib/presetFill.ts`, `lib/fillMemory.ts`; `FillStep.test.tsx`, `PresetFillHost.test.tsx` |  |

## Ad-hoc update

| # | Item | Status | Where | Note |
|---|---|---|---|---|
| 231 | States where it lands, by title: on air, pinned, the app's best guess, or nothing to edit. [T] | Done, tested | `features/live/AdHocDialog.tsx`; `AdHocDialog.test.tsx`, `features/status/StatusShell.ported.test.tsx` | Making it public asks first (dashboard rule). |
| 232 | Title required, description, privacy (keeps the broadcast's by default), category and key (keeps the broadcast's by default) with stale warning. [T] | Done, tested | `features/live/AdHocDialog.tsx`; `AdHocDialog.test.tsx` | Making it public asks first (dashboard rule). |
| 233 | Push update; success closes; failure reports. | Done, tested | `features/live/AdHocDialog.tsx`; `features/PublicOnce.test.tsx` | Pushes once while in flight, with the target it was decided on (review of #85). |
| 234 | A named dialog with focus kept inside. [PR #70] | Done | Radix Dialog |  |

## Activity

| # | Item | Status | Where | Note |
|---|---|---|---|---|
| 235 | Polls every 4 s only while the page is open. | Done, tested | `features/activity/ActivityFeed.tsx`, `lib/logFeed.ts`; `ActivityFeed.test.tsx`, `logFeed.test.ts` |  |
| 236 | "All" plus only the categories present; the current filter exposed. | Done, tested | `features/activity/ActivityFeed.tsx`, `lib/logFeed.ts`; `ActivityFeed.test.tsx`, `logFeed.test.ts` |  |
| 237 | Placeholder, failure, empty and filtered-empty texts. [T] | Done, tested | `features/activity/ActivityFeed.tsx`, `lib/logFeed.ts`; `ActivityFeed.test.tsx`, `logFeed.test.ts` |  |
| 238 | Each event: level, time, category, message (direction from content). | Done, tested | `features/activity/ActivityFeed.tsx`, `lib/logFeed.ts`; `ActivityFeed.test.tsx`, `logFeed.test.ts` |  |
| 239 | Auth and network events link to the guide. | Done, tested | `features/activity/ActivityFeed.tsx`, `lib/logFeed.ts`; `ActivityFeed.test.tsx`, `logFeed.test.ts` |  |

## Settings

| # | Item | Status | Where | Note |
|---|---|---|---|---|
| 240 | Heading "Connection & defaults"; Settings is a page with its own URL, not something opened over another page. [T] | Changed | `app/routes.tsx` (`/settings`), `SiteHeader.tsx` h1 | The page's heading is "Settings", as in the page list; each card has its own heading. It is a page with its own URL. |
| 241 | Connection status, flow and eligibility label for everyone. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `ConnectionCard.test.tsx`, `PeopleMachines.test.tsx`, `CrossSiteCard.test.tsx`, `SettingsPage.test.tsx` |  |
| 242 | Users see the connection without a way to change it. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `ConnectionCard.test.tsx`, `PeopleMachines.test.tsx`, `CrossSiteCard.test.tsx`, `SettingsPage.test.tsx` |  |
| 243 | Admin in-app or redirect: Connect, or Reconnect and Disconnect. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `ConnectionCard.test.tsx`, `PeopleMachines.test.tsx`, `CrossSiteCard.test.tsx`, `SettingsPage.test.tsx` |  |
| 244 | Own Google client disclosure with the redirect URI to register; the public URI when hosted. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `ConnectionCard.test.tsx`, `PeopleMachines.test.tsx`, `CrossSiteCard.test.tsx`, `SettingsPage.test.tsx` |  |
| 245 | Hosted: paste-credentials fallback when Google will not come back. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `ConnectionCard.test.tsx`, `PeopleMachines.test.tsx`, `CrossSiteCard.test.tsx`, `SettingsPage.test.tsx` |  |
| 246 | Manual mode: paste form with all three credentials, required and trimmed; saved credentials beat the environment. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `ConnectionCard.test.tsx`, `PeopleMachines.test.tsx`, `CrossSiteCard.test.tsx`, `SettingsPage.test.tsx` |  |
| 247 | Environment mode: read-only guidance. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `ConnectionCard.test.tsx`, `PeopleMachines.test.tsx`, `CrossSiteCard.test.tsx`, `SettingsPage.test.tsx` |  |
| 248 | Disconnect asks first, then waits up to 15 s. | Done, tested | `ConnectionCard.tsx`, `lib/settingsWait.ts`; `settingsWait.test.ts` |  |
| 249 | Connect-return result shown once, then removed from the URL. [T] | Done, tested | `ConnectionCard`; `app/shell/useConnectReturnToSettings.ts` takes a return that lands on Live on to Settings; `useConnectReturnToSettings.test.tsx` |  |
| 250 | In-app connect errors from the server shown as-is (timeout, refused, already waiting). [PR #69] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `ConnectionCard.test.tsx`, `PeopleMachines.test.tsx`, `CrossSiteCard.test.tsx`, `SettingsPage.test.tsx` |  |
| 251 | People: list, roles, the seeded tag; only with accounts; never to users. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `ConnectionCard.test.tsx`, `PeopleMachines.test.tsx`, `CrossSiteCard.test.tsx`, `SettingsPage.test.tsx` |  |
| 252 | Role change with re-read; last-admin refusal shown. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `ConnectionCard.test.tsx`, `PeopleMachines.test.tsx`, `CrossSiteCard.test.tsx`, `SettingsPage.test.tsx` |  |
| 253 | Devices per person, read fresh; sign one out; "Not signed in on any device." [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `features/settings/DevicesAudit.ported.test.tsx` (old SettingsPanel assertions) |  |
| 254 | Remove asks first; never offered for the seeded account. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `ConnectionCard.test.tsx`, `PeopleMachines.test.tsx`, `CrossSiteCard.test.tsx`, `SettingsPage.test.tsx` |  |
| 255 | Invites: role choice; the link shown once with the warning; Withdraw only on working links. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `ConnectionCard.test.tsx`, `PeopleMachines.test.tsx`, `CrossSiteCard.test.tsx`, `SettingsPage.test.tsx` |  |
| 256 | Invite and key Copy report success or failure. [PR #70] | Done | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts` |  |
| 257 | Machines: only with accounts; never to users. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `ConnectionCard.test.tsx`, `PeopleMachines.test.tsx`, `CrossSiteCard.test.tsx`, `SettingsPage.test.tsx` |  |
| 258 | Key requirement: both counts, the last keyless client, verdict "safe" only when both halves hold. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `ConnectionCard.test.tsx`, `PeopleMachines.test.tsx`, `CrossSiteCard.test.tsx`, `SettingsPage.test.tsx` |  |
| 259 | Requiring a key asks first and names what is still keyless. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `ConnectionCard.test.tsx`, `PeopleMachines.test.tsx`, `CrossSiteCard.test.tsx`, `SettingsPage.test.tsx` |  |
| 260 | Stopping the requirement is one press, with no question. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `ConnectionCard.test.tsx`, `PeopleMachines.test.tsx`, `CrossSiteCard.test.tsx`, `SettingsPage.test.tsx` |  |
| 261 | A failed flip keeps the rollback available even if the re-read fails. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `ConnectionCard.test.tsx`, `PeopleMachines.test.tsx`, `CrossSiteCard.test.tsx`, `SettingsPage.test.tsx` |  |
| 262 | Create key: name required (at most 120); the key shown once with the warning. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `ConnectionCard.test.tsx`, `PeopleMachines.test.tsx`, `CrossSiteCard.test.tsx`, `SettingsPage.test.tsx` |  |
| 263 | Revoked keys stay listed; Revoke asks first and drops the live connection. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `ConnectionCard.test.tsx`, `PeopleMachines.test.tsx`, `CrossSiteCard.test.tsx`, `SettingsPage.test.tsx` |  |
| 264 | Cross-site protection: state, evidence, off asks first, on is one press. [PR #71] | Done, tested | `CrossSiteCard.tsx`; `CrossSiteCard.test.tsx` (#71's assertions) | Two counts (refused, let through while off), last one as refused or let through, read every 15 s and on focus with the read time; CROSS_SITE_GUARD=off disables the switch and says why. |
| 265 | Audit log: admin only, "Account changes" default, widen to "Everything", empty text, read-only. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `features/settings/DevicesAudit.ported.test.tsx` (old SettingsPanel assertions) |  |
| 266 | App defaults, state webhook and phone push: both roles see them; only an admin changes them, read-only for a user. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `ConnectionCard.test.tsx`, `PeopleMachines.test.tsx`, `CrossSiteCard.test.tsx`, `SettingsPage.test.tsx` | A save sends only the field edited (PATCH, #86), and the saved or re-read record reaches every page at once (review of #85). Changing them became admin only on 2026-12-10 (owner's decision): a user gets the fields disabled with "Only an admin can change this." (`SettingsPage.test.tsx`), and the server refuses the write (`guard.integration.test.ts`). |
| 267 | Default category saves on change. | Changed | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts` | Saves when the field is left, not on each pick (review of #85, nit 20). |
| 268 | Default binding asks before saving, with From and To and the reason. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `ConnectionCard.test.tsx`, `PeopleMachines.test.tsx`, `CrossSiteCard.test.tsx`, `SettingsPage.test.tsx`; `features/settings/DefaultBindingField.ported.test.tsx` (old StreamBindingField assertions) |  |
| 269 | Clearing and first-time setting the binding are confirmed too. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `ConnectionCard.test.tsx`, `PeopleMachines.test.tsx`, `CrossSiteCard.test.tsx`, `SettingsPage.test.tsx`; `features/settings/DefaultBindingField.ported.test.tsx` (old StreamBindingField assertions) |  |
| 270 | Stale key id warning on the binding. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `features/settings/DefaultBindingField.ported.test.tsx` (old StreamBindingField assertions) |  |
| 271 | Binding question: Escape and a press outside cancel; focus kept inside. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `features/settings/DefaultBindingField.ported.test.tsx` (old StreamBindingField assertions) |  |
| 272 | Pointer users can change the binding; the leaving press does not answer the question. [PR #70] [T] | Done | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts` | The question is a Radix dialog: the press that leaves the input lands on its overlay. Not unit-tested (jsdom does not model the overlay press). |
| 273 | The binding follows the saved value when it changes elsewhere, and shows it again if a save fails. [T] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `features/settings/DefaultBindingField.ported.test.tsx` (old StreamBindingField assertions) |  |
| 274 | State webhook: saved on leaving, trimmed, empty clears; a non-http(s) URL is refused with its message. | Done | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts` |  |
| 275 | This app's reachable address is shown with Copy in Settings, for Companion setup and phones; no `localhost` link is offered as if it worked elsewhere. [REDESIGN] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `ConnectionCard.test.tsx`, `PeopleMachines.test.tsx`, `CrossSiteCard.test.tsx`, `SettingsPage.test.tsx` |  |
| 276 | The same address is shown beside the fill links on Presets. [REDESIGN] | Done, tested | `features/presets/CompanionDetails.tsx`; `PresetsPage.test.tsx` | Companion's address and the phones' are shown apart when a Public base URL makes them differ (review of #85). |
| 277 | Phone push: topic, server (default ntfy.sh), public base URL; each saved on leaving. | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts` | Each field sends only itself (PATCH, #86), so a field whose read failed is never blanked (review of #85). Companion setup gives Companion its own address; the Public base URL is for phones only. Since the Settings page PR, the topic and server sit under Notifications and the Public base URL under Companion & phones, beside the other two addresses; old `#phone-push` links still land. |
| 278 | Companion address (admin): optional `http(s)` origin only, trimmed, empty clears, refused otherwise with a reason; readable by any session. [REDESIGN] | Done, tested | `pages/SettingsPage.tsx`, `features/settings/*`, `lib/settings.ts`; `ConnectionCard.test.tsx`, `PeopleMachines.test.tsx`, `CrossSiteCard.test.tsx`, `SettingsPage.test.tsx` |  |

## What's New and updates

| # | Item | Status | Where | Note |
|---|---|---|---|---|
| 279 | What's New opens from the version marker (running), from the update notice (offered), and once after a version change; never on a fresh install. [T] | Done, tested | `features/updates/WhatsNewDialog.tsx`, `lib/whatsNew.ts`, `AppSidebar.tsx`; `WhatsNewDialog.test.tsx`, `whatsNew.test.ts` |  |
| 280 | Plain notes split into paragraphs; structured notes with scope split out. [T] | Done, tested | `features/updates/WhatsNewDialog.tsx`, `lib/whatsNew.ts`, `AppSidebar.tsx`; `WhatsNewDialog.test.tsx`, `whatsNew.test.ts` |  |
| 281 | Empty: "No release notes shipped with this version." | Done, tested | `features/updates/WhatsNewDialog.tsx`, `lib/whatsNew.ts`, `AppSidebar.tsx`; `WhatsNewDialog.test.tsx`, `whatsNew.test.ts` |  |
| 282 | "Check for updates" only for the running build, where supported, with its four outcomes. | Done, tested | `features/updates/WhatsNewDialog.tsx`, `lib/whatsNew.ts`, `AppSidebar.tsx`; `WhatsNewDialog.test.tsx`, `whatsNew.test.ts` |  |
| 283 | Update downloading, ready and failed states; nothing for the other states. [T] | Done, tested | `UpdateNotice` in `features/notices/Notices.tsx`; `lib/whatsNew.test.ts` (`describeUpdate`), `UpdateNotice.test.tsx` |  |
| 284 | Install only on an explicit press, and asked first. [PR #71] | Done, tested | `UpdateNotice`; `UpdateNotice.test.tsx` (#71's assertions) |  |
| 285 | A user sees the update notice with "An admin can install it." and no install action. [PR #71] | Done, tested | `UpdateNotice`; `UpdateNotice.test.tsx` (#71's assertions) |  |
| 286 | Update errors are human sentences, mapped per error; "Request failed (409)" is never shown. [REDESIGN] | Done, tested | `lib/updateErrors.ts`; `updateErrors.test.ts` |  |
| 287 | Retry download runs a check. | Done | `UpdateNotice` in `features/notices/Notices.tsx` |  |
| 288 | "What's in it" when notes exist. | Done | `UpdateNotice` in `features/notices/Notices.tsx` |  |
| 289 | What's New is a named dialog with focus kept inside. [PR #70] | Done, tested | `features/updates/WhatsNewDialog.tsx`, `lib/whatsNew.ts`, `AppSidebar.tsx`; `WhatsNewDialog.test.tsx`, `whatsNew.test.ts` |  |

## Global notices

| # | Item | Status | Where | Note |
|---|---|---|---|---|
| 290 | Session expiring: today, tomorrow or in N days; "Stay signed in" renews without the password; the error shown next to the deadline. [T] | Done, tested | `features/notices/Notices.tsx`; `features/status/StatusShell.ported.test.tsx` (old SessionNotice, reconnect and RidingModeNotice assertions); `lib/session.test.ts` |  |
| 291 | Connection lost on auth error only; admin reconnect by mode; users told who can fix it. [T] | Done, tested | `features/notices/Notices.tsx`; `features/status/StatusShell.ported.test.tsx` (old SessionNotice, reconnect and RidingModeNotice assertions); `lib/session.test.ts` |  |
| 292 | A refresh token Google refuses raises the auth-error state, with "YouTube no longer accepts this app's sign-in — reconnect the channel in Settings. (Google: Token has been expired or revoked.)" [PR #77] | Done | `features/notices/Notices.tsx` |  |
| 293 | Can't reach YouTube on offline only; Windows and Linux steps; copy commands; Test again; never Reconnect. | Done | `features/notices/Notices.tsx` |  |
| 294 | Target conflict: glossary title, the server's note, broadcast ids (omitted when none), Re-check locked while running, announced as status. [T] | Changed | `TargetConflictNotice`; `BroadcastList.test.tsx` | Owner, checkpoint 1: broadcasts named by title (isolated) with the id small beside it; "Open Broadcasts" when the remedy is a delete. |
| 295 | The target-conflict notice includes the glossary remedy for its code, word for word. [REDESIGN] | Changed | `packages/shared/src/glossary.ts` | Owner, checkpoint 1: the MULTIPLE_UPCOMING remedy now points at this app's Broadcasts page, never Studio. Only the web reads the glossary text (grepped). |
| 296 | Riding: only when riding; canonical words; YouTube's verbatim evidence when given; status; nothing to press. [T] | Done, tested | `features/notices/Notices.tsx`; `features/status/StatusShell.ported.test.tsx` (old SessionNotice, reconnect and RidingModeNotice assertions); `lib/session.test.ts` |  |
| 297 | "Nothing will air" is part of the always-visible "If OBS starts" status, in the glossary's words. [PR #76] | Done | `features/notices/Notices.tsx` |  |
| 298 | It becomes an urgent warning when the state is "Nothing will air" and the operator is about to go live: video arriving on the key, a prepared start within 30 minutes or past, or a title waiting to land. [REDESIGN] | Done, tested | `nothingWillAirUrgent`; `lib/statusSummary.test.ts` |  |
| 299 | The urgent warning says starting OBS airs nothing, gives the remedy (Prepare here, or the prepare-and-go key), and says Studio is not the fix. [REDESIGN] | Done | `features/notices/Notices.tsx` |  |
| 300 | The urgent warning is announced once as an alert, cannot be dismissed while it holds, and returns to a status when it clears. [REDESIGN] | Done | `features/notices/Notices.tsx` |  |

## Setup, sign-in and invite

| # | Item | Status | Where | Note |
|---|---|---|---|---|
| 301 | Setup leads with one click when a bundled client exists; credentials folded away. [T] | Done, tested | `features/setup/*`, `features/auth/*`, `lib/setupFlow.ts`; `SetupScreen.test.tsx`, `SignInScreen.test.tsx`, `InviteScreen.test.tsx`, `setupFlow.test.ts` |  |
| 302 | The unverified-app screen is called expected. [T] | Done, tested | `features/setup/*`, `features/auth/*`, `lib/setupFlow.ts`; `SetupScreen.test.tsx`, `SignInScreen.test.tsx`, `InviteScreen.test.tsx`, `setupFlow.test.ts` |  |
| 303 | Own client: both halves required, trimmed; the redirect URI shown. [T] | Done, tested | `features/setup/*`, `features/auth/*`, `lib/setupFlow.ts`; `SetupScreen.test.tsx`, `SignInScreen.test.tsx`, `InviteScreen.test.tsx`, `setupFlow.test.ts` |  |
| 304 | Headless: three credentials required; secrets masked. [T] | Done, tested | `features/setup/*`, `features/auth/*`, `lib/setupFlow.ts`; `SetupScreen.test.tsx`, `SignInScreen.test.tsx`, `InviteScreen.test.tsx`, `setupFlow.test.ts` |  |
| 305 | Waits 15 s for the restart, and says so if the server never returns. [T] | Done, tested | `features/setup/*`, `features/auth/*`, `lib/setupFlow.ts`; `SetupScreen.test.tsx`, `SignInScreen.test.tsx`, `InviteScreen.test.tsx`, `setupFlow.test.ts` |  |
| 306 | Hosted: the browser goes to Google; a paste fallback; waits out the first-run restart; clears the result from the URL. [T] | Done, tested | `features/setup/*`, `features/auth/*`, `lib/setupFlow.ts`; `SetupScreen.test.tsx`, `SignInScreen.test.tsx`, `InviteScreen.test.tsx`, `setupFlow.test.ts` |  |
| 307 | Falls back to the manual form if the status probe fails. [T] | Done, tested | `features/setup/*`, `features/auth/*`, `lib/setupFlow.ts`; `SetupScreen.test.tsx`, `SignInScreen.test.tsx`, `InviteScreen.test.tsx`, `setupFlow.test.ts` | Works in `SetupScreen`, but the app never reaches it: spec 2.1 treats a failed probe as connected (item 3). |
| 308 | Setup pending says what is missing and who can fix it, and offers nothing that would be refused. [T] | Done, tested | `features/setup/*`, `features/auth/*`, `lib/setupFlow.ts`; `SetupScreen.test.tsx`, `SignInScreen.test.tsx`, `InviteScreen.test.tsx`, `setupFlow.test.ts` |  |
| 309 | Sign-in: cannot submit empty; trims the username; locks while running. [T] | Done, tested | `features/setup/*`, `features/auth/*`, `lib/setupFlow.ts`; `SetupScreen.test.tsx`, `SignInScreen.test.tsx`, `InviteScreen.test.tsx`, `setupFlow.test.ts` |  |
| 310 | Sign-in refusals shown verbatim (incorrect, rate limit); password cleared; stays on screen. [T] | Done, tested | `features/setup/*`, `features/auth/*`, `lib/setupFlow.ts`; `SetupScreen.test.tsx`, `SignInScreen.test.tsx`, `InviteScreen.test.tsx`, `setupFlow.test.ts` |  |
| 311 | Invite says what it grants before typing; Admin named as admin. [T] | Done, tested | `features/setup/*`, `features/auth/*`, `lib/setupFlow.ts`; `SetupScreen.test.tsx`, `SignInScreen.test.tsx`, `InviteScreen.test.tsx`, `setupFlow.test.ts` |  |
| 312 | A dead invite is a dead end with no inputs. [T] | Done, tested | `features/setup/*`, `features/auth/*`, `lib/setupFlow.ts`; `SetupScreen.test.tsx`, `SignInScreen.test.tsx`, `InviteScreen.test.tsx`, `setupFlow.test.ts` |  |
| 313 | Invite password must be at least 12 characters before submit. [T] | Done, tested | `features/setup/*`, `features/auth/*`, `lib/setupFlow.ts`; `SetupScreen.test.tsx`, `SignInScreen.test.tsx`, `InviteScreen.test.tsx`, `setupFlow.test.ts` |  |
| 314 | Invite refusals shown; password cleared; success signs in and leaves the address bar clean. [T] | Done, tested | `features/setup/*`, `features/auth/*`, `lib/setupFlow.ts`; `SetupScreen.test.tsx`, `SignInScreen.test.tsx`, `InviteScreen.test.tsx`, `setupFlow.test.ts` |  |

## Fill page

| # | Item | Status | Where | Note |
|---|---|---|---|---|
| 315 | Parses `preset` and `redirect`. [T] | Done, tested | `features/fill/FillPage.tsx`, `lib/fillReturn.ts`, shared `checkFillRedirect`; `FillPage.test.tsx` (all of #79's cases), `fillReturn.test.ts` |  |
| 316 | Redirects allowed only to: `redirect=companion` (the saved address), that exact origin, `localhost`, loopback or private IP literals, `*.local`, or a same-origin relative path; no DNS lookups. [REDESIGN] | Done, tested | `features/fill/FillPage.tsx`, `lib/fillReturn.ts`, shared `checkFillRedirect`; `FillPage.test.tsx` (all of #79's cases), `fillReturn.test.ts` | Plus #79's final rule: a one-word host name counts as local, `ai.` does not. |
| 317 | A refused redirect is not followed. The page says the preset was applied, names the address and points to Settings → Companion address. [REDESIGN] | Done, tested | `features/fill/FillPage.tsx`, `lib/fillReturn.ts`, shared `checkFillRedirect`; `FillPage.test.tsx` (all of #79's cases), `fillReturn.test.ts` | Every refusal names `COMPANION_ADDRESS_HELP` (shared), now "Settings → Companion address (/settings#companion-address)", and the page links there. The address request never delays the apply; after 3 s it gives up. |
| 318 | Behind sign-in, skipping the setup gate, and standing on its own. | Done, tested | `features/fill/FillPage.tsx`, `lib/fillReturn.ts`, shared `checkFillRedirect`; `FillPage.test.tsx` (all of #79's cases), `fillReturn.test.ts` |  |
| 319 | Unknown preset message naming the id. | Done, tested | `features/fill/FillPage.tsx`, `lib/fillReturn.ts`, shared `checkFillRedirect`; `FillPage.test.tsx` (all of #79's cases), `fillReturn.test.ts` |  |
| 320 | Preset without variables applies once, guarded against reload. | Changed | `features/fill/FillPage.tsx`, `lib/fillReturn.ts`, shared `checkFillRedirect`; `FillPage.test.tsx` (all of #79's cases), `fillReturn.test.ts`; `features/fill/FillPage.test.tsx` | Applied once, guarded against reload. A public preset asks first (the page has no live contact to vouch), the page names the broadcast it will update and sends its id, and with no broadcast it applies nothing (recheck of #85, item 3). The link is marked applied just before sending, so a reload with the question open asks again. After a refusal because the target changed, Apply is held until the page can name the new broadcast. |
| 321 | On success, redirect ("Returning to Companion…") or show applied. | Changed | `features/fill/FillPage.tsx`, `lib/fillReturn.ts`, shared `checkFillRedirect`; `FillPage.test.tsx` (all of #79's cases), `fillReturn.test.ts` | #79 final: "Returning to Companion…" only for the shorthand or the saved address, else "Returning to <host>…". The view leads with Applied and the title. "Checking where to return…" while the verdict is pending. |
| 322 | Preset with variables uses the fill step; Cancel goes to the dashboard. | Done, tested | `features/fill/FillPage.tsx`, `lib/fillReturn.ts`, shared `checkFillRedirect`; `FillPage.test.tsx` (all of #79's cases), `fillReturn.test.ts` |  |
| 323 | Failure stays on the page with the error and "Open dashboard". | Done, tested | `features/fill/FillPage.tsx`, `lib/fillReturn.ts`, shared `checkFillRedirect`; `FillPage.test.tsx` (all of #79's cases), `fillReturn.test.ts` |  |
| 324 | The phase is announced as status. | Done, tested | `features/fill/FillPage.tsx`, `lib/fillReturn.ts`, shared `checkFillRedirect`; `FillPage.test.tsx` (all of #79's cases), `fillReturn.test.ts` |  |

## Date and time input

| # | Item | Status | Where | Note |
|---|---|---|---|---|
| 325 | Weekday-first day and a separate time; the value only when both are set. [T] | Done, tested | `components/date-time-field.tsx`, `lib/dateTimeField.ts`; `date-time-field.test.tsx`, `dateTimeField.test.ts` |  |
| 326 | Choosing a day keeps the time; retyping the time keeps the day. [T] | Done, tested | `components/date-time-field.tsx`, `lib/dateTimeField.ts`; `date-time-field.test.tsx`, `dateTimeField.test.ts` |  |
| 327 | Past days can be chosen, and are called past. [T] | Done, tested | `components/date-time-field.tsx`, `lib/dateTimeField.ts`; `date-time-field.test.tsx`, `dateTimeField.test.ts` |  |
| 328 | "That start has already gone by.", "Add a start time.", or "Your own clock — {zone}." [T] | Done, tested | `components/date-time-field.tsx`, `lib/dateTimeField.ts`; `date-time-field.test.tsx`, `dateTimeField.test.ts` |  |
| 329 | Escape closes the calendar only and returns focus. [T] | Done, tested | `components/date-time-field.tsx`, `lib/dateTimeField.ts`; `date-time-field.test.tsx`, `dateTimeField.test.ts` |  |
| 330 | Arrow keys move through the grid. [T] | Done, tested | `components/date-time-field.tsx`, `lib/dateTimeField.ts`; `date-time-field.test.tsx`, `dateTimeField.test.ts` |  |
| 331 | Pressing the chosen day again closes the calendar. [T] | Done, tested | `components/date-time-field.tsx`, `lib/dateTimeField.ts`; `date-time-field.test.tsx`, `dateTimeField.test.ts` |  |
| 332 | The browsed month stays while the time is edited. [T] | Done, tested | `components/date-time-field.tsx`, `lib/dateTimeField.ts`; `date-time-field.test.tsx`, `dateTimeField.test.ts` |  |
| 333 | Locked while busy; clears when the parent clears. [T] | Done, tested | `components/date-time-field.tsx`, `lib/dateTimeField.ts`; `date-time-field.test.tsx`, `dateTimeField.test.ts` |  |

## Cross-cutting

| # | Item | Status | Where | Note |
|---|---|---|---|---|
| 334 | Every copy action works over plain HTTP, and says when it failed with the text on screen. [PR #70] | Done | `lib/clipboard.ts`, every copy button |  |
| 335 | All Arabic-capable text takes its direction from content, per line where multi-line. [PR #70] | Done | `Bidi`, `dir="auto"`, `bidi-lines` |  |
| 336 | Every unavailable action says why. | Done | reasons by `aria-describedby` and tooltips |  |
| 337 | No assets from third-party hosts. [T] | Done, tested | local @fontsource; `lib/fonts.test.ts` |  |
| 338 | No operator copy contains raw API words. [T] | Done, tested | `lib/flash.ts` (network faults in words); `lib/flash.test.ts` |  |
| 339 | "Refresh from YouTube" and "Refresh list" stay distinct. [T] | Done | separate controls and words | Two buttons with different labels in different cards (Status, What will air); not unit-tested. |
| 340 | Placeholders only on first load; announced once; reduced motion respected. | Done | skeletons `aria-hidden`; reduced-motion rule in `index.css` |  |
| 341 | Every dialog is named, keeps focus inside, closes on Escape and restores focus. [PR #70] | Done | Radix Dialog / AlertDialog everywhere |  |
| 342 | The README says Companion needs no key on an install without accounts, and that keys come from Settings → Machines on a hosted install with accounts. [REDESIGN] (fixed in this PR) | Out of scope | README (fixed in PR #78) |  |
