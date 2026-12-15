# Dashboard functional specification

This spec is the brief for rebuilding the dashboard UI from scratch. It covers what the dashboard
must let people know, decide and do, and what the system tells them. On purpose, it says nothing
about how anything looks.

- First written 2026-12-06 against `main` at `b584055`. Revised 2026-12-07 against `main` at
  `d97f627`, which adds PRs #68, #69, #70 and #76 (PRD-18, "Go live without Studio"). Behaviour from
  two still-open PRs, #71 and #77, is included and marked.
- The designer works from this document alone. Every feature in today's dashboard is here. Section 11
  is the parity checklist the redesign is checked against.
- Besides parity, the redesign must fix some current behaviour. Those requirements are marked
  **[REDESIGN]** and collected in section 12.

---

## 0. How to read this

**Scope.** The browser bundle in `packages/web`:
- the dashboard pages;
- the sign-in, invite, first-time setup and setup-pending screens;
- the `/fill` page.

The dashboard links to the following, but they are out of scope. They must stay reachable from it:
- the operator guide at `/guide`;
- the API console at `/docs`;
- the Companion module;
- the desktop tray.

**No visual content.** Nothing here sets layout, position, grouping on screen, colour, type, imagery,
motion or component kind. Words like *warning*, *confirmation*, *notice*, *message*, *explanation*
or *action* say what the person must be told, asked or able to do. They do not name a widget.

**Copy.** Quoted text is today's wording.
- **(exact)** marks text that must stay word for word. Such text carries safety meaning, is shared
  with Companion and the guide through `@app/shared`, or is asserted by a test.
- Other quoted text may be reworded, as long as its meaning and every fact in it survive.
- A few strings describe today's presentation, for example "greyed default". Reword those to fit
  the new design.
- `{braces}` mark values filled in at runtime.

**Markers.**
- **[PR #68]**, **[PR #69]**, **[PR #70]**, **[PR #76]**: merged into `main` since the first draft.
  The marker only records where the behaviour came from. It is current behaviour.
- **[PR #71]**, **[PR #77]**: still open. Build their behaviour; they are expected to merge.
- **[REDESIGN]**: required behaviour that differs from today's dashboard. Build it as written,
  instead of copying today's behaviour. All of them are collected in section 12.
- **[T]** in the checklist: a current web test asserts this behaviour. Section 10.3 maps tests to
  areas.

**Words used here.**
| Word | Meaning |
|---|---|
| Operator | Whoever is running the show at the dashboard. |
| Broadcast | One YouTube live event. Single-use: it is completed after it airs. |
| Ingestion key (key, stream) | A YouTube live-stream resource, the key OBS pushes video to. It lasts across many broadcasts. |
| Default binding | The ingestion key named in Settings as the one OBS pushes to. It is the pivot of "what will air". |
| Bound | A broadcast is bound when it is attached to an ingestion key. |
| Auto-start | YouTube starts the broadcast when video arrives on its bound key. |
| Target | The broadcast the next metadata write lands on. |
| Pin | The operator's explicit choice of target. |
| Preset | A saved title, description, privacy, category and key bundle. One Companion key applies it. |
| Template variable | A `{name}` placeholder in a preset title or description, filled in when the preset is applied. |
| Prepared, app-created | A broadcast this app inserted. The app keeps an ownership record of it. |
| Riding | YouTube refuses to let this channel create broadcasts through the API. |
| Quota units | YouTube's daily API budget: 10,000 units, reset at midnight Pacific time. |
| Pushed state | The live state the server sends to every open dashboard (section 2.3). |

---

## 1. Users and context

### 1.1 Who uses it, and when

The dashboard supervises one YouTube channel's live shows, a recurring evening programme. The main
control during a show is a Stream Deck running Bitfocus Companion with this app's module. The
dashboard is where things are set up, and where the operator checks what a press will do.

There are two moments with different needs (issues 062 and 069):

- **The afternoon.** At a keyboard, with no hurry. The operator writes presets, prepares tonight's
  broadcast, fixes a title, moves a start time, clears out old broadcasts, and manages people and
  machine keys.
- **Show time, "22:58".** Two minutes before air the operator must see, without changing pages:
  - what will air;
  - whether video is arriving;
  - where a press will land;
  - what the audience sees.

  Destructive controls must not be in the way. This is why the Live page shows broadcasts
  read-only, and why editing and deleting live on a separate Broadcasts page.

Mistakes are public and immediate:
- A wrong title, or a broadcast that is public by accident, is seen by the audience.
- A stream into nothing is a missed show.

So the dashboard states facts in words rather than leaving them to be inferred. No single slip may
create, publish or delete anything.

Operators are volunteers, not engineers.
- Explanations name the cause and the remedy in plain words. The canonical copy is in
  `packages/shared/src/glossary.ts`.
- Raw API words (`noData`, `lifeCycleStatus`, `streamStatus`) must never reach operator copy. A
  test asserts this.

### 1.2 Deployments

| | Desktop (Windows app) | LAN server | Hosted |
|---|---|---|---|
| How it is reached | The app's own window, at `http://localhost:<port>`, or from other PCs on the LAN | `http://<pc-address>:8080` from any PC or phone on the network | `https://<public origin>` behind a proxy or tunnel |
| Accounts | None | None | Admin and user accounts. Companion machines use device keys. |
| Sign-in | None | None | Required |
| Connecting YouTube | In-app: the system browser opens Google, and the request waits for the answer | Paste credentials, or environment variables | Redirect: the browser goes to Google and comes back |
| Updates | Yes, through the desktop updater | No | No |

- **Plain HTTP is the normal case.** Every machine except the one running the server reaches the
  page over plain HTTP, so it is not a secure context. The Clipboard API and other secure-only
  browser features are missing there. Every copy action must:
  - work there, through a fallback;
  - say when it failed, and put the text on screen to copy by hand. **[PR #70]**
- **No third-party hosts.** The desktop build has no guaranteed network. Every asset, fonts
  included, ships with the app. `lib/fonts.test.ts` asserts this today; give the new design an
  equivalent test.
- **Phones.**
  - Operators open the dashboard, and above all the fill page, on phones over the LAN.
  - A phone push (ntfy) opens the fill page in a new browser tab every time (PRD-17). The fill
    page must therefore stand on its own, and be usable one-handed in a hurry.
- **Arabic mixed with Latin.**
  - Preset titles and descriptions, and broadcast titles, are often Arabic. Sometimes there is one
    Arabic line and one English line.
  - Wherever such text is shown or typed, its direction comes from the content. Where the text
    spans lines, each line takes its own direction. **[PR #70]**
  - **Isolated titles in server sentences. [PR #76]** When the server builds an English sentence
    around a title or key name, it wraps that name in Unicode isolates: U+2068 FIRST STRONG ISOLATE
    before, U+2069 POP DIRECTIONAL ISOLATE after, inside the quotes (`“⁨{title}⁩”`). An Arabic
    title then keeps the quotes and punctuation around it on the correct side. This applies to:
    - the broadcast list's verdict and reason sentences;
    - the target conflict note;
    - prepare-and-go answers;
    - edit and delete messages;
    - fill-request log lines and the ntfy notification title.

    The helper is `isolate()` in `packages/shared/src/bidi.ts`. The dashboard must show these
    sentences as they arrive, never stripping or escaping the isolate characters.
  - **[REDESIGN]** Sentences the dashboard builds itself around a title must use the same
    `isolate()`: the pin disagreement, the deleted-target aftermath, the delete question and
    warning, and messages such as `Applied “{title}” to YouTube`. Today the web's own sentences do
    not isolate.
  - The app's own wording is English, left to right.
  - Preset button labels exist because Arabic titles render as boxes on Companion buttons.
- **The desktop shell.**
  - Electron loads the dashboard from localhost. It supplies the app version, the update status
    and the in-app Google sign-in.
  - Installing an update restarts the app, and Companion loses its connection for a few seconds.
  - The tray offers the same install, with its own "not mid-stream" question.
- **Hosted.** Adds the sign-in, invites, roles, device keys, the audit log and the redirect-based
  YouTube connect. `PUBLIC_ORIGIN` is the public address.

### 1.3 Roles and permissions

The server enforces every permission. The dashboard only hides what a role cannot use. A user must
never see admin controls, not even for an instant while the dashboard is still asking who they are.

| Capability | No accounts (desktop, LAN) | Admin | User |
|---|---|---|---|
| Sign in | not asked | yes | yes |
| Run the show: see, apply and export presets, on-air actions, target, prepare, edit, delete broadcasts, signal check, audience view | yes | yes | yes |
| Create, edit, duplicate, delete and import presets | yes | yes | no. Sees the library with no New, Edit, Duplicate or Delete, Import disabled, and "Only an admin can change presets." The server refuses the write (403 `FORBIDDEN`, same words), and refuses a device key too. |
| See app defaults, state webhook, phone push | yes | yes | yes |
| Change app defaults, state webhook, phone push (the Public base URL included) | yes | yes | no. Sees the values read-only with "Only an admin can change this." The server refuses the save (403 `FORBIDDEN`), and refuses a device key too. |
| See connection status | yes | yes | yes |
| Connect, reconnect, disconnect YouTube, paste credentials | yes | yes | no. Told "Only an admin can change the YouTube connection." |
| First-time setup | yes | yes | no. Sees "setup pending" instead. |
| Reconnect from the "connection lost" notice | yes | yes | no. Told an admin must reconnect. |
| People and invites | not offered (no accounts) | yes | not offered |
| Machine keys and the key requirement | not offered (no accounts) | yes | not offered |
| Audit log | not offered (no accounts) | yes | not offered |
| Cross-site protection switch **[PR #71]** | yes | yes | not offered |
| Install an update **[PR #71]** | yes | yes | no. Sees the update notice with "An admin can install it.", and no install action. |
| API on/off switch | yes | yes | yes |

**Device keys** belong to Companion machines. They are not dashboard users. A device key may call
the show-running routes and is refused on every admin route.

---

## 2. App-level states and transitions

### 2.1 Boot gates, in order

The same bundle serves every path. On load, the first gate that applies wins:

1. **Invite link** (`/invite?token=…`). The invite screen (4.21). It comes before everything,
   sign-in included, because the person following an invite has no account yet. On success the URL
   is replaced with `/` (so the spent token leaves the address bar) and the page reloads.
2. **Starting.** "Starting…" shows until two probes have both answered: who am I (`GET
   /api/auth/me`) and is the channel connected (`GET /api/setup/status`).
   - If who-am-I fails, the dashboard treats the deployment as one without sign-in.
   - If the setup probe fails, it assumes the channel is connected and lets the dashboard report
     the error.
3. **Sign-in required.** The sign-in screen (4.20) shows when:
   - the deployment requires sign-in and nobody is signed in; or
   - any guarded request answered "not signed in" (401) at any time, at boot or mid-session (see
     2.2).

   A lost session outranks the "Starting" wait. After signing in, the page reloads.
4. **Fill link** (`/fill?preset=…&redirect=…`). The fill page (section 6). It sits behind sign-in,
   but skips the setup gate.
5. **Channel not connected.**
   - Someone who can administer (an admin, or anyone on an install without accounts) gets
     first-time setup (4.18). When setup completes, the dashboard appears.
   - A user gets "setup pending" (4.19).
6. **The dashboard.** The page list, the persistent status summary (section 3), the global notices
   (section 5) and the page for the current path. Unknown paths go to Live, replacing the bad URL.
   A newly opened page starts at its beginning; back and forward restore the previous scroll
   position.

### 2.2 Session lost mid-session

- Any 401 from a non-`/api/auth/` route brings back the sign-in screen, wherever the operator was.
  Without this, every part of the dashboard and the live state would fail silently, and the only way back would be
  a reload the operator has to think of.
- Sessions:
  - expire after 30 days idle;
  - end 90 days after creation, however active they have been;
  - are announced 7 days before that 90-day cap (5.8).
- Sign-in attempts are limited to 5 per 15 minutes.
- Signing out tells the server (`POST /api/auth/logout`), then reloads.

### 2.3 How live state reaches the dashboard

**Pushed state** carries everything that changes during a show: status, health, quota, undo, the
API switch, the fill request, target conflict, pin, target, ingestion, eligibility, prepared and
`air` ("if OBS starts", **[PR #76]**). The server computes `air` on every background refresh from
the broadcast lists it already reads, so it costs no extra YouTube call.

- **Seed.** On load, one immediate read (`GET /api/dashboard/state`), so the status summary is not
  blank while the stream connects.
- **Live channel.** A WebSocket at `/api/dashboard/ws`, carrying `{event:"state", state}`.
  - The server sends only real changes, deduplicated.
  - It forces a resend every 25 s as a heartbeat.
- **Fallback 1.** If the socket closes, Server-Sent Events from `/api/dashboard/stream`, with a ping
  every 25 s.
- **Fallback 2.** If the event stream errors, a read of `GET /api/dashboard/state` every 5 s.
- **Server side.** The server polls YouTube in the background about every 60 s
  (`REFRESH_INTERVAL_SECONDS`). While a title is waiting to land (the "armed" latch), it probes
  every 10 s, for at most 30 minutes.

Other reads:

| What | When | YouTube cost |
|---|---|---|
| App info: version, update status, notes | On load, then every 60 s | none |
| Activity feed | Every 4 s, only while the Activity page is open | none |
| Presets, defaults, webhook, phone push | Once, on load | none |
| Categories, ingestion keys | Once, on load | 1 unit each (keys: 1 per page; the server caches them for 30 s) |
| Broadcast list | Once per browser session; again only on "Refresh list" | about 3 units |
| Made-here record | When the Schedule page opens, and after a create or delete | none |
| Signal check | Only on "Check now" | 1 unit |
| Broadcast edit form | On opening Edit | 1 unit, or 2 when the category has to be read from the video **[PR #68]** |

**Server unreachable. Today:**
- There is no dedicated state. When the server stops answering, the dashboard keeps showing the
  last state it received, as if it were current.
- The only clue is the "Cache updated {time}" line going stale. Actions fail with "Request failed
  ({status})" or a network error.

**[REDESIGN] Server unreachable or stale. Required:**
- **Never present old state as current.** When the dashboard cannot be sure the state on screen is
  live, it says so plainly, on every page, as long as the condition lasts.
- **Two conditions**, told apart:
  - *Lost the server*: the last attempt to reach it failed. That is a closed socket and a failed
    event stream, or a failed fallback read, or a request failing with a network error.
  - *Stale*: the transport looks open but no state has arrived for longer than 60 s, which is two
    25-second heartbeats plus margin. Over the WebSocket the server re-sends the full state every
    25 s even when nothing changed, so silence beyond that means the picture may be old.
- **What the operator is told:**
  - that the dashboard has lost contact with the app (not with YouTube; that is health "Offline",
    5.3, a different fault);
  - when the state on screen was last received, as a time and an age;
  - that what is shown, including on-air state, "If OBS starts" and the target, may be out of
    date;
  - that Companion keys may also be affected, because Companion uses the same server.
- **While lost or stale:**
  - every readout that comes from pushed state is marked as possibly out of date;
  - actions stay available, because a request may still get through, but their outcome comes from
    the server's answer and never from the last known state.
- **Recovery** is automatic: the dashboard keeps retrying in the background (WebSocket, then event
  stream, then a 5 s read). The condition clears on the first fresh state. "Refresh from YouTube"
  is not the fix and must not be offered as one.
- **Announced** as an alert when it starts and as a status when it clears.
- **Support needed.**
  - Client: track when the last state arrived, and whether the last transport attempt failed.
  - Over the WebSocket and the 5 s read, no server change is needed.
  - The event-stream fallback sends only a comment ping (`: ping`) every 25 s, which a page cannot
    observe, and sends state events only when something changes. While on that fallback, either:
    - the client reads `GET /api/dashboard/state` whenever 60 s pass with no state event, and
      treats a failed read as "lost"; or
    - the server sends a named heartbeat event, a small change to `routes/stream.ts`.

### 2.4 Conditions inside the dashboard

| Condition | Comes from | What changes for the operator | Where |
|---|---|---|---|
| Waiting for the first state | No pushed state yet | The API switch defaults to on (it never shows "Paused" on load) and is locked. The status summary says "Awaiting first refresh…". The broadcast list and signal readout say "Waiting for the connection…". | 3.2 |
| API paused | `apiEnabled` false | Nothing calls YouTube. Every YouTube-spending action is unavailable with a reason. Lists explain they are not being read. | 3.2, 4.x |
| No target | `status.noTarget` | Nothing is on air and nothing is upcoming. Toggle privacy and Ad-hoc update **[PR #70]** are unavailable. The status says where to go. | 3.2, 4.14 |
| On air or idle | `status.isLive` | The on-air indication is perceivable from every page. Edits go to the live broadcast whatever is pinned. A live broadcast cannot be picked or deleted. | 3, 4.2 |
| Busy | `busy` | "Processing". Actions that write wait. Undo and Toggle privacy are unavailable. | 3.2 |
| Lost the server, or stale **[REDESIGN]** | Client-side: transport failed, or no state for 60 s | A plain statement that what is shown may be out of date, with when it was last received. | 2.3 |
| Health: Healthy, Degraded, Offline, Auth error | `health` | Degraded: explanation only. Offline: "can't reach YouTube" guidance. Auth error: "connection lost" notice. A refresh token Google no longer accepts now counts as auth error **[PR #77]**. | 3.2, 5.2, 5.3 |
| Riding, unknown or driving | `liveEligibility.mode` | Riding: creating and editing broadcasts are unavailable, with a notice naming YouTube as the refuser. Unknown is **not** riding. | 5.5 |
| Target conflict | `targetConflict` | A notice naming the conflict, the broadcasts involved and a re-check. | 5.4 |
| If OBS starts **[PR #76]** | `air.state`: on-air, will-air, contested, nothing or unknown | An always-visible readout of what starting OBS would air. It becomes an urgent warning when the state is "Nothing will air" and the operator is about to go live. | 3.2, 5.6 |
| Not made here (Studio leftover) **[PR #76]** | `air.leftovers`, and `leftover` on list entries | A count in the status summary, and a flag with an explanation on each such broadcast, with manual delete. | 3.2, 4.2, 5.7 |
| Update | App info `update.status` | Downloading, ready to install, or download failed. | 5.9 |
| Session expiring | Session within 7 days of its cap | A notice with a renew action. | 5.8 |
| Fill request | `fillRequest` | Every open dashboard opens the fill step for that preset once. | 4.12, 6 |

---

## 3. The page list and the persistent status summary

### 3.1 The page list

Six pages, each reachable by URL and by the page list. The current page is indicated. The page list
is a navigation landmark named "Dashboard sections". Each entry has a one-line hint:

| Page | Path | Hint |
|---|---|---|
| Live | `/` | "What is airing, what is arriving, and what the audience sees" |
| Presets | `/presets` | "The one-press updates a Companion key fires" |
| Schedule | `/schedule` | "Make and schedule the broadcast that airs later" |
| Broadcasts | `/broadcasts` | "Every broadcast on the channel, and what can be done to it" |
| Activity | `/activity` | "Every action this app has taken, newest first" |
| Settings | `/settings` | "Connection, people, defaults and notifications" |

- The Live entry carries the on-air indication, so going on air is noticed from any page.
- Live counts as current only on Live itself, not on every path under `/`.

### 3.2 The persistent status summary

This is available on every dashboard page. It holds:

- **Identity.**
  - Product name "Broadcast Control", with the line "Companion → YouTube Live".
  - A link, "Operator manual & Companion setup", that opens `/guide` in a new tab.
- **API switch.** A two-state on/off control labelled "YouTube API".
  - On: "Live", with the note "Actions and background polling active".
  - Off: "Paused", with the note "No calls sent — quota untouched".
  - Accessible name: "Pause YouTube API" while on, "Enable YouTube API" while off.
  - Locked until the first state arrives, and shown as on meanwhile.
  - Flipping it (`PUT /api/dashboard/service {enabled}`) shows the change at once and rolls back if
    the server refuses.
  - Messages: "YouTube API enabled" or "YouTube API paused — no quota in use".
- **On-air state.**
  - "On Air" with short form "LIVE", or "Idle" with short form "IDLE". **(exact)**, from
    `describeBroadcastState`.
  - Under it, one of:
    - with no target, "No broadcast — create or go live on YouTube";
    - otherwise the cached title (direction from content **[PR #70]**);
    - with nothing cached, "No metadata cached yet".
  - The on-air signal is reserved for being on air. Nothing else, such as "Connected", may use
    it. **[PR #70]**
- **If OBS starts [PR #76].** The answer to "if OBS starts now, what airs?", from pushed `air`.
  - It is always present once state has arrived.
  - It shows the label from `AIR_GLOSSARY` **(exact)**. The meaning **(exact)** is available on
    request; today it shows on hover.
  - When the answer is one broadcast (on air or will air), its title is in `air.title`.
  - When broadcasts not made by this app sit on the key, it adds "· {n} not made here" (see
    5.7).

  | State | Label | Meaning |
  |---|---|---|
  | on-air | "On air" | "A broadcast on the encoder's key is live now." |
  | will-air | "Will air" | "One broadcast is attached to the encoder's key with auto-start on, so starting OBS airs it." |
  | contested | "Two could air" | "More than one broadcast is attached to the encoder's key with auto-start on. YouTube, not this app, decides which one airs. Delete the ones you are not using." |
  | nothing | "Nothing will air" | "No broadcast is attached to the encoder's key with auto-start on, so starting OBS now airs nothing. YouTube receives the stream but has no broadcast to put it on. Prepare one first." |
  | unknown | "Not known" | "The app cannot tell what would air: no default ingestion key is set, or it has not read the channel yet." |

  - **One of ours airs first** (QA of #121, UX 2). When several broadcasts are on the key with
    auto-start on, but the soonest is one this app made and starts strictly before the others (a
    preset press's broadcast beside a later one), the readout is "Will air" with that one, and says
    as information: "“{first}” airs first when OBS starts; “{later}” stays for later." The
    Broadcasts list marks only that one, says the later ones stay for later, and its verdict reads
    the same. A tie, or a soonest this app did not make, stays "Two could air". This follows
    YouTube airing the soonest on a shared key (owner's observation, 2026-12-10).
  - "Not known" must never read as "Nothing will air". "Two could air" and "Nothing will air" are
    warnings; "Nothing will air" is the most serious of the five.
  - **Waiting for go-live** (the latch) says where the title is and what happens next, true for a
    broadcast a press created too (QA of #121, UX 4): "“{title}” ({privacy}) is on “{broadcast}”."
    (or "on the broadcast waiting to air"), then "If YouTube airs a different broadcast on
    “{key}” instead, the app puts this title on that one too." With no key known: "… is on the
    broadcast it was written to." and "That broadcast is not on a stream key, so no other
    broadcast gets this title when one goes live."
  - How it escalates to an urgent warning: 5.6.
- **Target.** Today one of:
  - "None" (no target);
  - "Live broadcast" (on air, whatever is pinned);
  - the pin's label, or its id if it has no label (pinned);
  - "Chosen automatically".

  **[REDESIGN]** Show the pushed `target` readout instead (`TARGET_STATE_GLOSSARY`, **exact**):
  - its label, plus its meaning on request;
  - `target.title` when a broadcast is named.

  "Best guess" and "Not known yet" must be told apart. "Not known yet" must carry its advice to wait
  before pressing anything that writes. The five states:

  | State | Label | Meaning |
  |---|---|---|
  | live | "On air" | "A broadcast is airing, so the target is not in doubt — the encoder feeds exactly one broadcast and edits land on it." |
  | pinned | "Pinned" | "Nothing is on air, and you pinned the broadcast edits land on — so the target is your answer, not a guess." |
  | guessed | "Best guess" | "Nothing is on air and nothing is pinned, so edits land on the upcoming broadcast the app ranked highest — which may not be the one you start. Pin the right one on the Broadcasts page to be sure." |
  | unknown | "Not known yet" | "The app has not read the channel since it started, so where a press would land is not known yet. It settles on the next refresh — wait for it before pressing anything that writes." |
  | none | "No broadcast" | "There is nothing on air and nothing upcoming, so there is nothing to edit." |

  The old "Channel default" (`legacy`) state was removed by **[PR #68]**.
- **Prepared [REDESIGN].** Show the pushed `prepared` readout (`PREPARED_GLOSSARY`, **exact**). It
  says whether this app has a broadcast ready for the show ahead:
  - its label, plus its meaning and remedy on request;
  - the title, start time and watch link when there is one.

  | State | Label | Remedy |
  |---|---|---|
  | prepared | "Prepared and bound" | "Nothing to do — start the encoder when it is time." |
  | unbound | "Prepared, not bound" | "Bind the key to it in YouTube Studio, or delete it and prepare again. Do not prepare a second one on top: that puts two links in the world." |
  | none | "Nothing prepared" | "Prepare one, or carry on without: this app can still ride along with a broadcast made in YouTube Studio." |
- **Privacy.** The cached privacy, or "—".
- **Health.** The glossary label **(exact)**: "Healthy", "Degraded", "Offline" or "Auth error".
  - The operator can expand the label to read its meaning **(exact)**:
    - Healthy: "Reaching YouTube normally — actions and background polling are working."
    - Degraded: "A recent call failed and the app is retrying. This usually clears on the next
      poll."
    - Offline: "Can't reach YouTube at the network layer — a firewall, DNS, or dropped internet,
      not a sign-in problem."
    - Auth error: "The saved YouTube sign-in stopped working. No retry will fix it — reconnect to
      resume actions and status."
  - Offline adds a way to "See firewall steps" (5.3). Auth error adds "Reconnect YouTube" (5.2).
  - The server's own `healthMessage` is shown when present.
- **Pipeline.** "Processing" while busy, otherwise "Ready".
- **Quota.** Used and limit, e.g. "1,234 / 10,000", with three levels:
  - normal below 75 %;
  - warning from 75 %;
  - critical from 90 %, "before the 403 rather than after it".

  It never divides by a zero limit and never reads above 100 %.
- **Refresh from YouTube** **(exact label, `ACTION_GLOSSARY.refreshState`)**.
  - Re-reads the title, status and privacy from YouTube (`POST /api/dashboard/action/refresh`) and
    applies the returned state.
  - While running: "Refreshing…", and the action is locked against a second press.
  - Unavailable while paused, with the reason "Turn the YouTube API on to refresh"; the server
    refuses it then too (`SERVICE_DISABLED`), since a refresh is YouTube reads. Otherwise its
    hint is "Re-fetch the current title, status and privacy live from YouTube".
  - Message: "Session refreshed from YouTube".
  - Distinct from "Refresh list" (4.2). The two refreshes must never be merged or share a name
    (PRD-07 §5).
- **Freshness.** "Cache updated {time}", or "Awaiting first refresh…".
- **API console.** A link that opens `/docs`.
- **Account.** When signed in: the account name and "Sign out". Absent on an install without
  accounts.
- **Version.** "v{version}", with the hint "What's new in this version". It opens What's New for
  the running build (4.17). Absent when the host reports no version.

---

## 4. Screens and tasks

### 4.1 Live (`/`)

**Purpose.** The page watched during the show. It answers four questions: what will air, where do
edits land, is video arriving, and what does the audience see. Its broadcast list is read-only, but
the target can still be picked from it (picking is not destructive).

Contents, in reading order:
1. The broadcast list, read-only, headed "What will air" (4.2).
2. The on-air actions (4.14), with the note "These write straight to the broadcast above, without a
   preset. Undo reverts the last change this app made."
3. Signal in (4.8).
4. Audience view (4.9), once state has arrived.

### 4.2 The broadcast list (shared by Live and Broadcasts)

One component and one fetch serve both pages, so the two can never disagree about which broadcast
wins (issue 069).

**Source.** `GET /api/dashboard/broadcasts`, about 3 quota units.
- Read once per browser session, not once per page visit. Moving between Live and Broadcasts costs
  nothing.
- Never polled. Refreshed only by "Refresh list" (shown as "Reading…" while running).
- The cost is stated: "{n} quota units". Issue 057: "so nobody puts it on a timer unknowingly".
- Nothing is read while the API is paused, and nothing before the dashboard knows whether it is
  paused.
- After a create, a retire or a delete elsewhere, the session copy is dropped, so the next list
  shown re-reads the channel. **[PR #70]** Before #70, "Find it on Broadcasts" showed a list
  without the broadcast just made.

**States.**
- First read in flight: a placeholder that announces "Reading the channel…" once.
- Unknown API state: "Waiting for the connection…"
- Paused: "The YouTube API is paused, so the broadcast list is not being read. Resume it to see
  {which broadcast will air | the channel's broadcasts}." Then one of:
  - `Actions will target “{pin label or id}” once you resume.`
  - "Nothing is pinned, so actions will choose automatically once you resume."
- Read failed: the error. Any broadcasts already shown stay.
- Empty: "No upcoming or live broadcasts on the channel." Today it continues, on Broadcasts,
  "Prepare one on the Schedule page, or go live." and on Live, "Schedule one in YouTube Studio, or
  go live."
  - **[REDESIGN]** On both pages the empty list points to Prepare in this app, with a way to reach
    the Schedule page. It must never send the operator to YouTube Studio. PRD-18's Test 4 found that
    opening Studio's Stream tab puts last week's title and visibility on the key.
  - One exception: in riding mode, where this app cannot create broadcasts, Studio is the only
    remedy (5.5).

**The verdict** comes first, in plain words. It is the server's sentence **(exact, from
`willAir.ts`)**, with a tone of "will air" or "warning". The warning tone applies when broadcasts
are contested, when the encoder's key is unknown or dangling, or when nothing will air.

Every title and key name inside these sentences arrives wrapped in Unicode isolates
**[PR #76]** (1.2). The listing also carries the same `air` snapshot as the status summary.

The cases:

- Several live: "{n} broadcasts are on air at once — “A”, “B”. Only one of them is the one your
  encoder is feeding, and the app cannot tell which. End the others in YouTube Studio."
- One live: "“{title}” will air. On air now — this is what viewers are watching."
- One live, plus an upcoming one on another key: "“{live}” is on air now, on a different ingestion
  key. Starting the encoder also airs “{upcoming}”, which is attached to “{key}” with auto-start
  on." There is also a plural form.
- No keys: "This channel has no ingestion keys, so there is nothing for an encoder to push to.
  Create a stream in YouTube Studio (Go live → Stream), then set it as the default in Settings."
- Dangling default: "The default ingestion key in Settings (“{id}”) is not one of this channel's
  {n} keys — it was deleted or belongs to another channel — so the app cannot say which broadcast
  will air. Pick the key the encoder pushes to in Settings."
- Unknown key: "This channel has {n} ingestion keys and none is set as the default, so the app
  cannot say which broadcast will air. Set the default stream in Settings to the key OBS pushes
  to."
- Unknown key, when the keys were not read **[PR #76]**: "No default ingestion key is set, so the
  app cannot say which broadcast will air. Set the default stream in Settings to the key OBS pushes
  to."
- Several contenders: "{n} broadcasts are attached to “{key}” with auto-start on. The encoder can
  only feed one, and YouTube — not this app — decides which. Delete the ones you are not using."
- **Nothing will air [PR #76]:** "Nothing will air. No upcoming broadcast is both attached to
  “{key}” and set to auto-start, so starting the encoder airs nothing: YouTube receives the stream
  but has no broadcast to put it on. Prepare one first."
  - The old wording claimed YouTube would create a broadcast of its own. Test 4 showed it does not.
  - The same fact is always visible, without a list read, through "If OBS starts" (3.2, 5.6).
- One winner: "“{title}” will air. {reason}"

When the encoder's key is known only because it is the channel's only key, the list adds:
`Read against “{title}”, the channel's only ingestion key.`

**Where actions land.** Exactly one sentence, never two. It is either the disagreement warning or
the on-air sentence:
- On air, with no disagreement: "You are on air. Edits go to the live broadcast until it ends,
  whatever is targeted here."
- The pin is no longer listed: `Actions target “{pin}”, which is no longer on the channel. Pick a
  row below, or choose automatically.`
- Live elsewhere: `Actions target “{pin}”, but “{live}” is on air — edits go to the live broadcast
  until it ends, not to “{pin}”.` ("are" for several.)
- Another broadcast will air: `Actions target “{pin}”, but “{other}” is what will air. Editing
  “{pin}” will not change what viewers see.`
- No sentence when the pin and the airing broadcast agree.
- "Pick a row below" and "Pick another row" (above and in the aftermath below) describe today's
  presentation. Reword them to fit the new one.

**Picking the target.** A single-choice group named "Broadcast to target". It is always present,
even when the list is empty or the read failed, so there is always a way back to automatic.
- First choice: "Choose automatically", described as "Edits whichever broadcast is closest to going
  live.", with the hint "Let the app rank the waiting broadcasts and edit the one closest to going
  live". It is chosen whenever nothing is pinned.
- Then one choice per broadcast. Each shows:
  - the title (direction from content **[PR #70]**);
  - markers: "Target" (pinned), and one of "On air", "Will air" or "Competing";
  - "Not made here" **[PR #76]** on a Studio leftover (below), on Live and Broadcasts alike;
  - the facts the verdict is made from:
    - when: "Starts about now · {stamp}", "In {n} min · {stamp}", "In {n} h · {stamp}", "Due
      {n} ago · {stamp}" or "No start time". Minutes are used below 90 minutes;
    - the bound key's name, or "No ingestion key";
    - "Auto-start on" or "Auto-start off";
    - "Public", "Unlisted", "Private" or "Privacy unknown";
  - the broadcast's reason sentence, from the server **(exact)**. For example:
    - "Not attached to any ingestion key, so no encoder can feed it."
    - "Attached to the encoder's key, but auto-start is off — it waits for someone to press Go
      live."
    - "Waiting — the encoder is already feeding the broadcast on air."
  - the broadcast id.
- A live broadcast cannot be picked: "On air — actions edit the live broadcast whatever is
  targeted".
- Picking sends `PUT /api/dashboard/target {id, label}`, or `null` for automatic. The state is then
  refreshed; the list is not re-read.
  - The choice shown comes from pushed state (`targetPin`), not local memory.
  - If the write fails, the list stays and the reason is shown.
- No picking while the API is paused.
- Not offered: no place in the dashboard creates a broadcast as a side effect of picking.

**Management actions (Broadcasts page only).** Each broadcast offers:
- **Copy link.** Copies `https://www.youtube.com/watch?v={id}`.
  - "Copied" shows on that broadcast only, for 2.5 s.
  - When the clipboard cannot be reached: "Could not reach the clipboard — here is the link, copy it
    by hand: {url}".
- **Edit** (4.4). Unavailable in riding mode: "YouTube will not let this channel change broadcasts
  right now".
- **Delete** (4.5). Never offered for a broadcast that is on air or has aired. That covers
  lifecycle live, liveStarting, testing, testStarting and complete (`AIRED_LIFECYCLE_STATES`).
  "That is a recording, not a leftover." Delete is offered on broadcasts this app did not create,
  because a human is deciding.
- In riding mode the list says once: "YouTube will not let this channel change broadcasts, so
  editing is off. Make the change in YouTube Studio and this app will follow it."
- After deleting the pinned broadcast: `“{title}” was the target, so actions now choose
  automatically. Pick another row if that is not what you want.` The list says this rather than
  quietly choosing a different broadcast.
- After any delete, the list is re-read, because removing one can change what will air.
- A refused delete keeps the broadcast listed, with the reason.

**"Not made here": Studio leftovers [PR #76].**
- **What counts.** An upcoming broadcast bound to the encoder's key that has no ownership record
  (the entry's `leftover` is true). In Test 4, opening YouTube Studio's Stream tab made one, public
  and with auto-start on.
- **How it is flagged.** The broadcast is marked **"Not made here" (exact)**, on Live and on
  Broadcasts. The explanation **(exact)** is available on request:

  > "On the key OBS pushes to, and this app did not make it. Usually YouTube Studio made it when its
  > Stream tab was opened. If it starts on its own it can air instead of yours. Delete it here if it
  > is not tonight's show."
- **Removing it.** On Broadcasts, the existing Delete (4.5) removes it, after the usual
  confirmation. That confirmation already says "This app did not create this broadcast, so it
  cannot say where its link has been."
- **Never automatic.** The app never deletes a broadcast it did not create.
- The count of leftovers also appears in the status summary ("· {n} not made here", 3.2) and in
  Companion (7).

### 4.3 Broadcasts (`/broadcasts`)

**Purpose.** The channel's broadcasts, and the one place they are acted on. It is opened
deliberately, before the show, to fix a title, move a start time or clear out something that should
not be there.

Contents: the broadcast list in management mode (4.2), headed "Broadcasts". It has the same verdict
and the same evidence as Live, plus Copy link, Edit and Delete on each broadcast.

### 4.4 Edit a broadcast

**Purpose.** Change any broadcast on the channel without opening YouTube Studio (issue 070). That
includes broadcasts made in Studio.

**Opening.** It reads the broadcast (`GET /api/dashboard/broadcasts/{id}/edit`, 2 units).
- While reading: "Reading this broadcast…".
- If the read fails, the error replaces the form.

**Part 1: "What viewers see".**
- Title (direction from content **[PR #70]**).
- Description (direction from content **[PR #70]**).
- Starts and Ends (date-and-time input, 4.22), with the hint "Moving the start time can change
  which broadcast airs. The list re-reads when you save."
- Privacy: public, unlisted or private.
- Category, with a blank choice "— as YouTube has it —".

**Part 2: "How it runs".** Seven yes/no settings:
- "Start when the encoder starts";
- "Stop when the encoder stops";
- "Record from the start";
- "Let viewers rewind (DVR)";
- "Accept closed captions";
- "Allow embedding on other sites";
- "Preview in Studio before it airs".

Plus "Ingestion key", with a blank choice "— as YouTube has it —".

**Locking.** YouTube will not change a broadcast's setup once an encoder has bound to it. Part 2 is
then locked, and each locked control names the reason, rather than just being unavailable. Lock
reasons **(exact, `setupLock` in `@app/shared`)**:
- Live or starting: "It is on air. YouTube will not change how a broadcast is set up while it is
  airing."
- Testing or test starting: "The encoder is bound and previewing, so YouTube has already committed
  the setup. Stop the encoder to change it."
- Complete or revoked: "It has finished, so its setup is part of the recording now."
- Unknown states stay open.

**Cost before the press**, from `describeEditCost` **(exact)**:
- With nothing changed: "Nothing has changed yet."
- Otherwise **[PR #68]**: "Costs {n} of the day's 10,000 quota units — read the broadcast, write it
  back whole[ with the category][, rebind the key][ (51 more if YouTube needs the category set on
  the video instead)]."
  - YouTube charges 1 unit per live-broadcast or live-stream call: 1 read, 1 write, 1 rebind.
  - The category travels in the same broadcast write. The 51-unit video read and write is only the
    fallback, used when YouTube does not take the category on the broadcast.

**Saving.** "Save changes" ("Saving…").
- Unavailable until something has changed.
- Sends only what changed (`PATCH /api/dashboard/broadcasts/{id}`):
  - Times are compared at minute precision, so a half-minute rounding is not mistaken for an edit.
  - A cleared category or key is never sent.
- On success: re-read the broadcast list and close.
- On failure: show the error, re-read the list and re-read the form, because the calls before the
  failure may already have landed. The server's message names them ("Already saved: …").
- Server refusals: "That edit changes nothing, so there is nothing to write."; and `“{title}”
  cannot have {fields} changed. {lock reason}`.

**Leaving.** "Cancel", Escape, or a press outside the form closes it without saving. If the
calendar is open, Escape closes only the calendar and keeps the form.

### 4.5 Delete a broadcast

The same confirmation serves the Broadcasts list and the made-here list. It is built by
`deleteConfirmation` in `@app/shared`.

- **The question:** `Delete “{title}” from YouTube?`, with the watch link presented as the link
  that will stop working.
- **The warning (exact)** depends on who created the broadcast:
  - This app, private: "Its link stops working: {url}"
  - This app, not private: "Its link stops working for anyone who already has it: {url}"
  - Not this app: "This app did not create this broadcast, so it cannot say where its link has been.
    The link stops working: {url}"
  - Always followed by: " This cannot be undone — the broadcast is gone from the channel."
- **Choices.**
  - "Keep it" has focus when the question opens.
  - "Delete from YouTube" sends `DELETE /api/dashboard/broadcasts/{id}` with `{confirm: true}`.
    While it runs: "Deleting…".
  - Escape or a press outside means keep it.
- **Cost.** 1 read + 1 delete = 2 units **[PR #68]**. The confirmation does not state it.
- **Server refusals (exact):**
  - Aired: `“{title}” has been on air, so it is a recording now. Delete it in YouTube Studio if that
    is really what you want.`
  - Not on the channel: `Broadcast {id} is not on this channel, so there is nothing here to delete.`
  - Already removed: `“{title}” has already been removed from YouTube.`
  - Without `confirm`: a refusal that carries the confirmation text. Another caller can still put
    the question to a person.
- **Side effects.**
  - If the deleted broadcast was pinned, the pin is cleared, and the dashboard says so (4.2).
  - An app-created broadcast stays in the made-here record as removed: "Deleted by hand from the
    dashboard."

### 4.6 Schedule: prepare a broadcast (`/schedule`)

**Purpose.** Create tonight's broadcast ahead of time:
- with its real title already on it;
- bound to the key OBS already holds;
- with a link that can be shared the moment it exists.

It is the afternoon's job, done once, at a keyboard (issue 062).

**Safety rules (exact intent):**
- Creating a broadcast is only ever an explicit press of an action made for that purpose:
  - this page's create action;
  - Companion's "Prepare" or "Prepare and go" key (4.6.1);
  - a preset press when nothing will air (owner's decision, 2026-12-13; below).

  Nothing else creates one as a side effect: not picking a target, not an ad-hoc update, not any
  other Companion key.
- Preparing never creates an ingestion key. It binds to an existing one.
- A new broadcast opens on **public** unless a preset says otherwise. An untouched control must not
  put a service out unlisted (issue 074).
- The operator is told before the press that the broadcast starts and ends with the encoder.

**Opening text** depends on the state:
- Riding: "YouTube will not let this channel create broadcasts, so there is nothing to prepare
  here. Make the broadcast in YouTube Studio and this app will follow it." Today no form is
  offered.
  - **[REDESIGN]** In riding mode, show the whole form with every input and the create action
    present but unavailable, as issue 061 asked ("disabled, not merely hidden").
  - Each unavailable control references the riding reason above, so it is read with the control.
  - The operator can still see what preparing would involve and what it would cost. Nothing can be
    submitted.
  - The current test "offers no creation controls in riding mode" must be replaced by one that
    asserts the controls are present and unavailable.
- Paused: "The YouTube API is paused. Resume it to create a broadcast."
- Otherwise: "Creates the broadcast now, with tonight's title already on it, bound to the key OBS
  already holds. The link is shareable the moment it exists."

**Inputs.**
- **From preset.** A blank choice "— one-off, title below —". Hint: "The preset's title and
  description are written at creation." (with a preset) or "Or type a title for a broadcast that is
  not one of the usual ones." (without).
- **Title.** Example text "Friday service". With a preset chosen, it cannot be typed in. It shows
  the title as it will actually be created, with variables resolved, never the raw `{placeholder}`.
  Direction from content **[PR #70]**.
- **One input per template variable** in the chosen preset.
  - Example text: the variable's default, or "required", or "leave blank for fallback".
  - A required variable left empty is marked invalid.
  - The inputs reset when the preset changes.
- **Starts.** The date-and-time input (4.22). Required.
- **Privacy.** Public, unlisted or private.
  - Defaults to **Privacy for new broadcasts** in Settings (4.16.6), which is public unless the
    owner changed it; public until Settings are read. An untouched privacy with no preset follows
    the setting when it is read or changes.
  - Follows the chosen preset's privacy, and goes back to the Settings default when the preset is
    cleared, only while the operator has not chosen a privacy here. A privacy they chose stays.
  - Hint: "From the preset." while it is the untouched preset value, "{Public|Unlisted|Private} by
    default (Settings)." while it is the untouched Settings default, "Chosen for this broadcast."
    once chosen here.
  - Public, wherever it came from, asks before creating.
- **Category.** A blank choice "— the preset's, then the app default —".
- **Ingestion key.** The same blank choice, with the hint "The key OBS already holds. Preparing
  never makes a new one." "The key OBS uses." only when the key is the app default; a key chosen
  here that is not says "Chosen for this broadcast."

**Before the press.**
- Terms **(exact)**: "It starts when OBS starts, and ends when OBS stops. Nothing else has to be
  pressed."
- Cost, from `describePrepareCost` **(exact)** **[PR #68]**:
  - "Costs 2 of the day's 10,000 quota units — create and bind."; or
  - "Costs 2 of the day's 10,000 quota units — create and bind, with the category set at create (51
    more if YouTube needs it set on the video instead)."
  - The category counts whether it was chosen here, inherited from the preset, or inherited from
    the app default.

**Create.** "Create broadcast" ("Creating…"). It is available only when all of these hold:
- the API is on;
- the channel is not riding;
- nothing is in flight;
- the start is a valid date and time;
- the title is not empty;
- no required variable is missing.

The request is `POST /api/dashboard/broadcasts/prepare`. It carries:
- `presetId`, or the `title` for a one-off;
- the non-blank variables;
- `privacyStatus`;
- `streamId`, if one was chosen;
- `category`, if one was chosen;
- `scheduledStartTime`.

The server:
- first removes its own stale leftovers (the sweep, below);
- inserts the broadcast with auto-start and auto-stop on and "made for kids" off, and with monitor
  stream off **[PR #68]**;
- binds the key;
- sets the category, at insert **[PR #68]**, or by a separate video write as the fallback.

**On success, "Share this".**
- The title (direction from content **[PR #70]**).
- The watch link, with "Copy link" ("Copied" on that link only). When the clipboard fails, the link
  is put on screen to copy by hand **[PR #70]**. Before #70 the copy failed silently over plain
  HTTP.
- Then either:
  - a partial-preparation warning (below), which replaces the details; or
  - the details: Starts; Privacy ("as YouTube left it"); Key (the bound key's name).
- Then "Find it on Broadcasts to change or remove it.", linking to Broadcasts.
- The made-here record is re-read and the state refreshed.
- **[PR #70]** The form is spent:
  - Title, start time and variables clear, so a second press cannot make a second public broadcast
    under the same title.
  - Preset, privacy, category and key stay, because the next broadcast usually repeats them.

**Partial preparation warnings (exact).**
- Binding failed: "The broadcast exists, but the ingestion key could not be bound to it (…). Bind
  it in YouTube Studio, or delete it and try again — do not press create a second time, that makes
  a duplicate."
- Category failed: "The broadcast is created and bound, but its category could not be set (…). Set
  it in YouTube Studio — everything else is ready."

**Refusals (exact, from the server).**
- `“{x}” is not a date and time YouTube can schedule against.`
- "A broadcast needs a title before it is created."
- "No stream key to use. Set one on the preset or in Settings." (`routes/broadcasts.ts`; the code
  is the truth here, QA 2026-12-10 SCH-03. Preparing never creates a key, because OBS already
  holds one.)
- "Unresolved template variables: …"
- An unknown preset.
- YouTube refused creation for eligibility: the app records riding mode (5.5).
- **Channel full:** "YouTube will not create another broadcast — the channel already holds as many
  live and scheduled ones as it allows. Delete the broadcasts you are not going to use, then try
  again." This one offers **"Clear old broadcasts"** ("Clearing…"), which calls `POST
  /api/dashboard/broadcasts/retire`:
  - It removes only app-created broadcasts that never went to air and whose start time passed
    more than 12 hours ago. Each is recorded with the reason "Created here, never went to air, and
    its start time has passed."
  - If nothing qualified: "Nothing here was old enough to remove. The broadcasts filling the channel
    were not made by this app — delete them in YouTube Studio."

**Privacy fallback on the server.** The request's privacy, then the preset's, then public.

#### 4.6.1 Prepare and go (Companion's key; no dashboard control) **[PR #76]**

`POST /api/dashboard/broadcasts/prepare-and-go`, behind the same session-or-device-key guard as
Prepare. One Companion press that makes sure a broadcast of ours is bound to the key with
auto-start on, and answers whether OBS may start. **It never starts OBS.** The dashboard offers no
control for it today. What it does matters to the dashboard: it changes what the list, "If OBS
starts" and the made-here record show, and its answers appear in Activity.

- **Input.** The same as Prepare: preset, privacy, key, category and variables. The start time is
  optional and defaults to now. The key comes from the request, then the preset, then the app
  default. With none: "No ingestion key to go live on — set one on the preset or as the app
  default."
- **Paused.** Refused with SERVICE_DISABLED.
- **Decision** (pure `decideGo` in `packages/server/src/youtube/goLive.ts`), in this order:
  1. **Already on air** on the key: ready, nothing done. `“{title}” is already on air.`
  2. **A public leftover** (not made here) on the key with auto-start on, when neither the button
     nor its preset asked for public: **refused** **(exact)**: `Not going live: “{title}” is
     public, starts on its own, and is attached to the same key, and this app did not make it.
     YouTube decides which broadcast on a key airs, so starting OBS could put it on air publicly.
     Delete it on the Broadcasts page or make it private in Studio, then press again.`
  3. **Reuse before create.** These are reused:
     - an app-created broadcast standing on the key with auto-start on;
     - one made in the last 10 minutes that YouTube's list does not show yet, or shows before it
       shows the bind.

     Answer: `Going live on “{title}”, prepared earlier. Starting OBS airs it.`
     - If a reused broadcast has become public on YouTube although it was prepared otherwise, and
       the press did not ask for public: **refused** **(exact)**: `Not going live: “{title}” is
       public on YouTube, but it was prepared as {privacy} and this press did not ask for public.
       Change it back on the Broadcasts page, or choose public on the button, then press again.`
     - **Two or more of ours** on the key with auto-start on, after the far-off ones are set aside:
       the setting **Two or more prepared broadcasts on one key** (4.16.6, `sharedKeyPolicy`,
       `judgeContest`) decides.
       - *Use the soonest* (default): reuse the one with the earliest scheduled start, and add
         **(exact)**: ` It is the soonest of {n} broadcasts this app prepared on this key
         ({start}). “{title}” ({start}) also waits on this key and will start on its own when OBS
         starts after this one ends.` (for three or more: ` Also waiting on this key, in order:
         “{title}” ({start}), …. Each will start on its own at a later OBS start, after the one
         before it ends.`). The answer is logged to Activity as a warning. Only while every one of
         them is within 3 hours of its start; otherwise it refuses as under *Refuse*.
       - Under *Use the soonest* it still **refuses**, naming them, when going ahead could air the
         wrong broadcast or a public one nobody asked for:
         (a) the first by start is more than 90 minutes past it and never aired (a 7:00 left on the
         key beside the 10:00 prayer): it may still be what YouTube airs **(exact)**: `Not going
         live: “{title}” (starts {start}) is more than 90 minutes past its start and never went
         live, but it is still attached to the same key and starts on its own when OBS does. It
         starts sooner than the rest, so starting OBS could air it instead. On the Broadcasts page,
         delete it, or edit it and untick Start when the encoder starts. Then press again.` (plural
         wording for two or more);
         (b) **any** of them is public and the press did not ask for public, the soonest or not
         **(exact start)**: `Not going live: {n} broadcasts this app prepared are attached to the
         same key, and each starts on its own when OBS does: …. “{title}” (starts {start}) is
         public, and this press did not ask for public, so starting OBS could put it on air
         publicly.`;
         (c) the press names another of them, by its start (to the minute) or else its preset
         **(exact start)**: `Not going live: this press is for “{title}” (starts {start}), but
         “{soonest}” (starts {start}) is attached to the same key, starts on its own when OBS does,
         and starts sooner, so starting OBS would air it instead.` The owner's observation, not
         documented YouTube behaviour: Studio flags every broadcast sharing the key except the one
         that goes live next, the next in time.
       - *Refuse*: refused, naming each with its start, as before the setting.
       - The public refusals above and the set-aside of far-off ones apply under both.
       - The target agrees: under *Use the soonest* the target's ranking (`orderForAir`, the same-slot window of 4.16.6) puts
         the broadcasts on one key in start order too, leaving out one more than 90 minutes
         overdue. So the broadcast the press goes ahead with is the target, the Prepared readout's
         and the one a Companion edit lands on (a lecture 20 minutes late beside a prayer due in
         10: the lecture, everywhere), and where the target is a broadcast after a stale one the
         press refuses (a). Under *Refuse* the target keeps plain closeness and the press never
         goes ahead.
       - Under either policy a broadcast set aside (auto-start off) ranks behind its key's
         broadcasts with auto-start on, whatever its start, in the target, the Prepared readout
         and the off-air public-press check alike: the readout and the check read the auto-start
         facts of the last upcoming list (the cache's `autoStartOff`; a press reads its own fresh
         list). So once the operator unticks the one a refusal named, all of them move to the
         broadcast the press goes ahead with.
     - **A broadcast this app did not make starts first on the key** (*Use the soonest* only): one
       with auto-start on, bound to the key, starting before the broadcast the press would reuse,
       wake or make (now, or the press's start), and not more than 90 minutes past its start. The
       target ranks it first, so the press **refuses** rather than air it under our press
       **(exact)**: `Not going live: “{title}” (starts {start}), not made by this app, starts first
       on this key and would air when OBS starts. Delete it on the Broadcasts page, or edit it
       there and untick Start when the encoder starts, then press again.` (riding mode: in YouTube
       Studio). Under *Refuse* such a broadcast is named in the ready answer, as before.
     - **What a press names** (resolved once, for the contest, the reuse, a fresh record and the
       wake): the one of ours on the key with the press's start, to the minute, among those with
       auto-start on, those set aside (auto-start off) and fresh records; else, with a preset, one
       made from it among those within 3 hours of their start, either way: auto-start on first,
       then set aside in the target's order, then fresh records. A far-off one is never named by
       its preset (next week's, made early from the same weekly preset, or last week's never
       aired). A start that matches none names nothing, and the preset decides.
     - **The press names another of ours** (either policy, riding mode too, on reuse or a fresh
       record): the named one is set aside, or a fresh record the list does not show yet, and one
       or more others of ours on the key have auto-start on. Going ahead would air one of those,
       so it is **refused** (`named-set-aside`). First come the refusals the named one itself would
       meet once woken (public, not made here first), so the advice holds on the next press.
       **(exact, one other, outside riding mode)**: `Not going live: this press is for “{named}”
       (starts {start}), which is set aside on this key with its auto-start off (or: which this
       app made moments ago and YouTube's list does not show yet), but “{other}” (starts {start})
       is attached to the same key with its auto-start on, so starting OBS would (fresh: could)
       air it instead. If this press is for “{named}” (starts {start}): on the Broadcasts page,
       edit “{other}” (starts {start}) and untick Start when the encoder starts (its link stays
       the same, and a press within 3 hours of its start turns it back on), then press again. If
       “{other}” (starts {start}) is what should air, press for it instead: its start time or its
       preset.` With two or more others: `… “{a}” (starts …) and “{b}” (starts …) are attached to
       the same key with their auto-start on, so starting OBS would air one of them instead. …
       edit each of …`, and the one to press for is the soonest. Riding mode: `in YouTube Studio
       under Content (Live tab), untick auto-start on “{other}” (starts {start}), then press
       again`. Following the advice, the next press wakes (or, fresh, uses) the named one. A press
       that names nothing, or names the one it would go ahead on, goes ahead as before.
     - **Wake.** One of ours on the key with auto-start off is woken (auto-start turned back on)
       when nothing of ours there has auto-start on: the one the press names, and no other (named
       by its start, to the minute, whatever its distance, as one with auto-start on named by its
       start is never set aside); for a press that names none, nothing if it has a preset, else
       the target's pick among those within 3 hours of their start.
     - **A public broadcast this press did not ask for** (either policy), on reuse, a fresh record
       or a wake:
       - the press sent a Privacy of its own that is not public, whatever its preset: **refused**
         **(exact start)**: `Not going live: “{title}” is public and starts on its own when OBS
         starts on this key, but this press asked for {privacy}.` (on a wake: `… is public and set
         aside on this key, and this press would turn its auto-start back on, but the press asked
         for {privacy}.`);
       - the press names a preset other than the one it was prepared from and did not ask for
         public: **refused** **(exact start)**: `Not going live: “{title}” is public and is the
         broadcast on this key, but it was prepared from the preset “{preset}” (or: without a
         preset), and this press is for the preset “{preset}”, which did not ask for public.` A
         press that names no preset, or names the one it was prepared from, reuses it as before.
  4. **A recent unbound one** (made in the last 10 minutes, key not attached): **refused** rather
     than making a second link **(exact)**: `Not going live: “{title}”, made a few minutes ago, is
     not attached to the key. Pressing again would make a second one. Delete it on the Broadcasts
     page, or attach its key there, then press again.`
  5. **Otherwise create** from the preset, through the same path as Prepare (sweep first, record
     written the moment the insert returns).
     - Before inserting, a press that would create a **public** broadcast nobody asked for is
       **refused** **(exact)**: "Not going live: this press would create a public broadcast, and
       neither the button nor its preset chose public. Choose a privacy on the button, then press
       again." A privacy left blank takes the preset's, else **Privacy for new broadcasts** in
       Settings (4.16.6); a public that comes only from that setting does not count as asking.
     - Created and bound: `Prepared “{title}” and attached it to the key. Starting OBS airs it.`,
       plus any smaller warning such as a category that did not land.
     - Created but not bound: **failed**, `Not going live: {reason}`.
     - YouTube refusal: **failed**. An eligibility refusal also records riding mode.
- **Never public by accident.** Public counts as asked only when the button or its preset chose
  public.
- **Never two.**
  - A second press while the first is working joins it and gets the same answer.
  - A double press can never reach a second insert.
- **Other leftovers.** A ready answer adds **(exact)**: ` Also on this key, starting on its own:
  “{title}” ({privacy}), …. YouTube decides which one airs. Delete it on the Broadcasts page to be
  sure.`
  - This is not a refusal: a private or unlisted leftover would air the wrong title, but nothing
    public by accident.
- **Answers.** Every answer carries `go: {state, message, reused, broadcast, leftovers}`:
  - `ready` (200);
  - `refused` (409, or 400 for a request that could never work);
  - `failed` (502, or 409 for a channel-side refusal).

  Each answer is logged to Activity as "Prepare and go: …", "Prepare and go refused: …" or
  "Prepare and go failed: …".
- **Starting OBS** is Companion's next step. The documented recipe (owner's choice (a), issue 083)
  is a sequential Action Group:
  1. *Prepare and go*;
  2. **Logic: If**, condition the internal *Variable: Check value* `$(ytmeta:go_state)` = `ready`
     (not the module's feedback, which the module cannot confirm has reached Companion);
  3. **OBS: Start Streaming**.

  No OBS credentials are held by this app.
- All titles in these messages are isolated (1.2).

### 4.7 Made here (the prepared record)

Shown on Schedule, under the form. Source: `GET /api/dashboard/broadcasts/prepared`. It is free: an
ownership record, not a YouTube read. Newest first.

- First read in flight: announces "Reading what this app has made…".
- Read failed: "Could not read what this app has made. The form still works; reload to try again."
- Empty: nothing at all.
- Each entry shows:
  - the title (direction from content **[PR #70]**);
  - a status, one of:
    - for a removed broadcast, its reason ("Removed from YouTube." by default, or the specific
      reason);
    - "Aired {stamp}";
    - the scheduled start;
    - "no start time".
- Actions:
  - "Copy link", unless removed.
  - "Delete", unless removed or aired. It uses the same confirmation as 4.5.
- Removed entries stay listed as a record.
- The broadcast just made appears here too.

### 4.8 Signal in

**Purpose.** Answers "is the encoder's video reaching YouTube on the key?" (issue 059). That is a
different question from health (can the app reach YouTube) and from the audience view (what viewers
see).

**Source.** Pushed `ingestion`. The server re-reads it with each refresh, about once a minute, while
a broadcast is live, and while a title is waiting to land for at most the first 30 minutes (the fast
window, `isFastWindow`). Otherwise it spends nothing.
- "Check now" (`GET /api/dashboard/ingestion`) has the hint "Asks YouTube what it is seeing on the
  default ingestion key — 1 quota unit."
- When a pushed reading and an on-demand reading disagree, the newer one wins.

**States.**
- Unknown API state: "Waiting for the connection…"
- Paused: "The YouTube API is switched off, so nothing is being read. Turn it back on in the rail
  to check the signal." ("in the rail" refers to today's presentation; reword it.)
- Nothing read yet: "Nothing read yet. This fills itself in while a broadcast is live or a title is
  waiting to land — check now for an answer before then." This is an invitation, not a loading
  state.
- First check in flight: a placeholder. Later checks keep the current reading.
- Unavailable: the server's explanation replaces any stale reading. For example: "No default
  ingestion key is set, so there is no key to ask YouTube about. Pick the key OBS pushes to in
  Settings."
- Error: the message.
- A reading, made of:
  - the label and meaning **(exact, `INGESTION_GLOSSARY`)**;
  - the remedy, except when receiving;
  - YouTube's own list of issues when video arrives badly;
  - "{key} · read {just now | N minutes ago | N hours ago}".

  | Label | Meaning | Remedy |
  |---|---|---|
  | "Receiving video" | "YouTube is getting the encoder's video on this key right now." | "Nothing to do — the encoder is through." |
  | "Arriving with problems" | "Video is reaching YouTube on this key, but YouTube is unhappy with it — bitrate, frame rate or a dropped connection." | "Check the encoder's bitrate and network before the show; viewers may see buffering." |
  | "Nothing arriving" | "YouTube is seeing no video on this key — the encoder is not pushing, or is pushing somewhere else." | "Start the encoder, and check it is pushing to this key rather than another one." |
  | "Not known" | "YouTube has not said what it is seeing on this key — nothing has been read yet, or it answered with something this app does not recognise." | "Re-check, and if it persists open YouTube Studio for the authoritative answer." |

  The first three must be told apart at a glance, not only by reading the sentence.
- Always stated: "Checking costs 1 quota unit. The app re-reads this on its own about once a minute
  while a broadcast is live, and for the first 30 minutes while a title is waiting to land;
  otherwise it spends nothing."

### 4.9 Audience view

**Purpose.** Lets the operator check the show is out and looks right, as viewers see it (issue 065).
Logic in `lib/watch.ts` (`describeWatch`).

- Not on air: "Nothing is on air. Once the show starts, the audience's view can be played here." No
  player.
- On air, id not yet known: "The show is on air, but the app does not have the broadcast's id yet,
  so it cannot open the audience's view. It will appear at the next refresh." It must not call the
  channel idle.
- Private: "This broadcast is private, and YouTube does not allow private video to be embedded.
  Studio can play it." Offers "Open in YouTube Studio"
  (`https://studio.youtube.com/video/{id}/livestreaming`).
- Privacy not known: "The privacy of the broadcast on air is not known yet, so it is not embedded.
  Studio can play it either way." Also offers Studio.
- Public or unlisted: "Play the audience's view".
  - The player loads only on this press, and plays from it.
  - While playing: "Open on YouTube" and "Stop playing".
  - The player is dropped when the broadcast ends.
- Caveats, stated next to the play action before and during play, but not on the Studio branch
  **(exact)**:
  - "This is the audience's view, seconds to a minute behind. It answers whether the show is out and
    looks right — not whether the audio just cut. Signal in, above, answers that." ("above" refers to
    today's order; reword it if needed.)
  - "Not on the encoder machine. Playing here costs the machine running OBS bandwidth and CPU, and
    the show's audio plays over itself."

### 4.10 Presets (`/presets`)

**Purpose.** The library of one-press updates, each mapped to a Companion key.

**Who changes it** (owner's decision, 2026-12-10). Creating, editing, duplicating, deleting and
importing presets is an admin's, or anyone's on an install without accounts. A user sees every
preset and still runs the show with them: "Apply now", the fill step, "Companion setup" and
"Export" work as they do for an admin. "New preset", "Edit" and the "More" menu (Duplicate,
Delete) are not shown, "Import" is disabled with "Only an admin can change presets." under it, and
the library says **(exact)** "Only an admin can change presets." The empty library says "Ask an
admin to create one." instead of inviting a new preset, and a paused-API notice leaves off
"Editing still works." The server refuses a user's or a device key's `POST`, `PUT` or `DELETE`
under `/api/dashboard/presets` (import included, in either mode) with 403 `FORBIDDEN` ("Only an
admin can change presets."). `GET /api/dashboard/presets` and `GET /api/dashboard/presets/export`
stay open to any session and to device keys, and applying a preset is an action route
(`/api/action/preset`, `/api/dashboard/action/preset`, the fill request, prepare), open to both
roles.

**Library actions.**
- "Export" ("Download all presets as a JSON backup"). Unavailable when there are no presets.
  - Downloads `presets-YYYY-MM-DD.json`.
  - Message: "Exported {n} preset(s)".
- "Import" ("Restore or clone presets from a JSON file"). Accepts a JSON file shaped `{presets:
  [...]}` or a bare array.
  - Anything else: "File has no presets array".
  - If presets already exist, the operator is asked how to import. Today this is one OK/Cancel
    question: "Replace all {n} existing presets?\n\nOK = replace (restore backup, keeps IDs)\nCancel
    = merge (append copies with new IDs)". There is no way to back out, and cancelling imports
    anyway.
  - **[REDESIGN]** The question offers three separate, equally explicit answers:
    - **Replace**: replace all {n} existing presets with the file's, keeping the file's ids (a
      restore from backup).
    - **Merge**: add the file's presets as copies with new ids, keeping the existing ones.
    - **Cancel**: import nothing and change nothing.

    Each answer names what will happen and how many presets it affects. Dismissing the question
    (Escape, a press outside) means Cancel, never Merge. Nothing is sent to the server until Replace
    or Merge is chosen.
  - Message: "Imported {n} preset(s) ({mode})". Cancel shows no message, or says nothing was
    imported.
- "New preset" opens the preset editor (4.11).

**States.**
- First read: announces "Reading the presets…".
- Failed: "Could not read the presets. Reload the page to try again — nothing has been lost."
- Empty: "No presets yet. Create one to map it to a Stream Deck button."

**Each preset shows:**
- the title and description, each with direction from content, and per line for the description
  **[PR #70]**;
- the privacy;
- the category, either its own ("cat {id}") or inherited ("cat · default: {label | none}"), with
  an explanation;
- the key binding: its own ("stream · override"), inherited ("stream · default:
  {label | none}"), or **"Keep the broadcast's key"** (owner's decision, 2026-12-11);
- the **fill URL** `{base}/fill?preset={id}`, with "Copy URL" ("Fill-route deep link — paste into
  a Companion HTTP GET action").
  - Today `{base}` is the address the dashboard was opened at (`location.origin`). Opened in the
    desktop window at `localhost`, it produces a link other machines and phones cannot reach.
  - **[REDESIGN]** `{base}` is the server's reachable base URL (7.1), never the address the
    dashboard happens to be open at;
- the **API body** `{ "presetId": "{id}" }`, with "Copy JSON" ("Direct-API JSON payload for the
  Companion body");
- "Apply now" (4.12). Unavailable while busy or paused;
- "Edit" (4.11);
- "Duplicate", which creates "{title} (copy)". Message: "Preset duplicated";
- "Delete", which asks `Delete preset “{title}”?`. Message: "Preset deleted". If the deleted preset
  was the active one, the active-preset fields clear.

**Copy feedback.**
- Success: "{label} copied" ("Fill URL copied", "Payload copied").
- Failure **[PR #70]**: "Could not reach the clipboard — select it on the card and copy it by hand",
  with the text left on screen. Reword "on the card" for the new design.

### 4.11 Preset editor ("New preset" or "Edit preset")

**Inputs.**
- **Title**, required. Receives focus when the editor opens. Direction from content. While typing,
  the editor lists the variables it detects: "Variable(s) — prompted for when applied: {name} =
  {default}".
- **Button label (slug).** Hint: "shown on the Companion button; blank uses the preset id. Avoids
  the Arabic title rendering as boxes." Example text: "e.g. Anwar Al Sahih — blank = preset id".
- **Title fallback.** Hint: "used whole if any title variable is unresolved"; "blank = variable is
  required".
- **Description**, with the same live variable list.
- **Description fallback.**
- **Privacy status**: public, unlisted or private. Default private: the operator starts a stream
  private or unlisted and presses the public key once live.
- **Category.** A blank choice "— inherit default: {label | none} —".
- **Stream binding.** Three kinds of choice (owner's decision, 2026-12-11):
  - **"Keep the broadcast's key"** (`keepStream: true`), first in the list and the default for a
    new preset. Applying the preset leaves the broadcast on the key it is bound to; a broadcast
    with no key has none to keep and gets the default key (as Update's `keepStream` does, review
    of #119), so its go-live latch can replay. Before this
    choice, a preset with no key of its own always bound the default key, so applying it to a
    broadcast on another key (a Vertical one) moved that broadcast onto the encoder's key.
  - **Default** (the inherit choice): applying binds the default key from Settings. A preset saved
    or imported before the choice existed has no `keepStream`, reads as false, and stays here.
  - One of the channel's keys.

  Under the choice, the editor says what a press reaches (QA of #121, UX 3): Keep "A press updates
  whichever broadcast is next on any key and leaves it on its key, or creates one on the default
  key when none is waiting. Choosing a key instead keeps the preset to that room."; Default and a
  key "A press updates or creates the broadcast on {the default key from Settings | this key only},
  and leaves broadcasts on other keys alone." The default choice and the rule do not change.

  Every path that applies a preset honours it: the action bus, "Apply now", the fill step and the
  phone's fill page; Undo after it puts the title back and leaves the key; the go-live latch never
  carries a key. A prepare (Schedule, Companion's prepare, prepare-and-go) makes a new broadcast,
  which has no key to keep, so a preset that keeps the key gets the default key there, as one on
  Default does. The server refuses `keepStream: true` with a `streamBoundId`. A key id that no live
  stream on the channel carries is warned about, but not blocked: "No live stream on this channel
  has that ID — the binding will fail when triggered. Pick one from the list or clear it."

**Template syntax** (`lib/template.ts`): `{name}`, `{name|default}`, and `{{` / `}}` for literal
braces.

**Actions.** "Save preset" ("Saving…"). Message: "Preset saved". "Cancel", Escape, or a press
outside cancels.

**Server rules.**
- The title must not be empty.
- An unknown id gives "Preset not found".

### 4.12 Applying a preset, and the fill step

**Applying.**
- A preset with no variables is applied at once: `POST /api/dashboard/action/preset {presetId}`.
  - Message: `Applied “{title}” to YouTube`, or the error. When the press retitled a broadcast
    that had another title, `Updated “{was}” on YouTube: now “{title}”`; a start moved to now adds
    ", its start moved to now"; a create says `Created “{title}” on YouTube, starting now` (QA of
    #121, UX 6). The press answer carries `was` and `movedStart` for this, and the Activity entry
    reads `Updated broadcast — “{title}” (was “{was}”); its start moved to now`.
  - **After the QA walkthrough of #121** (2026-12-15):
    - **Why it creates.** When the press creates although a broadcast waits on its key (outside
      the reuse window, more than 12 hours late, or auto-start off), the readout says which and why:
      "Next preset press creates a new broadcast, starting now. “Friday khutbah” starts in 3 days,
      outside the 2 h reuse window (Settings)." Companion's `press_text` says it briefly and with
      no title: "Creates new (next in 3d)" (`createNote`, readout `note` / `short`).
    - **No title as Companion key text** (fifteenth review of #121, item 4). `press_text` is a short
      fixed vocabulary: "Updates", "Creates new", "Creates new (next in 3d | next 12h+ late | next
      no auto-start)", or a none reason. The title an update lands on is pushed as an Arabic-safe
      PNG (`pressTitlePng`, as `titlePng` is), drawn by the module's **Image: what a preset press
      updates** feedback on its own key and offered as `press_title_png`; `press_title` keeps the text.
    - **The public question follows the pressed preset.** An update names the broadcast and where it
      stands: "It is on air now, and it is the target shown in Status.", "It is on air now, on this
      preset's stream key. It is not the target shown in Status.", "It is the target shown in
      Status." or "It waits to air on this preset's stream key. It is not the target shown in
      Status." A create reads "Create a public broadcast?" / "This press creates a new broadcast,
      starting now, on the “{key}” stream key. It is public as soon as it is created: anyone can
      find and watch it on YouTube straight away.", with **Cancel** and **Create public broadcast**.
    - **Every write updates the readout at once**, an Undo included, as a press does; it does not
      wait for the next refresh.
    - **Undo after a create.** A create is not undone. With no undo point, Undo says "Nothing to
      undo. A preset press created “{title}”: to undo that, delete it on the Broadcasts page.", on
      the dashboard (`lastPressCreated` in the state) and in the server's NO_UNDO_AVAILABLE refusal.
    - **The warning toast is amber** (sonner rich colours, the theme's `--warning`), held 12 s.
  - **Fifteenth review of #121** (2026-12-15):
    - A live show whose key is not known takes a press before the target's pick on another key
      (shared `liveForPress`), so a press never creates beside a show that may be on its key.
    - A press-made broadcast that is unseen (missing inside the 2-minute grace after its insert)
      makes the readout "Not known" wherever the press would refuse with MADE_NOT_READABLE: every
      answer but a pin, for a press on the key it was made for.
    - After a create, the app's own notes (the go-live latch, the lit preset, the status) failing
      to save are logged as a warning; the press still answers created, with its link.
    - Companion's `last_press` is blanked first in every Apply preset press, so a press the module
      refuses itself never shows an earlier "Created …".
- A preset with variables opens the fill step.
- **A preset press updates the broadcast that will air, or creates one** **(owner's decision,
  2026-12-13; `shared/presetPress.ts`)**. In order: the live broadcast, when it is on the key
  this press would create on, or the press has no key of its own (a "Keep the broadcast's key"
  preset, or no key at all) (`liveTakesPress`, sixth review of #121); a press for another key
  leaves the live show alone and goes on below for its own key, so with the main hall live the
  Women preset prepares or creates the women's broadcast and the live title stays as it is. With
  shows live on two keys at once, each press takes the one on its own key, whichever is the target
  (a Keep press, or one with no key, takes the target's), and the readout reads each preset the same
  way (`liveForPress`; thirteenth review of #121). Updating the other key's show leaves the lit
  preset and the undo point as they are, and "Only when on air" accepts it; else
  the pinned one, while upcoming, by the same key rule: on this press's key, or the press has no
  key of its own, or the pin has no key (seventh review of #121, item 3). A pin on another key is
  that key's show: a press for another key leaves it alone and goes on below, so the Women preset
  never retitles the main hall's pinned show or rebinds it to the women's key. That includes a
  preset without its own key when the pin is not on the default key; a "Keep the broadcast's
  key" preset is the one to press for a pinned broadcast on another key; else one an earlier press created for the key this press would create on, bound to
  that key or to none (its bind may have failed: the update binds it again, and a refusal is a
  warning, never a second broadcast), with auto-start on, within the reuse window and no more than
  12 hours late. One bound to another key was moved there on purpose (Update metadata, Studio): it
  is left there and this rule skips it, and a write here that moves it carries its record's key
  (`intendedStreamId`) along, so the presses for its new key reuse it (ninth review of #121,
  item 2).
  A press whose broadcast ends up on no key (a create's bind failed, or the rebind above was
  refused again) still succeeds, with a warning said plainly: "“…” was created (or updated), but it
  isn't on the OBS key yet, so it won't air when OBS starts. Press the preset again to retry the
  bind." The dashboard flashes it as a warning (amber, 12 s), not the green success; `/fill`
  stays on the page, without "It goes live when OBS starts streaming", and shows it in a "Won't air
  yet" alert; Companion puts it after what landed on `last_press` and on `last_error` (tenth review
  of #121).
  "Created by a press" is persisted: the press marks the broadcast's "Made here" record
  (`pressMade`, with the key it was made for) from the moment YouTube's insert answers, so it
  holds across a restart (a broadcast whose record write failed is kept in memory until it is
  written). A record stops counting once the broadcast aired, was retired or deleted here, or a
  read by id found it complete or revoked, or still missing the sweep's 30 minutes after its
  insert (`MISSING_GRACE_MS`). That finding is kept apart from the sweep's: it stamps
  `pressEndedAt`, which only presses read, never `retiredAt` or `airedAt`, so a wrong finding
  never hides a broadcast from cleanup, and the mark is cleared when the broadcast shows on a list
  again. It needs no proof that the read answered (after a reconnect to another channel nothing
  answers): at worst a press stops reusing a broadcast that is not on this channel, until it is
  seen again. Stamped, the broadcast is not read by id again; left unstamped it was read on every
  refresh for 12 hours (seventh review, item 5). Missing between 2 and 30 minutes it is not
  reused, nothing is recorded, and each refresh still reads it. A miss within 2 minutes of the insert, or a read that
  failed, is YouTube lagging: a press that would create on its key then sends nothing (one made
  for another key never holds a press back, a Keep press included; ninth review, item 1) and says "The broadcast the
  last preset press created is not showing on YouTube yet. Press again in a moment. Nothing was
  sent." While the lists lack it, the press reads it by id (only the ones made for its own key;
  any key for a Keep preset; a press never fails over a broadcast it would not touch), and so
  does a refresh that read the lists in full (one unit, only then), both by one rule
  (`rememberedFate`), so the readout and the press agree. In its preview (`testStarting`,
  `testing`) it counts as upcoming, starting to go live (`liveStarting`) as the live one: the
  press updates it when it is on the press's key (or the press has none), else it is another key's
  show and the press goes on to its own key's pin and waiting broadcasts, as for any live show on
  another key (eleventh review, item 1);
  else one waiting on the key this press would create on (the preset's
  own key, else the default key; any key for a "Keep the broadcast's key" preset, the default key
  first in a tie) with auto-start on, starting no later than the reuse window (Settings, default
  120 minutes) and no more than 12 hours late, its start moved to now when it is more than 5
  minutes late (`AUTO_START_MINT_MS`, the auto-start mint window; a start only just past, as on a
  press seconds or minutes after a create, is left as it is and nothing says it moved); else a new
  broadcast made as Prepare makes one, starting now, bound to that key (a Keep preset's new
  broadcast has no key to keep, so the default key), with auto-start and auto-stop. Nothing is
  created beside a live show on the press's own key. While live, a refresh reads the upcoming list
  too (one unit) only when some preset, or the default-key readout, is on another key, so those
  rows say what their press would do. These reads for the readout, and the refresh's reads by id
  of what presses made, run after the refresh has written the cache, outside its 20-second
  watchdog, on their own 8 seconds, and never fail the refresh or touch health (ninth review, item
  3). The readout always takes the refresh's own reading (the live show, the target, its lists) and
  folds in only the extra reads that worked; one that finishes after the 8 seconds changes nothing,
  no record and no held finding (twelfth review, item 3). A preset whose press needed one that failed or did not
  finish reads *Not known* instead of a confident wrong answer: with no upcoming list, every press
  the live show does not take; with no read by id, a press that would land on a broadcast a press
  made that the lists lack (eleventh review, item 2). With no key to create with (no default key, and the preset has
  none), the press lands on the target every other edit lands on, as presses did before they
  created; only with no target either is it refused, saying to set the key OBS uses in Settings.
  Presses are serialized on the server, so two presses never make two broadcasts on one key.
  A press that creates replaces a go-live latch for its key with its own, for the new broadcast,
  as an update arms one: a latch from an earlier press on another broadcast on that key can no
  longer replay its title over the new one when OBS starts it, even after a restart. There is one
  latch, so a press that lands off the target, or creates on another key, never takes it from
  the target: it arms its own only when none is armed, or the armed one is for its key or its
  broadcast. The Women preset on its own key leaves the main hall's latch where it is, and does
  not count as newer than it: a latch is only dropped at go-live for a write after it
  (`lastAppliedAt`), and a press that leaves another key's latch standing does not stamp that, so
  the main show still airs with its title (seventh review, item 1). A press that lands on a
  broadcast that is not the target (its own key, a Keep preset, an overdue one) keeps the undo
  point of the change before, as a Broadcasts-page edit of another broadcast does: Undo acts on
  the target, so a point for the other broadcast could never be used; with no point saved, it saves
  none (twelfth review, item 2). It leaves the lit preset
  (`activePresetId`, Companion's lit key) as it is too: the show on the target did not change. A
  create lights its preset only with no target, or a target on its key that is not live
  (seventh review, item 4).
  - **Each preset reads with its own key** (second review of #121). The state push carries
    `presetPress`, what a press of each preset would do, decided with that preset's keys
    (`pressSpecOf`), beside `nextPress`, which reads as a preset on the default key (Companion's
    readout). The Presets page, the fill step and `/fill` expect, and hold Apply by, the
    readout of the preset pressed, so the server, which decides with the same keys, never refuses
    a dashboard press for expecting another preset's decision. `/fill` opened while that readout
    is *Not known* (just after the server starts, or after a readout read failed) shows "Checking
    what a press would do…" with Apply held, reads the state again every 1.5 s, and goes on as if
    just opened once it is known: Apply is never held for good on a passing *Not known* (twelfth
    review, item 4).
  - **A list cut short by paging** (more than 200 upcoming broadcasts, 4 pages of 50). A press
    whose decision leans on the part not read (a create, a waiting broadcast, the target) is
    refused: "YouTube lists more broadcasts than this app reads in one go, so it cannot tell what
    this press would land on. Nothing was sent. Pin the broadcast to update, or delete old
    broadcasts under Content in YouTube Studio." A found pin, a broadcast a press made, and the live show (on a
    whole active list) still stand. The readout says *Not known* by the same rule
    (`pressLeansOnCutList`; twelfth review, item 1). The line above the list says what
    the next press of a preset on the default key does: "Next preset press updates “X”" or
    "creates a new broadcast, starting now". A preset whose own press differs says so on its row:
    "This preset's press creates a new broadcast, starting now", "This preset's press updates
    “Y”", or "Can't apply: {reason}". When the line above the list says Apply is held for the
    default key and some row differs, it adds "A preset that says otherwise below still can."
  - **A public preset that creates makes a public broadcast** **(owner's decision, 2026-12-14)**.
    A broadcast the press itself creates counts as named, so the public-needs-a-named-broadcast
    rule (`PUBLIC_NEEDS_NAMED_TARGET`, `core/publicNeedsNamed.ts`) does not stop it: it is made
    public, as the preset says. That rule still refuses a public preset on a guessed existing
    broadcast off air. If creating public ever causes trouble, the fallback is to create unlisted
    and tell the operator to press Public once live.
  - **The public question follows the pressed preset's own decision** (eighth review of #121).
    The dashboard (Apply now and the fill step) skips "This makes it public" only when that
    preset's readout (`presetPress`) updates the live broadcast (why "live"), contact is live, and
    the show on air is already public (`pressMakesPublic`). Every create, and every update of
    another broadcast (a preset on another key while a public show is live), asks first. `/fill`
    asks for every public preset, as before: it has no live contact to vouch with.
  - **Companion's "Only when on air" reaches the server** (eighth review of #121). Apply preset
    sends `onAirOnly: true` with it set (`POST /api/action/preset`), beside the module's own check
    that a show is live. The press then updates the broadcast on air or nothing: a press that would
    create one, or update another, is refused with `NOT_ON_AIR` before any write, saying what it
    would have done ("… would have created a new broadcast, starting now." / "… would have updated
    “Y”, which is not on air."), and nothing is sent to YouTube.

**The fill step: `Fill “{title}”`.**
- Note: "Fill the variables, then apply. Blank uses the greyed default or the field’s fallback."
  Reword "greyed" for the new design.
- One input per variable (direction from content **[PR #70]**):
  - Example text: the default, or "required", or "leave blank for fallback". A variable becomes
    optional once its field has a whole-sentence fallback.
  - A note of where each value will come from: typed, default or fallback.
  - A required variable left blank is marked invalid.
  - Focusing an input selects its text. The first input has focus when the step opens.
- **Prefill.** From this preset's last successful fill, stored in the browser
  (`yt-fill-last:{presetId}`). Each preset keeps its own. Blocked or corrupt storage is tolerated.
- **Live preview.** "Resolved title" and "Resolved description", updated as the operator types and
  announced politely. The description takes its direction per line **[PR #70]**.
- **Missing warning:** "{names} has/have no value and no fallback — applying will report it as
  missing." It goes away once answered.
- **Apply.** "Apply now" ("Applying…") sends only the values actually typed, so blanks fall to their
  defaults.
  - Success: the values are remembered and the step closes. An inline "Applied" reads as nothing
    happening mid-show.
  - Failure: the step stays open with the values intact, shows the error (network errors too), and
    allows a retry.
- **Leaving.** "Cancel", Escape, or a press outside closes without applying.
- **Dirty tracking.** Every edit is reported, so that a fill opened by Companion is not closed under
  someone who is typing (below).

**Fill requests from Companion** (pushed `fillRequest`).
- Every open dashboard opens the fill step for the requested preset once per request id.
- If the preset is not known locally, the dashboard re-reads the presets first.
  - If a newer request replaced this one meanwhile, it does not open.
  - Still unknown: `Companion asked to fill unknown preset “{id}”`.
- A fill step opened by a request closes when the request expires (30 s) or is replaced, but only
  if nobody has typed in it.
- A fill step the operator opened is never closed automatically.
- On success: "Preset applied to YouTube".

### 4.13 Ad-hoc update

**Purpose.** A one-off metadata write without a preset.

- **Where it lands**, stated first, by title and by how the target was chosen (`state.target`):
  - "Will update “{title}” (the broadcast on air)"; or
  - "Will update “{title}” (pinned)"; or
  - "Will update “{title}” (the app's best guess: pin it on Broadcasts to be sure)"; or, with no
    broadcast that will air, "Will create a new broadcast, starting now", and Apply reads "Create
    broadcast". When a press could do nothing (paused, not read yet, no key to create with) it says
    why. It never promises a write it cannot make.
- **Inputs:**
  - Title: required, has focus, direction from content;
  - Description;
  - Privacy: default "Keep as it is ({current})", which sends no privacy; "({current})" is left
    out while the connection is not live, as the cached value may be stale;
  - Category: inherits the default (a default category from Settings applies even when privacy
    and key are kept: the server has no "keep the category");
  - Stream key: default "Keep current key" (`keepStream: true`); the default key or a key chosen
    here can still be picked; a stale default key id is warned about.
- **Push.** "Push update" ("Pushing…") calls `POST /api/dashboard/action/update`.
  - Success: message "Ad-hoc update pushed", and the form closes.
  - Failure: the error message.
- **Availability.**
  - Unavailable while paused: "YouTube API is paused".
  - **[PR #70, changed 2026-12-13]** Also unavailable when a press could do nothing (the reason the
    state's `nextPress` gives). With no broadcast to update it stays available and creates one.
- Escape, a press outside, or Cancel closes it.

### 4.14 On-air actions: Undo and Toggle privacy

These are on Live.

- **Undo** (`POST /api/dashboard/action/undo`) reverts the last change this app made.
  - Unavailable while busy, while paused, or with nothing to undo.
  - Its explanation: "Revert the last change (was “{label}”)" or "Nothing to undo yet".
  - Message: "Reverted to previous state".
  - Server: "Nothing to undo" (neutral: the same words on a fresh install and after an Undo has been used).
  - Undo is one-shot: a landed Undo spends its point, so a second press answers NO_UNDO_AVAILABLE
    and `undo_state` reads `nothing`. It never puts back the change it took back (QA 2026-12-10,
    LIV-03). An Undo that only partly landed keeps its point, so pressing again retries the restore.
  - Today Undo restores title, description, privacy and key binding, but not the category.
    `actionRunner.ts` documents this as deliberate, because the category lived on the video.
  - **[REDESIGN]** (owner's decision, being built on `feat/undo-category-and-fill-redirect`) Undo
    restores the category too, as it was before the last change, together with the other fields.
    - The category goes in the same guarded `liveBroadcasts.update` as the rest of the undo, with
      the same target checks as every write.
    - When YouTube does not take the category on the broadcast, it falls back to `videos.update`,
      as edits and Prepare do (4.4). The fallback costs what it costs there.
    - The explanation and the messages stay as above. "Revert the last change" now includes the
      category.
- **Toggle privacy** (`POST /api/dashboard/action/privacy {mode:"toggle"}`) flips the target
  between private and public.
  - Unavailable while busy, with no target, or while paused. Explanation: "Flip the live target
    between private and public", or "YouTube API is paused".
  - Message: "Privacy toggled".
  - This is the one dashboard action that can make a broadcast public in one press. It is labelled
    for what it does, and acts on the target named in the status summary.
- "Ad-hoc update…" (4.13).

All actions answer with success or an error body. Every action except refresh is refused while
paused: "The API is switched off. Switch it back on from the dashboard or Companion."
**(exact)**.

### 4.15 Activity (`/activity`)

**Purpose.** A live feed of what this app did. It holds the last 200 events in memory and starts
fresh when the server restarts. It is separate from the audit log (4.16.5).

- **Source.** `GET /api/dashboard/logs` every 4 s while the page is open. Newest first.
- **Filter.** "All", plus only the categories present among Auth, Network, Quota, Action and System.
  The current choice is indicated.
- **States.**
  - First read: announces "Reading the activity feed…".
  - Failed with nothing shown: "Couldn’t reach the activity feed. It’ll reappear once the connection
    is back."
  - Empty: "Nothing yet. Auth, network, quota and action events will show up here."
  - Filtered empty: "No events in this category."
- **Each event:** its level (info, warn or error), time, category and message (direction from
  content). Auth and network events add "How to fix", linking to `/guide`.

### 4.16 Settings (`/settings`)

Heading: "Connection & defaults". Each part below notes who sees it.

**Layout (settings proposal, built in the Settings page PR).** The parts below are grouped into ten
sections, in this order, each with its anchor: YouTube (`#youtube-connection`, 4.16.1); Stream key
(`#stream-key`, the default stream key from 4.16.6); New broadcasts (`#new-broadcasts`: privacy and
category from 4.16.6, and Latency under "More YouTube options"); Targeting (`#targeting`: the
same-slot window); Going live (`#going-live`: two or more prepared broadcasts on one key); Companion
& phones (`#companion`: this app's address, the Public base URL from 4.16.8, the Companion address
4.16.9, the device token note, fill URLs); Notifications (`#notifications`: phone push 4.16.8, and
"Fill pop-ups on this device", kept in the browser only); People & access (`#access`: 4.16.2–4.16.4);
Records (`#records`: the audit log 4.16.5); Advanced (`#advanced`: the state webhook 4.16.7, and the
server's environment values read-only from `GET /api/dashboard/server-values`). The old anchors
still land: `#people`, `#machines`, `#cross-site`, `#audit-log`, `#phone-push`, `#state-webhook` and
`#companion-address` on their part, `#app-defaults` on New broadcasts and `#companion-setup` on
Companion & phones. The save rule is said once, under the jump list: "Changes save when you leave a
field. The stream key asks first." Each setting has an (i) button beside its label (a popover, so a
tap opens it) with what it does and its default; a safety fact stays visible under the field too.

#### 4.16.1 YouTube connection (everyone sees the status; changes are admin only)

- While checking: "Checking connection…".
- **Status.**
  - "Connected" or "Not connected".
  - "via {Bundled Google client | Your own Google client | Environment or CLI}".
  - The eligibility label: "Not yet known", "Creating broadcasts" or "Riding along".
- **User:** "Only an admin can change the YouTube connection." Nothing to press.
- **Admin, by connection mode** (`lib/connection.ts`, `describeConnection`).
  - **In-app (desktop) and redirect (hosted):**
    - Connected: "Reconnect" and "Disconnect". Not connected: "Connect YouTube".
    - In-app progress: "Waiting for your browser…", then "Finishing up…".
    - Redirect: the browser goes to Google and returns. On return the dashboard shows "YouTube
      connected" or the error, then removes the result from the address bar.
    - **[PR #69]** The in-app flow:
      - gives up after 5 minutes;
      - reports "Google refused the sign-in: access_denied" when the person cancels at Google;
      - reports that another sign-in is still waiting in the browser if Connect is pressed twice.

      The dashboard shows these server messages as they come.
    - Disclosure, "Use my own Google client instead":
      - Client ID and Client secret (the secret is masked);
      - "Add this authorized redirect URI to your client: {uri}". In redirect mode this is the
        public callback, not the loopback address;
      - "Connect with my client" (in-app) or "Continue to Google" (redirect).
    - Redirect only, a second disclosure: "Google won’t send me back here — paste credentials
      instead". It opens the paste form (below), with guidance to run `node
      packages/server/scripts/get-refresh-token.mjs`.
  - **Manual (headless):**
    - Guidance, including **(exact)**: "A connection saved here wins over YT_CLIENT_ID /
      YT_CLIENT_SECRET / YT_REFRESH_TOKEN in the environment… Disconnect first if the environment
      should win."
    - A paste form: Client ID, Client secret and Refresh token. All three are required and trimmed.
      Secrets are masked.
    - "Save credentials" or "Replace credentials" ("Saving…", then "Rebuilding the connection…").
    - Message: "Credentials saved — the connection was rebuilt".
    - A link "Where do I get these?" to `/guide`.
  - **Environment (read-only):** "This connection is managed outside the app — set YT_CLIENT_ID,
    YT_CLIENT_SECRET and YT_REFRESH_TOKEN in the environment, or run the token script, then
    restart. See the operator guide."
- **Disconnect** asks first **(exact)**: "Disconnect this YouTube channel? The saved sign-in is
  discarded and the app returns to setup."
  - It then waits up to 15 s for the server to come back.
  - Message: "YouTube disconnected".
- Connect success message: "YouTube connected".
- Google returned no refresh token: "Google returned no refresh token — revoke the app at
  myaccount.google.com/permissions and reconnect".

#### 4.16.2 People (admin, only when accounts exist)

- Intro: "Everyone here can run the show. An admin also manages people and the YouTube connection."
- **Each person:**
  - the name;
  - "set up at install" for the seeded account;
  - a role choice, Admin or User:
    - the list is re-read after a change, whether it worked or not;
    - message: "{name} is now an admin" or "{name} is now a user";
    - refusal: "{name} is the last admin. Make someone else an admin first.";
  - "Devices", read fresh each time:
    - each sign-in: "Signed in {day} · last used {day}", with "Sign out" for that one device.
      Message: "Signed one of {name}'s devices out";
    - none: "Not signed in on any device.";
  - "Remove", never offered for the seeded account. It asks **(exact)**: "Remove {name}? They are
    signed out everywhere immediately, and getting back in means a new invite." Message: "{name}
    removed".
- **Invites.**
  - Intro: "Nothing is emailed. Create a link, then send it to that person however you normally
    would. It works once and expires within a day."
  - A role choice (default User), then "Create invite link".
  - The new link is shown **once**, with "Copy" and **(exact)** "Copy this now — the link is not
    shown again. Losing it means creating another."
  - Message: "Invite created — copy the link before you close this".
  - **[PR #70]** Copy reports "Invite link copied", or "Could not reach the clipboard — select the
    invite link above and copy it by hand". Before #70 it was silent, and did nothing over plain
    HTTP.
  - Each invite shows its role and one of: "used by {name | someone since removed}", "expired", or
    "expires {day}".
  - "Withdraw" appears only on invites that still work. Message: "Invite withdrawn".

#### 4.16.3 Machines and the key requirement (admin, only when accounts exist)

- Intro: "Companion runs unattended, so it signs in with a key instead of a password. A key can run
  the show and nothing else — it can never manage people or the YouTube connection."
- **Key requirement (grace mode).** Shows both halves of the evidence, never a single verdict.
  - Lead line: one of
    - "A key is required. Anything without one is refused.";
    - "Something is still connecting without a key.";
    - "Nothing has connected without a key."
  - Two counts:
    - "Quiet days" {n}/14 ("none seen");
    - "Go-lives since" {n}/1.
  - Verdict **(exact)**:
    - Enforcing: "A key is required on every Companion connection."
    - Both halves met: "Both halves hold. It is safe to require a key — do it on a night that is
      not a show night, with the operator there."
    - Neither half met: "Not yet. Give every machine a key, then wait — anything that connects
      without one puts both counts back to zero."
    - Go-live met, days not: "Not yet: a show has run on a key, but something connected without one
      more recently."
    - Days met, no go-live: "Not yet: quiet days alone are not evidence. An off-season fortnight
      would pass while a keyless machine sat powered down. Waiting on a go-live."
  - The last keyless connection: "Last on {day} · {client | unnamed client} · {from} · {route} ·
    {count} in total".
  - **Turning it on**, "Require a key", asks **(exact)**: "Require a key on every Companion
    connection? {X last connected without one on {day}. It | Anything still connecting without one}
    stops working at once."
  - **Turning it off**, "Stop requiring a key", takes **one press, with no question**, on purpose:
    it is the rollback for a dark Stream Deck.
  - Notes: "Takes effect on the next connection. No restart." / "Turning this off accepts keyless
    connections again, at once."
  - Messages: "A key is now required on every Companion connection" / "Key requirement off —
    connections without a key are accepted again".
  - If the flip fails, the evidence is re-read. If that re-read also fails, the control stays
    available so the rollback is not lost.
- **Create a key.**
  - "Machine name": required, at most 120 characters, example text "companion machine". A nameless
    key cannot be revoked with confidence.
  - "Create key". The key is shown **once**, with "Copy" and **(exact)** "Copy this now — the key
    is not shown again. Paste it into {name}’s Companion module settings. Losing it means revoking
    this key and creating another."
  - Message: "Key created for {name} — copy it before you close this".
  - Copy feedback as for invites **[PR #70]**: "Key copied", or the copy-by-hand message.
- **Keys list.** Each key shows its name and one of: "revoked {day}", "last used {day}" or "never
  used". Revoked keys stay listed as a record.
  - "Revoke" asks **(exact)**: "Revoke the key for {name}? That machine stops working at once."
  - Message: "{name} revoked". The machine's live connection drops too.

#### 4.16.4 Cross-site protection **[PR #71]** (admin, or anyone on an install without accounts)

Shown only when the server answers the readout, so an older server shows nothing.

- Intro: "Refuses changes that come from another website open in a browser on this network.
  Companion, this dashboard and the fill page are not affected."
- State: "On. Requests from other websites are refused." or "Off. Requests from other websites are
  let through."
- Evidence since the app started: either "Nothing refused since the app started." or "{n} {refused
  | would have been refused} since the app started. Last: {origin | no origin} → {route}[ (body not
  sent as JSON)]".
- **Turning it off** asks **(exact)**: "Turn off cross-site protection? Any web page open in a
  browser on this network can then change the stream. Only do this if it refused something that
  should have worked."
- **Turning it on** takes one press. (This mirrors the key requirement: here the risky direction is
  off.)
- Notes: "Turn it off only if it refused something that should have worked." / "Takes effect at
  once. No restart."
- Messages: "Cross-site protection is on" / "Cross-site protection is off — other websites are no
  longer refused".
- On failure, the readout is re-read.
- On by default. The server refuses state-changing requests a browser marks as cross-site (403), and
  bodies not sent as JSON (415).

#### 4.16.5 Audit log (admin, only when accounts exist)

- Intro: "Who did what, kept on disk for 90 days. Separate from Activity, which is a live feed and
  starts fresh whenever the server restarts."
- Filter: "Account changes" (the default) or "Everything". The latest 200 are shown.
- Each entry: day and time, who, what, on what, and whether it was refused or failed.
- Empty: "No account or role changes recorded yet." or "Nothing recorded yet."
- Read-only. There is no way to clear it.

#### 4.16.6 App defaults (everyone sees; admin, or anyone on an install without accounts, changes)

Owner's decision, 2026-12-10. A user sees every value with the fields disabled, no stream-key
picker and no save note, and the line "Only an admin can change this." The stream key's hint reads
"Ask an admin to set this to the key OBS uses." The server refuses a user's
or a device key's `PUT`/`PATCH /api/dashboard/settings` with 403 `FORBIDDEN` ("Only an admin can
change the app's settings."); `GET` stays open to any session and to device keys.

- Intro: "Used when a preset, an ad-hoc update or a new broadcast leaves these blank, and to pick
  the broadcast a press lands on."
- **Default category.** A blank choice "— none (leave untouched) —". Saved as soon as it changes
  (`PUT /api/dashboard/settings`). Message: "Defaults saved".
- **Default stream binding** (`StreamBindingField`). A key id, typed or chosen from the channel's keys.
  **Saved only after a confirmation** (issue 051, which guards against a mis-click, not a role):
  - Leaving the input with a changed value asks "Change the default stream binding?" **(exact
    reason)**: "This is the stream every action falls back to. Point it at the wrong one and the
    show goes somewhere nobody is watching — and nothing here will look broken."
  - It shows From and To.
  - Clearing warns: "Clearing it leaves presets and ad-hoc updates with no binding to inherit."
    Clearing and first-time setting are confirmed too.
  - A key id that no live stream on the channel carries is warned about.
  - Choices: "Cancel" and "Change the binding". Escape or a press outside cancels.
  - **[PR #70]** Leaving the input by pressing elsewhere with a pointer must raise the question.
    That same press must not answer it. Only a deliberate second press outside cancels. The press
    that left the input must not activate whatever was behind. Before #70 the binding could not be
    changed with a mouse.
  - Under the input, the stale warning: "No live stream on this channel has that ID — updates that
    rely on the default binding will fail."
  - If the save fails, the saved value shows again.
  - If the saved value changes elsewhere (another tab, another operator), the input follows it.
- **Privacy for new broadcasts.** Public (default), Unlisted, Private. Saves when the field is left
  (`PATCH`, `defaultPrivacy`). The privacy a new broadcast starts on when no preset gives one: the
  Schedule form's starting value (4.6), and the server's fallback for Prepare and Prepare and go
  (Companion's, with Privacy left blank). It never changes an existing broadcast and never skips
  the public question; Prepare and Prepare and go both refuse a public that neither the button
  nor its preset chose (review of #114). Described as: "Where the Schedule form starts, and it asks
  before Public. A Companion button whose own privacy and preset's are blank uses it too, but is
  refused rather than made public by this setting alone. It never changes a broadcast that already
  exists."
- **Preset presses reuse a broadcast starting within** (2026-12-13). Whole minutes, 0–1440,
  default 120; admin-only writes; saves when left (`reuseWindowMinutes`). A preset press updates
  one waiting on its key (the preset's own, else the default key; any key for a Keep preset) with auto-start on that starts
  within this many minutes (or up to 12 hours late); otherwise it creates one, starting now (4.10). Something live on the preset's key, or a pin, wins.
- **Same-slot window.** 15, 30 (default), 45 or 60 minutes. Before the setting the window was a
  fixed 15 minutes; the default widens it to 30. Saves when left (`tieWindowMinutes`).
  The tie window of the target's ranking (`orderForAir`): broadcasts whose start is this much
  further from now than the closest one's count as the same slot, and among them bound beats
  unbound, then the default key, then the closer. Under *Use the soonest* (below), the broadcasts
  on one key then go in start order, leaving out one more than 90 minutes overdue. The target, the
  Prepared readout, the off-air public-press check and the prepare-and-go press and wake all read
  the window and the policy. A wider window also widens which prepared broadcast counts as the
  one named for an off-air public press: at 60 minutes, a test prepared on the default key an hour
  out can be the readout's broadcast ahead of a show running late on another key. Described as: "Broadcasts this close
  together count as the same slot. The one attached to a stream key wins, then the one on the
  default key. Pinning a broadcast on the Broadcasts page overrides all of this."
- **Two or more prepared broadcasts on one key.** "Use the soonest (default)" or "Refuse". Saves
  when left (`sharedKeyPolicy`). What Prepare and go does then (4.6.1). Described as: "What
  Companion's Prepare and go does when two or more broadcasts this app prepared wait on the key OBS
  uses. Use the soonest: go live on the one that starts first, and name the others in its answer;
  the target is that one too. Refuse: stop and ask you to choose. Anything public nobody chose is
  still refused." Under Use the soonest the target ranks the broadcasts on one key by start as well
  (4.6.1).
- A store saved before these three loads with Public, 30 minutes and Use the soonest. A saved value
  the store cannot read (a hand edit, a later build's backup) is repaired when it loads, to the
  safer value, with a warning on the console: privacy Private, window 30 minutes, policy Refuse.
  Every save is still validated strictly.
- Note: "The category and the three choices above save when you leave them. The stream key asks
  first."
- **[PR #70]** If defaults cannot be read at load, they read as "none" rather than failing.

#### 4.16.7 State webhook (everyone sees; admin, or anyone on an install without accounts, changes)

A user sees it read-only, as 4.16.6. `PUT /api/dashboard/webhook` is admin only; `GET` stays open,
but answers anyone other than an admin with the origin only (`https://host/•••`), since a webhook's
path often carries its token. The field then says "Only an admin sees the full address."

- Intro: "Optional. When set, every meaningful state change (live/idle, privacy, health, busy) is
  POSTed here as { "event": "state", "state": {…} } — so Companion reacts instantly instead of
  polling."
- Webhook URL: saved when the operator leaves the input, trimmed. Empty clears it. The server checks
  that it is a URL starting with `http://` or `https://`. Otherwise it refuses with **(exact)** "The
  webhook URL must start with http:// or https://", and the error is shown as a message.
- Messages: "Webhook saved" / "Webhook cleared".
- Note: "Saves when you leave the field. Clear it to disable."

#### 4.16.8 Phone push (ntfy) (everyone sees; admin, or anyone on an install without accounts, changes)

A user sees it read-only, as 4.16.6. `PUT`/`PATCH /api/dashboard/notify`, which also carries the
Public base URL, is admin only; `GET` stays open, but answers anyone other than an admin with the
topic masked to its first two characters (`ma•••`), since anyone with the topic receives every fill
link. The Topic field then says "Hidden. Only an admin sees the topic."

- Intro: "Optional. A Companion “Request fill” key pops the fill dialog in any open dashboard. With
  a topic set here it also sends an ntfy notification — tap it on your phone to open the fill page,
  even with no dashboard open. Subscribe to the same topic in the ntfy app; treat the topic name as
  a secret."
- Inputs, each saved when the operator leaves it:
  - **Topic**, example text "e.g. masjid-fill-8k2j — empty disables the push";
  - **ntfy server**, default `https://ntfy.sh`. Empty becomes ntfy.sh;
  - **Public base URL**, example text "usually leave blank — this machine's LAN address is used".
    It must be empty or a URL.
- Note: "Leave the base URL blank when the phone is on the same network … Set it only when that
  address won't reach the phone (Tailscale, another subnet, a reverse proxy). Saves when you leave a
  field."
- Messages: "Phone push saved" / "Phone push disabled".

#### 4.16.9 Companion address **[REDESIGN]** (admin, or anyone on an install without accounts)

The owner's decision, being built on `feat/undo-category-and-fill-redirect`. The field is likely
`companionAddress`; take the final name, route and copy from that branch's PR.

- **What it is.** The web address of the operator's Companion, an `http(s)` origin. The fill page
  may return there after applying (6.1). It is the address of Companion, not of this app. This
  app's own reachable address is a different thing (7.1).
- **Why it exists.** Some operators reach Companion through a real domain whose DNS points at
  `127.0.0.1` (for example `companion.hamzacami.org`). The fill page never looks names up, so a
  domain like that is allowed only when it is saved here.
- **Input.** Optional, trimmed, and saved like the other Settings inputs. Empty clears it.
  - Only an origin is accepted: scheme `http` or `https`, host, and optional port. No path, query
    or fragment.
  - Anything else is refused with a reason, and the saved value is kept.
- **Reading it.** Any session that can open a fill link can read it, because the fill page checks
  redirects against it. It is not a secret. Changing it is admin only.
- **Where it is referred to.** The fill page's refusal points here (6.2).

### 4.17 What's New and updates

**What's New.**
- Opens:
  - from the version marker (running build);
  - from "What's in it" on an update notice (the offered version);
  - automatically, once, after the running version changes (browser storage `ytc.lastSeenVersion`),
    but never on a fresh install.
- Heading: "What's new" (running) or "In the update" (offered). The stamp is "v{version} ·
  {date}".
- Notes:
  - Plain-text feed notes are split into paragraphs at blank lines.
  - Structured notes are listed by section. Each item's `**scope:**` prefix is split out as its
    scope (`splitScope`).
  - Direction from content.
- Empty: "No release notes shipped with this version."
- "Check for updates" ("Checking…") appears only for the running build, and only where the host
  supports updates (`POST /api/dashboard/app/update/check`). Messages:
  - "Update v{x} found — downloading in the background";
  - "You're up to date";
  - "A check is already running";
  - or the error.
- "Done", Escape, or a press outside closes it.

**Update notice:** see 5.9.

### 4.18 First-time setup

Heading: "First-time setup" / "Connect your YouTube channel".

- Intro: "Sign in with the Google account that owns the channel this control surface will drive.
  Your credentials stay on this machine and are only used to talk to the YouTube API."
- **One click** (when the build ships a Google client and the host can run consent): "Connect
  YouTube" ("Waiting for your browser…", then "Finishing up…"). The hint **(exact meaning)** warns
  that Google's unverified-app screen is expected:
  - Desktop: "Opens Google in your browser. You may see a “Google hasn’t verified this app” screen —
    that’s expected; choose your channel and continue."
  - Hosted: "Takes you to Google to choose your channel, then brings you back here. You may see…"
- **Own client**, behind the disclosure "Use my own credentials instead": Client ID and secret
  (both required, trimmed, secret masked).
  - "Authorized redirect URI — add this to your client: {uri}". In redirect mode this is the public
    callback.
  - "Connect with my client" or "Continue to Google".
  - With no bundled client, this form is shown directly.
- **Redirect only:** "Google won’t send me back here — enter a refresh token instead". It opens the
  paste form, which saves without going to Google.
- **Headless, or paste:** Client ID, Client secret and Refresh token, all required. "Connect
  channel" ("Saving…", then "Connecting…").
- **Afterwards.** The server restarts, and the screen waits up to 15 s for it to come back. Timeout
  **(exact)**: "Setup saved, but the server did not come back. Restart the app and try again."
- **Hosted return.**
  - It waits out the first-run restart rather than showing the setup form over a connect that
    worked.
  - It shows what the server said, then clears it from the address bar.
- Errors are shown, and the action can be retried.
- If the status probe fails, it falls back to the manual form.
- A link "Where do I get these?" goes to `/guide`.

### 4.19 Setup pending (user, channel not connected)

"Not connected" / "No channel yet". "An admin has to connect a YouTube channel before this dashboard
can run a show. Once they have, reload this page." Plus "Read the operator guide while you wait."
Nothing is offered that would be refused.

### 4.20 Sign-in

"Control surface" / "Sign in".

- Intro: "This deployment is shared. Sign in so actions on the live channel are attributable to the
  person who made them."
- Username: trimmed, has focus, offered for autofill as a username. Password.
- "Sign in" is unavailable while either input is empty. It shows "Signing in…", and the form is
  locked while the attempt runs.
- Refusals are shown word for word and announced as alerts:
  - "Incorrect username or password." (It never reveals whether an account exists.)
  - "Too many sign-in attempts. Try again in {n} minute(s)."

  The password clears after a refusal. The screen stays; nobody gets through.

### 4.21 Invite

- While checking: "Checking your invite…".
- **Dead link.** "This link cannot be used", plus the server's reason. There are no inputs:
  - "This invite has expired. Ask an admin for a new link."
  - "This invite has already been used. Ask an admin for a new link."
  - "This invite link is not valid. Ask an admin for a new one."
- **Valid link.**
  - "Set up your sign-in". "Choose a username and password. Nobody else knows them, and nobody shares
    a login here."
  - What it grants, before anything is typed:
    - "This invite grants Admin": "Run the show, and manage people, presets and the YouTube connection."
    - or "User": "Run the show: applying presets, titles, going live and ending the stream."
  - Username, and Password with the hint "At least 12 characters.".
  - "Create account" ("Setting up…") is unavailable below 12 characters.
  - Refusals: `Someone here is already called "{name}".`, "Choose a username.", and others from the
    server. The password clears.
  - Success signs the person in (see 2.1, step 1).

### 4.22 Date and time input (shared by Prepare and Edit)

Logic in `lib/dateTimeField.ts`.

- Two halves, a day and a time of day.
  - The day reads weekday first, for example "Fri 4 Sep 2026", or "Pick a day".
  - The time has the accessible name "{label} — time of day".
  - The value exists only when both halves are given.
- **Calendar.**
  - Weeks start on Monday. Days of neighbouring months are shown.
  - **Past days can be chosen.** They are marked as past, not refused.
  - Arrow keys move through the grid.
  - Choosing a day keeps the time. Retyping the time keeps the day.
  - Pressing the chosen day again closes the calendar.
  - The browsed month stays put while the time is edited.
  - Escape closes the calendar only, not a surrounding form, and returns focus to the control that
    opened it.
- **Hints:**
  - "That start has already gone by." (This also covers a time earlier today.)
  - "Add a start time." (A day is chosen but no time.)
  - otherwise "Your own clock — {zone}."
- Both halves are locked while the form is busy.
- Clearing from outside empties both halves.
- The label is attached to the day and time, so the chosen date is read out.

### 4.23 Transient messages

Short outcomes ("Preset saved", errors) are shown to everyone looking, and announced politely.
- Each lasts 3.2 s. **[PR #70]** A newer message replaces the older one and gets its own full 3.2 s.
  Before #70 the older timer cut the newer message short.
- **[PR #70]** They are announced from a region that stays present, so each one is heard.
- Errors are distinguishable from successes.
- Request errors use the server's message.
  - Without one: "Request failed ({status})".
  - A non-data reply: "The server replied with something other than data ({status}). Check that the
    app is reachable, then try again."

---

## 5. Global notices

These sit above every page. Several can apply at once. Today's order is: session, update,
connection lost, can't reach YouTube, target conflict, riding. "Status" means it is announced
politely; "alert" means it interrupts.

### 5.1 Overview

| Notice | Trigger | Announced as | Operator action |
|---|---|---|---|
| Session expiring | Signed in, within 7 days of the 90-day cap | status (its error: alert) | Stay signed in |
| Update | Downloading, downloaded, or download failed with a version | status | Install & restart, retry, read notes |
| YouTube connection lost | Health is auth error | alert | Admin reconnects; a user asks an admin |
| Can't reach YouTube | Health is offline | alert | Work through firewall steps; Test again |
| Target conflict | `targetConflict` present | status (never alert) | Delete the stray or re-pin; Re-check |
| Riding along | Eligibility mode is riding | status | Make the broadcast in Studio |
| If OBS starts **[PR #76]** | Always, once state has arrived | status; escalates to an urgent warning, announced once as an alert (5.6) | Prepare one, or use the prepare-and-go key |
| Not made here **[PR #76]** | A broadcast on the encoder's key with no ownership record | part of the "If OBS starts" status, and flagged in the list | Delete it on Broadcasts, by hand |
| Lost the server **[REDESIGN]** | Transport failed, or no state for 60 s | alert when it starts, status when it clears | None; recovery is automatic (2.3) |

### 5.2 YouTube connection lost (health: auth error)

Never shown for degraded or offline. It is a link target, so the health explanation can point at it.

- **Trigger.** Health becomes auth error after repeated failed polls, three by default.
  **[PR #77]** A refresh token that Google's token endpoint refuses (`invalid_grant`: expired or
  revoked) now counts as an auth error. Before #77 it fell through as a generic failure reading
  "invalid_grant", and this notice never appeared. The server's health message is then
  **(exact)**: "YouTube no longer accepts this app's sign-in — reconnect the channel in Settings.
  (Google: Token has been expired or revoked.)"
  - The parenthesis carries Google's own description, scrubbed of secrets, or "invalid_grant" when
    Google gives none.
  - The health message is shown as sent (3.2), so this sentence reaches both roles.
- Title: "YouTube connection lost".
- Admin note: "The saved sign-in stopped working. Reconnect to resume actions and status."
- User note **(exact meaning)**: "The saved sign-in stopped working. An admin has to reconnect the
  channel before actions and status resume." There is nothing to press.
- **Admin action:**
  - "Reconnect", in-app: `POST /api/setup/oauth/start`, showing "Waiting for your browser…". Then
    refresh. Message: "YouTube reconnected".
  - "Reconnect", redirect: `POST /api/setup/oauth/authorize`, then the browser goes to the returned
    Google URL.
  - "Reconnect in settings", for manual or environment mode, or before the mode is known: opens
    Settings.

### 5.3 Can't reach YouTube (health: offline)

It never offers Reconnect, because this is not a sign-in problem. It is a link target.

- Title: "Can't reach YouTube".
- Explanation **(exact)**: "The app can't reach YouTube. This is usually a firewall or network
  problem, not a login problem — no reconnect needed."
- **Windows steps:**
  - allow outbound HTTPS (443) to `*.googleapis.com`;
  - Windows Defender Firewall → Allow an app through firewall → add this app, tick Private and
    Public;
  - a corporate proxy or VPN may need an exception.
- **Linux steps:**
  - allow outbound 443;
  - "ufw — allow outbound 443:" `sudo ufw allow out 443/tcp`;
  - "firewalld — allow outbound HTTPS, then reload:" `sudo firewall-cmd --permanent
    --add-service=https && sudo firewall-cmd --reload`.
- **Copying commands.** Each command can be copied. Message: "Command copied". **[PR #70]** Failure:
  "Could not reach the clipboard — select the command and copy it by hand".
- **"Test again"** ("Testing…") calls `POST /api/dashboard/action/refresh` and applies the state.
  Messages: "Reached YouTube — connection restored" or "Still can't reach YouTube. Work through the
  firewall steps below."

### 5.4 Target conflict

The server detected that where a press would land is ambiguous or has moved.

- **Title** from `TARGET_CONFLICT_GLOSSARY` **(exact)**. The note is the server's message, followed
  by every broadcast id involved (none listed when there are none), because deleting the stray is
  the operator's only fix.

  | Code | Title | Remedy (in the glossary) |
  |---|---|---|
  | SHARED_STREAM_KEY | "Two broadcasts share your stream key" | "Delete the one you are not starting, then refresh." |

  Under *Use the soonest* the SHARED_STREAM_KEY message names the one that airs first, the
  earliest with auto-start on not more than 90 minutes past its start, and where edits go
  **(exact)**: `{n} upcoming broadcasts share one stream key. “{title}” ({hh:mm} UTC, {m} min past
  its start) airs first when OBS starts; edits go to it. Delete it or untick its auto-start if it
  is not tonight's.` (not yet started: `… ({hh:mm} UTC) airs first when OBS starts; edits go to it.
  The others start on their own at later OBS starts: delete any you will not use.`). One more than
  90 minutes past its start that still has auto-start on stays named after the target moves past
  it: `“{title}” ({hh:mm} UTC, {m} min past its start) never aired and still starts on its own on
  this key, so OBS may still air it before “{next}”. Delete it or untick its auto-start.
  “{next}” (…) is next after it; edits go to it.` Under *Refuse* the plain words stay.
  | MULTIPLE_UPCOMING | "More than one broadcast is waiting" | "Delete the strays in YouTube Studio, then refresh." |
  | TARGET_DRIFT | "The broadcast being edited changed on its own" | "Close Studio's stream page so it stops creating broadcasts, then refresh." |
  | PINNED_TARGET_GONE | "The broadcast you pinned no longer exists" | "Pick the broadcast to edit again, or clear the pin to go back to automatic." |

  Today the notice shows the title, the server's message and the ids, but not the remedy.
  **[REDESIGN]** The notice includes the glossary remedy for its code, word for word. The operator
  then reads what is wrong (title), the detail (message), what to do (remedy) and which broadcasts
  are involved (ids).
- **"Re-check"** ("Checking…") runs Refresh from YouTube. It is locked while running.
- Announced as status, not alert: it is a warning, not a failure.

### 5.5 Riding along (live eligibility)

Logic in `LIVE_ELIGIBILITY_GLOSSARY` and `canCreateBroadcasts()`.

- **Shown only when the mode is riding.** It is silent when the mode is unknown (nothing has been
  refused yet) and when driving.
- Label: "Riding along".
- Meaning **(exact)**: "YouTube is refusing to let this channel create broadcasts. That is YouTube's
  decision about the channel, not a fault in this app or in your sign-in."
- Remedy **(exact)**: "Create the broadcast in YouTube Studio. Everything else here still works — the
  list, the signal-in readout and the player all follow whatever Studio made."
- Evidence: "What YouTube said", with YouTube's reason code and message verbatim. Shown only when
  YouTube gave them.
- Announced as status. There is nothing to press.
- **Effects elsewhere:**
  - Prepare: today no form is offered. **[REDESIGN]** The form is shown with every control
    unavailable, each referencing the riding reason (4.6).
  - Edit is unavailable.
  - The prepare-and-go key fails, and the refusal is recorded (4.6.1).
  - The Broadcasts list says editing is off.
  - Read-only features keep working.
  - Riding never changes health.
- **The other modes' copy**, shown in Settings:
  - Unknown: "Not yet known", "This app hasn't tried to create a broadcast on this channel yet, so
    whether YouTube will allow it is still an open question." / "Prepare a broadcast once and the
    answer is recorded."
  - Driving: "Creating broadcasts", "YouTube allows this channel to create broadcasts, so this app
    can prepare and schedule them for you."

### 5.6 If OBS starts, and "Nothing will air" **[PR #76]**

**Why.** Test 4 (2026-12-06, production channel) measured the following:
- YouTube airs video only on a broadcast bound to the key OBS pushes to, with auto-start on.
- With nothing bound, OBS reports that it is streaming and YouTube reports that it is receiving,
  but nothing is on air. Neither side shows an error.
- The habit that "fixes" it, opening Studio's Stream tab, quietly makes a broadcast on the key with
  the **previous show's title and visibility**. That can be public the moment the page loads.
- Each broadcast is single-use, so the next show starts with nothing bound again.

**Source.** Pushed `air` (`AirReadout`): a state, its label and meaning from `AIR_GLOSSARY` (3.2),
the title when one broadcast answers, and the leftovers. The server computes it on every background
refresh at no extra quota (pure `listWhatWillAir`).
- **Unknown, not nothing.** The state is unknown when no default key is set, or the upcoming list
  was not read.
- **Leftovers while on air.** `leftovers` is null while something is on air, because the server
  stops reading at the live broadcast.

**Today.** The status summary shows "If OBS starts" with the label, the meaning on hover, and "·
{n} not made here". The broadcast list's verdict says the same thing in a full sentence when the
list is read. No notice escalates.

**Required behaviour (the designer decides how it looks):**
- **Always visible.** The "If OBS starts" status is visible on every page whenever state exists. It
  is never hidden behind a request, a hover or a page change. It is a status, announced politely
  when it changes.
- **The five states are told apart in words**, not only by colour.
  - "Not known" never reads as "Nothing will air".
  - "Two could air" is a warning.
  - "Nothing will air" is the most serious.
- **Urgent warning.** When the state is "Nothing will air" *and* the operator is about to go live,
  the status becomes an urgent warning. "About to go live" means any of:
  1. video is arriving on the key: pushed `ingestion` reads "Receiving video" or "Arriving with
     problems". OBS is already streaming into nothing; this is the most urgent case;
  2. a broadcast this app prepared, from pushed `prepared`, is scheduled to start within the next
     30 minutes, or its start has passed;
  3. a title is waiting to land: the server's armed latch, after a preset or ad-hoc update was
     applied while idle.
- **What the urgent warning says:**
  - that starting OBS now airs nothing;
  - that YouTube will receive the stream with no broadcast to put it on;
  - the remedy: prepare a broadcast in this app (a direct way to the Schedule page), or press the
    prepare-and-go key;
  - that opening YouTube Studio is not the fix.

  It uses the glossary meaning **(exact)** as its core sentence.
- **How it behaves.**
  - Announced once as an alert when it escalates. It does not repeat the alert while the condition
    holds.
  - It returns to a plain status as soon as the state leaves "Nothing will air", or the trigger no
    longer holds.
  - It cannot be dismissed while both hold, because a dismissed warning is how the show starts
    into nothing.
- **Support needed.**
  - Trigger 1 uses pushed `ingestion`. The server refreshes it about once a minute only while live
    or in the first 30 minutes of an armed latch. Otherwise it is fresh only after "Check now". The urgent warning must use the reading
    only when it is recent (under 2 minutes old).
  - Trigger 2 uses `prepared.scheduledStartTime`, which is pushed.
  - Trigger 3 needs a server change: the armed latch is not in pushed state today. Add it (for
    example `armed: boolean`) to `DashboardState`.
  - For the same reason, a start time from a broadcast not made here needs the server to push the
    next scheduled start among upcoming broadcasts.
- **In Companion.** The same state drives `air_state`, `air_label` and `air_title`, and a
  "Nothing will air" feedback (7).

### 5.7 Not made here (Studio leftovers) **[PR #76]**

**Trigger.** An upcoming broadcast bound to the encoder's key without an ownership record. The
list entry's `leftover` is true; pushed `air.leftovers` lists them with title, privacy and
auto-start, auto-start first.

**Shown today, and required:**
- In the broadcast list, on Live and Broadcasts: the marker "Not made here" with its explanation
  (4.2).
- In the status summary: "· {n} not made here" after the "If OBS starts" label.
- In Companion: `studio_leftovers` (count), `studio_leftover_title`, and a "Studio leftover"
  feedback.
- In prepare-and-go answers: a public auto-start leftover refuses the press. Others are named in
  the ready answer (4.6.1).

**Operator action.** Delete it on Broadcasts with the usual confirmation (4.5), or make it private
in Studio.

**Never.** Automatic deletion of a broadcast the app did not create.

### 5.8 Session expiring

Logic in `lib/session.ts` (`expiryNotice`).

- **Shown when** signed in and within 7 days of the 90-day cap. Copy:
  - "Your sign-in expires today. Stay signed in to avoid being interrupted."
  - "Your sign-in expires tomorrow. Stay signed in to avoid being interrupted."
  - "Your sign-in expires in {n} days. Stay signed in to avoid being interrupted."
- **"Stay signed in"** ("Renewing…") calls `POST /api/auth/reauth`, without asking for the password
  again, then re-reads who am I.
- **On failure** the error is shown next to the deadline, never in place of it. The error is
  announced as an alert.

### 5.9 Update

Desktop only. Logic in `lib/whatsNew.ts` (`describeUpdate`).

- **Downloading:** "Update v{x} downloading" / "Downloading in the background ({pct}%). Nothing
  restarts until you say so."
- **Downloaded:** "Update v{x} ready to install" / **(exact)** "Installing restarts the app —
  Companion drops for a few seconds. Do this off air."
  - "Install & restart" ("Installing…") calls `POST /api/dashboard/app/update/install`. Message:
    "Installing update — the app will restart". The action stays locked after success.
  - **[PR #71]** It asks first **(exact)**: "Install the update and restart now? Companion loses its
    connection for a few seconds — do not do this mid-stream." It sends `{confirm: true}`. The
    server refuses without it, and refuses non-admins.
  - **[PR #71]** A signed-in user sees the same notice with " An admin can install it." added to
    the note, and no install action.
- **Download failed (with a version):** "Update v{x} couldn't download" / "The download failed —
  you're still on the current version. Retry when you're ready." "Retry download" ("Retrying…")
  runs a check.
- **Nothing shown** for unsupported, checking, idle, or an error with no version.
- **"What's in it"** appears when notes exist and opens What's New for the offered version.
- **Never installs on its own.** The install happens only on an explicit press.
- **Errors today.** The update check and install routes answer some errors as `{error: "string"}`,
  not `{error: {code, message}}`, so the dashboard shows "Request failed (409)".
- **[REDESIGN]** Every update error reaches the operator as a human sentence. A bare status code
  such as "Request failed (409)" is never shown. The mapping:

  | Server answer | Shown |
  |---|---|
  | "This build does not update itself." | "This version of the app does not update itself." |
  | "No update is staged to install." | "There is no downloaded update to install. Check for updates first." |
  | "Update check failed." (500) | "Could not check for updates. You are still on v{current}; try again later." |
  | CONFIRMATION_REQUIRED | Ask the install question (above), then retry with confirmation. |
  | FORBIDDEN (user) | "Only an admin can install updates." |
  | Network failure or no answer | "Could not reach the app to install the update. Nothing was installed." |
  | Any other | The server's words. If there are none: "The update could not be installed. Nothing has changed; the app is still on v{current}." |

  - Support needed: either `api.ts` reads a string `error` as the message, or the server answers
    these routes with the standard `{error: {code, message}}` body. One of the two, in the same
    change.

---

## 6. The `/fill` flow, end to end

**Purpose.** Lets a Companion key that needs typed input (a lecture topic, a speaker's name) get it
from a person. Companion cannot show a prompt (issues 002, 003).

### 6.1 Ways in

1. **A Companion key opens the fill URL.** The address is `{base}/fill?preset={id}`, plus
   optionally `&redirect={url}`. Presets offer it under "Copy URL". `{base}` must be the server's
   reachable base URL **[REDESIGN]** (7.1).
   - Today `redirect` is honoured for any `http(s)` URL (issue 003, LAN trust). Anything else is
     dropped silently (`lib/fillRoute.ts`).
   - **[REDESIGN]** (owner's decision, being built on `feat/undo-category-and-fill-redirect`) Only
     these redirect targets are allowed:
     1. `redirect=companion`, which goes to the saved Companion address (4.16.9);
     2. an absolute `http(s)` URL with exactly the saved Companion address's origin (scheme, host
        and port);
     3. an `http(s)` URL whose host is `localhost`, a loopback or private IP literal (127.0.0.0/8,
        10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, `::1`, fc00::/7), or a name ending in `.local`;
     4. a relative path on the same origin as the fill page: it starts with a single `/`.
        `//host` and `/\host` are other origins, not relative paths.
   - Everything else is refused (6.2). That covers other domains, other schemes such as
     `javascript:` or `data:`, and `redirect=companion` with no address saved.
   - **No DNS lookups.** A host is judged by its text alone. A domain that resolves to `127.0.0.1`
     is allowed only through the saved Companion address.
2. **A Companion "Request fill" key** sends `POST /api/dashboard/fill-request {presetId}`.
   - The server keeps a single pending request, which lives for 30 s and is replaced by a newer
     press.
   - It is pushed to every open dashboard as `fillRequest`. Each one opens the fill step once
     (4.12).
   - If a phone push topic is set, the server also sends an ntfy notification:
     - title `Fill “{title}”`, message "Tap to fill and apply on this phone.";
     - tapping it opens `{base}/fill?preset={id}`, with no redirect;
     - `{base}` is `PUBLIC_ORIGIN` if set (the server's owner sets it; the Public base URL any
       operator may write, so it comes second), else the public base URL, else the host Companion
       called only when it is an IP literal a phone can open (not loopback, link-local or
       unspecified), else this machine's LAN address with the port kept. A host *name* is never
       used: `host.containers.internal` cannot be opened by a phone, a name such as
       companion.hamzacami.org resolves to 127.0.0.1, and a Host header can be forged (QA
       2026-12-10, CMP-07; review of #108). The LAN address skips container and VM bridges
       (podman0, docker0, virbr0, …) and uses a VPN interface only when there is no other.
   - The Activity feed gets a warning if only `localhost` is reachable ("Set a Public base URL in
     the dashboard.") or if the push fails.

### 6.2 The fill page

- **Gates.** It sits behind sign-in, so an unsigned phone gets the sign-in screen, then returns. It
  skips the setup gate. It is complete on its own, with no page list and no status summary.
- **Loading.** It loads presets: "Opening fill…".
- **Unknown preset:** `No preset matches “{id}”. Check the button’s preset id.`
- **Preset without variables.** It is applied **once**, guarded so a reload does not apply it again:
  `Applying “{title}”…` / "Firing the preset action.". Then:
  - with a redirect, the browser goes there ("Returning to Companion…");
  - otherwise "Applied “{title}”" / "Live target updated on YouTube." A create is headed
    "Created", and an update names the broadcast it retitled: "Updated “{was}” on YouTube.", with
    "Its start moved to now." when it was (QA of #121, UX 6).
- **Refused redirect [REDESIGN].** A redirect outside the allowed targets (6.1) is never followed.
  - The page says that the preset was applied, and why it is not returning. It names the refused
    address, and points to Settings → Companion address (4.16.9), where an admin can allow it.
  - The refusal is announced with the phase.
  - Applying does not depend on the redirect. A refused return never blocks or undoes the apply.
- **Preset with variables.** The fill step (4.12).
  - Success: redirect, or the applied state.
  - Cancel: go to the dashboard (`/`).
- **Failure.** "Can’t apply", the error, and "Open dashboard". The page stays put; it never
  redirects after a failure.
- The current phase is announced as status.
- Applying follows the preset-press rule (4.10): with nothing that will air, the page says "Will
  create a new broadcast, starting now" and creates it on "Create broadcast", never just by
  opening the link.

---

## 7. Companion-related information the dashboard provides

### 7.1 The reachable base URL **[REDESIGN]**

**What it is for.**
- The address other machines use to reach this app: Companion's "Middleware base URL" setting
  (exposed back as `$(ytmeta:dashboard_url)`), and phones opening fill links.
- Today the dashboard never shows it. Fill links are built from whatever address the dashboard is
  open at, so the desktop window at `localhost` produces links nothing else can open.

**Required.**
- **Fill links** (4.10, 6.1) are built from the reachable base URL, never from `location.origin`.
- **Shown where the operator needs it**, with a copy action (same plain-HTTP fallback and failure
  message as every other copy):
  - in Settings, as "this app's address" for Companion setup and phones, next to the device-key
    and phone-push settings;
  - on Presets, beside the fill links.
- **Where the address comes from**, in the same priority the server already uses for ntfy links
  (`phoneBaseUrl` in `packages/server/src/core/baseUrl.ts`):
  1. `PUBLIC_ORIGIN` on a hosted install, then the "Public base URL" set under Companion & phones
     (4.16.8);
  2. the host the request reached the server on, when it is an IP literal a phone can open (the
     Companion-facing address keeps a host name; the phone's never does, see 6.1);
  3. otherwise (loopback such as the desktop window, a container-only name, or for the phone any
     name) the machine's LAN IPv4 (`lanIPv4`), keeping the port.
- **When none is reachable** (loopback only, and no LAN address detected), say so plainly
  **(exact)**: "Other machines can't reach this app. Set a Public base URL under Companion &
  phones." A session that cannot change the Public base URL (a user, on an install with accounts)
  is told instead **(exact)**: "Other machines can't reach this app. Ask an admin to set a Public
  base URL under Companion & phones." Do not show a `localhost` link as if it would work elsewhere.
- **Plain HTTP.** On a LAN install the address is `http://`. The dashboard must not rewrite it to
  `https://`.

**Server support needed.**
- The logic exists, but no route exposes it to the dashboard.
- Add the computed base URL, with where it came from (public setting, request host, or detected LAN
  address), to an existing read such as `GET /api/dashboard/app` or `GET /api/setup/status`, or to
  a new `GET /api/dashboard/base-url`.
- Readable by any session, because it is not a secret.
- Recomputed per request, so a changed public base URL or network shows at once.

### 7.2 Everything else

- **Device keys** (Settings → Machines, 4.16.3).
  - The module's "Device token" setting takes one. It is shown once.
  - Leave it blank on an install without accounts.
  - On a hosted install with no key, the module's dropdowns stay empty, and only actions and the
    live socket are covered by the grace period.
- **The key requirement** (4.16.3) decides whether keyless Companion connections are accepted.
- **Cross-site protection** (4.16.4) **[PR #71]** does not affect Companion. Companion sends no
  browser markings.
- **The fill URL** and the **API body** `{ "presetId": "{id}" }` per preset (4.10).
- **The Companion address [REDESIGN]** (4.16.9). Where the fill page may return to:
  `redirect=companion`, or a URL on that origin (6.1).
- **The button label (slug)** per preset (4.11). It appears on the Companion button instead of an
  Arabic title that would render as boxes.
- **The state webhook** (4.16.7) and **phone push** (4.16.8).
- **"Where a press lands"** (issue 076). Companion shows `target_state` and `target_title` from
  pushed `target`. The dashboard settles the target by pinning (4.2).
  - Target states **(exact)**: "On air", "Pinned", "Best guess", "Not known yet", "No broadcast".
  - "Channel default" was removed by **[PR #68]**.
- **"If OBS starts" and leftovers [PR #76]** (module 2.6.0). These come from the same pushed `air`
  as the dashboard:
  - variables `air_state` (on-air, will-air, contested, nothing, unknown), `air_label` ("Nothing
    will air", …) and `air_title`;
  - `studio_leftovers` (count) and `studio_leftover_title` (the first, auto-start first);
  - feedbacks "Nothing will air (PRD-18)" and "Studio leftover on the OBS key (PRD-18)".

  The dashboard and Companion must always agree, because both read one field.
- **Prepare and go [PR #76].** The Companion action "Prepare and go (make sure the show will air)"
  calls `POST /api/dashboard/broadcasts/prepare-and-go` (4.6.1).
  - It sets `go_state`: `working`, then `ready` only on an explicit ready answer. Anything else,
    including an unreachable app, sets `failed` or `refused`.
  - Each value is confirmed before the action goes on: the module reads `go_state` back through
    Companion (`parseVariablesInString`) until it shows the value, because Companion 5.1.4 commits a
    module's variables up to 20 ms late and runs the group's next step as soon as the action
    resolves. Nothing is sent until `working` is confirmed, and the action resolves only once the
    answer is. So the Logic: If never reads the previous press's `ready` (QA 2026-12-10, CMP-09).
  - It sets `go_message` to the answer's words.
  - A `go_state` feedback reflects it. The module's ready-made key is "Prepare and go (does not
    start OBS)". Starting OBS is the operator's own Action Group step (4.6.1).
  - The dashboard has no control for it. Its effects show in the list, "If OBS starts", the
    made-here record and Activity.
- **Fields in pushed state used by Companion but not shown on today's dashboard:** `displayLabel`,
  `slugPng`, `titlePng`, `target` and `prepared`. **[REDESIGN]** `target` and `prepared` are shown
  (3.2).
- **The API on/off switch** is shared. Companion can flip it too (`PUT /api/dashboard/service`).
- **The operator guide** (`/guide`) covers Companion setup. It is linked from the status summary,
  the Activity "How to fix" links, the setup screen and Settings.

---

## 8. Accessibility behaviours to keep

- **Dialogs.** Every question or form that stands in front of the page:
  - is a named dialog;
  - takes focus to its first sensible control ("Keep it" for delete);
  - keeps Tab inside it;
  - closes on Escape;
  - returns focus where it came from (`lib/useDialogFocus.ts`).

  **[PR #70]** This extends to the preset editor, fill step, ad-hoc update and What's New. Before
  #70 they had Escape only.
- **Nested Escape.** Escape closes only the innermost layer: the calendar before the edit form, and
  the binding question before anything behind it.
- **A press outside.** It cancels a dialog. The press that opened a dialog never also answers it,
  and is never passed through to what is behind **[PR #70]**.
- **Announcements.**
  - Polite (status): target conflict, riding, update, session, the "target is gone" aftermath, the
    disagreement sentence, the fill preview, the fill page phase and transient messages
    **[PR #70]**.
  - Alert: connection lost, can't reach YouTube, sign-in and invite refusals, and the session
    renewal error.
  - A target conflict must never be an alert.
- **First-load placeholders.**
  - They announce their waiting text once, through a polite region that starts empty.
  - The placeholder shapes are hidden from assistive technology.
  - They appear only on the first load of something never read. A refresh keeps what is shown.
  - They give way to failure or empty text rather than waiting forever.
  - Motion must respect reduced-motion preferences (issue 073).
- **Choices and toggles.**
  - The target picker is a single-choice group with one checked choice at all times.
  - The Activity filters expose which one is pressed.
  - The API switch is a switch, with a name that says what pressing it will do.
  - The health explanation is a disclosure, wired to the region it opens.
- **Invalid and locked inputs.**
  - Required variables left empty and stale key ids are marked invalid.
  - Locked setup controls reference their lock reason, so the reason is read with the control.
- **Direction.** Every place that shows or takes Arabic-capable text takes its direction from the
  content. That covers preset titles and descriptions, broadcast titles, form inputs, the fill
  preview, activity messages, What's New items and the status title. Multi-line text takes it per
  line **[PR #70]**.
- **Labels.**
  - Every input has a label.
  - The date's label covers the day and the time.
  - The time input has its own name.
- **Navigation.** A labelled navigation landmark, the current page exposed, and scroll restored on
  back and forward.
- **Reasons, not silence.** Every unavailable action says why: paused, no target, nothing to undo,
  riding, on air. A locked control is never left greyed in silence (issue 070).
- **Keyboard.** The calendar needs no mouse. Every action can be reached by keyboard.
- **Masked secrets.** Client secrets, refresh tokens and passwords are masked.
- **Text first.** States are told apart by words, not only by colour. The three signal states, the
  quota levels and the health states each carry a word.

---

## 9. API map

`/api/dashboard/*` needs a session on deployments that sign in. An install without accounts lets
everything through. "Session" means a signed-in person; a Companion device key is also admitted on
every route that is not admin-only. "Admin" means refused for users and for device keys. Costs are
YouTube quota units as charged since **[PR #68]**: 1 per live-broadcast, live-stream or video read
call; 50 only for a video write.

| Method | Path | Purpose | Role | Cost |
|---|---|---|---|---|
| GET | `/api/auth/me` | Who am I; whether sign-in is required; session expiry | any | – |
| POST | `/api/auth/login` | Sign in (5 tries per 15 min) | anonymous | – |
| POST | `/api/auth/logout` | Sign out | signed in | – |
| POST | `/api/auth/reauth` | Renew the session without the password | signed in | – |
| GET | `/api/auth/invite?token=` | Inspect an invite (role, or why it is dead) | anonymous | – |
| POST | `/api/auth/invite?token=` | Redeem: set username and password, signs in | anonymous | – |
| GET | `/api/setup/status` | Connected? Mode, client, eligibility, redirect URI | any session | – |
| POST | `/api/setup` | Save pasted credentials; the server restarts | admin | – |
| POST | `/api/setup/oauth/start` | In-app consent; waits for the browser (501 if unavailable) | admin | – |
| POST | `/api/setup/oauth/authorize` | Hosted consent; returns Google's URL | admin | – |
| GET | `/api/setup/oauth/callback` | Google's return address (hosted) | – | – |
| POST | `/api/setup/disconnect` | Discard the saved sign-in; back to setup | admin | – |
| GET | `/api/dashboard/app` | Version, release notes, update status. **[REDESIGN]** Proposed to also carry the reachable base URL (7.1). | session | – |
| POST | `/api/dashboard/app/update/check` | Check for an update now | session | – |
| POST | `/api/dashboard/app/update/install` | Install and restart. #71: admin, needs `{confirm:true}` | session (#71: admin) | – |
| GET | `/api/dashboard/state` | Current pushed state (seed and fallback poll), including `air` **[PR #76]** | session | – |
| WS | `/api/dashboard/ws` | Live state | session or device key | – |
| GET | `/api/dashboard/stream` | Live state, SSE fallback | session | – |
| PUT | `/api/dashboard/service` | API on/off `{enabled}` | session | – |
| GET/POST | `/api/dashboard/presets` | List and create presets | session | – |
| PUT/DELETE | `/api/dashboard/presets/:id` | Update and delete a preset | session | – |
| GET | `/api/dashboard/presets/export` | Backup file | session | – |
| POST | `/api/dashboard/presets/import` | `{presets, mode: replace or merge}` | session | – |
| GET/PUT/PATCH | `/api/dashboard/settings` | Default category, default binding, privacy for new broadcasts, same-slot window, shared-key policy | session | – |
| GET/PUT | `/api/dashboard/webhook` | State webhook URL | session | – |
| GET/PUT | `/api/dashboard/notify` | ntfy topic, server, public base URL | session | – |
| GET | `/api/dashboard/categories` | YouTube categories (cached per process) | session | 1 |
| GET | `/api/dashboard/streams` | Ingestion keys (cached 30 s) | session | 1 per page |
| GET | `/api/dashboard/broadcasts` | The list with verdict, reasons, `appCreated`, `leftover` and `air` **[PR #76]** | session | ~3 |
| GET | `/api/dashboard/broadcasts/prepared` | The made-here record | session | – |
| POST | `/api/dashboard/broadcasts/prepare` | Create, bind, set category at create | session | 2, plus sweep; 51 more if the category falls back to the video |
| POST | `/api/dashboard/broadcasts/prepare-and-go` | **[PR #76]** Reuse or create a bound auto-start broadcast; answer whether OBS may start. Never starts OBS. | session or device key | 2 list reads; plus 2 and sweep when it creates |
| POST | `/api/dashboard/broadcasts/retire` | Remove stale app-created broadcasts | session | per removal |
| GET | `/api/dashboard/broadcasts/:id/edit` | Edit form read | session | 1, or 2 when the category is read from the video |
| PATCH | `/api/dashboard/broadcasts/:id` | Save an edit (changed fields only) | session | see 4.4 |
| DELETE | `/api/dashboard/broadcasts/:id` | Delete, `{confirm:true}` | session | 2 |
| GET | `/api/dashboard/ingestion` | Signal on the default key | session | 1 (0 with no key) |
| PUT | `/api/dashboard/target` | Set or clear the pin `{id, label}` or null | session | – |
| GET | `/api/dashboard/logs` | Activity feed (last 200) | session | – |
| POST | `/api/dashboard/action/preset` | Apply a preset `{presetId, vars}` | session or device key | write |
| POST | `/api/dashboard/action/update` | Ad-hoc update | session or device key | write |
| POST | `/api/dashboard/action/privacy` | `{mode:"toggle"}` | session or device key | write |
| POST | `/api/dashboard/action/undo` | Revert the last change. **[REDESIGN]** Includes the category (4.14). | session or device key | write; the video fallback adds its cost |
| POST | `/api/dashboard/action/refresh` | Refresh from YouTube; refused while paused (`SERVICE_DISABLED`), as 4.1 says and the code does (QA 2026-12-10, SET-02) | session or device key | read |
| POST | `/api/dashboard/fill-request` | Companion asks for a fill `{presetId}` | session or device key | – |
| GET | `/api/dashboard/people` | People and roles | admin | – |
| PUT | `/api/dashboard/people/:id/role` | Change role | admin | – |
| DELETE | `/api/dashboard/people/:id` | Remove a person | admin | – |
| GET | `/api/dashboard/people/:id/sessions` | That person's devices | admin | – |
| DELETE | `/api/dashboard/people/:id/sessions/:sid` | Sign one device out | admin | – |
| GET/POST | `/api/dashboard/people/invites` | List and create invites | admin | – |
| DELETE | `/api/dashboard/people/invites/:id` | Withdraw an invite | admin | – |
| GET/POST | `/api/dashboard/devices` | List and create machine keys | admin | – |
| DELETE | `/api/dashboard/devices/:id` | Revoke a key | admin | – |
| GET/PUT | `/api/dashboard/devices/grace` | Key requirement evidence and switch | admin | – |
| GET/PUT | `/api/dashboard/cross-site` | **[PR #71]** Cross-site evidence and switch | admin (works without accounts) | – |
| GET | `/api/dashboard/audit?limit&notable` | Audit log | admin | – |

Notes:
- Action routes always answer HTTP 200, with a success or error body.
- Error bodies are `{error: {code, message}}`.
- Codes the dashboard shows include: SERVICE_DISABLED, NO_UNDO_AVAILABLE, BUSY_TRY_AGAIN,
  NETWORK_ERROR, FORBIDDEN ("Your account cannot do that — ask an admin"),
  BROADCAST_LIMIT_REACHED, BROADCAST_STATE_LOCKED, CONFIRMATION_REQUIRED, LIVE_NOT_ELIGIBLE,
  INVALID_PRESET, MISSING_TEMPLATE_VARS, OAUTH_NO_REFRESH_TOKEN, GO_REFUSED **[PR #76]** and
  YOUTUBE_AUTH_ERROR (which a refused refresh token now raises, **[PR #77]**).
- Exceptions: the update check and install routes answer some errors as `{error: "string"}` (5.9).
  The prepare-and-go route adds a `go` object to every answer, error or not (4.6.1).
- The webhook URL must start with `http://` or `https://`: "The webhook URL must start with http://
  or https://".
- Companion also uses `/api/action/*`, the same actions under the older path. Both paths are kept.
- **[REDESIGN]** The Companion address (4.16.9) needs a read for any session and a write for
  admins. Its route and field name come with the PR from `feat/undo-category-and-fill-redirect`.

---

## 10. Reuse guide

### 10.1 Keep: pure logic and contracts (no presentation inside)

- `packages/web/src/api.ts`: the typed client, error handling, session-lost hook and the
  WS → SSE → poll transport.
- `packages/web/src/lib/`:
  - `appInfo.ts`, `broadcastEditForm.ts`, `connection.ts`, `connectReturn.ts`,
    `dateTimeField.ts`, `fillRoute.ts` (its redirect rule changes, 6.1 **[REDESIGN]**);
  - `firewallGuidance.ts`, `healthExplainer.ts`, `logFeed.ts`, `nav.ts`, `prepareForm.ts`,
    `session.ts`;
  - `streamBinding.ts`, `template.ts`, `watch.ts`, `whatsNew.ts`;
  - `clipboard.ts` **[PR #70]**.
- Hooks: `lib/useCopied.ts`, `lib/useDialogFocus.ts`, `lib/useEscape.ts`.
- `packages/web/src/pages/context.ts`: the contract every page reads.
- `packages/shared/src/` (`@app/shared`):
  - `glossary.ts`: the canonical copy for broadcast state, health, target conflict, ingestion,
    target, target state, live eligibility and prepared. Use it; do not restate it.
  - `air.ts` **[PR #76]**: `AIR_GLOSSARY`, `describeAir`, and the air and leftover shapes.
  - `bidi.ts` **[PR #76]**: `isolate()` for titles inside sentences.
  - `contract.ts`, `schema.ts`: the shapes;
  - `retire`, `prepared`, `broadcastEdit` (`setupLock`, `AIRED_LIFECYCLE_STATES`) and
    `deleteConfirmation`.

### 10.2 Extract before replacing: logic that lives inside today's components

| File | Logic to lift out |
|---|---|
| `App.tsx` | State transport wiring; fill-request handling (once per id, refetch, supersede, close only if untouched); optimistic API switch with rollback; preset import and export; message timer |
| `main.tsx` | Boot gate order and probe-failure rules |
| `components/BroadcastList.tsx` | `disagreement`, `verdictTone`, `when`, `subjectFor`; the session list cache and `resetBroadcastCache` **[PR #70]** |
| `components/IngestionReadout.tsx` | `newerOf` (newest reading wins), `sinceLabel` |
| `components/SettingsPanel.tsx` | `graceVerdict`, `settle`, `formatDay`, `formatMoment`; disconnect wait |
| `components/SetupScreen.tsx` | `waitForReady` (15 s restart wait) |
| `components/PresetFillModal.tsx` | Last-used storage per preset |
| `components/PrepareBroadcast.tsx` | Effective category for the cost line; the "ready to create" rule; post-create reset **[PR #70]** |
| `FillPage.tsx` | The phase machine and the apply-once guard |
| `components/StreamBindingField.tsx` | Confirm-before-save rule, follow-the-saved-value rule |

### 10.3 Replace: presentation

- All of `components/*.tsx` markup and every page's markup in `pages/*.tsx`, `FillPage.tsx`.
- `styles.css`, `fonts/`.
- `lib/lamps.ts`, which maps glossary key colours to today's styles.

Tests currently pin many behaviours through today's markup. Port them, rather than drop them, when
the markup changes:
There are 44 web test files with 478 cases on `d97f627`.
- Areas: StatusRail (including the "If OBS starts" readout **[PR #76]**), NavBar, BroadcastList (51
  cases, including the "Not made here" flag **[PR #76]**), PrepareBroadcast, PreparedList,
  EditBroadcastModal, DateTimeField, IngestionReadout, WatchPanel, PresetFillModal, PresetsPage.
- Areas, continued: SettingsPanel (46 cases), SetupScreen, SetupPending, LoginScreen, InviteScreen,
  SessionNotice, ReauthBanner, TargetConflictBanner, RidingModeNotice, HealthExplainer, AdHocModal,
  ActivityPanel, StreamBindingField.
- Areas in open PRs: UpdateBanner **[PR #71]**.
- Tests that assert behaviour the redesign changes **[REDESIGN]** must be rewritten to the new
  rule, not ported as they are. For example, PrepareBroadcast's "offers no creation controls in
  riding mode" becomes "shows creation controls unavailable, with the reason".

The `lib/*.test.ts` files test pure logic, including `lib/clipboard.test.ts`, and should pass
unchanged.

---

## 11. Parity checklist

One line per feature or behaviour. **[T]** = asserted by a current web test.

### Shell, gates and state

1. Invite links open the invite screen ahead of sign-in and setup. [T]
2. A "Starting…" state shows until who-am-I and setup status have both answered.
3. A failed who-am-I is treated as no sign-in. A failed setup probe is treated as connected.
4. Sign-in is required on deployments with accounts and never shown on ones without. [T]
5. Any 401 from a guarded route, at any time, brings back the sign-in screen.
6. After sign-in the page reloads, so every part of the dashboard re-fetches with the new session. [T]
7. Fill links skip the setup gate but not sign-in.
8. Unconnected: setup for an admin or an install without accounts; "setup pending" for a user. [T]
9. A user never sees admin controls, not even before the role is known.
10. Six pages, each with its own URL: Live, Presets, Schedule, Broadcasts, Activity, Settings. [T]
11. The current page is indicated. Live counts as current only on Live. [T]
12. The on-air state is perceivable from every page through the page list. [T]
13. Unknown paths go to Live, replacing the URL.
14. A new page starts at its beginning; back and forward restore scroll.
15. State is seeded on load, then arrives by WebSocket, then SSE, then a 5 s poll.
16. App info is read on load and every 60 s.
17. Presets, defaults, webhook, phone push, categories and keys are read once on load. A failed
   defaults or webhook read leaves "none" without an error. [PR #70]
18. Transient messages last 3.2 s; a new one replaces the old with its own full time. [PR #70]
19. Transient messages are announced from a region that stays present. [PR #70]
20. Error messages use the server's text, or "Request failed ({status})", or the non-data-reply
   sentence. [T]
21. Titles inside server sentences are isolated, so an Arabic title cannot reorder the sentence
   around it. [PR #76]
22. Titles inside sentences the dashboard builds itself are isolated the same way (`isolate()`).
   [REDESIGN]
23. Losing the server, or no state for 60 s, is told plainly as an alert. It is never a silent
   display of old state. [REDESIGN]
24. While the server is lost or stale, every pushed readout is marked out of date, with the time of
   the last state. [REDESIGN]
25. Recovery is automatic and announced as status. Refresh from YouTube is never offered as the fix.
   [REDESIGN]

### Persistent status summary

26. Product name, the "Companion → YouTube Live" line and the operator guide link (new tab).
27. API switch "YouTube API", with "Live" or "Paused" and its note. [T]
28. The API switch is locked and shown on until the first state arrives. [T]
29. The API switch flips at once, rolls back on failure, and reports with a message.
30. On-air state "On Air"/"LIVE" or "Idle"/"IDLE" from the glossary. [T]
31. No target: "No broadcast — create or go live on YouTube". [T]
32. The cached title, with direction from content. [PR #70]
33. Target readout today: None, Live broadcast, the pin label (or id), or Chosen automatically. [T]
34. The target readout shows the target-state glossary ("On air", "Pinned", "Best guess", "Not known
   yet", "No broadcast") with meanings. "Best guess" and "Not known yet" are told apart.
   [REDESIGN]
35. The prepared readout is shown ("Prepared and bound", "Prepared, not bound", "Nothing prepared"),
   with its meaning. [REDESIGN]
36. "If OBS starts" readout: one of "On air", "Will air", "Two could air", "Nothing will air", "Not
   known", with the glossary meaning. Absent until the server has an answer. [PR #76] [T]
37. The readout adds "· {n} not made here" when leftovers stand on the key. [PR #76] [T]
38. "Not known" never reads as "Nothing will air". [PR #76]
39. "If OBS starts" is visible on every page whenever state exists, as a status. [REDESIGN]
40. Privacy readout.
41. Health label from the glossary, expandable to its meaning. [T]
42. Health remedy: "See firewall steps" for offline, "Reconnect YouTube" for auth error, none
   otherwise. [T]
43. The server's health message is shown when sent. [T]
44. Pipeline: Processing or Ready.
45. Quota used/limit with levels at 75 % and 90 %, no divide by zero, never above 100 %. [T]
46. "Refresh from YouTube" with "Refreshing…", locked while running and while paused. [T]
47. "Cache updated {time}" or "Awaiting first refresh…".
48. API console link to `/docs`.
49. Account name and "Sign out" when signed in; absent without accounts. [T]
50. Version marker that opens What's New; absent with no version. [T]
51. The on-air signal is used for nothing but being on air. [PR #70]

### Live page

52. Live shows the read-only broadcast list, the on-air actions, Signal in and Audience view, in
   that order.
53. On-air actions note: "These write straight to the broadcast above, without a preset. Undo
   reverts the last change this app made."
54. Undo is unavailable while busy, paused or with nothing to undo, and names the change it would
   revert.
55. Undo restores the category too, through the guarded broadcast update, with the
   `videos.update` fallback. [REDESIGN]
56. Toggle privacy is unavailable while busy, paused or with no target, and says why.
57. Ad-hoc update is unavailable while paused, and with no target. [PR #70] [T]
58. The Live list offers no per-broadcast actions (copy, edit, delete). [T]

### Broadcast list

59. One fetch per browser session, shared by Live and Broadcasts; never polled. [T]
60. "Refresh list" re-reads; "Reading…" while running. [T]
61. The read's cost is stated in quota units. [T]
62. Nothing is read while paused or before the paused state is known. [T]
63. Paused text names the pin actions will resume onto, or says it will choose automatically. [T]
64. Unknown API state: "Waiting for the connection…".
65. First-read placeholder announces "Reading the channel…" once. [T]
66. A refresh keeps the broadcasts shown; a failure keeps them and shows the error. [T]
67. The placeholder gives way to the failure, and never returns after a later press. [T]
68. The session copy is dropped after a create, retire or delete elsewhere. [PR #70] [T]
69. The verdict comes first, in the server's words, with a warning tone when contested, unknown,
   dangling or nothing airs. [T]
70. Verdict for no default key: "No default ingestion key is set, so the app cannot say which
   broadcast will air. Set the default stream in Settings to the key OBS pushes to." [PR #76]
71. Verdict for nothing bound: "Nothing will air. No upcoming broadcast is both attached to “{key}”
   and set to auto-start, …. Prepare one first." [PR #76]
72. Exactly the broadcast that will air is marked, and says so in its own entry. [T]
73. Entries show the evidence: start, key, auto-start and privacy. [T]
74. Competing broadcasts are all flagged; no single winner is shown. [T]
75. "Read against “{title}”, the channel's only ingestion key." when that is how the key is known.
76. One where-actions-land sentence: on air, or the pin disagreement, never both. [T]
77. Disagreement: the pin no longer listed; live elsewhere; another broadcast will air. [T]
78. No disagreement sentence when the pin and the airing broadcast agree. [T]
79. "You are on air…" shows even with nothing pinned, and not when idle. [T]
80. The target picker is always present with "Choose automatically", even when empty or failed. [T]
81. "Choose automatically" is chosen when nothing is pinned. [T]
82. Picking a broadcast pins it (`PUT /target`); choosing automatic clears it. [T]
83. The chosen entry comes from pushed state, not local memory. [T]
84. A live broadcast cannot be picked, and the reason is given. [T]
85. No picking while paused. [T]
86. A failed pin write keeps the list and gives the reason. [T]
87. Entry title has direction from content. [PR #70]
88. Entry reason sentence and id are shown.
89. Empty-list text, different on Live and on Broadcasts.
90. The empty-list text on both pages points to Prepare on the Schedule page in this app, never to
   YouTube Studio (except in riding mode). [REDESIGN]
91. Riding on Broadcasts: one sentence saying editing is off.

### Broadcasts page and per-broadcast actions

92. Headed "Broadcasts", with the same verdict and evidence as Live. [T]
93. Copy link copies the watch URL of that broadcast; "Copied" for 2.5 s on that broadcast only. [T]
94. Copy failure puts the URL on screen to copy by hand. [T]
95. Copy works over plain HTTP through the fallback. [PR #70]
96. Edit is unavailable in riding mode, with the reason.
97. Delete is offered on broadcasts the app did not create. [T]
98. Delete is never offered for on-air or aired broadcasts, including test-starting ones. [T]
99. Deleting the pinned broadcast says the target is gone and actions now choose automatically. [T]
100. The list re-reads after a delete. [T]
101. A refused delete keeps the broadcast listed and gives the reason. [T]
102. "Not made here" marker, with its explanation, on exactly the upcoming broadcasts bound to the
   encoder's key that this app did not make; on Live and on Broadcasts. [PR #76] [T]
103. A leftover is deleted only by hand, through the usual delete confirmation; never automatically.
   [PR #76]

### Edit a broadcast

104. Opens with a read of the broadcast; "Reading this broadcast…"; an error replaces the form.
105. Part 1: title, description, starts, ends, privacy, category ("as YouTube has it").
106. Start-time hint that moving it can change which broadcast airs.
107. Part 2: the seven run settings plus the ingestion key.
108. Part 2 locks by lifecycle, and every locked control references its reason. [T]
109. Cost line before the press, or "Nothing has changed yet.": 1 read, 1 write with the category,
   1 rebind, and the 51-unit category fallback named. [PR #68] [T]
110. Save is unavailable until something changes. [T]
111. Only changed fields are sent; times compared to the minute. [T]
112. Success re-reads the list and closes.
113. Failure shows the error, re-reads the list and re-reads the form. [T]
114. Escape closes the calendar first, then the form. [T]
115. Focus stays inside while open. [T]
116. Title and description have direction from content. [PR #70]

### Delete a broadcast

117. The question names the broadcast and the link that stops working. [T]
118. The warning differs for app-created private, app-created not private, and not app-created. [T]
119. "This cannot be undone — the broadcast is gone from the channel."
120. "Keep it" has focus; Escape and a press outside keep it. [T]
121. Nothing is deleted until confirmed; the request carries `confirm: true`. [T]
122. Server refusal texts for aired, not found, and already removed.
123. The pin is cleared when its broadcast is deleted; app-created ones are recorded as removed.

### Schedule: prepare

124. The opening text differs for riding, paused, and ready. [T]
125. Riding today: no creation controls. [T]
126. Riding: the creation controls are shown unavailable, each with the riding reason, not hidden
   (issue 061). [REDESIGN]
127. Paused: creation is unavailable. [T]
128. From preset, or one-off with a typed title.
129. With a preset, the title shows as it will be created, variables resolved. [T]
130. One input per template variable; required ones marked; reset on preset change. [T]
131. The variable values are sent, so the broadcast is not made under fallback text. [T]
132. Start time is required (date and time input). [T]
133. Privacy opens on the Settings default (public unless changed), follows the preset, and returns
   to the Settings default when the preset clears, while the operator has not chosen one; a chosen
   privacy stays; the hint names Settings; public still asks. [T]
134. Category and key, each with "the preset's, then the app default".
135. Hint that preparing never makes a new key.
136. The terms are stated before the press: starts and ends with OBS. [T]
137. The cost is stated before the press ("Costs 2 …"), naming the 51-unit category fallback when a
   category applies, inherited or not. [PR #68] [T]
138. Create is available only when on, not riding, idle, start valid, title present and no variable
   missing. [T]
139. Sends preset or title, variables, privacy, key, category and start. [T]
140. Success shows "Share this": title, link, Copy link. [T]
141. Success shows what was created: start, privacy as YouTube left it, key. [T]
142. A partial warning replaces the details and sits next to the link. [T]
143. Success links to Broadcasts. [T]
144. The link stays shown even if the record reload fails. [T]
145. "Copied" appears only on the link actually copied. [T]
146. Copy failure puts the link on screen. [PR #70]
147. After create, title, start and variables clear; preset, privacy, category and key stay. [PR #70]
   [T]
148. A refusal is shown in the app's words. [T]
149. Channel full offers "Clear old broadcasts". [T]
150. Cleanup that finds nothing says the broadcasts were not made by this app. [T]
151. Server: insert with auto-start and auto-stop on, made-for-kids off, monitor stream off
   [PR #68].
152. Creation is only ever an explicit press: Prepare, or Companion's Prepare or Prepare and go.
   Nothing else creates a broadcast.

### Prepare and go (Companion-facing endpoint)

153. `POST /api/dashboard/broadcasts/prepare-and-go` takes the Prepare inputs; key from the request,
   then the preset, then the default; refuses with no key. [PR #76]
154. Already on air on the key: ready, nothing done. [PR #76]
155. Reuses an app-made broadcast standing on the key with auto-start on, or one made in the last 10
   minutes that the list does not show bound yet; creates only when there is none. [PR #76]
156. Refuses when a public auto-start leftover stands on the key and public was not asked for.
   [PR #76]
157. Refuses to create a public broadcast that neither the button nor its preset chose; the
   Settings default privacy does not count. [PR #76]
158. Refuses a reused broadcast that turned public on YouTube when public was not asked for, and a
   recent one not attached to the key. [PR #76]
159. Names other leftovers on the key in a ready answer. [PR #76]
160. Concurrent presses join the one in flight; never two inserts. [PR #76]
160a. Two or more of ours near their start on the key: the soonest with a warning naming the others
   (default), or a refusal, by the Settings choice; public refusals and set-aside unchanged. Under
   the soonest: refused when any of them is public and not asked for, when the first by start is
   more than 90 minutes overdue, or when the press names another; the target ranks one key's
   broadcasts by start too, so the two agree. [T]
160b. Refuses to reuse or wake a public broadcast for a press that did not ask for public, when
   it was prepared from another preset or the press set its own Privacy to private or unlisted. [T]
160c. Under the soonest, refuses when a broadcast this app did not make starts first on the key
   (auto-start on, not more than 90 minutes overdue), naming it. A set-aside broadcast ranks
   behind its key's auto-start ones in the target, the readout and the public-press check. [T]
160d. A press that names one of ours (by its start among all of ours on the key, else by its
   preset among those within 3 hours of their start) never goes ahead on another: refused, naming
   each with its start, when the named one is set aside or a fresh record and others of ours on
   the key have auto-start on, under either policy and in riding mode; woken when nothing else is
   on, by its start whatever its distance. Each refusal's advice, followed, makes the next press
   do what it said. [T]
161. Never starts OBS. Answers `go: {state, message, reused, broadcast, leftovers}` with ready,
   refused or failed, and logs each to Activity. [PR #76]

### Made here

162. Lists app-created broadcasts, newest first, free. [T]
163. First-read placeholder; nothing at all when empty; a failure sentence when it cannot be read.
   [T]
164. Removed entries stay with their reason. [T]
165. Aired entries say "Aired {stamp}" and offer no delete. [T]
166. Copy link on each entry that is not removed. [T]
167. Delete uses the same confirmation; Escape cancels. [T]
168. Titles have direction from content. [PR #70]

### Signal in

169. States what YouTube is seeing, and on which key. [T]
170. The three live states are told apart at a glance. [T]
171. YouTube's own issues are shown when video arrives badly. [T]
172. The reading's age is stated. [T]
173. "Nothing read yet…" invitation rather than an empty or loading state. [T]
174. "Check now" costs 1 unit and says so. [T]
175. The server's explanation shows when there is no key, replacing a stale reading. [T]
176. Paused: nothing is read, and it says so. [T]
177. Unknown API state: "Waiting for the connection…". [T]
178. The newer of pushed and on-demand readings wins. [T]
179. A placeholder shows only for the very first check; later checks keep the reading. [T]
180. The standing cost sentence about once-a-minute reads while live or armed.

### Audience view

181. No player when not on air. [T]
182. On air without an id: say it will appear, and do not call the channel idle. [T]
183. Private: explain YouTube refuses the embed; offer Studio. [T]
184. Privacy unknown: not embedded; offer Studio.
185. The player loads only on press, and plays from that press. [T]
186. Delay and encoder-machine caveats sit by the play action, and stay while playing. [T]
187. The caveats are not shown on the Studio branch. [T]
188. "Open on YouTube" and "Stop playing" while playing.
189. The player is dropped when the broadcast ends. [T]

### Presets

190. First-read placeholder, failure sentence and empty invitation. [T]
191. Export to `presets-YYYY-MM-DD.json`; unavailable when empty.
192. Import accepts `{presets}` or a bare array; rejects others.
193. Import today asks replace or merge when presets exist; cancelling means merge.
194. Import offers three separate answers: Replace, Merge and Cancel. Cancel, Escape or a press
   outside imports nothing. [REDESIGN]
195. Each preset shows title, description, privacy, category source and key source.
196. Fill URL with Copy URL.
197. The fill URL is built from the server's reachable base URL, never from the address the
   dashboard is open at. [REDESIGN]
198. API body with Copy JSON.
199. Copy works over plain HTTP, and failure says so. [PR #70]
200. Apply now is unavailable while busy or paused.
201. Duplicate makes "{title} (copy)".
202. Delete asks first; deleting the active preset clears the active fields.
203. Descriptions take direction per line. [PR #70]
203a. Only an admin (or anyone without accounts) creates, edits, duplicates, deletes or imports
   presets; a user sees the library read-only and still applies, fills and exports. [T]

### Preset editor

204. Title required, focused, direction from content.
205. Live list of detected variables with defaults.
206. Button label (slug) with its reason (Arabic renders as boxes on buttons).
207. Title fallback and description fallback.
208. Privacy default private.
209. Category and key inherit the default when blank.
210. A stale key id is warned about but not blocked.
211. Save, Cancel, Escape and a press outside. A named dialog with focus kept inside. [PR #70]

### Apply and fill

212. A preset without variables applies at once; a preset with variables opens the fill step.
213. A preset press updates the broadcast that will air, or creates one starting now (2026-12-13).
214. One input per variable. [T]
215. The default shown as example text; a bare variable marked required. [T]
216. A variable with a whole-sentence fallback counts as optional. [T]
217. Live resolved title and description. [T]
218. Missing-value warning before applying, removed once answered. [T]
219. Only typed values are sent. [T]
220. Closes on success. [T]
221. Stays open with values on failure; reports network errors; allows retry. [T]
222. Prefill from this preset's last success; per preset; tolerant of blocked storage. [T]
223. Escape, a press outside and Cancel close without applying. [T]
224. Every edit is reported, so a Companion-opened fill is not closed under someone typing. [T]
225. Works for a preset with no variables. [T]
226. Fill requests open the step once per request id in every open dashboard.
227. Unknown preset in a request: re-read presets, then report it if still unknown.
228. A superseded request does not open.
229. A request-opened step closes on expiry or replacement only if untouched; an operator-opened one
   never auto-closes.
230. Variable inputs and preview have direction from content. [PR #70]

### Ad-hoc update

231. States where it lands, by title: on air, pinned, the app's best guess, or nothing to edit. [T]
232. Title required, description, privacy (keeps the broadcast's by default), category and key
   (keeps the broadcast's by default) with stale warning. [T]
233. Push update; success closes; failure reports.
234. A named dialog with focus kept inside. [PR #70]

### Activity

235. Polls every 4 s only while the page is open.
236. "All" plus only the categories present; the current filter exposed.
237. Placeholder, failure, empty and filtered-empty texts. [T]
238. Each event: level, time, category, message (direction from content).
239. Auth and network events link to the guide.

### Settings

240. Heading "Connection & defaults"; Settings is a page with its own URL, not something opened over another page. [T]
241. Connection status, flow and eligibility label for everyone. [T]
242. Users see the connection without a way to change it. [T]
243. Admin in-app or redirect: Connect, or Reconnect and Disconnect. [T]
244. Own Google client disclosure with the redirect URI to register; the public URI when hosted. [T]
245. Hosted: paste-credentials fallback when Google will not come back. [T]
246. Manual mode: paste form with all three credentials, required and trimmed; saved credentials
   beat the environment. [T]
247. Environment mode: read-only guidance. [T]
248. Disconnect asks first, then waits up to 15 s.
249. Connect-return result shown once, then removed from the URL. [T]
250. In-app connect errors from the server shown as-is (timeout, refused, already waiting).
   [PR #69]
251. People: list, roles, the seeded tag; only with accounts; never to users. [T]
252. Role change with re-read; last-admin refusal shown. [T]
253. Devices per person, read fresh; sign one out; "Not signed in on any device." [T]
254. Remove asks first; never offered for the seeded account. [T]
255. Invites: role choice; the link shown once with the warning; Withdraw only on working links. [T]
256. Invite and key Copy report success or failure. [PR #70]
257. Machines: only with accounts; never to users. [T]
258. Key requirement: both counts, the last keyless client, verdict "safe" only when both halves
   hold. [T]
259. Requiring a key asks first and names what is still keyless. [T]
260. Stopping the requirement is one press, with no question. [T]
261. A failed flip keeps the rollback available even if the re-read fails. [T]
262. Create key: name required (at most 120); the key shown once with the warning. [T]
263. Revoked keys stay listed; Revoke asks first and drops the live connection. [T]
264. Cross-site protection: state, evidence, off asks first, on is one press. [PR #71]
265. Audit log: admin only, "Account changes" default, widen to "Everything", empty text,
   read-only. [T]
266. App defaults, state webhook and phone push: both roles see them; only an admin (or anyone
   without accounts) changes them, and a user sees them read-only. [T]
267. Default category saves on change.
267a. Privacy for new broadcasts, the same-slot window and the shared-key policy each save when
   left, and a store from before them loads with Public, 30 minutes and Use the soonest. [T]
268. Default binding asks before saving, with From and To and the reason. [T]
269. Clearing and first-time setting the binding are confirmed too. [T]
270. Stale key id warning on the binding. [T]
271. Binding question: Escape and a press outside cancel; focus kept inside. [T]
272. Pointer users can change the binding; the leaving press does not answer the question.
   [PR #70] [T]
273. The binding follows the saved value when it changes elsewhere, and shows it again if a save
   fails. [T]
274. State webhook: saved on leaving, trimmed, empty clears; a non-http(s) URL is refused with its
   message.
275. This app's reachable address is shown with Copy in Settings, for Companion setup and phones; no
   `localhost` link is offered as if it worked elsewhere. [REDESIGN]
276. The same address is shown beside the fill links on Presets. [REDESIGN]
277. Phone push: topic, server (default ntfy.sh), public base URL; each saved on leaving.
278. Companion address (admin): optional `http(s)` origin only, trimmed, empty clears, refused
   otherwise with a reason; readable by any session. [REDESIGN]

### What's New and updates

279. What's New opens from the version marker (running), from the update notice (offered), and once
   after a version change; never on a fresh install. [T]
280. Plain notes split into paragraphs; structured notes with scope split out. [T]
281. Empty: "No release notes shipped with this version."
282. "Check for updates" only for the running build, where supported, with its four outcomes.
283. Update downloading, ready and failed states; nothing for the other states. [T]
284. Install only on an explicit press, and asked first. [PR #71]
285. A user sees the update notice with "An admin can install it." and no install action. [PR #71]
286. Update errors are human sentences, mapped per error; "Request failed (409)" is never shown.
   [REDESIGN]
287. Retry download runs a check.
288. "What's in it" when notes exist.
289. What's New is a named dialog with focus kept inside. [PR #70]

### Global notices

290. Session expiring: today, tomorrow or in N days; "Stay signed in" renews without the password;
   the error shown next to the deadline. [T]
291. Connection lost on auth error only; admin reconnect by mode; users told who can fix it. [T]
292. A refresh token Google refuses raises the auth-error state, with "YouTube no longer accepts
   this app's sign-in — reconnect the channel in Settings. (Google: Token has been expired or
   revoked.)" [PR #77]
293. Can't reach YouTube on offline only; Windows and Linux steps; copy commands; Test again; never
   Reconnect.
294. Target conflict: glossary title, the server's note, broadcast ids (omitted when none),
   Re-check locked while running, announced as status. [T]
295. The target-conflict notice includes the glossary remedy for its code, word for word.
   [REDESIGN]
296. Riding: only when riding; canonical words; YouTube's verbatim evidence when given; status;
   nothing to press. [T]
297. "Nothing will air" is part of the always-visible "If OBS starts" status, in the glossary's
   words. [PR #76]
298. It becomes an urgent warning when the state is "Nothing will air" and the operator is about to
   go live: video arriving on the key, a prepared start within 30 minutes or past, or a title
   waiting to land. [REDESIGN]
299. The urgent warning says starting OBS airs nothing, gives the remedy (Prepare here, or the
   prepare-and-go key), and says Studio is not the fix. [REDESIGN]
300. The urgent warning is announced once as an alert, cannot be dismissed while it holds, and
   returns to a status when it clears. [REDESIGN]

### Setup, sign-in and invite

301. Setup leads with one click when a bundled client exists; credentials folded away. [T]
302. The unverified-app screen is called expected. [T]
303. Own client: both halves required, trimmed; the redirect URI shown. [T]
304. Headless: three credentials required; secrets masked. [T]
305. Waits 15 s for the restart, and says so if the server never returns. [T]
306. Hosted: the browser goes to Google; a paste fallback; waits out the first-run restart; clears
   the result from the URL. [T]
307. Falls back to the manual form if the status probe fails. [T]
308. Setup pending says what is missing and who can fix it, and offers nothing that would be
   refused. [T]
309. Sign-in: cannot submit empty; trims the username; locks while running. [T]
310. Sign-in refusals shown verbatim (incorrect, rate limit); password cleared; stays on screen.
   [T]
311. Invite says what it grants before typing; Admin named as admin. [T]
312. A dead invite is a dead end with no inputs. [T]
313. Invite password must be at least 12 characters before submit. [T]
314. Invite refusals shown; password cleared; success signs in and leaves the address bar clean.
   [T]

### Fill page

315. Parses `preset` and `redirect`. [T]
316. Redirects allowed only to: `redirect=companion` (the saved address), that exact origin,
   `localhost`, loopback or private IP literals, `*.local`, or a same-origin relative path; no DNS
   lookups. [REDESIGN]
317. A refused redirect is not followed. The page says the preset was applied, names the address and
   points to Settings → Companion address. [REDESIGN]
318. Behind sign-in, skipping the setup gate, and standing on its own.
319. Unknown preset message naming the id.
320. Preset without variables applies once, guarded against reload.
321. On success, redirect ("Returning to Companion…") or show applied.
322. Preset with variables uses the fill step; Cancel goes to the dashboard.
323. Failure stays on the page with the error and "Open dashboard".
324. The phase is announced as status.

### Date and time input

325. Weekday-first day and a separate time; the value only when both are set. [T]
326. Choosing a day keeps the time; retyping the time keeps the day. [T]
327. Past days can be chosen, and are called past. [T]
328. "That start has already gone by.", "Add a start time.", or "Your own clock — {zone}." [T]
329. Escape closes the calendar only and returns focus. [T]
330. Arrow keys move through the grid. [T]
331. Pressing the chosen day again closes the calendar. [T]
332. The browsed month stays while the time is edited. [T]
333. Locked while busy; clears when the parent clears. [T]

### Cross-cutting

334. Every copy action works over plain HTTP, and says when it failed with the text on screen.
   [PR #70]
335. All Arabic-capable text takes its direction from content, per line where multi-line.
   [PR #70]
336. Every unavailable action says why.
337. No assets from third-party hosts. [T]
338. No operator copy contains raw API words. [T]
339. "Refresh from YouTube" and "Refresh list" stay distinct. [T]
340. Placeholders only on first load; announced once; reduced motion respected.
341. Every dialog is named, keeps focus inside, closes on Escape and restores focus. [PR #70]
342. The README says Companion needs no key on an install without accounts, and that keys come from
   Settings → Machines on a hosted install with accounts. [REDESIGN] (fixed in this PR)

---

## 12. Redesign requirements and the owner's decisions

The first draft listed thirteen questions. The owner has ruled on all of them. Their numbers are
kept, so earlier review comments still line up. Each requirement is also in the checklist
(section 11) and marked **[REDESIGN]** where it is specified.

### 12.1 Required **[REDESIGN]**

- **(1) Say when the server is unreachable or stale (2.3).** Never show old state silently.
  - Losing the transport, or receiving no state for 60 s, is an alert.
  - Every pushed readout is marked out of date, with the time of the last state.
  - Recovery is automatic and announced. Refresh from YouTube is never offered as the fix.
  - *Support:* the WebSocket resends state every 25 s, but the SSE fallback sends only an
    unnamed comment. Either re-read `GET /api/dashboard/state` after 60 s of SSE silence, or add a
    named heartbeat event to `routes/stream.ts`.
- **(2) Tell "best guess" from "not known yet" (3.2).** The target readout shows the target-state
  glossary with meanings, so "wait before pressing anything that writes" reaches the operator. The
  prepared readout is shown too.
- **(3) Show the remedy in the target-conflict notice (5.4).** The glossary remedy for the code is
  shown word for word, after the title and the server's message.
- **(4) Riding: show the Prepare controls unavailable, with the reason (4.6, 5.5).** This is what
  issue 061 asked for: unavailable, not hidden. The test that asserts no controls is rewritten.
- **(5) The empty list points to Prepare in this app (4.2).** On Live and on Broadcasts, never to
  YouTube Studio, because opening Studio's Stream tab is what puts last week's title on air.
  Riding mode is the exception: there Studio is the only way to make a broadcast.
- **(6) Preset import gets a real cancel (4.10).** Replace, Merge and Cancel are three separate
  answers. Dismissing the question means Cancel.
- **(7) Update errors are human sentences (5.9).** "Request failed (409)" is never shown. The
  mapping is in 5.9.
  - *Support:* `api.ts` reads a string `error` as the message, or the update routes answer
    `{error: {code, message}}`.
- **(9) Fill links use the server's reachable base URL, and the dashboard shows its LAN address
  (7.1).** The address is shown in Settings for Companion setup and phones, and beside the fill
  links. A `localhost` link is never offered as if it would work elsewhere.
  - *Support:* expose the computed base URL (`phoneBaseUrl` / `lanIPv4` in
    `core/baseUrl.ts`, with its source) through `GET /api/dashboard/app`, `GET /api/setup/status`,
    or a new route.
- **(10) Fill redirects are limited (6.1, 6.2, 4.16.9).** A new admin setting, "Companion
  address", holds an optional `http(s)` origin.
  - Allowed: `redirect=companion` (the saved address), that exact origin, `localhost`, loopback or
    private IP literals, `*.local`, and same-origin relative paths.
  - Everything else is refused on the fill page, with a reason that points to Settings. No DNS
    lookups.
  - The saved address exists because real domains can point at `127.0.0.1`.
  - Being built on `feat/undo-category-and-fill-redirect`. Take the final field name from its PR.
- **(11) Undo restores the category (4.14).** It goes through the guarded `liveBroadcasts.update`,
  with the `videos.update` fallback. Being built on `feat/undo-category-and-fill-redirect`.
- **(12) The README's token wording is corrected.** Done in this PR. Companion needs no key on an
  install without accounts. On a hosted install with accounts, an admin creates one per Companion
  machine under Settings → Machines.

Added in this revision:
- **(14) "Nothing will air" escalates (5.6).** The "If OBS starts" status is always visible. It
  becomes an urgent warning when the state is "Nothing will air" while the operator is about to go
  live. "About to go live" means video arriving on the key, a prepared start within 30 minutes or
  past, or a title waiting to land. The designer decides how it looks.
  - *Support:* push the armed latch (for example `armed: boolean`) in `DashboardState`.
    Optionally, push the next scheduled start among all upcoming broadcasts.
- **(15) Client-built sentences isolate titles (1.2).** These are the disagreement, the aftermath,
  the delete question and warning, and `Applied “{title}” to YouTube`. They use `isolate()` from
  `@app/shared`, as the server's sentences already do.

### 12.2 Resolved since the first draft

- **(8) Install offered to users.** Resolved by **[PR #71]**. A user sees the update notice with "An
  admin can install it." and no install action (1.3, 5.9).
- **(13) No copy yet for "Nothing will air" and "Studio leftover".** Resolved by **[PR #76]**. The
  exact words, `air` in pushed state and the `leftover` flag are specified in 3.2, 4.2, 5.6 and 5.7.

---

## 13. Sources read

- `main` at `d97f627` (this revision):
  - `packages/web/src` and its 44 test files (478 cases);
  - `packages/server/src/routes` (including `prepareAndGo.ts`, `stream.ts`, `socket.ts`,
    `webhook.ts`, `appInfo.ts`), `packages/server/src/youtube/willAir.ts` and `goLive.ts`,
    `packages/server/src/core/baseUrl.ts` and `actionRunner.ts`;
  - `packages/shared/src` (glossary, contract, schema, errors, `air.ts`, `bidi.ts`);
  - `companion-module/main.js` (module 2.6.0: air and go variables, feedbacks, Prepare and go);
  - `README.md`, `AGENTS.md`.
- `main` at `b584055` (first draft): the same trees, plus `issues/done/` 002, 003, 014–020, 024,
  025, 040, 043–047, 050–052, 057–076, `issues/prd-07-ux-hygiene.md` and
  `issues/prd-17-android-app.md`.
- Merged since the first draft:
  - PR #68 (quota costs, category at create, monitor stream off, `legacy` target removed);
  - PR #69 (in-app OAuth hardening; the dashboard shows its new messages);
  - PR #70 (dashboard fixes, clipboard, dialogs, Prepare reset, binding with a pointer, RTL);
  - PR #76 (PRD-18, "Go live without Studio", issues 080–083: `air`, leftovers, prepare-and-go, bidi
    isolation).
- Open, read at their heads:
  - PR #71 at `5aae777` (cross-site protection; confirmed, admin-only install; the user's update
    note);
  - PR #77 at `7d208c3` (a refused refresh token raises the reconnect state).
- Read, with no dashboard behaviour change: PRs #54, #67, #73, #74, #75. PR #72 was ignored as
  instructed.
- PRD-18: `issues/prd-18-go-live-without-studio.md`.
