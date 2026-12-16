# companion-module-yt-companion-middleware

A [Bitfocus Companion](https://bitfocus.io/companion) module for the YouTube Live Metadata
Control middleware in this repo. It exists to solve one thing the Generic HTTP module can't:
**putting the middleware's Arabic-rendered title/slug PNGs onto a key** (Companion's built-in
fonts render Arabic as tofu boxes, and Generic HTTP has no image feedback).

It also exposes the middleware's state as variables, colours keys with boolean feedbacks, and
drives its `/api/action/*` bus as actions.

Surprised by what a key did? **Things to know before the show** lists the cases, in the app's own
manual: `http://<APP_IP>:8080/guide/things-to-know.html`.

## Transport

The module holds a **persistent WebSocket** to `ws://<host>:<port>/api/feedback/ws` (like the OBS
module holds an obs-websocket connection). The server pushes one `state` frame on connect and one
on every meaningful change, so updates are **instant and cost zero YouTube quota** — there is no
poll interval to configure. It auto-reconnects with backoff. **Actions** stay HTTP `POST`s to the
`/api/action/*` bus; the server pushes a fresh state after each mutation, so nothing is polled.

---

## 1. Prerequisites

- The **middleware is running and reachable** from the machine running Companion — e.g.
  `http://<APP_IP>:8080` opens the dashboard. (See the repo root README for running it via Docker
  or `npm run dev`.)
- **Companion 3.5 or newer** (this module targets module-api `~1.11`, Node 22 runtime; 3.5.0 is the
  first release that accepts module-api 1.11). Importing the package (Method A below) needs 4.0 or
  newer. The operators run 5.1.x, and the module is checked on 5.1.4.
- **Node.js ≥ 22** on the machine where you build the package (only needed to run
  `npm run companion:package` from the repo root once).
- **An app that matches the module.** Module 2.10.0 needs the app release that includes PR #101 (`keepStream` on `/api/action/update`, `presetsVersion` on the state push). An older app ignores `keepStream`, so **Keep current key** binds the default key from Settings there, exactly as the old choice did; and the preset dropdowns only follow the app on **Refresh lists**. Update the app first.

---

## 2. Install

Since Companion 4.0 modules are plugins you install independently. There are two ways to get this
one in — **Method A (import a package)** is the simplest for an operator; **Method B (developer
modules path)** is for iterating on the module's code.

> **Changing the module?** Bump the version first — see
> [VERSIONING.md](VERSIONING.md). Companion keys "is this a new build?" off the manifest version, so
> every behaviour change ships a `npm run companion:bump`. It's enforced: the package build fails if
> `package.json` and `manifest.json` versions drift.

### Method A — Import a module package (recommended)

Build a package file once, then import it from the Companion UI. No restart needed.

1. **Build the package** — one command from the **repo root** (installs the module's deps incl. the
   build tool, then bundles the `.tgz`; no `cd` needed):
   ```bash
   npm run companion:package
   ```
   This writes **`companion-module/yt-companion-middleware-<version>.tgz`** (e.g.
   `yt-companion-middleware-1.0.0.tgz`). Other root helpers:
   `npm run companion:install` (deps only), `npm run companion:check` (syntax),
   `npm run companion:test` (the module's unit tests).
2. In Companion open **Modules → Import module package** and select that `.tgz`. (Companion's file
   dialog labels it a module package.) The module appears in the list immediately.

> Offline installs of *many* modules at once use the separate **Import offline module bundle**
> feature with a versioned bundle from the Bitfocus website — that's not needed for this single
> module.

### Method B — Developer modules path (for development)

Companion loads unreleased modules from a **Developer modules path** — a folder you nominate that
holds one subfolder per module, and it hot-reloads on change.

1. **Fetch the module's dependencies**:
   ```bash
   cd companion-module
   npm install
   ```
2. **Put the module where Companion can see it.** Pick (or create) a folder to be your developer
   modules path, e.g. `~/companion-dev-modules/`, and place or symlink this whole
   `companion-module` directory inside it:
   ```bash
   mkdir -p ~/companion-dev-modules
   ln -s "$(pwd)" ~/companion-dev-modules/yt-companion-middleware
   ```
   > The subfolder name is up to you; Companion identifies the module by its `manifest.json`, not
   > the folder name.
3. **Point Companion at that folder.** In the Companion admin UI open
   **Settings → Developer modules path** and set it to `~/companion-dev-modules` (the *parent*
   folder, not the module folder). Save.
4. **Restart Companion** so it rescans the developer path. Later code edits reload automatically.

If either method fails, check Companion's log (**Log** tab) for a line mentioning
`yt-companion-middleware` — a missing `npm install`, a bad path, or an unbuilt package is the
usual cause.

---

## 3. Add and configure the connection

1. **Connections → Add connection**, search **yt-companion-middleware**, and add it.
2. Fill in the config fields:

   | Field | Value |
   |---|---|
   | **Middleware base URL** | The dashboard host, e.g. `http://192.168.1.50:8080` — no trailing path. HTTPS is fine; the module derives `wss://` automatically. |
   | **Device token** | The credential a hosted deployment issues for this machine. Blank for a local install. |

   A hosted deployment issues **device tokens**: an admin creates one under **Settings → Machines**
   on the dashboard, names it ("companion machine"), and copies it **once**. Paste it into the
   token field. It rides on both the HTTP actions and the WebSocket handshake, never expires, and
   is revocable on its own — revoking it drops this connection's socket immediately and touches
   nobody else's access. A device token can run the show and nothing else; it is never an admin.

   Leave it blank on a local install with no accounts. On a hosted server with accounts the field
   is **not optional**: the grace period covers only the action bus and the live socket, so a blank
   or wrong token still connects and still fires actions, but every list route (`presets`,
   `categories`, `streams`) is refused — the dropdowns come up empty and the connection sits on
   **Authentication failure** with the reason in `$(ytmeta:last_error)`. Grace mode is there so an
   un-updated module keeps running the show, not so a blank field is a working install. Fill it in.

3. Watch the connection's status pill. It goes **Connecting → OK** once the WebSocket is up. If it
   sits on **Connection failure**, the base URL is wrong or unreachable — fix it and the module
   reconnects on its own (or reopen the config to force a reconnect).
4. Confirm variables populate: on any button set the text to `$(ytmeta:link)` and it should
   read `connected` within a second.

> **Editing presets later?** Presets added, renamed or deleted in the dashboard reach the preset
> dropdowns and the Presets tab on their own, with the next state push. The **Refresh lists**
> action is for the category and stream dropdowns (a stream key or
> category that changed on YouTube).

---

## 4. Reference

### Variables — `$(ytmeta:<id>)`

| Variable | Meaning |
|---|---|
| `display_label` | Button label: slug → preset title → `Custom`. An Arabic slug or title draws as boxes as key text: use the label image for it. |
| `live_title` | The live broadcast title (may be Arabic — use the image feedback to render it). |
| `active_preset_id` | Id of the currently applied preset. |
| `active_preset_title` | Title of that preset (looked up in the fetched preset list). |
| `is_live` | `true` while on air. |
| `no_target` | `true` when there is no broadcast target. |
| `privacy` | `public` / `unlisted` / `private`. |
| `health` | `ok` / `degraded` / `offline` / `auth_error` / `unknown` (`unknown` while the link to the app is down). |
| `health_message` | Human-readable health detail, if any. |
| `busy` | `true` while an action is being applied. |
| `api_enabled` | `false` when the middleware master switch (kill switch) is off. |
| `quota_used` / `quota_limit` / `quota_remaining` | YouTube API quota counters. |
| `undo_label` | Label of the change that **Undo** would revert (often Arabic: boxes as key text). After a preset press on another broadcast it is a sentence instead, naming the target's earlier change that Undo reverts and the press it can't. |
| `undo_state` | What a press of **Undo** would do: `nothing` (it would be refused), `ready`, `to public` (and so on) when it would also change the privacy, or `earlier` (`earlier, to public`) when the last preset press landed on another broadcast, so Undo reverts the target's earlier change, not that press. |
| `target_state` / `target_label` | How the broadcast the next edit lands on was chosen: `live` (it is on air), `pinned` (you chose it on the Broadcasts page), `guessed` (the app's pick among the upcoming ones), `unknown` (the channel is not read yet) or `none`. `target_label` says it in words (*Best guess*). |
| `target_title` | Title of that broadcast. |
| `target_conflict` / `target_conflict_message` | A code when the broadcast being edited may not be the one that airs: `SHARED_STREAM_KEY` (several share a key), `MULTIPLE_UPCOMING`, `TARGET_DRIFT` (it changed on its own) or `PINNED_TARGET_GONE`. Blank when there is no doubt. The message explains it. |
| `last_error` | Code + message of the most recent **failed** action (e.g. `INVALID_PRESET: no such preset`). Blank until something fails; bind it to a key to see errors on-stream instead of only in the Log tab. Cleared by the next action that lands, or set to its warning when it carries one; never touched by a state update. `RATE_LIMITED`: YouTube is limiting how fast the app calls it, so check the broadcast, wait a minute and press again. `YOUTUBE_QUOTA_EXCEEDED`: the day's quota is used up until midnight Pacific time. `FILL_NOT_SHOWN`: nothing would show a **Request fill**. |
| `dashboard_url` | The configured base URL — handy for bookmarks and custom HTTP integrations. |
| `link` | The state socket: `connected` / `connecting` / `disconnected`. |
| `prepared_state` | The next broadcast **this app created**: `prepared` (made and bound to the ingestion key), `unbound` (made, but nothing the encoder sends reaches it), `otherKey` (on a different key from the one it was prepared for), `notEncoderKey` (not on the encoder's key), `airsFirst` (another broadcast on the encoder's key airs instead), `none`. |
| `prepared_label` | The same in words (*Prepared and bound*, *Prepared, not bound*, *Nothing prepared*, and so on). |
| `prepared_title` / `prepared_start` / `prepared_id` | Its title, scheduled start (ISO) and YouTube id. |
| `prepared_url` | Its share link, ready to read off a key the moment the broadcast exists. |
| `ingestion_state` / `ingestion_label` | What YouTube sees on the ingestion key OBS pushes to: `receiving`, `problems`, `no-data` or `unknown`, and the same in words. Blank until it is first read. |
| `ingestion_key` / `ingestion_checked_at` | The name of that key, and when it was last read (ISO): an old reading says nothing about now. |
| `air_state` / `air_label` | What airs if OBS starts now: `on-air`, `will-air`, `contested` (two or more could, and YouTube picks), `nothing` or `unknown`, and the same in words. |
| `air_title` | Title of the broadcast that is or would be on air. |
| `studio_leftovers` / `studio_leftover_title` | How many broadcasts on OBS's key this app did not make (usually YouTube Studio's), and the first one's title. |
| `go_state` / `go_message` | The last **Prepare and go** answer: `working`, `ready`, `refused` or `failed`, and why. Only `ready` means OBS may start. Blank until a press, and again when the link to the app comes back. |
| `press_action` | What the next preset press would do: `update`, `create` (none will air, so it makes one starting now), `none` (it would do nothing), or `unknown` while the link is down. |
| `press_title` | Title of the broadcast an update would land on; blank otherwise. |
| `press_text` | The same, short, for a key, and never a title (Arabic key text comes out unshaped): *Updates*, *Creates new*, *Creates new (next in 3d)* (a broadcast waits on the key but is not reused; also *next 12h+ late*, *next no auto-start*), or why not (*Paused*, *Not known*, *Can't create*, *No key set*). |
| `press_title_png` | The title an update would land on as a picture (Arabic-safe), as `data:image/png;base64,…` for an Image element; blank otherwise. The **Image: what a preset press updates** feedback draws the same picture. |
| `last_press` | What the last **Apply preset** press did: *Created “…” — link* or *Updated “…”*. It adds *, its start moved to now* when a late broadcast's start was moved, *(not the target, so Undo can’t undo it)* when the press landed on a broadcast that stays off the target, and any warning (such as a new broadcast not on the OBS key yet). Blank while a press is in flight or when it is refused, by the app or by this module. |
| `link_up` | `true` only while the socket is up. Every other variable in this table is a reading the server pushed, so while this is `false` they are all as old as the outage. |
| `slug_png` / `title_png` | The label and full-title pictures (Arabic-safe, the same ones the image feedbacks draw) as `data:image/png;base64,…` text, for an **Image element** on a Companion 5 button: set the element's Image to the expression `$(ytmeta:slug_png)`. Set only when the picture changes; blank when there is none. See *Arabic image as an element* below. |

### Presets (drag-drop buttons)

The module publishes ready-made buttons in Companion's **Presets** tab — the answer to "I want a
key that applies a preset *and* labels itself." Presets are a starting point; every dropped button
is fully editable afterwards.

| Category | What drops |
|---|---|
| **Apply preset** | One button **per middleware preset** (kept in step with the app's presets on its own; a deleted preset's key shows **NO PRESET**): its slug as the text (its title when it has none; an Arabic label as a picture, through the **Image: a preset's label** feedback), the **Apply preset** action bound to that preset, and the **Active preset is…** feedback pointed at it — so the key applies, self-labels, and lights violet when it’s the one on air. |
| **State & controls** | Fixed helpers: *Server link*, *Arabic-safe live title (image)*, *Arabic-safe button label (image)*, *On-air indicator*, *Busy indicator*, *Privacy toggle*, *Go private* (sets private whatever the broadcast was: the key that hides a stream), *Undo last change*, *Refresh from YouTube*, *Refresh lists*, *API kill switch (toggle)*, *Prepare tonight's broadcast*, *Prepared broadcast*, *Will anything air?* (amber when nothing will, when two could, or when a broadcast this app did not make is on the OBS key), *Prepare and go* (does not start OBS), *What a preset press does* (second line: *Updates*, *Creates new*, *Creates new (next in 3d)*, or why a press would do nothing, amber then), *Arabic-safe: what a preset press updates (image)*. |

> Every ready-made button carries the **Server unreachable** feedback as its last layer, so it turns
> magenta the moment the link drops instead of holding a stale reading. Feedbacks apply in order and
> the last match wins — keep it last if you re-order them on your own keys.

> Presets are authored by the module — you can't create new ones from the Companion UI, but you
> can export your edited buttons as a custom library. Presets added in the dashboard appear as
> new **Apply preset** buttons on their own; a deleted preset's key shows **NO PRESET** (drag keys
> placed before 2.12.0 again to get this).

### Feedbacks

Image feedbacks are the reason this module exists; boolean feedbacks recolour keys.

| Feedback | Type | Fires / draws |
|---|---|---|
| **Image: button label (slug)** | advanced (`png64`) | Draws the slug/label PNG (Arabic-safe). |
| **Image: full live title** | advanced (`png64`) | Draws the full broadcast-title PNG (Arabic-safe). |
| **Image: what a preset press updates** | advanced (`png64`) | Draws the title of the broadcast the next preset press would update (Arabic-safe); blank when that press would create. |
| **Image: a preset's label** | advanced (`png64`) | Draws the chosen preset's label (its slug, else its title; Arabic-safe). |
| **Preset deleted: show NO PRESET** | advanced (style) | Shows **NO PRESET** once the chosen preset is no longer in the app. The ready-made apply keys end with it. |
| **On Air** | boolean | While `is_live`. Default style: red bg. |
| **Busy** | boolean | While an action is in progress. Default: blue bg. |
| **API disabled** | boolean | When the kill switch is off. Default: amber bg, black text. |
| **Health state is…** | boolean | When `health` equals the dropdown value (`ok`/`degraded`/`offline`/`auth_error`). Default: amber bg. |
| **Health color (auto)** | advanced (colour) | Colours the key by health: green `ok`, amber `degraded`, slate `offline`, red `auth_error`. Keeps the key's own colour while the link is down. |
| **Target conflict (wrong broadcast may air)** | boolean | While `target_conflict` is set: the app sees evidence that the broadcast it edits may not be the one that airs. Default: amber bg, black text. |
| **Target is a guess (off air)** | boolean | While `target_state` is `guessed`: nothing is on air or pinned, so an edit lands on the app's pick. Usually right, so not an alarm. Default: plum bg. |
| **Signal in is…** | boolean | When YouTube's view of the ingestion key equals the dropdown value (`receiving` / `problems` / `no-data` / `unknown`) — is video actually arriving? Not health: the middleware can be reaching YouTube fine while the encoder is pushing nothing. Default: amber bg, black text. |
| **Active preset is…** | boolean | When the dropdown-selected preset is the active one — highlights the applied preset’s key. Default: violet bg. |
| **Prepared broadcast is…** | boolean | When the next broadcast this app created is in the dropdown state (any `prepared_state` value) — is tonight's broadcast made, and will the encoder reach it? *Prepared, not bound* is the one worth a key: the link works and nothing arrives on it. Default: amber bg, black text. |
| **Will anything air? is…** | boolean | When `air_state` equals the dropdown value (*Two could air* unless changed). Default: amber bg, black text. |
| **Nothing will air** | boolean | When no upcoming broadcast is on the OBS key with auto-start on, so starting OBS airs nothing. Off while the channel is not read yet. Default: amber bg, black text. |
| **Studio leftover on the OBS key** | boolean | When a broadcast this app did not make is on the OBS key. Default: amber bg, black text. |
| **Prepare-and-go answer is…** | boolean | When `go_state` equals the dropdown value (`working` / `ready` / `refused` / `failed`). Default: amber bg, black text. |
| **A preset press would…** | boolean | When the next preset press would do the dropdown value: `update`, `create`, `none` (default, amber: it would do nothing) or `unknown` (the link is down). |
| **Server unreachable (no live link)** | boolean | Whenever the module is not holding the state socket — connecting, reconnecting or given up. Default: magenta bg. Distinct from `offline` health, which is the *server* saying it cannot reach YouTube; this one means the module cannot reach the server, so every reading on the deck is stale and every press lands nowhere. |

### Actions

All hit the middleware's `/api/action/*` bus over HTTP. State updates arrive over the WebSocket,
so you never need to add a manual refresh after an action.

| Action | Options | Effect |
|---|---|---|
| **Apply preset** | `Preset` (dropdown), `Template vars` (JSON, optional; supports `$(...)`) | Applies the preset in one press: it updates the broadcast that will air (the live one when it is on the preset's key or the preset keeps the broadcast's key, the pinned one by the same key rule, or the one about to start on the preset's key, else the default key; any key for a *Keep the broadcast's key* preset), or creates one starting now when none will (with no key to create with, it updates the broadcast edits land on instead). `$(ytmeta:press_text)` says which before you press, `$(ytmeta:last_press)` says which it did. If the preset has template placeholders, pass a JSON object of values. A new action starts on no preset: pressed before one is chosen, it is refused and sends nothing. |
| **Request fill (popup on dashboard / phone push)** | `Preset` (dropdown) | Asks the middleware to surface the fill page for the preset (`POST /api/dashboard/fill-request`): any open dashboard pops the fill dialog instantly, and with an ntfy topic configured (dashboard → *Settings → Notifications → Phone push*) the operator's phone gets a tap-to-open notification. Unclaimed requests expire after 30 s. With no dashboard open on screen and no phone push that reaches a phone, it is refused with `FILL_NOT_SHOWN`. A new action starts on no preset, like Apply preset. |
| **Update live metadata** | `Title` (required, supports `$(...)`), `Description`, `Privacy`, `Category`, `Stream key` | Ad-hoc edit of the live metadata. Empty/"unchanged" fields are omitted; `Title` is always sent. `Stream key`: **Keep current key** (the default for new actions) leaves the broadcast on the key it has; **Default key from Settings** binds the app's default key, moving the broadcast to it (what buttons added before 2.10.0 do); or pick a key. Needs the app release with `keepStream` (PR #101): an older app binds the default key for every choice but a picked key. |
| **Privacy: toggle (unlisted/private → public, public → private)** | — | Public becomes private; private and unlisted become public. Unlisted → public needs module 2.16.0 and an app as new: an older module or app takes unlisted to private. Not a way to hide a stream: use the *Go private* preset (**Privacy: set** → `private`). |
| **Privacy: set** | `Status` dropdown | Sets `public` / `unlisted` / `private`. A newly added action starts on `private`; keys already on the deck keep the status they were saved with. |
| **Undo last change** | — | Reverts the last change on the target, once (`$(ytmeta:undo_label)` shows what). After a preset press on another broadcast that is the target's earlier change, not that press. |
| **Refresh from YouTube** | — | Forces the middleware to refresh its cached state. |
| **Refresh lists (presets, categories, streams)** | — | Re-fetches the category and stream dropdowns (a stream key or category that changed on YouTube). Presets need no press: they follow the app on their own. |
| **Prepare tonight's broadcast** | `Preset`, `Start time` (`19:30` / `+45m` / `+2h` / `now` / full date-time; supports `$(...)`), `Template vars` (JSON), `Title`, `Privacy`, `Category`, `Ingestion key to bind` | Creates the broadcast on YouTube from the preset with its metadata set at insert, binds it to the **existing** key OBS already holds, and puts its share link on `$(ytmeta:prepared_url)` (`POST /api/dashboard/broadcasts/prepare`). 2 quota units, 51 more if YouTube needs the category set on the video. A clock time means tonight in this machine's time zone — past by under an hour it stays today, past by more it rolls to tomorrow. A deliberate press that puts a public link into the world; an **Apply preset** press creates a broadcast too, starting now, but only when none will air. A refusal from YouTube (including *riding along*, when it will not let the channel create broadcasts) lands on `$(ytmeta:last_error)`. |
| **Prepare and go (make sure the show will air)** | `Preset`, `Start time` (`now` unless changed), `Privacy`, `Ingestion key OBS pushes to` | Makes sure a broadcast of this app's is on the OBS key with auto-start on: reuses one already prepared, else makes one from the preset. Sets `$(ytmeta:go_state)` to `ready` only when starting OBS will air it, and refuses when something public nobody chose could air. It never starts OBS: see *Going live from one key* in the module's help. |
| **API master switch (kill switch): set** | `API` (enabled / disabled) | Turns the middleware's master switch on/off (`PUT /api/dashboard/service`). While off, the middleware makes no YouTube calls and rejects actions — stops quota burn on an idle service. |
| **API master switch (kill switch): toggle** | — | Flips the switch based on current state. Pair with the **API disabled** feedback so the key shows on/off. |

---

## 5. Worked setups

### Arabic title/label on a key (the core use case)

1. Add a button. **Feedbacks → yt-companion-middleware → Image: full live title** (or *Image:
   button label*). The key now shows the Arabic image instead of tofu boxes.
2. **Toggle short label ↔ full title:** make it a **two-step button** — step 1 carries the *slug*
   image feedback, step 2 the *title* image feedback — so one press flips between them. The long
   title rarely fits a key, so the slug is the everyday face.

### Arabic image as an element (Companion 5)

The image feedbacks fill the whole key. On Companion 5 you can place the picture yourself instead:

1. Edit a button → **Style** → **+** → **Image**.
2. In the Image element's **Content** section, click the button at the end of the **Image** row to
   make it an expression, and enter `$(ytmeta:slug_png)` (or `$(ytmeta:title_png)` for the full
   title). Replace `ytmeta` with your connection's label if you renamed it.
3. Size and place it with **X % / Y % / Width % / Height %**; **Fill Mode → Fit** keeps the
   whole picture. Add Text or Box elements around it as you like.

Companion shows the expression's current value under the property name; it should start with
`data:image/png`. The element follows the active preset by itself. Companion 5.1.4 also accepts
bare base64 here, but the variables carry the `data:image/png;base64,` prefix so the value is a
complete data URL wherever Companion passes it on (the feedbacks still send bare base64, as
`png64` expects). Checked on Companion 5.1.4.

### An on-air indicator

Add **On Air** feedback to a key (default red). Optionally set the key text to
`$(ytmeta:live_title)` or bind the *title* image feedback so it doubles as the live-title display.

### A preset key that lights up when active

1. Add the **Apply preset** action to a key and pick the preset in its dropdown.
2. Add the **Active preset is…** feedback to the *same* key and select the *same* preset. The key
   lights violet whenever that preset is the one on air — an instant "which preset am I on" wall.

### Ad-hoc metadata edit

Bind **Update live metadata** to a key. Set **Title** (required — you can reference a variable
like `$(internal:custom_myTitle)`), leave Privacy/Category on "unchanged" and Stream key on
**Keep current key** to keep the current values.

### Template-var presets (Request fill — Companion has no Open URL action)

Companion keys can't prompt for input, and Companion has **no built-in "Open URL" action** — a key
cannot open a browser anywhere. Bind the **Request fill** action to a key instead:

- Any **open dashboard** (desktop app, or the dashboard open on a phone over LAN/Tailscale) pops
  the fill dialog for that preset within a second.
- With an **ntfy topic** configured in the dashboard's *Settings → Notifications → Phone push*, the phone also gets a
  notification; tapping it opens `/fill?preset=<id>` in the phone's browser — works even with no
  dashboard tab open.

To just open the dashboard itself, use a bookmark on the device in your hands — the middleware is
plain http on the LAN (`$(ytmeta:dashboard_url)`).

---

## 6. Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| Status stuck on **Connection failure** | Base URL wrong/unreachable, or a bad/absent device token. The module keeps retrying with backoff; fix the config and it recovers. |
| Keys turn **magenta** | The **Server unreachable** feedback: the state socket is down. The stream itself is unaffected — the *control link* is gone, readings are stale and presses land nowhere. Check the network to the middleware host. |
| Connection worked, now **401 / refused** after an upgrade | The server started enforcing device tokens. Paste this machine's token into the **Device token** field (dashboard → **Settings → Machines** → create one). |
| Variables blank | Connection not **OK** yet, or the middleware hasn't pushed a state frame — check the status pill and the Log tab. |
| Dropdowns missing new presets | They follow the app with each state push; check `$(ytmeta:link)` reads `connected`. Against an app older than PR #101, run **Refresh lists**. |
| Arabic still shows as boxes | You bound the *text* variable, not an *image feedback*. Use **Image: full live title** / **Image: button label**. |
| Action seems ignored | Check the Log tab for a `rejected`/`failed` line (e.g. `update` with an empty title, or a deleted preset) — the latest one is also on the `last_error` variable. A press the app refused is logged by Companion as a failed action. |

---

## Packaging for distribution

The `npm run companion:package` step in **Method A** produces the `yt-companion-middleware-<version>.tgz`
you hand to other operators (or import yourself). To publish it more widely, submit the module to
the Bitfocus registry so it shows up in Companion's built-in store. See the middleware's in-app
guide at `/docs` for the underlying endpoint details.
