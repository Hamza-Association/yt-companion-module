# YouTube Live Metadata Control middleware

Connects Companion to the middleware that drives YouTube Live metadata. It holds a **live
WebSocket** to the cached feedback endpoint (zero YouTube quota) and never calls YouTube directly.

**Changed in 2.16.0: existing toggle keys now take unlisted to public.** A *Privacy: toggle* key
already on your deck keeps working after the update, but pressed on an unlisted broadcast it now
makes it **public** (it used to make it private). That is the "start unlisted, go public once live"
key. **To hide a stream, use the new *Go private* key** (Privacy: set → private), never the toggle.
Update the app too: an app older than this module still takes unlisted to private, and the module
then says so on `$(ytmeta:last_error)` ("The app is older than this module, so the toggle made it
private. Update the app.").

How YouTube Live decides what airs, and why the app works the way it does:
`http://<APP_IP>:8080/guide/how-youtube-live-works.html` in the app's operator manual.

**Things to know before the show** — where a key does something other than you would assume (a
preset that creates instead of updating, a public press refused off air, an Undo that reverts an
earlier change, a start moved to now, a title moved to the broadcast YouTube airs):
`http://<APP_IP>:8080/guide/things-to-know.html`.

## Why this module (vs. the Generic HTTP module)

Companion's bundled fonts render Arabic button text as boxes (tofu), and the Generic HTTP
module cannot put an image on a key. This module adds two **image feedbacks** that draw the
middleware's Arabic-rendered PNGs via `png64`, so an Arabic title/slug shows correctly.

## Transport

The module keeps a persistent WebSocket to `/api/feedback/ws`. The server pushes a `state` frame
on connect and on every change — **instant, no polling** — and the module auto-reconnects if the
link drops. The server also sends a frame at least every 25 s, so a socket that stays open with
nothing on it for 60 s counts as down too (a frozen app process): the module cuts it, shows the
link down and reconnects. When the app shuts down or restarts it closes the socket
itself, so the link shows down at once — in app releases with this fix, so update the app as well as
the module. An older app can leave its old process running after a quit, still sending frames, and
the module cannot tell that from a live app. Actions are HTTP `POST`s to `/api/action/*`; after each one the server pushes a fresh
state, so there is nothing to poll.

## Quick setup

1. Make sure the middleware is running and reachable (its dashboard opens at
   `http://<APP_IP>:8080`).
2. Install this module — either **Modules → Import module package** with the
   `yt-companion-middleware-<version>.tgz` built by `npm run companion:package` (from the repo
   root), or via the **Developer
   modules path** (see the module README). Then **Connections → Add connection**, search
   **yt-companion-middleware**, add it.
3. Set **Middleware base URL** to that host, and paste the **Device token** if the deployment
   issues them. Save — the status pill goes **Connecting → OK**.
4. Confirm it works: set any key's text to `$(ytmeta:link)`; it reads `connected`.
5. On a key, add a **feedback** (image or boolean) and/or an **action** from the tables below.

Presets you save, rename or delete in the dashboard reach the dropdowns and the Presets tab on their
own, with the next state push. The **Refresh lists** action is for the
category and stream dropdowns (a stream key or category that changed on YouTube).

## Presets (drag-drop buttons)

Open the **Presets** tab for ready-made buttons — the quickest way to build a page:

- **Apply preset** category — one button *per middleware preset*, already labelled with its slug
  (its title when it has none), already wired to the apply action, and already carrying the *Active preset is…* highlight. Drag
  one onto a key and it applies + self-labels + lights up when active, no config. Presets added,
  renamed or deleted in the dashboard reach this list on their own, with the next state push. An
  Arabic label goes on the key as a picture, because Companion's fonts draw Arabic as boxes. A key
  whose preset is deleted shows **NO PRESET** (module 2.12.0 and later; see the feedback below).
- **State & controls** category — fixed keys:
  - *Server link* — connected, connecting or disconnected.
  - *Arabic-safe live title (image)*, *Arabic-safe button label (image)* — the two pictures.
  - *On-air indicator* — the live title as a picture, red while live. *Busy indicator* — the active
    preset's label as a picture, blue while a change is being applied.
  - *Privacy toggle* — public becomes private; private and unlisted become public. *Go private* —
    Privacy: set → private, the key that hides a stream.
  - *Undo last change* — its second line says what a press would do: `nothing`, `ready`, `to public`
    when it would also change the privacy, or `earlier` after a preset press on another broadcast.
  - *Refresh from YouTube*, *Refresh lists*, *API kill switch (toggle)* (amber while off).
  - *Prepare tonight's broadcast*, with its *Prepared broadcast* readout beside it. Set the preset
    and start time on the prepare key after dropping it: it ships with neither, because a button
    that guessed them would create a public broadcast from a guess.
  - *Will anything air?* — amber when nothing will, when two broadcasts could air, or when a
    broadcast this app did not make is on the OBS key; its second line says which.
  - *What a preset press does* — its second line reads *Updates*, *Creates new*, *Creates new (next in
    3d)* or why a press would do nothing, amber then; no title, which as key text would come out
    unshaped in Arabic. *Arabic-safe: what a preset press updates (image)* draws that title, as the
    live title is drawn; blank for a create.
  - *Prepare and go* — see **Going live from one key** below.

The presets share one look: the same text size, a dark key at rest with a label line then a value
line, green when ready, blue while working, violet for the active preset, red only for on air, and
amber when something needs you. Every preset turns magenta while the server can't be reached.
The pictures (titles, Arabic labels) are white text with no outline, drawn for that dark key: on a
light colour of your own they are hard to read.

Buttons already on the deck keep the look they were dropped with: drag a key from the Presets tab
again to get the current one. The pictures change by themselves, because the server draws them.

Every dropped button stays fully editable afterwards.

## Configuration

- **Middleware base URL** — e.g. `http://localhost:8080` (same host as the dashboard). HTTPS is
  fine; the module derives `wss://` automatically.
- **Device token** — the credential a hosted deployment issues for this machine. An admin creates
  it under **Settings → Machines** on the dashboard, names it, and copies it **once**; paste it
  here. It is sent on both the HTTP actions and the WebSocket handshake, and it is revocable on
  its own without touching anyone else's access.

Leave the token blank for a local install with no accounts — nothing checks it there. On a hosted
server with accounts, fill it in: the **grace period** covers only the actions and the live socket,
so a blank or wrong token connects and fires actions but has every list route refused — the preset,
category and stream dropdowns come up empty and the connection reads **Authentication failure**,
with the reason in `last_error`. Every tokenless connection is also recorded and named in a
standing dashboard warning, and that window closes on evidence.

## Variables

`display_label` (slug → preset title → "Custom"; an Arabic slug or title draws as boxes as key text, so use
the label picture for it), `live_title`, `active_preset_id`,
`active_preset_title`, `is_live`, `no_target`, `privacy`, `health` (`ok`/`degraded`/`offline`/`auth_error`, and `unknown` while the link is down), `health_message`, `busy`,
`api_enabled`, `quota_used`, `quota_limit`, `quota_remaining`, `undo_label`, `undo_state` (`nothing`,
`ready`, or `to public` and so on when undo would change the privacy; `earlier` (or `earlier, to
public`) when the last preset press landed on another broadcast; Undo works once, so it reads
`nothing` again after an Undo lands), `last_error`, `dashboard_url`,
`link`, `link_up`, `press_action`, `press_title`, `press_text`, `last_press`, `slug_png`, `title_png`, `press_title_png`.

`slug_png` and `title_png` are the two Arabic-safe pictures (the same ones the image feedbacks
draw) as `data:image/png;base64,…` text, for an **Image element** on a Companion 5 button. They
change only when the picture does. See **Arabic image as an element (Companion 5)** below.

`link` is the state socket: `connected`, `connecting` or `disconnected`. Every other variable is a
reading the server pushed — while `link` is not `connected`, they are all as old as the outage and
a key press goes nowhere. `health` is the exception: it reads `unknown` until the link is back,
rather than the last `ok`. See **Server unreachable** below.

`ingestion_state` / `ingestion_label` / `ingestion_key` / `ingestion_checked_at` describe what
YouTube is seeing on the ingestion key OBS pushes to. They fill themselves in while a broadcast is
live or a title is waiting to land, and go blank when the dashboard has read nothing yet.

`prepared_state` / `prepared_label` / `prepared_title` / `prepared_url` / `prepared_start` /
`prepared_id` describe the next broadcast **this app created** — `prepared` (made and bound to the
encoder's key, the default stream key; also when an earlier show of this app's airs first on that
key, the usual evening of two shows on one key), `otherKey` (made
and bound, but to a different key from the one it was prepared for, so the encoder meant for it may
not reach it), `notEncoderKey` (bound to another key than the encoder's, so starting the encoder on
its key does not air it), `airsFirst` (another broadcast on the encoder's key airs first and the
prepared one is not reached: it is on another key, has auto-start off, is due after an earlier
broadcast on that key, or YouTube's list does not show it on that key), `unbound` (made, but nothing the encoder sends will reach it) or `none`.
`prepared_url` is the share link, ready to read off a key the moment the broadcast exists.

`target_state` / `target_title` / `target_label` say **where the next press will land, and how
that target was chosen** — `live` (a broadcast is airing, so the target is not in doubt), `pinned`
(you named it on the Broadcasts page), `guessed` (nothing on air and nothing pinned, so the app
ranked the upcoming broadcasts and picked one), `unknown` (the app has read nothing from YouTube
yet, so where a press lands is not known) or `none` (nothing to edit). `target_title` names the
broadcast. See **Where a press lands** below.

`target_conflict` / `target_conflict_message` say when **the broadcast being edited may not be the
one that airs**: `SHARED_STREAM_KEY` (several broadcasts share a stream key), `MULTIPLE_UPCOMING`
(more than one is waiting), `TARGET_DRIFT` (the target changed on its own) or `PINNED_TARGET_GONE`
(the one you pinned no longer exists), with a sentence that explains it. Blank when there is no doubt.

`air_state` / `air_label` / `air_title` answer **"if OBS starts now, what airs?"** — `on-air`,
`will-air` (one broadcast is on the key OBS pushes to with auto-start on; `air_title` names it),
`contested` (two or more are, and YouTube picks which), `nothing` (none is: OBS would send video
that YouTube puts on no broadcast) or `unknown` (the app has not read the channel, or has no
default ingestion key set). Only a broadcast on OBS's key with auto-start on airs when OBS starts.

`studio_leftovers` / `studio_leftover_title` count and name the broadcasts on OBS's key that this
app **did not make** — usually YouTube Studio's, made when its Stream tab was opened, carrying the
previous show's title and often public. The app never deletes them for you; the Broadcasts page
flags them and has the delete.

`press_action` / `press_title` / `press_text` say **what the next preset press would do** —
`update` (it updates the broadcast that will air: the live one or the pinned one on its key, or the one about to
start on the default key; `press_title` names it. It reads as a press of a preset on the default
key: a preset with its own stream key follows that key instead, and a *Keep the broadcast's key*
preset also reuses one about to start on another key), `create` (none will air, so a press creates one
starting now; when one waits on the key but outside the reuse window, more than 12 hours late or with
auto-start off, `press_text` says which, briefly and with no title: *Creates new (next in 3d)*,
*Creates new (next 12h+ late)* or *Creates new (next no auto-start)*) or `none` (it would do nothing: `press_text` reads *Paused*, *Not known*, *Can't
create* or *No key set*). `press_text` is a short fixed vocabulary, never a title: an update reads
*Updates*, and the title is in `press_title`, and drawn Arabic-safe by the **Image: what a preset
press updates** feedback (`press_title_png` for an Image element). Like `health`, they read `unknown` / *Not known* while the link is down.
`last_press` says what the last **Apply preset** press did: "Created “…” — link" or "Updated “…”"
(with ", its start moved to now" when the broadcast was more than 5 minutes late and the press moved its start, module 2.15.1 and later;
with "(not the target, so Undo can’t undo it)" when it landed on a broadcast that stays off the target, such as another key's show beside a live or pinned one; not for one the press makes the target, like a broadcast it creates starting now, module 2.16.0 and later),
blank while a press is in flight or when it is refused, by the app or by this module (no preset
chosen, or *Only when on air* while nothing is live). When the broadcast is not on the OBS key
(its bind failed), it adds "… isn't on the OBS key yet, so it won't air when OBS starts. Press the
preset again to retry the bind.", and `last_error` says the same: press the preset again. An app from before module 2.15.0 sends no
reading for these, so they stay `unknown`: update the app first.

`go_state` / `go_message` hold the last **Prepare and go** answer: `working`, `ready`, `refused`
or `failed`, and why. Only `ready` means starting OBS airs this app's broadcast. Both go back to
blank (idle) whenever the module's link to the app comes up — on start, after a drop, after the
app restarts — so the GO key never keeps a `ready` the app may no longer stand behind. A `ready`
press also clears `last_error`.

`last_error` holds the code + message of the most recent **failed** action (e.g.
`INVALID_PRESET: no such preset`, `MISSING_TEMPLATE_VARS: …`). YouTube's limits have two codes:
`RATE_LIMITED` means YouTube is limiting how fast the app calls it, which passes in a minute: the
change it refused was not made (a press that makes several calls may have landed the ones before
it), so check the broadcast and press again then; `YOUTUBE_QUOTA_EXCEEDED` means the day's quota is used up until midnight
Pacific time. A press the app refused is also
reported to Companion as a failed action. By default action errors surface only in Companion's
**log panel**; bind `last_error` to a button's text to see the latest failure
on a key for on-stream debugging. It starts blank. The next action that lands clears it again, or
shows its warning there (for example a preset whose description was kept as it was). State updates
never touch it.

## Feedbacks

- **Image: button label (slug)** — draws the slug/label PNG onto the button.
- **Image: full live title** — draws the full broadcast-title PNG onto the button.
  Add one as the button's feedback; a two-state button can toggle slug ↔ title.
- **Image: what a preset press updates** — draws the title of the broadcast the next preset press
  would update, Arabic-safe; blank when that press would create a new broadcast. The
  *Arabic-safe: what a preset press updates (image)* preset uses it, beside the *What a preset
  press does* key.
- **Image: a preset's label** — draws the chosen preset's label (its slug, or its title when it has
  none) as a picture. The apply keys of presets with an Arabic label use it. It is read with the
  preset list, which follows the app on its own when a preset is saved, renamed or deleted.
- **Preset deleted: show NO PRESET** — shows **NO PRESET**, white on grey, once the chosen preset
  is no longer in the app, instead of the deleted preset's label. The apply keys from the Presets
  tab end with it (module 2.12.0 and later). **Keys placed before 2.12.0 do not have it: drag them
  from the Presets tab again**, or add this feedback by hand and choose the preset. With no preset
  chosen it does nothing.
- **On air / Busy / API disabled / Health state is… / Active preset is…** — boolean feedbacks
  that recolor a key. *Active preset is…* highlights the key whose preset is currently applied.
- **Server unreachable (no live link)** — magenta, and the one to add to any key you would
  otherwise trust. It fires whenever the module is not holding the state socket. This is not the
  same as `offline` health: `offline` is the *server* telling you it cannot reach YouTube, which
  means the server is still talking to you. This one means nothing is talking to you at all —
  every reading on the deck is stale and every press lands nowhere. Every
  ready-made preset already carries it.
- **Signal in is…** — is video actually arriving at YouTube on the ingestion key? This is the
  mid-show "is it stuck on preparing?" question answered on a key, and it is **not** health: the
  middleware can be perfectly connected to YouTube while nothing at all is arriving from the
  encoder. The dropdown picks which state lights the key: *Receiving video*, *Arriving with
  problems*, *Nothing arriving*, *Not known*. Pair it with `$(ytmeta:ingestion_checked_at)` —
  "receiving video" from twenty minutes ago is a fact about twenty minutes ago.
- **Prepared broadcast is…** — the pre-show question, answered on a key: is tonight's broadcast
  made, and will the encoder reach it? The dropdown picks the state that lights: *Prepared and
  bound*, *Prepared, on another key*, *Prepared, not bound*, *Nothing prepared*. *On another key*
  means it is now bound to a key other than the one it was prepared for — usually because a press
  bound it to the default stream key (a broadcast made on purpose for another key, such as a
  Vertical one, reads *Prepared and bound* until something moves it). The middle one is the one worth a key —
  the broadcast exists and its link works, but no ingestion key is bound, so nothing arrives.
  Attach its key with Edit on the Broadcasts page, or in YouTube Studio if YouTube refused the
  bind or the app is riding along (Live Control Room, Manage tab, then the broadcast). Opening
  Studio's Stream tab creates a public broadcast on the encoder's key; delete it afterwards, on
  the Broadcasts page or in YouTube Studio under Content. Or delete the broadcast on the
  Broadcasts page and prepare again; do **not** prepare a second one on top, that puts two links
  in the world.
- **Target conflict (wrong broadcast may air)** — amber, true while `target_conflict` is set. YouTube
  is reachable; the doubt is which broadcast airs. Settle it on the Broadcasts page. Pair it with
  `$(ytmeta:target_conflict_message)`.
- **Target is a guess (off air)** — true when nothing is on air and nothing is pinned, so the next
  press lands on whichever upcoming broadcast the app ranked highest. This is **not** *Target
  conflict*: a conflict fires only when the app can see evidence its aim is wrong (two broadcasts
  on one stream key, a stray upcoming event), while this fires whenever the aim was inferred at
  all — usually correctly. Different colour for that reason: one colour for both would train you
  to ignore the one that matters. Pair it with `$(ytmeta:target_title)`.
- **Nothing will air** — amber, true when no upcoming broadcast is both on OBS's key and set to
  auto-start, so starting OBS airs nothing. It stays off while the app has not read the channel:
  not known is not nothing.
- **Studio leftover on the OBS key** — amber, true when a broadcast this app did not make is on
  OBS's key. Pair it with `$(ytmeta:studio_leftover_title)`.
- **Will anything air? is…** — lights on the air state you pick. *Two could air* (the default) is
  the one worth a colour: two broadcasts are on OBS's key and YouTube, not this app, picks which.
- **A preset press would…** — lights on what the next preset press would do: *Update a
  broadcast*, *Create a new one*, *Do nothing* (the default, amber) or *Not known* (the link is down).
- **Prepare-and-go answer is…** — lights on the last *Prepare and go* answer you pick: *Working*,
  *Ready*, *Refused*, *Failed*.
- **Health color (auto)** — recolors a key to the current middleware health, no config:

  | health | meaning | key color |
  | --- | --- | --- |
  | `ok` | Healthy. | Green |
  | `degraded` | A transient failure, still retrying. | Yellow |
  | `offline` | Network unreachable (firewall / DNS / no internet) — not an auth problem. | Grey |
  | `auth_error` | Refresh token dead — needs manual reauth. | Red |

### Arabic image as an element (Companion 5)

The image feedbacks fill the whole key. On Companion 5 you can instead place the picture where
you want it, next to other text or boxes:

1. Edit a button → **Style** → **+** (add element) → **Image**.
2. In the Image element's **Content** section, click the button at the end of the **Image** row to
   switch it to an expression, and type `$(ytmeta:slug_png)` (the label) or `$(ytmeta:title_png)`
   (the full title). Use your connection's label in place of `ytmeta` if you renamed it.
3. Set **X %**, **Y %**, **Width %** and **Height %** under **Position & Size**, and **Fill Mode**
   (*Fit* keeps the whole picture).

The picture follows the active preset by itself. Under the expression Companion shows what it
evaluates to; it should start with `data:image/png`. Blank means the server has no picture to
draw (for example no live title yet). On Companion 3.x/4.x these variables exist but are only
long text; use the image feedbacks there.

## Actions

**Apply preset** (dropdown + optional template-vars JSON), **Update live metadata** (title required),
**Privacy: toggle**, **Privacy: set**, **Undo last change** and **Refresh from YouTube** hit the
middleware's `/api/action/*` bus. **Refresh lists**, **Request fill**, **Prepare tonight's
broadcast**, **Prepare and go** and the two **API master switch** actions are below. The preset dropdowns and Presets tab follow the app on their own: a preset
saved, renamed or deleted on the dashboard reaches them with the next state push. Refresh lists is
for the category and stream dropdowns (a stream key added on YouTube, say), and re-reads the presets
with them.

**Apply preset** is one press: it updates the broadcast that will air (the live one when it is on the preset's key, or for a
*Keep the broadcast's key* preset; a preset on another key leaves a live show alone; the pinned one,
by the same key rule;
the one an earlier press made for the same key, or one on the preset's key — else the default key;
any key for a *Keep the broadcast's key* preset — with auto-start on that starts within the reuse
window, 120 minutes unless changed, or started up to 12 hours ago, in which case its start moves to
now), or creates one starting now on that key when none will. With no key to create with (no
default key in Settings, and none on the preset) it updates the broadcast edits land on, as before;
only with none at all is it refused. A public preset that creates makes the new broadcast public,
as the preset says.
`$(ytmeta:press_text)` says which before you press; `$(ytmeta:last_press)` says which it did.

**Privacy: toggle (unlisted/private → public, public → private)** works as the dashboard's Toggle
privacy: public becomes private, private and unlisted become public. This needs module 2.16.0 and
an app as new: the module asks the app for unlisted → public (`unlistedTo: "public"`), and a key
from an older module, which does not ask, still takes unlisted to private, as its description says.
On an app older than the module the toggle makes unlisted private, and `last_error` says "The app is
older than this module, so the toggle made it private. Update the app." So a toggle key is the "start
unlisted, go public once live" key: on air it makes the live broadcast public. Off air it is a
public press like any other, so it only makes a pinned or prepared broadcast public, and on a guess
it is refused (see *Making a broadcast public off air* below). A privacy press leaves the lit preset
lit: the preset is still what is on air, apart from who can watch. The toggle is **not** a way to
hide a stream: pressed on an unlisted broadcast it makes it public. To hide, use the **Go private**
preset (State & controls), which is *Privacy set* → `private` and never makes anything public.

**Undo after a press on another broadcast.** A preset press that lands on a broadcast other than the
target (another key's show, or one created beside a live or pinned show) keeps the undo point of the
change before it. The same goes for one that was the target only for a while after the press.
Undo then reverts that earlier change on the target, not the last press: `undo_state` reads
`earlier`, and `undo_label` says so, naming both ("Reverts the earlier change on “…”, back to “…”.
The last press, on “…”, can’t be undone here."). When the earlier change was a privacy change it
says the privacy Undo puts back instead: "Reverts the earlier change on “…” (privacy back to
unlisted). …".

Update live metadata's **Stream key** starts on **Keep current key** for a new action: the
broadcast stays on the key it has. **Default key from Settings** moves it to the app's default key
(what buttons added before 2.10.0 do). **Privacy set** starts on `private` for a new action; keys
already on the deck keep the status they were saved with. **Apply preset** and **Request fill**
start on no preset: a new key pressed before its preset is chosen is refused, and sends nothing.

**Needs a matching app.** Module 2.10.0 needs the app release that includes PR #101 (`keepStream` on `/api/action/update`, `presetsVersion` on the state push). An older app ignores `keepStream`, so **Keep current key** binds the default key from Settings there, exactly as the old choice did; and the preset dropdowns only follow the app on **Refresh lists**. Update the app first.

A press the app refuses fails the action in Companion's log, with the reason on `last_error`, and so does one that never reached it (a lost connection, or an HTTP error such as a proxy's 502). That
holds for Apply preset, Request fill, Update live metadata, Privacy toggle, Privacy set, Undo,
Refresh from YouTube, the API master switch (set and toggle), Refresh lists (naming the lists it
could not read) and Prepare tonight's broadcast, and each of them clears `last_error` when it
lands. **Prepare and go** is the exception: its
refusal is an answer, not a fault. It lands on `$(ytmeta:go_state)` for the Logic step after it in
the Action Group, which must run to see `refused` and keep OBS from starting.

**Request fill (popup on dashboard / phone push)** — for a preset the operator must type values
into. A key cannot prompt for input, so this asks the middleware to surface the fill page: any
open dashboard instantly pops the fill dialog for the chosen preset, and if a **ntfy topic** is
configured in the dashboard (**Settings → Notifications → Phone push**) the operator's phone also
gets a tap-to-open notification carrying the `/fill` deep link. Unclaimed requests expire after
30 s. A dashboard whose **Fill pop-ups on this device** is off (same section, kept in that browser
only, such as on the stream computer) does not pop the dialog; the others and the phone still do.
With **no dashboard open on screen and no phone push that reaches a phone** (none set up, no address
a phone can open, or ntfy not taking the push), nothing would show the request (the desktop window
closed to the tray, or a dashboard tab in the background, does not count), so the press is refused and
nothing is left raised: `last_error` reads `FILL_NOT_SHOWN: Nothing would show this fill request: …`,
saying which. Open the dashboard, or fix phone push, then press again. The app cannot see the
*Fill pop-ups on this device* switch, so a dashboard open with it off still counts as open.

There is no on-demand connection-check action: the module holds a live WebSocket, so health arrives
in the pushed state frame (the `health` variable / *Health color* feedback) and a dropped link is
detected automatically — the status pill and `health` reflect it without a button press.

**Prepare tonight's broadcast** — creates the broadcast on YouTube from a preset, binds it to the
ingestion key OBS already holds, and puts its share link on `$(ytmeta:prepared_url)`. One press,
no screen. The *Start time* option takes `19:30` (tonight, in this machine's time zone — already
past by under an hour it stays today, past by more it rolls to tomorrow), `+45m`, `+2h`, `now`, or
a full date and time; YouTube requires a start on every broadcast it creates. Costs 2 quota units
(51 more if YouTube needs the category set on the video instead). It is a deliberate press that puts a public link into the world, and
it makes a broadcast at the time you choose. An **Apply preset** press makes one only when none
will air, starting now. *Privacy* left on its blank choice takes the preset's
privacy, else the dashboard's **Settings → New broadcasts → Privacy for new broadcasts** (Public
unless changed). A press that would be public only because of that setting is refused, with
nothing made (`last_error` says so): choose Public on the button or the preset to make one public.
That setting only picks the privacy of the broadcast about to be made: it never changes one that
exists. The latency in **Settings → New broadcasts → More YouTube options** (YouTube's default
unless changed) is asked for the same way, only for a broadcast being made. If YouTube refuses it
(a 400 naming the latency), the broadcast is made again with YouTube's own latency: that is a whole
preparation, so `last_error` stays clear and the module's log says which latency was dropped.
*Prepare and go* says the same in `$(ytmeta:go_message)` when it makes the broadcast: after "Prepared “…” and attached it to the key. Starting OBS airs it." and any warning, and before any note about the broadcasts it set aside. `PREPARE_INCOMPLETE` on
`last_error` is kept for a preparation that only half landed, such as a key that would not bind. If YouTube refuses the channel — *riding along*, when it
will not let this channel create broadcasts — the refusal lands on `last_error` in YouTube's own
words rather than the press quietly doing nothing.

**Prepare and go** — makes sure the show will air, without opening Studio. It reuses a broadcast
this app already prepared that is on OBS's key with auto-start on and starts within 3 hours (or
started up to 12 hours ago, for a late show). One it made for another show is **set aside**: its
start is more than 3 hours ahead (like Sunday's, made early for its link) or more than 12 hours
past (one that never aired). Its auto-start is turned off, so tonight's show cannot air on it, and
nothing else changes (not its privacy, title, time or link). `go_message` names it. A key with a
*Start time* (19:30, say) pressed again reuses the broadcast it made for that start. **Otherwise,
press within 3 hours of a show's start:** an earlier press sets that show's own broadcast aside too
and makes a new one, so the link you shared for it stops working. When the press would make a new
broadcast and YouTube will not let one be set aside, it refuses before making or changing a
broadcast (it may still tidy away this app's own old leftovers); when it reuses or wakes one, it
reads `failed` instead. If setting aside fails after tonight's was made,
`go_state` reads `failed`, tonight's is kept with its auto-start off, and nothing airs until you
fix it and press again.

Which broadcast a button **names**: the one with its *Start time*, to the minute, among this app's
broadcasts on the key; else, if it has a preset, one made from that preset that starts within 3
hours (or started up to 3 hours ago). A broadcast further off is never named by its preset, so
next week's, made early from the same weekly preset, never stands in for this week's. A *Start
time* that matches none of them (`now`, or `+45m`) names nothing, and the preset, if any, decides.

One of its own on the key with auto-start off is used too: auto-start is turned back on, and the
link stays the same. If the button names one, that is the one, and no other: named by its *Start
time* it is woken however far off its start is. If the button names none but has a preset, nothing
is woken and a new one is made. With neither, the one with auto-start off that is within 3 hours
of its start and next to air is woken.

A button that names one never goes ahead on another. If the one it names has auto-start off (or
was made moments ago and YouTube's list does not show it yet) while others this app made on the
key still have auto-start on, it **refuses**, naming each with its start. Untick *Start when the
encoder starts* on each of the others on the Broadcasts page and press again, and it uses the one
it names; or press for the other one if that is what should air. (A 9:00 lecture set aside and a
10:00 prayer still ticked: the lecture's button at 9:05 refuses rather than air the prayer. With
the prayer unticked too, it wakes the lecture.)

Only when there is nothing to reuse or wake does it create one from the chosen preset
(start `now` by default) and attach it to the key. Pressing
twice never makes two, and a press with different options while one is running waits for it and
then gets its own answer. It **refuses**, and `go_state` reads `refused`, when something public
that neither the button nor its preset chose could air: a public broadcast on the key that this
app is not using (a Studio leftover, or one the app retired), or a broadcast that would be
created public with no privacy chosen. *Privacy if one is made* left blank takes the preset's,
else **Privacy for new broadcasts** in Settings; a public that comes only from that setting is not
the button choosing public, so it is still refused.

**Two or more broadcasts this app prepared on the key**, each with auto-start on and each within 3
hours of its start (a lecture at 9:00 and a prayer at 10:00, say): what happens is the dashboard's
**Settings → Going live → Two or more prepared broadcasts on one key**.

- **Use the soonest** (the default): the press goes ahead with the one that starts first, and
  `go_message` says so and names the others with their starts, since each of them starts on its
  own at a later OBS start, after the one before it ends. This follows what the owner sees on their
  channel: YouTube Studio marks every broadcast sharing the key except the one that goes live next,
  and that is the next in time. YouTube does not document which one airs. It refuses instead,
  naming them, when going ahead could air the wrong broadcast or a public one nobody chose:
  - any of them is public and the button did not choose public, the soonest or a later one (an
    unlisted 9:00 lecture and a public 10:00 prayer: if YouTube does not go by the start, the
    prayer airs now);
  - the first by start is more than 90 minutes past it and never aired (a 7:00 left on the key
    beside the 10:00 prayer): delete it on the Broadcasts page, or untick its *Start when the
    encoder starts*;
  - the button names another of them, by its *Start time* or by its preset;
  - one of them is more than 3 hours from its start (it may be another day's show).

  - a broadcast this app did not make (a Studio leftover, say), with auto-start on, starts on the
    key before the one this press would use and is not more than 90 minutes past its start: OBS
    would air it first. Delete it or untick its auto-start.

  The dashboard's target follows the same rule: under Use the soonest, the broadcast a button like
  Set title changes, off air, is the first by start on the key (unless it is more than 90 minutes
  overdue), the one this press goes ahead with and the one OBS airs. A broadcast whose auto-start
  you turned off never counts as first, under either setting.
- **Refuse**: the press refuses, naming each with its start time. Choose the one to air, and on
  the Broadcasts page untick *Start when the encoder starts* on the other. Its link stays the same,
  and a press within 3 hours of its start turns auto-start back on.

Either way the public refusals above still apply first, and one far off is still set aside (outside
riding mode). And under either, a press whose preset is not the one a **public** broadcast on the
key was prepared from, and which did not choose public, is refused rather than air that broadcast
for it (a test button finding only tonight's public show). So is a press whose own **Privacy** is
private or unlisted, whatever its preset, rather than reuse or wake a public broadcast. It
**never starts OBS** itself.

### Going live from one key

A module preset cannot carry another connection's action, so starting OBS is added by hand. Needs
Companion 4.0 or later and the OBS module connected:

1. Drop **Prepare and go** from the presets and set its preset and privacy.
2. On that key, replace its press action with an internal **Action Group** set to **Sequential**.
   Put *Prepare and go* inside it first. A sequential group waits for each action to finish.
3. Inside the group, after it, add an internal **Logic: If** whose condition is the internal
   **Variable: Check value** feedback: `$(ytmeta:go_state)` equals `ready`, with **OBS: Start
   Streaming** as its action. Use that variable check, not this module's *Prepare-and-go answer*
   feedback: the module cannot hold the action open until a feedback has reached Companion, but it
   can for a variable (below).

Never put *Start Streaming* straight after *Prepare and go* without the *If*: a refusal would not
stop it (Companion 5.1 runs the next step of a sequential group even after an action fails).
Anything but `ready` (refused, failed, the app unreachable) leaves OBS alone.

**Why the If always reads this press's answer (module 2.11.1 and later).** Companion applies a
module's variable values a few milliseconds after they arrive (5.1.4 batches them every 20 ms), and
starts the group's next step as soon as the action finishes. So before 2.11.1 the *If* could read
the **previous** press's `go_state`: a refused press after a `ready` one started OBS (11 of 30
trials in Companion 5.1.4 while presets were being edited; 0 of 60 with 2.11.1). Now *Prepare and
go* sets `working` and waits until Companion itself reads `working` back before it sends anything,
then sets the answer and waits until Companion reads that back before the action finishes. A press
Companion cannot confirm `working` for sends nothing and fails, and any error after `working` ends
on `failed`, never stuck on `working`. Presses made while one is still running wait their turn, so
each group's *If* reads its own press's answer. Companion
waits at most 5 s for a module action: if the app takes longer, the *If* reads `working` and OBS
stays off; press again once `go_state` shows the answer (a second press reuses the broadcast).

### Where a press lands

**On air**, a press lands on the broadcast that is airing. That is not a heuristic: the encoder
feeds exactly one broadcast, so there is nothing to disambiguate.

**Off air**, it lands on the app's **best guess**. It ignores broadcasts more than 12 hours past
their start. A broadcast YouTube just made for an auto-start session goes first. Otherwise the start
closest to now wins, early or late counted the same, so a show running 20 minutes late beats
tomorrow's. Broadcasts within the **same-slot window** of the closest count as equally close (30
minutes unless changed on the dashboard's **Settings → Targeting**: 15, 30, 45 or 60; it was a
fixed 15 minutes before the setting existed): among
those, one with a stream key bound beats an empty stub, then the default stream key wins, then the
closer start. Under **Two or more prepared broadcasts on one key → Use the soonest** (the default),
the broadcasts attached to one key then go in start order, since OBS starting on the key airs the
earliest (one more than 90 minutes past its start and never aired is left out of that); between
keys nothing changes. Under either setting, a broadcast whose auto-start is off goes behind the
ones on its key that start on their own: OBS starting never airs it. A pin overrides all of this. An empty stub more than 90 minutes past its start, or a broadcast with no start time, comes
last. The press writes to the winner. That may not be the one you start, and from the deck
the two presses look identical. The **Broadcasts page** on the dashboard shows the same evidence
and is where the guess is settled: pin the right broadcast and `target_state` reads `pinned`.

**Making a broadcast public off air needs a chosen broadcast.** A public preset, *Privacy set*
public, a *Privacy toggle* from private or unlisted, an *Update* that sets public, or an *Undo* that would put
public back: off air, these go ahead only on the broadcast pinned on the Broadcasts page or the one
this app prepared (Schedule, or *Prepare and go*) while it has not passed its start by 5 minutes or
more. A prepared broadcast that never aired (a test left behind) is still the target as a show
running late, so once past its start it needs a pin too. On a guess the whole press is refused, nothing is
written (not even the title), and `$(ytmeta:last_error)` reads `PUBLIC_NEEDS_NAMED_TARGET: Not made
public: nothing is on air and no broadcast is chosen. Choose one on Broadcasts, or go live first.`
On air they work as before, so starting unlisted and pressing public once live still works. When the
app is riding along (broadcasts made in Studio), it prepares none, so off air only a pin counts.
Presses that make nothing public are unchanged, and so is a broadcast that is already public:
a title fix, its Undo or a public preset on it still go ahead.

*Apply preset*, *Update live metadata*, *Privacy toggle* and *Privacy set* each take an **Only when
on air** option, off by default. With it on, a press while nothing is airing sends nothing at all:
the refusal is logged and lands on `$(ytmeta:last_error)` naming the broadcast it would have
guessed. A press while the **link is down** is refused too — the state on the keys is then the last
thing the app said, which may be minutes old, so "on air" is no longer something the module knows. On
*Apply preset* the app checks it too, where it knows where the press lands: with the option on, a
preset press only ever updates the broadcast on air. One that would create a broadcast, or update
another (a preset on another key while a show is live), is refused with `NOT_ON_AIR`, saying what
it would have done, and nothing is sent to YouTube. Turn it on for the keys you press mid-show; leave it off for the ones you press while
setting up, which is when off-air writes are exactly what you want.

**API master switch (kill switch): set** / **API master switch (kill switch): toggle** — turns the middleware's master switch on/off
(`PUT /api/dashboard/service`). While off it makes no YouTube calls and rejects actions, so an
idle service stops burning quota. Pair the toggle with the *API disabled* feedback.

## Template vars & opening the dashboard

Companion has **no built-in "Open URL" action** — nothing on a key can open a browser. To fill a
template-var preset from a key, use this module's **Request fill** action (above): the fill page
reaches you through the open dashboard or an ntfy phone notification. To just look at the
dashboard, open `$(ytmeta:dashboard_url)` from a bookmark on any device on the LAN, or navigate to
`$(ytmeta:dashboard_url)/fill?preset=<id>` directly in a browser.
