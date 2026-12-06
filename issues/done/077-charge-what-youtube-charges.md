## Parent PRD

`issues/prd-18-go-live-without-studio.md` (PR #63)

## What to build

Make the quota meter charge each call what YouTube's quota table says it costs.

`QUOTA_COST` in `packages/server/src/core/quota.ts` split calls into reads (1) and writes (50).
That was the old table. YouTube's current table
(developers.google.com/youtube/v3/determine_quota_cost) bills per method: every
`liveBroadcasts.*` and `liveStreams.*` method costs 1, `videos.list` costs 1, and `videos.update`
alone still costs 50. So a preset apply, which is one `liveBroadcasts.update`, was charged 50 where
YouTube charges 1, and a preparation was charged 100 where YouTube charges 2. The meter is there to
warn before the budget runs out mid-show. A meter that runs 50 times hot warns about nothing real
and teaches the operator to ignore it.

Replace the read/write pair with a per-method table, and meter every call by its method name. The
routes that report what a press spent (`quotaUnits`) and the dashboard's cost lines all follow
that table. The cost lines are the prepare form and the edit form.

Recording on attempt stays as it is. YouTube charges for most rejected requests, and a meter that
errs high is safer than a surprise 403. The known over-count: a call refused before it reaches
YouTube, such as an OAuth `invalid_client` while refreshing the token, is still counted. That is
written down in `quota.ts`.

## Acceptance criteria

- [x] `QUOTA_COST` is keyed by method: `liveBroadcasts.list|insert|update|bind|delete` and
      `liveStreams.list` at 1, `videos.list` at 1, `videos.update` at 50.
- [x] `instrumentQuota` meters each call by its own method, with no read/write classification left.
- [x] A preset apply costs 2 (list + update), not 51. A preparation costs 2 (insert + bind), not 100.
- [x] The retire sweep, the delete route, the edit routes and the stream-key read report the same
      per-method figures in `quotaUnits`.
- [x] The prepare form and the edit form state the new costs, and name the 51 units the category
      fallback (issue 078) would add.
- [x] `.env.example` describes the budget in per-method terms.
- [x] Tests pin each method's cost against literal values from the quota table.

## Blocked by

Nothing.

## User stories addressed

- User story 7 (the quota meter shows what YouTube actually charges)
