# PRD-18 — Go live without Studio: make Prepare part of going live

Source: [Test 4](prd-16-broadcast-list-and-scheduling.md#test-4-settled-2026-12-06-the-studio-dependency-measured)
on the production channel, 2026-12-06, and the research in
[docs/research/2026-12-06-youtube-live-go-live.md](../docs/research/2026-12-06-youtube-live-go-live.md).

## Problem Statement

The operator starts OBS on the "OBS Laptop" key and nothing airs, unless someone has opened YouTube
Studio first. Test 4 measured why:

- YouTube airs video only on a broadcast bound to the key. With nothing bound, OBS is "streaming",
  YouTube is receiving, and nothing is on air. OBS shows no error, because from OBS's side nothing is
  wrong.
- Opening Studio's Stream tab quietly creates a broadcast on the key, with auto-start on and the
  **previous show's title and visibility**. So the habit that makes the stream start is the same one
  that puts last week's title on air, and it can create a public broadcast the moment the page loads.
- Each broadcast is single-use. Auto-stop completes it after the stream, so the next show starts from
  nothing bound again.

The app already has the cure: Prepare inserts a broadcast with the operator's metadata, binds it to
the key, and turns auto-start on. Test 4 measured it airing in 12 s with no Studio involved, even
with Studio open and Studio's own broadcast on the same key. But Prepare is a separate, optional
step, and nothing stops the operator starting OBS with nothing bound. The failure is one forgotten
press away.

Test 4 and the research also found that the app's cost and category handling is out of date with
YouTube's current API.

## Solution

Make it hard to go live with nothing bound, and easy to clean up after Studio.

1. **Prepare-and-go key.** One Companion press that makes sure a broadcast is bound to the key, then
   starts OBS, and refuses to start OBS if the first part failed.
2. **"Nothing will air" warning.** A Companion feedback and variable, plus the dashboard, that turn
   red when no auto-start broadcast is bound to the OBS key, which is exactly round 0's state.
3. **Monitor stream off at Prepare**, as OBS's own integration does and as Test 4 ran.
4. **Studio leftover warning.** Flag broadcasts on the key that this app did not create, say where
   they come from (the Stream tab), and offer the existing delete.
5. **Bring the API usage up to date.** Category at insert/update through `snippet.categoryId`,
   per-method quota costs, and remove the dead persistent-broadcast fallback.

## User Stories

1. As an operator, I press one key and the show goes live with tonight's title, without opening
   Studio.
2. As an operator, if preparing fails, OBS does not start, so I never stream into nothing.
3. As an operator, a key turns red when starting OBS now would air nothing, so I see the problem
   before the show rather than after.
4. As an operator, if a broadcast is already prepared and bound (prepared days ahead for a share
   link), the prepare-and-go key goes live on it instead of creating a second one.
5. As an operator, when Studio has left a broadcast on my key, the dashboard tells me, explains it
   came from opening the Stream tab, and lets me delete it.
6. As an operator, the category is right from the first frame and does not depend on a second call.
7. As an operator, the quota meter shows what YouTube actually charges.

## Implementation Decisions

_Proposed. Items marked **operator decision** go back to the operator before they are built._

- **What "bound" means.** "Something will air" = an `upcoming` broadcast with
  `enableAutoStart: true` whose `boundStreamId` is the configured default key. Compute it in the
  existing pure `listWhatWillAir` (`packages/server/src/youtube/willAir.ts`) rather than a new path,
  and expose it through the state the Companion module already reads.
- **Prepare-and-go reuses before it creates.** If an app-created (ownership record) broadcast is
  already upcoming and bound to the key with auto-start, go live on it. Otherwise insert one from the
  selected preset. Never create two.
- **How OBS gets started — operator decision.** Two documented routes:
  - (a) Companion sequencing: a preset button that runs our Prepare action, then the OBS Companion
    module's Start Streaming. Only acceptable if Companion's documented action sequencing guarantees
    the second step waits for, and is skipped on failure of, the first. Check Companion's docs before
    choosing.
  - (b) The middleware drives OBS itself over obs-websocket 5 (`StartStream`), after verifying the
    broadcast is bound and not public. Robust ordering, but adds OBS connection settings (URL,
    password) to the middleware.
  Build whichever the docs support cleanly; if neither does without compromise, bring both back.
- **Never public by accident.** Prepare-and-go refuses to start OBS if the broadcast it is about to
  air is public and the preset did not ask for public. Test broadcasts are unlisted or private.
- **Monitor stream off.** `buildInsertBody` in `packages/server/src/youtube/prepare.ts` sends
  `contentDetails.monitorStream: { enableMonitorStream: false }`. The update path keeps re-sending
  `monitorStream` from the GET (`broadcastWrite.ts`), unchanged.
- **Studio leftovers.** Rows bound to the key without an ownership record, especially with auto-start
  on, get a distinct warning in the broadcast list and a Companion variable. Reuse issue 071's delete.
  Never auto-delete a broadcast the app did not create.
- **Category.** Set `snippet.categoryId` in the insert body and in the guarded
  `liveBroadcasts.update` path; drop the separate `videos.update` category call. Documented since
  2026-08-17 but **not yet exercised on the channel**: keep the `videos.update` path as a fallback
  until an unlisted live check confirms it (see Further Notes).
- **Quota.** Replace `QUOTA_COST = { read: 1, write: 50 }` in `packages/server/src/core/quota.ts`
  with per-method costs from the quota table: `liveBroadcasts.*` and `liveStreams.*` 1,
  `videos.update` 50, `videos.list` 1.
- **Dead code.** Remove the `broadcastType: "persistent"` fallback in
  `packages/server/src/youtube/broadcasts.ts` and the "persistent container" copy it feeds.
- **Companion versioning.** New action, feedback, variable and preset = **minor** bump with
  `npm run companion:bump minor`, in the same PR (AGENTS.md).

## Testing Decisions

- `listWhatWillAir`: the round 0 shape (nothing bound) → "nothing will air"; round 1 and round 2
  shapes from `test4-findings.json` → ours will air; a key carrying a non-app broadcast → leftover
  flagged.
- Prepare-and-go: reuses an existing bound app broadcast; inserts when there is none; never inserts
  twice on a double press; does not start OBS when insert or bind fails, or when the target would be
  public unasked.
- Insert body carries `monitorStream.enableMonitorStream: false` and `snippet.categoryId`.
- Quota: each method records its own cost; a preset apply no longer charges 50 for a live-broadcast
  update.
- Companion transform helpers stay unit-tested first (`companion-module/src/transform.js`, TDD).

## Out of Scope

- New stream keys per broadcast (the research's fallback). Only revisit if two broadcasts on one key
  ever lose for us.
- Driving `transition` manually as the main path.
- Anything that needs a real channel in CI. Live checks are operator-run, unlisted.

## Further Notes

- **Live check before release (operator-run, unlisted):** category via `liveBroadcasts.insert` and
  `update`, and one prepare-and-go press with Studio closed. `test4-studio-dependency.mjs` is the
  template; never public.
- **Open:** the old refresh token failed with `invalid_grant` on 2026-12-06; if the app's OAuth
  client is in "Testing" mode its tokens expire every 7 days. Worth checking on the Google Cloud
  project; it is an operator decision whether to publish the consent screen.
