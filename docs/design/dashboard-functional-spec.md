# Dashboard functional specification

This spec is the brief for rebuilding the dashboard UI from scratch. It covers what the dashboard
must let people know, decide and do, and what the system tells them. On purpose, it says nothing
about how anything looks.

- Written 2026-12-06 against `main` at `b584055`, plus the open pull requests named below.
- The designer works from this document alone. Every feature in today's dashboard is here. Section 11
  is the parity checklist the redesign is checked against.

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
- **[PR #70]**, **[PR #71]**, **[PR #68]**, **[PR #69]**: behaviour from an open PR, not yet on
  `main`. Build the PR's behaviour, not `main`'s.
- **[PRD-18, not built]**: specified in PRD-18 ("Go live without Studio",
  `issues/prd-18-go-live-without-studio.md` on branch `docs/test4-go-live-findings`). It is being
  built now but has no PR yet. Make room for it.
- **[Decide]**: a contradiction or defect found while writing this spec. The operator should
  settle it before the redesign copies it. All of them are collected in section 12.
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
| Run the show: presets, on-air actions, target, prepare, edit, delete broadcasts, signal check, audience view | yes | yes | yes |
| App defaults, state webhook, phone push | yes | yes | yes |
| See connection status | yes | yes | yes |
| Connect, reconnect, disconnect YouTube, paste credentials | yes | yes | no. Told "Only an admin can change the YouTube connection." |
| First-time setup | yes | yes | no. Sees "setup pending" instead. |
| Reconnect from the "connection lost" notice | yes | yes | no. Told an admin must reconnect. |
| People and invites | not offered (no accounts) | yes | not offered |
| Machine keys and the key requirement | not offered (no accounts) | yes | not offered |
| Audit log | not offered (no accounts) | yes | not offered |
| Cross-site protection switch **[PR #71]** | yes | yes | not offered |
| Install an update **[PR #71]** | yes | yes | refused by the server. The dashboard still offers it **[Decide]** |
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
API switch, the fill request, target conflict, pin, target, ingestion, eligibility and prepared.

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
| Broadcast edit form | On opening Edit | 2 units on `main` |

**Server unreachable.** There is no dedicated state today.
- When the server stops answering, the dashboard keeps showing the last state it received.
- The only clue is the "Cache updated {time}" line going stale. Actions fail with "Request failed
  ({status})" or a network error.
- **[Decide]** whether the redesign should say plainly that the dashboard has lost the server and
  that what it shows may be out of date.

### 2.4 Conditions inside the dashboard

| Condition | Comes from | What changes for the operator | Where |
|---|---|---|---|
| Waiting for the first state | No pushed state yet | The API switch defaults to on (it never shows "Paused" on load) and is locked. The status summary says "Awaiting first refresh…". The broadcast list and signal readout say "Waiting for the connection…". | 3.2 |
| API paused | `apiEnabled` false | Nothing calls YouTube. Every YouTube-spending action is unavailable with a reason. Lists explain they are not being read. | 3.2, 4.x |
| No target | `status.noTarget` | Nothing is on air and nothing is upcoming. Toggle privacy and Ad-hoc update **[PR #70]** are unavailable. The status says where to go. | 3.2, 4.14 |
| On air or idle | `status.isLive` | The on-air indication is perceivable from every page. Edits go to the live broadcast whatever is pinned. A live broadcast cannot be picked or deleted. | 3, 4.2 |
| Busy | `busy` | "Processing". Actions that write wait. Undo and Toggle privacy are unavailable. | 3.2 |
| Health: Healthy, Degraded, Offline, Auth error | `health` | Degraded: explanation only. Offline: "can't reach YouTube" guidance. Auth error: "connection lost" notice. | 3.2, 5.2, 5.3 |
| Riding, unknown or driving | `liveEligibility.mode` | Riding: creating and editing broadcasts are unavailable, with a notice naming YouTube as the refuser. Unknown is **not** riding. | 5.5 |
| Target conflict | `targetConflict` | A notice naming the conflict, the broadcasts involved and a re-check. | 5.4 |
| Nothing will air **[PRD-18, not built]** | No upcoming auto-start broadcast bound to the default key | A standing warning before the show. | 5.6 |
| Studio leftover **[PRD-18, not built]** | A broadcast on the key with no ownership record | A warning on that broadcast, with delete. | 5.7 |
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
- **Target.** One of:
  - "None" (no target);
  - "Live broadcast" (on air, whatever is pinned);
  - the pin's label, or its id if it has no label (pinned);
  - "Chosen automatically".

  **[Decide]** The pushed `target` readout distinguishes "Best guess" from "Not known yet", but the
  summary reads "Chosen automatically" for both. Its "wait before pressing anything that writes"
  advice is never shown (section 12).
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
  - Unavailable while paused, with the reason "Enable the YouTube API to refresh". Otherwise its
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
  shown re-reads the channel. **[PR #70]** On `main`, "Find it on Broadcasts" showed a list without
  the broadcast just made.

**States.**
- First read in flight: a placeholder that announces "Reading the channel…" once.
- Unknown API state: "Waiting for the connection…"
- Paused: "The YouTube API is paused, so the broadcast list is not being read. Resume it to see
  {which broadcast will air | the channel's broadcasts}." Then one of:
  - `Actions will target “{pin label or id}” once you resume.`
  - "Nothing is pinned, so actions will choose automatically once you resume."
- Read failed: the error. Any broadcasts already shown stay.
- Empty: "No upcoming or live broadcasts on the channel." Then, on Broadcasts, "Prepare one on the
  Schedule page, or go live." On Live, "Schedule one in YouTube Studio, or go live." **[Decide]**:
  PRD-18 found that opening Studio is the hazard.

**The verdict** comes first, in plain words. It is the server's sentence **(exact, from
`willAir.ts`)**, with a tone of "will air" or "warning". The warning tone applies when broadcasts
are contested, when the encoder's key is unknown or dangling, or when nothing will air. The cases:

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
- Several contenders: "{n} broadcasts are attached to “{key}” with auto-start on. The encoder can
  only feed one, and YouTube — not this app — decides which. Delete the ones you are not using."
- **Nothing will air:** "Nothing will air on its own. No upcoming broadcast is both attached to
  “{key}” and set to auto-start, so starting the encoder makes YouTube create a broadcast of its
  own." Today this appears only when the list is read. PRD-18 makes it a standing warning (5.6).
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

**[PRD-18, not built] Studio leftover.** Broadcasts bound to the encoder's key with no ownership record,
especially with auto-start on, get a distinct warning (5.7). The warning:
- says the broadcast was most likely created by opening the Stream tab in YouTube Studio;
- offers the existing delete.

The app never deletes such a broadcast on its own.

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
- On `main`: "Costs {n} of the day's 10,000 quota units — read the broadcast[, write it back
  whole][, read and write the video for the category][, rebind the key]." That is 1 + 50 for the
  broadcast, + 51 for the category, + 50 for a rebind.
- **[PR #68]** YouTube now charges 1 per live-broadcast call:
  - "Costs {n} of the day's 10,000 quota units — read the broadcast, write it back whole[ with the
    category][, rebind the key][ (51 more if YouTube needs the category set on the video
    instead)]."
  - The figures are 1 read + 1 write + 1 rebind. The category travels in the same write.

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
- **Cost.** 1 read + 1 write: 51 units on `main`, 2 with **[PR #68]**. The confirmation does not
  state it.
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
- Creating a broadcast is only ever an explicit press of the create action. Nothing else creates one:
  not applying a preset, not picking a target, not a Companion key.
- Preparing never creates an ingestion key. It binds to an existing one.
- A new broadcast opens on **public** unless a preset says otherwise. An untouched control must not
  put a service out unlisted (issue 074).
- The operator is told before the press that the broadcast starts and ends with the encoder.

**Opening text** depends on the state:
- Riding: "YouTube will not let this channel create broadcasts, so there is nothing to prepare
  here. Make the broadcast in YouTube Studio and this app will follow it." No form is offered.
  **[Decide]**: issue 061 asked for creation controls to be disabled, not hidden.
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
  - Defaults to public.
  - Follows the chosen preset's privacy.
  - Goes back to public when the preset is cleared.
- **Category.** A blank choice "— the preset's, then the app default —".
- **Ingestion key.** The same blank choice, with the hint "The key OBS already holds. Preparing
  never makes a new one."

**Before the press.**
- Terms **(exact)**: "It starts when OBS starts, and ends when OBS stops. Nothing else has to be
  pressed."
- Cost, from `describePrepareCost` **(exact)**:
  - On `main`: "Costs 100 of the day's 10,000 quota units — create and bind." or "Costs 151 of the
    day's 10,000 quota units — create, bind, and set the category."
  - **[PR #68]**: "Costs 2 of the day's 10,000 quota units — create and bind." or "Costs 2 of the
    day's 10,000 quota units — create and bind, with the category set at create (51 more if YouTube
    needs it set on the video instead)."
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
  is put on screen to copy by hand **[PR #70]**. On `main` the copy failed silently over plain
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
- "No ingestion key to bind — set one on the preset or as the app default. Preparing never creates
  a key, because OBS already holds one."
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

**[PRD-18, not built].** A Companion "prepare-and-go" key:
- reuses an app-created broadcast that is already upcoming, bound and set to auto-start, or else
  prepares one from the preset;
- then starts OBS;
- refuses to start OBS if preparing failed, or if the broadcast would be public when the preset did
  not ask for public.

That key is Companion's. The dashboard needs only the warnings in 5.6 and 5.7.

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

**Source.** Pushed `ingestion`. The server re-reads it once a minute while a broadcast is live, or
while a title is waiting to land. When idle it spends nothing.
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
- Always stated: "Checking costs 1 quota unit. While a broadcast is live or a title is waiting to
  land, the app re-reads this once a minute on its own; idle, it spends nothing."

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

**Library actions.**
- "Export" ("Download all presets as a JSON backup"). Unavailable when there are no presets.
  - Downloads `presets-YYYY-MM-DD.json`.
  - Message: "Exported {n} preset(s)".
- "Import" ("Restore or clone presets from a JSON file"). Accepts a JSON file shaped `{presets:
  [...]}` or a bare array.
  - Anything else: "File has no presets array".
  - If presets already exist, the operator is asked: "Replace all {n} existing presets?". Replace
    keeps the file's ids (a restore). Merge appends copies with new ids. **[Decide]**: today
    the question has no "do nothing" answer; cancelling means merge.
  - Message: "Imported {n} preset(s) ({mode})".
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
- the key binding, either its own ("stream · override") or inherited ("stream · default:
  {label | none}");
- the **fill URL** `{origin}/fill?preset={id}`, with "Copy URL" ("Fill-route deep link — paste into
  a Companion HTTP GET action"). **[Decide]** It is built from the address the dashboard was
  opened at, so opening the dashboard at `localhost` produces a link other machines cannot reach;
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
- **Privacy status**: public, unlisted or private. Default public.
- **Category.** A blank choice "— inherit default: {label | none} —".
- **Stream binding.** The same inherit choice. A key id that no live stream on the channel carries
  is warned about, but not blocked: "No live stream on this channel has that ID — the binding will
  fail when triggered. Pick one from the list or clear it."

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
  - Message: `Applied “{title}” to YouTube`, or the error.
- A preset with variables opens the fill step.
- **Applying a preset never creates a broadcast** **(exact intent)**. It edits the target. With no
  target there is nothing to edit.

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

- **Where it lands**, stated first **(exact, `describeTarget`)**:
  - "Will update the broadcast on air"; or
  - "Will update the next upcoming broadcast"; or, with no target, the meaning: "This channel has
    nothing on air and nothing scheduled, so there is nothing to edit — create a broadcast or go
    live on YouTube first." It never promises a write it cannot make.
- **Inputs:**
  - Title: required, has focus, direction from content;
  - Description;
  - Privacy: default public;
  - Category and Stream binding: inherit the default; a stale key id is warned about.
- **Push.** "Push update" ("Pushing…") calls `POST /api/dashboard/action/update`.
  - Success: message "Ad-hoc update pushed", and the form closes.
  - Failure: the error message.
- **Availability.**
  - Unavailable while paused: "YouTube API is paused".
  - **[PR #70]** Also unavailable with no target: "No broadcast to update — prepare one on Schedule,
    or go live".
- Escape, a press outside, or Cancel closes it.

### 4.14 On-air actions: Undo and Toggle privacy

These are on Live.

- **Undo** (`POST /api/dashboard/action/undo`) reverts the last change this app made.
  - Unavailable while busy, while paused, or with nothing to undo.
  - Its explanation: "Revert the last change (was “{label}”)" or "Nothing to undo yet".
  - Message: "Reverted to previous state".
  - Server: "No previous state to undo — no change has been made yet".
  - **[Decide]** Undo does not restore the category.
- **Toggle privacy** (`POST /api/dashboard/action/privacy {mode:"toggle"}`) flips the target
  between private and public.
  - Unavailable while busy, with no target, or while paused. Explanation: "Flip the live target
    between private and public", or "YouTube API is paused".
  - Message: "Privacy toggled".
  - This is the one dashboard action that can make a broadcast public in one press. It is labelled
    for what it does, and acts on the target named in the status summary.
- "Ad-hoc update…" (4.13).

All actions answer with success or an error body. Every action except refresh is refused while
paused: "The YouTube API is switched off from the dashboard — re-enable it to run actions"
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

Heading: "Connection & defaults". Sections in this order. Each section notes who sees it.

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
    invite link above and copy it by hand". On `main` it was silent, and did nothing over plain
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

#### 4.16.6 App defaults (everyone)

- Intro: "Baseline used whenever a preset or ad-hoc update leaves category or stream binding blank."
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
    that left the input must not activate whatever was behind. On `main` the binding could not be
    changed with a mouse.
  - Under the input, the stale warning: "No live stream on this channel has that ID — updates that
    rely on the default binding will fail."
  - If the save fails, the saved value shows again.
  - If the saved value changes elsewhere (another tab, another operator), the input follows it.
- Note: "The category saves when you leave the field; the stream binding asks first."
- **[PR #70]** If defaults cannot be read at load, they read as "none" rather than failing.

#### 4.16.7 State webhook (everyone)

- Intro: "Optional. When set, every meaningful state change (live/idle, privacy, health, busy) is
  POSTed here as { "event": "state", "state": {…} } — so Companion reacts instantly instead of
  polling."
- Webhook URL: saved when the operator leaves the input, trimmed. Empty clears it. The server checks
  it is a URL.
- Messages: "Webhook saved" / "Webhook cleared".
- Note: "Saves when you leave the field. Clear it to disable."

#### 4.16.8 Phone push (ntfy) (everyone)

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
    - "This invite grants Admin": "Run the show, and manage people and the YouTube connection."
    - or "User": "Run the show: presets, titles, going live and ending the stream."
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
  On `main` the older timer cut the newer message short.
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
| Nothing will air **[PRD-18]** | No upcoming auto-start broadcast bound to the default key | to be decided; it must be seen before the show | Prepare one, or use prepare-and-go |
| Studio leftover **[PRD-18]** | A broadcast on the key with no ownership record | to be decided | Delete it |

### 5.2 YouTube connection lost (health: auth error)

Never shown for degraded or offline. It is a link target, so the health explanation can point at it.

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
  | MULTIPLE_UPCOMING | "More than one broadcast is waiting" | "Delete the strays in YouTube Studio, then refresh." |
  | TARGET_DRIFT | "The broadcast being edited changed on its own" | "Close Studio's stream page so it stops creating broadcasts, then refresh." |
  | PINNED_TARGET_GONE | "The broadcast you pinned no longer exists" | "Pick the broadcast to edit again, or clear the pin to go back to automatic." |

  **[Decide]** Today the notice does not show the remedy text.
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
  - Prepare offers no form.
  - Edit is unavailable.
  - The Broadcasts list says editing is off.
  - Read-only features keep working.
  - Riding never changes health.
- **The other modes' copy**, shown in Settings:
  - Unknown: "Not yet known", "This app hasn't tried to create a broadcast on this channel yet, so
    whether YouTube will allow it is still an open question." / "Prepare a broadcast once and the
    answer is recorded."
  - Driving: "Creating broadcasts", "YouTube allows this channel to create broadcasts, so this app
    can prepare and schedule them for you."

### 5.6 Nothing will air **[PRD-18, not built]**

**Why.** Test 4 (2026-12-06, production channel) measured the following:
- YouTube airs video only on a broadcast bound to the key. With nothing bound, OBS streams, YouTube
  receives, and nothing airs. OBS shows no error.
- Opening Studio's Stream tab quietly creates a broadcast on the key, with auto-start on and the
  **previous show's title and visibility**. That can be public the moment the page loads.
- Each broadcast is single-use, so the next show starts with nothing bound again.

**Trigger.** No `upcoming` broadcast with auto-start on is bound to the default key, and nothing is
live on it. Today the same fact appears only as the broadcast list's verdict, when the list is read:
"Nothing will air on its own. No upcoming broadcast is both attached to “{key}” and set to
auto-start, so starting the encoder makes YouTube create a broadcast of its own." PRD-18 moves it
into pushed state, so the dashboard and Companion show it without a list read.

**Operator action.** Prepare a broadcast (Schedule), or press the prepare-and-go Companion key.

**Requirements for the redesign:**
- It must be visible before the show from the page watched at show time.
- It must say plainly that starting OBS now will air nothing.
- It must point at the remedy.
- Its exact copy will come with the PRD-18 PR.

### 5.7 Studio leftover **[PRD-18, not built]**

**Trigger.** A broadcast bound to the encoder's key without an ownership record (`appCreated`
false). It matters most when auto-start is on.

**Shown.** A distinct warning on that broadcast in the list. It says the broadcast most likely came
from opening Studio's Stream tab, and offers the existing delete (4.5). The delete confirmation
already says "This app did not create this broadcast…".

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
- **Download failed (with a version):** "Update v{x} couldn't download" / "The download failed —
  you're still on the current version. Retry when you're ready." "Retry download" ("Retrying…")
  runs a check.
- **Nothing shown** for unsupported, checking, idle, or an error with no version.
- **"What's in it"** appears when notes exist and opens What's New for the offered version.
- **Never installs on its own.** The install happens only on an explicit press.
- **[Decide]** The install, check and "nothing staged" errors are plain strings on the server, so the
  dashboard shows "Request failed (409)" instead of, for example, "No update is staged to install."

---

## 6. The `/fill` flow, end to end

**Purpose.** Lets a Companion key that needs typed input (a lecture topic, a speaker's name) get it
from a person. Companion cannot show a prompt (issues 002, 003).

### 6.1 Ways in

1. **A Companion key opens the fill URL.** The address is `{dashboard}/fill?preset={id}`, plus
   optionally `&redirect={url}`. Presets offer it under "Copy URL".
   - `redirect` is honoured only for `http(s)` URLs. Anything else is dropped (`lib/fillRoute.ts`).
   - **[Decide]** Any `http(s)` address is accepted, by design (issue 003, LAN trust). PR #70 left
     restricting it for a decision.
2. **A Companion "Request fill" key** sends `POST /api/dashboard/fill-request {presetId}`.
   - The server keeps a single pending request, which lives for 30 s and is replaced by a newer
     press.
   - It is pushed to every open dashboard as `fillRequest`. Each one opens the fill step once
     (4.12).
   - If a phone push topic is set, the server also sends an ntfy notification:
     - title `Fill “{title}”`, message "Tap to fill and apply on this phone.";
     - tapping it opens `{base}/fill?preset={id}`, with no redirect;
     - `{base}` is the public base URL if set, otherwise this machine's LAN address.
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
  - otherwise "Applied “{title}”" / "Live target updated on YouTube."
- **Preset with variables.** The fill step (4.12).
  - Success: redirect, or the applied state.
  - Cancel: go to the dashboard (`/`).
- **Failure.** "Can’t apply", the error, and "Open dashboard". The page stays put; it never
  redirects after a failure.
- The current phase is announced as status.
- Applying edits the target and never creates a broadcast.

---

## 7. Companion-related information the dashboard provides

- **The dashboard's address** is what goes into the Companion module's "Middleware base URL"
  setting. Companion exposes it as `$(ytmeta:dashboard_url)`.
  - The dashboard does not show its own LAN address anywhere today. **[Decide]** whether it should,
    since it is what Companion and phones need.
- **Device keys** (Settings → Machines, 4.16.3).
  - The module's "Device token" setting takes one. It is shown once.
  - Leave it blank on an install without accounts.
  - On a hosted install with no key, the module's dropdowns stay empty, and only actions and the
    live socket are covered by the grace period.
- **The key requirement** (4.16.3) decides whether keyless Companion connections are accepted.
- **Cross-site protection** (4.16.4) **[PR #71]** does not affect Companion. Companion sends no
  browser markings.
- **The fill URL** and the **API body** `{ "presetId": "{id}" }` per preset (4.10).
- **The button label (slug)** per preset (4.11). It appears on the Companion button instead of an
  Arabic title that would render as boxes.
- **The state webhook** (4.16.7) and **phone push** (4.16.8).
- **"Where a press lands"** (issue 076). Companion shows `target_state` and `target_title` from
  pushed `target`. The dashboard settles the target by pinning (4.2).
  - Target states **(exact)**: "On air", "Pinned", "Best guess", "Not known yet", "No broadcast".
  - "Channel default" is removed by **[PR #68]**.
- **Fields in pushed state used by Companion, not by the dashboard:** `displayLabel`, `slugPng`,
  `titlePng`, `target`, `prepared`. `prepared` uses the labels "Prepared and bound", "Prepared, not
  bound" and "Nothing prepared".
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

  **[PR #70]** This extends to the preset editor, fill step, ad-hoc update and What's New. On
  `main` they had Escape only.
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
YouTube quota units on `main`; values marked #68 apply after that PR.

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
| GET | `/api/dashboard/app` | Version, release notes, update status | session | – |
| POST | `/api/dashboard/app/update/check` | Check for an update now | session | – |
| POST | `/api/dashboard/app/update/install` | Install and restart. #71: admin, needs `{confirm:true}` | session (#71: admin) | – |
| GET | `/api/dashboard/state` | Current pushed state (seed and fallback poll) | session | – |
| WS | `/api/dashboard/ws` | Live state | session or device key | – |
| GET | `/api/dashboard/stream` | Live state, SSE fallback | session | – |
| PUT | `/api/dashboard/service` | API on/off `{enabled}` | session | – |
| GET/POST | `/api/dashboard/presets` | List and create presets | session | – |
| PUT/DELETE | `/api/dashboard/presets/:id` | Update and delete a preset | session | – |
| GET | `/api/dashboard/presets/export` | Backup file | session | – |
| POST | `/api/dashboard/presets/import` | `{presets, mode: replace or merge}` | session | – |
| GET/PUT | `/api/dashboard/settings` | Default category and default binding | session | – |
| GET/PUT | `/api/dashboard/webhook` | State webhook URL | session | – |
| GET/PUT | `/api/dashboard/notify` | ntfy topic, server, public base URL | session | – |
| GET | `/api/dashboard/categories` | YouTube categories (cached per process) | session | 1 |
| GET | `/api/dashboard/streams` | Ingestion keys (cached 30 s) | session | 1 per page |
| GET | `/api/dashboard/broadcasts` | The list with verdict, reasons, `appCreated` | session | ~3 |
| GET | `/api/dashboard/broadcasts/prepared` | The made-here record | session | – |
| POST | `/api/dashboard/broadcasts/prepare` | Create, bind, set category | session | 100 or 151, plus sweep (#68: 2, plus 51 fallback) |
| POST | `/api/dashboard/broadcasts/retire` | Remove stale app-created broadcasts | session | per removal |
| GET | `/api/dashboard/broadcasts/:id/edit` | Edit form read | session | 2 |
| PATCH | `/api/dashboard/broadcasts/:id` | Save an edit (changed fields only) | session | see 4.4 |
| DELETE | `/api/dashboard/broadcasts/:id` | Delete, `{confirm:true}` | session | 51 (#68: 2) |
| GET | `/api/dashboard/ingestion` | Signal on the default key | session | 1 (0 with no key) |
| PUT | `/api/dashboard/target` | Set or clear the pin `{id, label}` or null | session | – |
| GET | `/api/dashboard/logs` | Activity feed (last 200) | session | – |
| POST | `/api/dashboard/action/preset` | Apply a preset `{presetId, vars}` | session or device key | write |
| POST | `/api/dashboard/action/update` | Ad-hoc update | session or device key | write |
| POST | `/api/dashboard/action/privacy` | `{mode:"toggle"}` | session or device key | write |
| POST | `/api/dashboard/action/undo` | Revert the last change | session or device key | write |
| POST | `/api/dashboard/action/refresh` | Refresh from YouTube; works while paused | session or device key | read |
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
  INVALID_PRESET, MISSING_TEMPLATE_VARS and OAUTH_NO_REFRESH_TOKEN.
- Companion also uses `/api/action/*`, the same actions under the older path. Both paths are kept.

---

## 10. Reuse guide

### 10.1 Keep: pure logic and contracts (no presentation inside)

- `packages/web/src/api.ts`: the typed client, error handling, session-lost hook and the
  WS → SSE → poll transport.
- `packages/web/src/lib/`:
  - `appInfo.ts`, `broadcastEditForm.ts`, `connection.ts`, `connectReturn.ts`,
    `dateTimeField.ts`, `fillRoute.ts`;
  - `firewallGuidance.ts`, `healthExplainer.ts`, `logFeed.ts`, `nav.ts`, `prepareForm.ts`,
    `session.ts`;
  - `streamBinding.ts`, `template.ts`, `watch.ts`, `whatsNew.ts`;
  - `clipboard.ts` **[PR #70]**.
- Hooks: `lib/useCopied.ts`, `lib/useDialogFocus.ts`, `lib/useEscape.ts`.
- `packages/web/src/pages/context.ts`: the contract every page reads.
- `packages/shared/src/` (`@app/shared`):
  - `glossary.ts`: the canonical copy for broadcast state, health, target conflict, ingestion,
    target, target state, live eligibility and prepared. Use it; do not restate it.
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
- Areas: StatusRail, NavBar, BroadcastList (50 cases), PrepareBroadcast, PreparedList,
  EditBroadcastModal, DateTimeField, IngestionReadout, WatchPanel, PresetFillModal, PresetsPage.
- Areas, continued: SettingsPanel (46 cases), SetupScreen, SetupPending, LoginScreen, InviteScreen,
  SessionNotice, ReauthBanner, TargetConflictBanner, RidingModeNotice, HealthExplainer, AdHocModal,
  ActivityPanel, StreamBindingField.
- Areas in open PRs: UpdateBanner **[PR #71]**, clipboard **[PR #70]**.

The `lib/*.test.ts` files test pure logic and should pass unchanged.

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

### Persistent status summary

21. Product name, the "Companion → YouTube Live" line and the operator guide link (new tab).
22. API switch "YouTube API", with "Live" or "Paused" and its note. [T]
23. The API switch is locked and shown on until the first state arrives. [T]
24. The API switch flips at once, rolls back on failure, and reports with a message.
25. On-air state "On Air"/"LIVE" or "Idle"/"IDLE" from the glossary. [T]
26. No target: "No broadcast — create or go live on YouTube". [T]
27. The cached title, with direction from content. [PR #70]
28. Target readout: None, Live broadcast, the pin label (or id), or Chosen automatically. [T]
29. Privacy readout.
30. Health label from the glossary, expandable to its meaning. [T]
31. Health remedy: "See firewall steps" for offline, "Reconnect YouTube" for auth error, none
   otherwise. [T]
32. The server's health message is shown when sent. [T]
33. Pipeline: Processing or Ready.
34. Quota used/limit with levels at 75 % and 90 %, no divide by zero, never above 100 %. [T]
35. "Refresh from YouTube" with "Refreshing…", locked while running and while paused. [T]
36. "Cache updated {time}" or "Awaiting first refresh…".
37. API console link to `/docs`.
38. Account name and "Sign out" when signed in; absent without accounts. [T]
39. Version marker that opens What's New; absent with no version. [T]
40. The on-air signal is used for nothing but being on air. [PR #70]

### Live page

41. Live shows the read-only broadcast list, the on-air actions, Signal in and Audience view, in
   that order.
42. On-air actions note: "These write straight to the broadcast above, without a preset. Undo
   reverts the last change this app made."
43. Undo is unavailable while busy, paused or with nothing to undo, and names the change it would
   revert.
44. Toggle privacy is unavailable while busy, paused or with no target, and says why.
45. Ad-hoc update is unavailable while paused, and with no target. [PR #70] [T]
46. The Live list offers no per-broadcast actions (copy, edit, delete). [T]

### Broadcast list

47. One fetch per browser session, shared by Live and Broadcasts; never polled. [T]
48. "Refresh list" re-reads; "Reading…" while running. [T]
49. The read's cost is stated in quota units. [T]
50. Nothing is read while paused or before the paused state is known. [T]
51. Paused text names the pin actions will resume onto, or says it will choose automatically. [T]
52. Unknown API state: "Waiting for the connection…".
53. First-read placeholder announces "Reading the channel…" once. [T]
54. A refresh keeps the broadcasts shown; a failure keeps them and shows the error. [T]
55. The placeholder gives way to the failure, and never returns after a later press. [T]
56. The session copy is dropped after a create, retire or delete elsewhere. [PR #70] [T]
57. The verdict comes first, in the server's words, with a warning tone when contested, unknown,
   dangling or nothing airs. [T]
58. Exactly the broadcast that will air is marked, and says so in its own entry. [T]
59. Entries show the evidence: start, key, auto-start and privacy. [T]
60. Competing broadcasts are all flagged; no single winner is shown. [T]
61. "Read against “{title}”, the channel's only ingestion key." when that is how the key is known.
62. One where-actions-land sentence: on air, or the pin disagreement, never both. [T]
63. Disagreement: the pin no longer listed; live elsewhere; another broadcast will air. [T]
64. No disagreement sentence when the pin and the airing broadcast agree. [T]
65. "You are on air…" shows even with nothing pinned, and not when idle. [T]
66. The target picker is always present with "Choose automatically", even when empty or failed. [T]
67. "Choose automatically" is chosen when nothing is pinned. [T]
68. Picking a broadcast pins it (`PUT /target`); choosing automatic clears it. [T]
69. The chosen entry comes from pushed state, not local memory. [T]
70. A live broadcast cannot be picked, and the reason is given. [T]
71. No picking while paused. [T]
72. A failed pin write keeps the list and gives the reason. [T]
73. Entry title has direction from content. [PR #70]
74. Entry reason sentence and id are shown.
75. Empty-list text, different on Live and on Broadcasts.
76. Riding on Broadcasts: one sentence saying editing is off.

### Broadcasts page and per-broadcast actions

77. Headed "Broadcasts", with the same verdict and evidence as Live. [T]
78. Copy link copies the watch URL of that broadcast; "Copied" for 2.5 s on that broadcast only. [T]
79. Copy failure puts the URL on screen to copy by hand. [T]
80. Copy works over plain HTTP through the fallback. [PR #70]
81. Edit is unavailable in riding mode, with the reason.
82. Delete is offered on broadcasts the app did not create. [T]
83. Delete is never offered for on-air or aired broadcasts, including test-starting ones. [T]
84. Deleting the pinned broadcast says the target is gone and actions now choose automatically. [T]
85. The list re-reads after a delete. [T]
86. A refused delete keeps the broadcast listed and gives the reason. [T]
87. Studio leftover warning on non-app broadcasts bound to the key, with delete. [PRD-18]

### Edit a broadcast

88. Opens with a read of the broadcast; "Reading this broadcast…"; an error replaces the form.
89. Part 1: title, description, starts, ends, privacy, category ("as YouTube has it").
90. Start-time hint that moving it can change which broadcast airs.
91. Part 2: the seven run settings plus the ingestion key.
92. Part 2 locks by lifecycle, and every locked control references its reason. [T]
93. Cost line before the press, or "Nothing has changed yet." [T] (values per PR #68)
94. Save is unavailable until something changes. [T]
95. Only changed fields are sent; times compared to the minute. [T]
96. Success re-reads the list and closes.
97. Failure shows the error, re-reads the list and re-reads the form. [T]
98. Escape closes the calendar first, then the form. [T]
99. Focus stays inside while open. [T]
100. Title and description have direction from content. [PR #70]

### Delete a broadcast

101. The question names the broadcast and the link that stops working. [T]
102. The warning differs for app-created private, app-created not private, and not app-created. [T]
103. "This cannot be undone — the broadcast is gone from the channel."
104. "Keep it" has focus; Escape and a press outside keep it. [T]
105. Nothing is deleted until confirmed; the request carries `confirm: true`. [T]
106. Server refusal texts for aired, not found, and already removed.
107. The pin is cleared when its broadcast is deleted; app-created ones are recorded as removed.

### Schedule: prepare

108. The opening text differs for riding, paused, and ready. [T]
109. Riding: no creation controls. [T] ([Decide]: disabled versus hidden)
110. Paused: creation is unavailable. [T]
111. From preset, or one-off with a typed title.
112. With a preset, the title shows as it will be created, variables resolved. [T]
113. One input per template variable; required ones marked; reset on preset change. [T]
114. The variable values are sent, so the broadcast is not made under fallback text. [T]
115. Start time is required (date and time input). [T]
116. Privacy opens on public, follows the preset, and returns to public when the preset clears. [T]
117. Category and key, each with "the preset's, then the app default".
118. Hint that preparing never makes a new key.
119. The terms are stated before the press: starts and ends with OBS. [T]
120. The cost is stated before the press, counting an inherited category. [T] (values per PR #68)
121. Create is available only when on, not riding, idle, start valid, title present and no variable
   missing. [T]
122. Sends preset or title, variables, privacy, key, category and start. [T]
123. Success shows "Share this": title, link, Copy link. [T]
124. Success shows what was created: start, privacy as YouTube left it, key. [T]
125. A partial warning replaces the details and sits next to the link. [T]
126. Success links to Broadcasts. [T]
127. The link stays shown even if the record reload fails. [T]
128. "Copied" appears only on the link actually copied. [T]
129. Copy failure puts the link on screen. [PR #70]
130. After create, title, start and variables clear; preset, privacy, category and key stay. [PR #70]
   [T]
131. A refusal is shown in the app's words. [T]
132. Channel full offers "Clear old broadcasts". [T]
133. Cleanup that finds nothing says the broadcasts were not made by this app. [T]
134. Server: insert with auto-start and auto-stop on, made-for-kids off, monitor stream off
   [PR #68].
135. Creation is only ever an explicit press. Nothing else creates a broadcast.

### Made here

136. Lists app-created broadcasts, newest first, free. [T]
137. First-read placeholder; nothing at all when empty; a failure sentence when it cannot be read.
   [T]
138. Removed entries stay with their reason. [T]
139. Aired entries say "Aired {stamp}" and offer no delete. [T]
140. Copy link on each entry that is not removed. [T]
141. Delete uses the same confirmation; Escape cancels. [T]
142. Titles have direction from content. [PR #70]

### Signal in

143. States what YouTube is seeing, and on which key. [T]
144. The three live states are told apart at a glance. [T]
145. YouTube's own issues are shown when video arrives badly. [T]
146. The reading's age is stated. [T]
147. "Nothing read yet…" invitation rather than an empty or loading state. [T]
148. "Check now" costs 1 unit and says so. [T]
149. The server's explanation shows when there is no key, replacing a stale reading. [T]
150. Paused: nothing is read, and it says so. [T]
151. Unknown API state: "Waiting for the connection…". [T]
152. The newer of pushed and on-demand readings wins. [T]
153. A placeholder shows only for the very first check; later checks keep the reading. [T]
154. The standing cost sentence about once-a-minute reads while live or armed.

### Audience view

155. No player when not on air. [T]
156. On air without an id: say it will appear, and do not call the channel idle. [T]
157. Private: explain YouTube refuses the embed; offer Studio. [T]
158. Privacy unknown: not embedded; offer Studio.
159. The player loads only on press, and plays from that press. [T]
160. Delay and encoder-machine caveats sit by the play action, and stay while playing. [T]
161. The caveats are not shown on the Studio branch. [T]
162. "Open on YouTube" and "Stop playing" while playing.
163. The player is dropped when the broadcast ends. [T]

### Presets

164. First-read placeholder, failure sentence and empty invitation. [T]
165. Export to `presets-YYYY-MM-DD.json`; unavailable when empty.
166. Import accepts `{presets}` or a bare array; rejects others.
167. Import asks replace or merge when presets exist. ([Decide]: no cancel)
168. Each preset shows title, description, privacy, category source and key source.
169. Fill URL with Copy URL.
170. API body with Copy JSON.
171. Copy works over plain HTTP, and failure says so. [PR #70]
172. Apply now is unavailable while busy or paused.
173. Duplicate makes "{title} (copy)".
174. Delete asks first; deleting the active preset clears the active fields.
175. Descriptions take direction per line. [PR #70]

### Preset editor

176. Title required, focused, direction from content.
177. Live list of detected variables with defaults.
178. Button label (slug) with its reason (Arabic renders as boxes on buttons).
179. Title fallback and description fallback.
180. Privacy default public.
181. Category and key inherit the default when blank.
182. A stale key id is warned about but not blocked.
183. Save, Cancel, Escape and a press outside. A named dialog with focus kept inside. [PR #70]

### Apply and fill

184. A preset without variables applies at once; a preset with variables opens the fill step.
185. Applying never creates a broadcast.
186. One input per variable. [T]
187. The default shown as example text; a bare variable marked required. [T]
188. A variable with a whole-sentence fallback counts as optional. [T]
189. Live resolved title and description. [T]
190. Missing-value warning before applying, removed once answered. [T]
191. Only typed values are sent. [T]
192. Closes on success. [T]
193. Stays open with values on failure; reports network errors; allows retry. [T]
194. Prefill from this preset's last success; per preset; tolerant of blocked storage. [T]
195. Escape, a press outside and Cancel close without applying. [T]
196. Every edit is reported, so a Companion-opened fill is not closed under someone typing. [T]
197. Works for a preset with no variables. [T]
198. Fill requests open the step once per request id in every open dashboard.
199. Unknown preset in a request: re-read presets, then report it if still unknown.
200. A superseded request does not open.
201. A request-opened step closes on expiry or replacement only if untouched; an operator-opened one
   never auto-closes.
202. Variable inputs and preview have direction from content. [PR #70]

### Ad-hoc update

203. States where it lands: on air, next upcoming, or nothing to edit. [T]
204. Title required, description, privacy, category and key with stale warning.
205. Push update; success closes; failure reports.
206. A named dialog with focus kept inside. [PR #70]

### Activity

207. Polls every 4 s only while the page is open.
208. "All" plus only the categories present; the current filter exposed.
209. Placeholder, failure, empty and filtered-empty texts. [T]
210. Each event: level, time, category, message (direction from content).
211. Auth and network events link to the guide.

### Settings

212. Heading "Connection & defaults"; Settings is a page with its own URL, not something opened over another page. [T]
213. Connection status, flow and eligibility label for everyone. [T]
214. Users see the connection without a way to change it. [T]
215. Admin in-app or redirect: Connect, or Reconnect and Disconnect. [T]
216. Own Google client disclosure with the redirect URI to register; the public URI when hosted. [T]
217. Hosted: paste-credentials fallback when Google will not come back. [T]
218. Manual mode: paste form with all three credentials, required and trimmed; saved credentials
   beat the environment. [T]
219. Environment mode: read-only guidance. [T]
220. Disconnect asks first, then waits up to 15 s.
221. Connect-return result shown once, then removed from the URL. [T]
222. In-app connect errors from the server shown as-is (timeout, refused, already waiting).
   [PR #69]
223. People: list, roles, the seeded tag; only with accounts; never to users. [T]
224. Role change with re-read; last-admin refusal shown. [T]
225. Devices per person, read fresh; sign one out; "Not signed in on any device." [T]
226. Remove asks first; never offered for the seeded account. [T]
227. Invites: role choice; the link shown once with the warning; Withdraw only on working links. [T]
228. Invite and key Copy report success or failure. [PR #70]
229. Machines: only with accounts; never to users. [T]
230. Key requirement: both counts, the last keyless client, verdict "safe" only when both halves
   hold. [T]
231. Requiring a key asks first and names what is still keyless. [T]
232. Stopping the requirement is one press, with no question. [T]
233. A failed flip keeps the rollback available even if the re-read fails. [T]
234. Create key: name required (at most 120); the key shown once with the warning. [T]
235. Revoked keys stay listed; Revoke asks first and drops the live connection. [T]
236. Cross-site protection: state, evidence, off asks first, on is one press. [PR #71]
237. Audit log: admin only, "Account changes" default, widen to "Everything", empty text,
   read-only. [T]
238. App defaults for both roles. [T]
239. Default category saves on change.
240. Default binding asks before saving, with From and To and the reason. [T]
241. Clearing and first-time setting the binding are confirmed too. [T]
242. Stale key id warning on the binding. [T]
243. Binding question: Escape and a press outside cancel; focus kept inside. [T]
244. Pointer users can change the binding; the leaving press does not answer the question.
   [PR #70] [T]
245. The binding follows the saved value when it changes elsewhere, and shows it again if a save
   fails. [T]
246. State webhook: saved on leaving, trimmed, empty clears.
247. Phone push: topic, server (default ntfy.sh), public base URL; each saved on leaving.

### What's New and updates

248. What's New opens from the version marker (running), from the update notice (offered), and once
   after a version change; never on a fresh install. [T]
249. Plain notes split into paragraphs; structured notes with scope split out. [T]
250. Empty: "No release notes shipped with this version."
251. "Check for updates" only for the running build, where supported, with its four outcomes.
252. Update downloading, ready and failed states; nothing for the other states. [T]
253. Install only on an explicit press, and asked first. [PR #71]
254. Retry download runs a check.
255. "What's in it" when notes exist.
256. What's New is a named dialog with focus kept inside. [PR #70]

### Global notices

257. Session expiring: today, tomorrow or in N days; "Stay signed in" renews without the password;
   the error shown next to the deadline. [T]
258. Connection lost on auth error only; admin reconnect by mode; users told who can fix it. [T]
259. Can't reach YouTube on offline only; Windows and Linux steps; copy commands; Test again; never
   Reconnect.
260. Target conflict: glossary title, the server's note, broadcast ids (omitted when none),
   Re-check locked while running, announced as status. [T]
261. Riding: only when riding; canonical words; YouTube's verbatim evidence when given; status;
   nothing to press. [T]
262. Nothing will air: a standing warning before the show. [PRD-18]

### Setup, sign-in and invite

263. Setup leads with one click when a bundled client exists; credentials folded away. [T]
264. The unverified-app screen is called expected. [T]
265. Own client: both halves required, trimmed; the redirect URI shown. [T]
266. Headless: three credentials required; secrets masked. [T]
267. Waits 15 s for the restart, and says so if the server never returns. [T]
268. Hosted: the browser goes to Google; a paste fallback; waits out the first-run restart; clears
   the result from the URL. [T]
269. Falls back to the manual form if the status probe fails. [T]
270. Setup pending says what is missing and who can fix it, and offers nothing that would be
   refused. [T]
271. Sign-in: cannot submit empty; trims the username; locks while running. [T]
272. Sign-in refusals shown verbatim (incorrect, rate limit); password cleared; stays on screen.
   [T]
273. Invite says what it grants before typing; Admin named as admin. [T]
274. A dead invite is a dead end with no inputs. [T]
275. Invite password must be at least 12 characters before submit. [T]
276. Invite refusals shown; password cleared; success signs in and leaves the address bar clean.
   [T]

### Fill page

277. Parses `preset` and `redirect`; drops non-http(s) redirects. [T]
278. Behind sign-in, skipping the setup gate, and standing on its own.
279. Unknown preset message naming the id.
280. Preset without variables applies once, guarded against reload.
281. On success, redirect ("Returning to Companion…") or show applied.
282. Preset with variables uses the fill step; Cancel goes to the dashboard.
283. Failure stays on the page with the error and "Open dashboard".
284. The phase is announced as status.

### Date and time input

285. Weekday-first day and a separate time; the value only when both are set. [T]
286. Choosing a day keeps the time; retyping the time keeps the day. [T]
287. Past days can be chosen, and are called past. [T]
288. "That start has already gone by.", "Add a start time.", or "Your own clock — {zone}." [T]
289. Escape closes the calendar only and returns focus. [T]
290. Arrow keys move through the grid. [T]
291. Pressing the chosen day again closes the calendar. [T]
292. The browsed month stays while the time is edited. [T]
293. Locked while busy; clears when the parent clears. [T]

### Cross-cutting

294. Every copy action works over plain HTTP, and says when it failed with the text on screen.
   [PR #70]
295. All Arabic-capable text takes its direction from content, per line where multi-line.
   [PR #70]
296. Every unavailable action says why.
297. No assets from third-party hosts. [T]
298. No operator copy contains raw API words. [T]
299. "Refresh from YouTube" and "Refresh list" stay distinct. [T]
300. Placeholders only on first load; announced once; reduced motion respected.
301. Every dialog is named, keeps focus inside, closes on Escape and restores focus. [PR #70]

---

## 12. Decisions needed before the redesign copies them

1. **Server unreachable is silent.** When the server stops answering, the dashboard keeps showing
   the last state. Should the redesign say so plainly (2.3)?
2. **The target readout hides "Not known yet".** Pushed `target` distinguishes Pinned, Best guess,
   Not known yet and No broadcast, each with a meaning. The status summary says only "Chosen
   automatically", so the "wait before pressing anything that writes" advice never reaches the
   operator. `prepared` ("Prepared and bound" and so on) is pushed but not shown either.
3. **Target conflict drops the remedy.** The glossary has a remedy for each conflict code, but the
   notice does not show it.
4. **Riding hides the Prepare form.** Issue 061 asked for creation controls to be disabled, not
   hidden. Today's form and its test hide them.
5. **Live's empty list sends people to Studio.** "Schedule one in YouTube Studio, or go live." PRD-18
   found that opening Studio's Stream tab is what puts last week's title and visibility on air.
   Broadcasts says "Prepare one on the Schedule page" instead.
6. **Preset import has no cancel.** The replace-or-merge question treats cancel as merge.
7. **Update errors lose their words.** The update check and install routes answer `{error:
   "string"}`, not `{error: {message}}`. The dashboard shows "Request failed (409)" instead of, for
   example, "No update is staged to install."
8. **Install is offered to users.** After PR #71 the server refuses a user, but the update notice is
   not limited to admins.
9. **The fill URL follows the address the dashboard was opened at.** Opening the dashboard at
   `localhost` (the desktop window) makes "Copy URL" produce a link that other machines and phones
   cannot reach. The dashboard also never shows its LAN address, which is what Companion's "base
   URL" needs.
10. **`/fill?redirect=` accepts any http(s) URL.** This is by design for LAN trust (issue 003). PR
    #70 left restricting it for a decision.
11. **Undo does not restore the category.** This is deliberate in `actionRunner.ts`, because the
    category lived on the video. PR #68 puts it on the broadcast, so undo could now restore it.
12. **The README says tokens are generated from the dashboard.** The Machines section exists only
    when accounts exist, and the server refuses to mint keys without accounts. Desktop and LAN
    installs have no key UI, and need none.
13. **"Nothing will air" and "Studio leftover" have no copy yet.** PRD-18 is still being built. Its
    PR will bring the exact words and the pushed field.

---

## 13. Sources read

- `main` at `b584055`:
  - `packages/web/src` and its 43 test files (463 cases);
  - `packages/server/src/routes`, `packages/server/src/youtube/willAir.ts`;
  - `packages/shared/src` (glossary, contract, schema, errors);
  - `README.md`, `AGENTS.md`;
  - `issues/done/` 002, 003, 014–020, 024, 025, 040, 043–047, 050–052, 057–076;
  - `issues/prd-07-ux-hygiene.md`, `issues/prd-17-android-app.md`.
- PR #70 (dashboard fixes, clipboard, dialogs, Prepare reset, binding with a pointer, RTL).
- PR #71 (cross-site protection, confirmed and admin-only install).
- PR #68 (quota costs, category at create, monitor stream off, `legacy` target removed).
- PR #69 (in-app OAuth hardening; dashboard shows its new messages).
- Read, with no dashboard behaviour change: PRs #54, #67, #73, #74, #75. PR #72 was ignored as
  instructed.
- PRD-18: `issues/prd-18-go-live-without-studio.md` on `docs/test4-go-live-findings`.
