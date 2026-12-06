# Research, 2026-12-06: going live without Studio

Two rounds of research plus a live test on the production channel. They answer three questions:
does a Companion module already do this job, is there a better design than ours, and why does the
stream on the OBS key only start after someone opens YouTube Studio.

The measured results are in [PRD-16 § Test 4](../../issues/prd-16-broadcast-list-and-scheduling.md#test-4-settled-2026-12-06-the-studio-dependency-measured).
What we build from them is in [PRD-18](../../issues/prd-18-go-live-without-studio.md).

Evidence grades used below: **Official** (Google/YouTube docs), **Source** (code of a shipped
tool, read at a pinned commit), **Measured** (our own test on the channel), **Reports** (independent
user reports, count given), **Vendor** (encoder or tool vendor docs).

## 1. The answer in short

- **Cause (Measured, Official).** YouTube airs video only if a broadcast is attached ("bound") to the
  stream key the video arrives on. With nothing bound, it accepts the video and puts it nowhere.
  It does not create a broadcast on its own.
- **Why Studio "fixes" it (Measured, Vendor, Reports).** Opening Studio → Create → Go live → the
  **Stream** tab creates a broadcast and binds it to the key the tab has selected, with auto-start
  on and the **previous stream's title and visibility**. That is the broadcast the next OBS push
  goes live on. Each broadcast is single-use: auto-stop completes it after the encoder stops, so the
  next stream needs a new one.
- **Fix (Measured, Official, Source).** Create the broadcast through the API and bind it to the key
  with auto-start on, before OBS starts. This is how OBS's own YouTube integration, Streamlabs and
  PRISM go live without Studio, and our "Prepare" action already does it.
- **No existing module makes ours redundant.** See §4.

## 2. How YouTube decides what goes on air

- Since 2020-09-01 YouTube no longer creates default ("persistent", "Stream now") broadcasts through
  the API: "YouTube will ignore attempts to use those resources to broadcast video" (Official,
  [revision history, 16 Apr 2020](https://developers.google.com/youtube/v3/live/revision_history)).
- "Each liveBroadcast resource must be bound to exactly one stream before the live broadcast on
  YouTube can actually start" (Official,
  [migration guide](https://developers.google.com/youtube/v3/live/guides/migration-guide-default-broadcasts)).
- `contentDetails.enableAutoStart`: the broadcast "starts automatically when you begin streaming
  video to the bound live stream, transitioning directly to `live` without calling
  liveBroadcasts.transition". Default `false` (Official,
  [liveBroadcasts](https://developers.google.com/youtube/v3/live/docs/liveBroadcasts)).
- With auto-start off, someone has to call `transition` or press Go live in Studio (Official,
  [transition](https://developers.google.com/youtube/v3/live/docs/liveBroadcasts/transition),
  [Help 2907883](https://support.google.com/youtube/answer/2907883)).
- `liveStreams.status.streamStatus`: `ready`, `active` (YouTube is receiving data), `inactive`
  (Official, [liveStreams](https://developers.google.com/youtube/v3/live/docs/liveStreams)).
- Studio's "go live now" steps start with opening the Stream tab, where "your previous stream
  settings will load, including your stream key", and starting the encoder then creates the watch
  page (Official, [Help 2907883](https://support.google.com/youtube/answer/2907883)).
- **Not documented by Google:** that opening the Stream tab creates the broadcast, and which
  broadcast wins when two are bound to one key. The first is now measured (Test 4). The second we
  have observed twice (Test 3 and Test 4), but YouTube promises nothing.
- There is **no API** for the Stream tab's saved defaults (title, visibility, key). Nothing on
  liveBroadcasts, liveStreams or channels exposes them.

## 3. What people report (round 2)

- **Pattern: "won't go live unless I open the live page".** 15+ independent reports, five from 2023
  or later. Quotes we read ourselves:
  - [OBS forum, Jan 2025](https://obsproject.com/forum/threads/youtube-automatic-livestream-daily.183419/):
    "it won't go live to YouTube unless I open a browser to the live streaming page", using a stream
    key. No confirmed fix in the thread.
  - [OBS forum, Feb 2025](https://obsproject.com/forum/threads/cant-i-automatically-create-a-youtube-broadcast.184391/):
    "I have to access the stream tab on the YouTube website every time to create a URL", with a
    permanent key (one poster, not two as first reported).
  - [PRISM guide](https://guide.prismlive.com/mobile/guides/error-solution/youtube/youtube-streaming-cannot-be-started)
    (Vendor): "Simply opening the Live Dashboard page will automatically start the Stream creation
    process."
  - [GitHub issue, Dec 2026](https://github.com/castwright/castwright/issues/98), custom key: once
    auto-stop ended the scheduled broadcast, "the next go-live showed up nowhere".
- **Pattern: bound broadcast with auto-start off** needs a Go live click (Official plus reports).
- **Fix users confirmed:** a scheduled or API-created broadcast with auto-start bound to the key.
  "Don't need to open a browser at all!" (a user, not vMix staff,
  [vMix forum, Oct 2020](https://forums.vmix.com/posts/m83370-YouTube-Live-verified-encoders)). The
  vMix admin in the same thread: YouTube discontinued Stream Now, and "it applies to all encoders".
- **Weak workarounds, not adopted:** keeping the dashboard open in a (headless) browser, routing
  through Restream. Single anecdotes.
- The 50-subscriber rule applies to mobile streaming only; the API docs and error list mention no
  subscriber threshold (Official, [Help 9228390](https://support.google.com/youtube/answer/9228390),
  [errors](https://developers.google.com/youtube/v3/live/docs/errors)). The channel is far above it
  anyway.

## 4. Existing Companion modules and tools (round 1)

| Tool | Sets metadata? | Creates/binds broadcasts? | State |
|---|---|---|---|
| [Companion "YouTube Live"](https://github.com/bitfocus/companion-module-youtube-live) (store, v3.1.0, 2026-06-22) | Title, description, privacy. **No category** | **No.** Create/bind sits in [PR #150](https://github.com/bitfocus/companion-module-youtube-live/pull/150), open since 2026-02-16 | One reviewer; recent commits are dependabot |
| [Streamer.bot](https://docs.streamer.bot/api/csharp/methods/youtube/broadcast) via Generic HTTP | Title, description, privacy, category, tags | No | Windows only; shared quota pool; its Companion module is an empty template |
| OBS, Restream, Streamlabs Companion modules | No | No | obs-websocket exposes nothing YouTube-related ([#830](https://github.com/obsproject/obs-websocket/issues/830)) |

What "YouTube Live" lacks against ours: combined presets with category, undo, cached state (it
polls `list` every 60 s and never counts quota), detecting the broadcast that will air (it only sees
new broadcasts after "Reload everything"), creating tonight's broadcast, Arabic key images, request
fill. Known bugs: [#127](https://github.com/bitfocus/companion-module-youtube-live/issues/127)
(description action restores an old title), [#175](https://github.com/bitfocus/companion-module-youtube-live/issues/175).

**Worth borrowing:** a chapter-timecode key (appends HH:MM:SS since actual start plus a label to the
description), manual transition keys as a fallback, live-chat message and ad cuepoint keys, tags.

**Verdict:** not redundant. Contributing our features upstream would be slow behind one reviewer.

## 5. Alternative designs considered (round 1)

All three mature tools use one pattern: the tool creates the broadcast, sets the title at insert,
and lets auto-start begin the show (Source:
[OBS](https://github.com/obsproject/obs-studio/blob/d6101e1a8a38447f10eddc434c30f347ea827452/frontend/utility/YoutubeApiWrappers.cpp#L186-L265),
[Streamlabs](https://github.com/stream-labs/desktop/blob/97b0cc52d7b947097e52e72dd284d865c5a2245c/app/services/platforms/youtube.ts#L1405-L1441),
[PRISM](https://github.com/naver/prism-live-studio/blob/4cac49a14cfa189e466a25a12d2b30efe0ed7763/src/prism-live-studio/PRISMLiveStudio/prism-ui/PLSPlatformApi/youtube/PLSAPIYoutube.cpp#L151-L240)).
OBS inserts with `monitorStream.enableMonitorStream: false` and creates a fresh single-use stream
(`isReusable: false`) for every broadcast.

| Option | Verdict |
|---|---|
| Keep our reusable "OBS Laptop" key, app prepares and binds before every stream | **Chosen.** Measured to work (Test 4). No OBS change per show |
| New single-use key per broadcast, pushed into OBS via obs-websocket `SetStreamServiceSettings` | Fallback if two-on-one-key ever loses. OBS refuses the change while streaming |
| Let OBS's own YouTube integration own the broadcast | Rejected: no remote API for its metadata, so Companion cannot drive it |
| Restream owns the YouTube side | Rejected: paid, extra hop, its title API is "private" |
| Drive `transition` ourselves instead of auto-start | Fallback only: a missed press means nothing airs |

YouTube's own bar for certified encoders matches the chosen design: "Creates, transitions, and
destroys broadcast objects via the API" and "A user can start and stop broadcasting without ever
opening YouTube or the YouTube Live Control Room" (Official,
[Live Verified](https://support.google.com/youtube/answer/6259859)).

## 6. API changes since mid-2026 that affect this code

- **Category on the broadcast (2026-08-17):** `liveBroadcast.snippet.categoryId` "lets you set,
  update, and retrieve the video category associated with a live broadcast". Omitted at insert,
  YouTube assigns Entertainment (Official,
  [revision history](https://developers.google.com/youtube/v3/live/revision_history),
  [liveBroadcasts](https://developers.google.com/youtube/v3/live/docs/liveBroadcasts)). We still set
  category with a separate `videos.update` (`packages/server/src/youtube/prepare.ts`, the apply path).
- **Quota:** every `liveBroadcasts.*` and `liveStreams.*` method now costs **1 unit**;
  `videos.update` is still **50** (Official,
  [quota table](https://developers.google.com/youtube/v3/determine_quota_cost), read 2026-12-06).
  `packages/server/src/core/quota.ts` still charges 50 for every write.
- **Persistent broadcasts:** `broadcastType=persistent` "returns empty results because the Stream
  Now workflow is deprecated" (Official,
  [liveBroadcasts.list](https://developers.google.com/youtube/v3/live/docs/liveBroadcasts/list)).
  The persistent fallback in `packages/server/src/youtube/broadcasts.ts` can never match.
- **Update safety:** fields left out of an update keep their value; only `scheduledStartTime` and
  `monitorStream.enableMonitorStream` must be sent (Official,
  [update](https://developers.google.com/youtube/v3/live/docs/liveBroadcasts/update)).
- Unbinding without deleting: `bind` without `streamId` "removes any existing stream binding"
  (Official, [bind](https://developers.google.com/youtube/v3/live/docs/liveBroadcasts/bind)).

## 7. Open items

- The refresh token in an older `.env` was refused with `invalid_grant` on 2026-12-06. Google lists
  revocation, six months unused, a "Testing"-mode OAuth app (tokens expire after 7 days) and a
  different client as causes. Which one applied was not determined. If the app's own token is from a
  Testing-mode client, it will expire every 7 days too.
- `categoryId` through `liveBroadcasts.update` and `insert` is documented but not yet exercised on
  the channel. Verify it in an unlisted test before relying on it.
