# PRD-16 — Broadcast list, scheduling, and the readouts that end the Studio detour

Source: the grilling session of 2026-08-29. Supersedes the open questions in
[PRD-13](prd-13-own-the-broadcast.md), whose central premise this PRD records as **verified**.

## Problem Statement

Two things still send the operator to `studio.youtube.com` in the middle of a show, and a third
means the show cannot be prepared in advance at all.

- **You cannot tell which broadcast will actually air.** The app resolves a target by listing
  broadcasts and picking one. Nothing shows the operator *why*, or which event YouTube will feed
  when the encoder starts.
- **You cannot tell whether ingestion is healthy.** "Is it stuck on preparing?" is answerable only
  in Studio today, and it is the single most common reason to open it mid-show.
- **You cannot schedule.** The normal working pattern is to create an event days ahead to get a
  shareable link. That is not possible from this app, so it happens in Studio, and then the app is
  a passenger to something it did not create.

Opening Studio is not free. It is heavy, it competes for attention during a show, and there is a
standing suspicion that having it open changes which broadcast YouTube selects.

### What the tests established

The failure recorded on 2026-08-05 — YouTube minting `3u1qu4bOxxM` and airing it while a valid
`upcoming` broadcast existed — has a mundane cause, confirmed by the operator: **the scheduled
broadcast was not attached to the stream key OBS was pushing to.** Nothing was racing; the two
objects were never connected. YouTube created a broadcast to receive video nobody was expecting.

Re-tested in August 2026 with the event correctly attached to the reusable key:

- **Round 1 (Studio closed):** the scheduled broadcast aired, as expected.
- **Round 2 (Studio open):** the same — YouTube grabbed the correct scheduled broadcast.

So PRD-13's premise holds, and the Studio-open suspicion is unfounded. **What has *not* been tested
is a broadcast this app created** — see the prerequisite below.

_Refined by [Test 4](#test-4-settled-2026-12-06-the-studio-dependency-measured) (2026-12-06): an
open Studio does not take the stream from a broadcast that is already bound, but **opening Studio's
Stream tab creates a new broadcast on the key**, carrying the previous show's title and visibility.
"Studio changes things" was half right._

The API side is confirmed against the docs: `contentDetails.enableAutoStart` and
`enableAutoStop` are settable on `liveBroadcasts.insert` and `update`, and YouTube's own guide
names them as the way to skip the testing stage and let the encoder start the show.

## Prerequisite — Test 3: settled 2026-09-03, the app's broadcast wins

**Run on the production channel, and the answer is yes.** A broadcast this app inserted took the
stream, with its own title on the first frame, *while a Studio-created broadcast sat `ready` and
bound to the same key*. That is the contested case, not the easy one — the PRD stands.

Measured with
[`test3-app-created-broadcast.mjs`](../packages/server/scripts/test3-app-created-broadcast.mjs),
which inserts, binds and configures without touching any product code path.

| Question | Finding |
| --- | --- |
| Which broadcast aired? | **Ours** — `3UIZTEgkWWY`, live at `09:15:09Z`, ~2m43s after insert. |
| Title on the first frame? | Ours, verbatim. Set at insert, never patched. |
| Was there a rival? | Yes — Studio's `IWqRP7awcvc`, `ready`, bound to the same key. It did not air. |
| Is `insert` permitted? | **Yes.** No refusal. The channel is at 37k subscribers, far past the 50-sub gate. |
| `enableAutoStart` vs `enableMonitorStream`? | **They coexist.** Both returned `true` after the bind, with `broadcastStreamDelayMs: 0`. Auto-start does *not* require monitor stream off. |
| Did `enableAutoStop` work? | **Yes.** The broadcast went `complete` on its own once OBS stopped — no manual end needed. |
| Time in "preparing"? | Not separately observable — the broadcast reported `ready` from insert and went `live` on ingest. There is no distinct preparing dwell to design around. |

Two consequences for the work downstream:

- **Riding mode (issue 061) is not this channel's state.** It stays built and tested against
  fixtures, because a *different* channel may hit it, but it is not the path this deployment takes.
- **A rival `ready` broadcast does not protect an operator from a mistake.** Ours won on the same
  key without warning. That is exactly why issue 062 must never insert as a side effect, and why
  issue 064's ownership record is the only safe basis for cleanup.

## Test 4: settled 2026-12-06, the Studio dependency measured

**The operator's report:** OBS pushes to the channel's custom "OBS Laptop" key, and nothing airs
unless someone opens YouTube Studio first. Test 4 measured why, and whether a broadcast this app
prepares airs with nobody opening Studio. Research behind it:
[docs/research/2026-12-06-youtube-live-go-live.md](../docs/research/2026-12-06-youtube-live-go-live.md).

Measured with [`test4-studio-dependency.mjs`](../packages/server/scripts/test4-studio-dependency.mjs)
(raw timeline: [`test4-findings.json`](../packages/server/scripts/test4-findings.json)), driving OBS
33.0.3 over obs-websocket 5.7.6 and polling the API every 2–5 s. Every test broadcast was unlisted.
Studio had been open some time before the test, but nobody opened it during rounds 0 and 1. The OBS
laptop was uploading to Google Drive throughout, which caused one 18 s `noData` dip in round 0 and
affected no result.

| Round | Setup | Result |
| --- | --- | --- |
| 0 — the cause | Nothing bound to the key, Studio not opened. OBS streams 3 min | Key went `active`/`good` within 8 s. **Nothing aired. YouTube created no broadcast.** |
| Studio opened | Operator opens Create → Go live → **Stream** tab, which loads the OBS Laptop key | **Studio created a broadcast bound to the key** (`aEFaAs2qXvM`, 19:09:28Z): auto-start on, the previous show's title, visibility **public**. It did this while its page showed "stream key is currently assigned … change it in TEST 4 r2". |
| 1 — the fix | App-style broadcast inserted unlisted, auto-start + auto-stop on, **monitor stream off**, bound to the key. Studio not opened | **Live 12 s after OBS started, with its own title.** Auto-stop completed it 86 s after OBS stopped. |
| 2 — Studio open | Ours (unlisted, created 19:08:35Z) and Studio's (above), both bound with auto-start, Studio tab left open | **Ours aired in 12 s.** Studio's stayed `ready` and never aired. Auto-stop completed ours 87 s after OBS stopped. |

**What this settles:**

- **The cause.** Video on a key with nothing bound goes nowhere, and YouTube does not make a
  broadcast for it. Opening the Stream tab is what creates and binds one, so "open Studio once"
  worked, and had to be repeated after every stream because auto-stop uses each broadcast up.
- **The old-title problem has the same root.** Every Stream-tab visit leaves an auto-start
  broadcast on the key with the *previous* title and visibility. That is the "goes public with
  whatever title YouTube's saved stream settings carried" failure in PRD-12.
- **The fix works without Studio.** A broadcast bound before OBS starts, with auto-start on, airs
  in about 12 s. Monitor stream off (Test 4) and on (Test 3) both work with auto-start; off matches
  OBS's own integration and removes the documented testing-stage requirement.
- **Two broadcasts on one key: ours won both times observed.** In Test 3 ours was created after the
  rival, in Test 4 before it. YouTube does not document the rule, so the app must still keep the key
  down to one broadcast instead of relying on this.

**Privacy.** Studio's broadcast was created public. The test switched it to private at 19:11:23Z,
about two minutes later; it never aired. Every Stream-tab visit can do the same with whatever
visibility the last show had. Test broadcasts on this channel are unlisted or private, never public.

**Cleanup.** All four broadcasts involved (both test broadcasts, Studio's, and an old Sept-10
leftover) were deleted after the test and confirmed gone as broadcasts and as videos. OBS's stream
settings were never changed.

What gets built from this: [PRD-18](prd-18-go-live-without-studio.md).

## Solution

### 1. Broadcast list — answer "which one will air?"

A list of upcoming and live broadcasts showing, for each: title, scheduled start, privacy, the
stream it is bound to, and whether auto-start is on. One of them is marked as **the one that will
air** — the bound, auto-start-enabled event on the key the encoder uses — with the reason stated in
plain words.

This is a read-only feature. It needs no permission to create anything, and it is buildable
regardless of how Test 3 goes. **It is the highest-value slice here** and should ship first.

### 2. Prepare / schedule a broadcast

An explicit action — dashboard and Companion — that inserts a broadcast from a preset or an ad-hoc
payload, binds it to the existing reusable stream, and sets auto-start and auto-stop.

- **Never a side effect.** Applying a preset must not create a broadcast. Creating a public
  broadcast is a deliberate press, always.
- Metadata is set **at insert**, so the title is right from the first frame rather than corrected
  seconds later.
- The share link is shown and copyable as soon as the broadcast exists — this is the reason
  scheduling matters at all.
- Scheduling for a future date is **in scope** here (it was explicitly out of scope in PRD-13).

### 3. Stream health readout

Surface YouTube's ingestion state for the bound stream (`liveStreams.list`, `status.streamStatus`
and `status.healthStatus` — confirm exact values while implementing) directly in the dashboard and
as a Companion feedback.

This is what replaces the "is it stuck on preparing?" trip to Studio. It is small, cheap, and
independent of everything else in this PRD.

### 4. Embedded player, with an honest boundary

Embed the public player for **public and unlisted** broadcasts. Private ones cannot be embedded —
route the operator to Studio, and say why.

Two things stated in the UI, not just in the docs:

- **The embed is the audience's view and runs behind by seconds to a minute.** It answers "is it
  out, and does it look right", never "did the audio just cut". The §3 readout is the live signal.
- **Not on the encoder machine.** It costs bandwidth and CPU on the machine already running OBS,
  and the audio plays over itself.

### 5. Cleanup

Broadcasts this app created, that never aired and whose time has passed, are retired automatically.

- **Only broadcasts this app created are ever candidates for *automatic* retirement.** The
  background cleanup never touches a human-made broadcast, under any condition. This guard is
  about the app acting on its own, and it does not move.
- **An operator's deliberate, confirmed press is not cleanup** (amended, see §9). Manual deletion
  from the management surface may target any broadcast on the channel, because a human chose that
  row and answered a question about it. The distinction that matters is not who created the
  broadcast, it is whether a human is deciding.
- This is not housekeeping. YouTube refuses `insert` once too many live or scheduled broadcasts
  exist (`limitExceeded` / `userBroadcastsExceedLimit`), so uncleaned ghosts eventually block
  preparation on the night it matters.

### 6. Riding mode

YouTube blocks broadcast creation for ineligible channels (notably under 50 subscribers). **Detect
it, do not guess it** — `insert` fails with a recognisable refusal (`insufficientLivePermissions`,
`livePermissionBlocked`, `liveStreamingNotEnabled`). Record the mode at connect time.

In riding mode: the list (§1), the health readout (§3) and the embed (§4) all still work; creation
and scheduling are disabled with a plain explanation that YouTube — not the app — is refusing, and
that the event must be made in Studio. This is a channel-eligibility fact, so it belongs in setup
status, not in health.

### 7. Update safety (applies to every write here)

`liveBroadcasts.update` **deletes any property omitted from the request**, and requires
`monitorStream` fields to be re-sent. Every update must read current state and send it back whole.
This is a much larger hazard once a list of scheduled broadcasts is being managed than it was with
a single live target — one sloppy write silently wipes a description or turns auto-start off on
tonight's show.

### 8. Interaction with the target pin

The shipped pin is what makes today's flow work. Selecting a broadcast in the list **sets the pin**
rather than competing with it — one concept, surfaced two ways. The pin remains the answer to
"which broadcast do my actions apply to".

### 9. Managing broadcasts — the surface, and editing (amended 2026-09-05)

Shipping §1–§5 left broadcast work scattered: Schedule creates and deletes app-made ones, Live
lists all of them and pins one, and everything else is a trip to Studio — the exact detour this
PRD set out to end. Three corrections.

**A Broadcasts page owns the collection.** Full list, per-row edit, delete, and the watch link.
Live keeps its own copy of the list, but read-only plus pinning: the afternoon/showtime split
(Schedule is done once at a keyboard, Live is watched during the show) is real and stays. The two
surfaces render the same data with different powers, and neither is a second source of truth.

**Editing exists, and its shape is YouTube's, not ours.** The API divides the fields in two, and
the UI must show that division rather than discover it as an error:

- Editable in **any** lifecycle state — `snippet.title`, `snippet.description`,
  `snippet.scheduledStartTime`, `snippet.scheduledEndTime`, `status.privacyStatus`. Category is
  not a broadcast field at all; it is `videos.update snippet.categoryId`, a second resource.
- Editable **only while `created` or `ready`** — every `contentDetails` flag (`enableAutoStart`,
  `enableAutoStop`, `enableDvr`, `enableClosedCaptions`, `enableEmbed`, `recordFromStart`,
  `monitorStream`) and rebinding the ingestion key. YouTube returns `forbidden` /
  `liveBroadcastBindingNotAllowed` once the broadcast is testing or live.

A form that greys half its fields without saying why reads as broken. Each locked field states the
reason in the operator's words, using the lifecycle vocabulary the app already speaks.

**Editing rides on the existing write path.** `writeBroadcast` is already read-modify-write and
already refuses a body that lost a field (§7). Editing adds a route and a form on top of it; it
does not add new update-safety machinery, and any edit that bypasses that path is a bug.

**Deleting covers any broadcast on the channel**, from the management surface, behind the existing
struck-through-link confirmation. See the §5 amendment for why this does not weaken the cleanup
guard.

## User Stories

1. As a streamer, I see which broadcast will actually air, and why, without opening Studio.
2. As a streamer, I schedule tonight's show days ahead and copy its link straight away.
3. As a streamer, my title is on the stream from the first frame.
4. As a streamer, I can tell whether YouTube is receiving my video without leaving the app.
5. As a streamer, I can watch the public output in the app when the stream is public or unlisted,
   and I am told to use Studio when it is private.
6. As a streamer, a prepared broadcast I never used is cleaned up for me.
7. As a streamer on an ineligible channel, I am told plainly that YouTube refuses, not that the app
   is broken.
8. As an operator, creating a broadcast is always a deliberate press, never a side effect.
9. As an operator, changing an existing broadcast never silently erases a field I did not touch.
10. As an operator, deleting a broadcast whose link I have shared asks me to confirm.
11. As a Companion operator, a key prepares tonight's broadcast from a preset, and a feedback shows
    whether one is prepared and bound.
12. As a developer, the create/bind/schedule sequence is covered against a faked YouTube client.
13. As an operator, I manage every broadcast on the channel from one page, without opening Studio.
14. As an operator, I change a broadcast's title, time or privacy after it exists, and I am told
    plainly which fields YouTube has locked and why.
15. As an operator, I delete any broadcast on the channel from the app, having been asked to
    confirm and shown the link I am destroying.
16. As an operator, a panel that is still loading looks like it is loading, and the page does not
    jump when the data arrives.
17. As a Companion operator, I can tell from the surface whether the next press lands on the
    broadcast that is airing or on the app's best guess, and a key can be set to refuse the guess.

## Implementation Decisions

_Proposed — starting position for review, not settled fact._

- **Ship in slices, in this order:** the list (§1) → the health readout (§3) → scheduling (§2) →
  embed (§4) → cleanup (§5). The first two are read-only, cheap, and independent of Test 3.
- **Bind, never create, the stream.** Reuse the key OBS already holds; a new key would mean
  re-pasting into OBS, which defeats the point.
- **Auto-start and auto-stop on**, so the encoder stays the thing that starts the show. Manual
  transition is the fallback where auto-start is unavailable.
- **Ownership record.** Persist which broadcasts this app created; only those are cleanup
  candidates, and target resolution prefers them while they live.
- **Quota.** Insert and bind are 50-unit writes each (~100 per preparation, against 10,000/day).
  _Superseded 2026-12-06: YouTube's quota table now lists every `liveBroadcasts.*` and
  `liveStreams.*` method at 1 unit; only `videos.update` is still 50. See PRD-18._
  List calls are cheap reads, but a *list* refreshed on an interval costs more than one target —
  budget it before adding polling.
- **Copy.** Retire "persistent container" from dashboard, guide and glossary; it names something
  YouTube removed in 2020.

## Testing Decisions

- **Which-one-will-air logic** is a pure function over listed broadcasts, tested with the real
  shapes from the 2026-08-05 session and the August re-tests.
- **Lifecycle:** insert → bind → schedule against a faked client, asserting the request body carries
  the operator's metadata rather than patching it afterwards.
- **Update safety:** an update that changes one field re-sends the rest; a regression that drops a
  field fails the test.
- **Cleanup:** an app-created, unused, expired broadcast is retired; a broadcast the app did not
  create is never touched, under any condition.
- **Riding mode:** each eligibility refusal puts the app in riding mode with an explanation, and
  does not escalate health.
- **No implicit creation:** applying a preset or an ad-hoc update never issues an insert.
- **Pin integration:** selecting from the list sets the pin; the two never disagree.

## Out of Scope

- Pushing video. OBS remains the encoder; this app never touches RTMP.
- Live chat, analytics, multi-platform simulcast.
- Replacing PRD-12's latch and conflict warnings — they protect riding mode, which some channels
  will always be on.
- Anything requiring a monitor of the *live* video or audio feed. No API provides it; that is
  permanently a Studio or public-page job, and the goal is "never open Studio to set something up",
  not "never open Studio".

## Further Notes

- **Depends on [PRD-15](prd-15-hosted-auth-and-accounts.md)** only for the confirmation-gated
  actions (stream binding, deleting a shared broadcast) and for attributing scheduling actions in
  the audit log. The rest is independent and could ship either side of it.
- The honest trade from PRD-13 still stands: this promotes the app from metadata editor to
  broadcast manager and brings failure modes it does not have today — orphaned broadcasts, the
  creation cap, cleanup obligations, and a hard eligibility gate. Each has an answer above.
- References: [liveBroadcasts resource](https://developers.google.com/youtube/v3/live/docs/liveBroadcasts),
  [liveBroadcasts.insert errors](https://developers.google.com/youtube/v3/live/docs/errors),
  [Life of a broadcast](https://developers.google.com/youtube/v3/live/life-of-a-broadcast).
