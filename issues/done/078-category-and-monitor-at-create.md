## Parent PRD

`issues/prd-18-go-live-without-studio.md` (PR #63)

## What to build

Make a prepared broadcast right from its first frame. Send the category and the monitor-stream
setting in the insert itself, not in follow-up calls.

**Monitor stream off.** Test 4 showed that a broadcast inserted with `enableMonitorStream: false`
airs on its own about 12 s after OBS starts. `buildInsertBody`
(`packages/server/src/youtube/prepare.ts`) did not send the field, so YouTube used its default
(on). Monitor on means the broadcast waits for a manual "go live" in a preview stage the app never
drives. The insert body now sends `contentDetails.monitorStream: { enableMonitorStream: false }`.
The update path is unchanged: it still re-sends `monitorStream` from the GET it read.

**Category on the broadcast.** `liveBroadcast.snippet.categoryId` is documented since
2026-08-17. The app still set the category with a second call, `videos.list` +
`videos.update`, which costs 51 units after issue 077. The category is now sent on the broadcast
itself, in three places:

- in the insert body (`prepareBroadcast`);
- in the guarded `liveBroadcasts.update` that applies a preset (`applyPlan`);
- in the update that saves an edit (`PATCH /api/dashboard/broadcasts/:id`).

**The video write stays, as a fallback.** The field has not yet been exercised on the channel, so
YouTube's answer is checked rather than trusted, in `packages/server/src/youtube/category.ts`:

- The answer carries the category: done, with no video call.
- The answer lacks the category, so it was dropped quietly: the old `videos.update`
  read-modify-write runs.
- YouTube refuses the request because of the field, with a `YOUTUBE_ERROR` whose message names the
  category: the same write is retried once without the field, then the video write runs. Any other
  refusal is passed up unchanged.

The edit form now reads the category from the broadcast it already fetched. It reads the video
only when the broadcast does not report one.

The three copies of the video read-modify-write are now one `setVideoCategory`.

## Acceptance criteria

- [x] The insert body carries `contentDetails.monitorStream.enableMonitorStream: false`.
- [x] The insert body carries `snippet.categoryId` when a category is set, and leaves it out when
      none is.
- [x] A preset apply and a dashboard edit both send `snippet.categoryId` through the guarded
      broadcast write.
- [x] When YouTube's answer echoes the category, no `videos.*` call is made.
- [x] When the answer lacks it, the category is written to the video, and the press's
      `quotaUnits` include the 51 units.
- [x] When YouTube refuses the field itself, the write is retried without it, then the video is
      written. A refusal for any other reason (e.g. `invalidScheduledStartTime`) is not retried.
- [x] The edit view costs 1 unit when the broadcast reports its category and 2 when it does not.
- [x] All of it is tested against fakes; nothing calls the real API.

## Not done here

- Removing the video fallback. That waits for the operator-run unlisted live check named in
  PRD-18's Further Notes: category via `liveBroadcasts.insert` and `update`.

## Blocked by

Nothing. Ships with issue 077, whose quota table it uses.

## User stories addressed

- User story 6 (the category is right from the first frame)
- User story 1, in part (an app-prepared broadcast goes live on its own, monitor off)
