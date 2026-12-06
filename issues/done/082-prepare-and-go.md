## Parent PRD

`issues/prd-18-go-live-without-studio.md` (PR #63)

## What to build

One press that makes sure the show will air, then says whether OBS may start.

**Route.** `POST /api/dashboard/broadcasts/prepare-and-go`, behind the same auth as `/prepare`. It
never starts OBS. It answers `go: { state, message, reused, broadcast, leftovers }`:

- **`ready`** (200): a broadcast of the app's is on the key with auto-start on, or one is already
  on air. Starting OBS airs it.
- **`refused`** (409; 400 for a request that could never work): OBS must not start.
- **`failed`** (502; 409 for a channel-side refusal): YouTube did not do its part. OBS must not
  start.

**The decision.** It lives in the pure `decideGo` (`packages/server/src/youtube/goLive.ts`),
checked in this order:

1. Live on the key: `ready`, nothing done.
2. A **public** leftover on the key (not made by the app), and the press did not ask for public:
   refuse.
3. A standing app broadcast, listed, on the key, auto-start on: reuse it, soonest first. Refuse if
   YouTube now says it is public when it was prepared as something else and the press did not ask
   for public.
4. One made in the last 10 minutes that the list does not show yet: reuse it, because the list can
   lag an insert.
5. One made in the last 10 minutes and left unbound: refuse. A second insert would put a second
   link out.
6. Otherwise insert from the preset, through the same `prepareBroadcast` as the Prepare button.
   Refuse first if it would be created public and neither the button nor its preset chose public
   (the app-wide public fallback of issue 074 does not count).

**Never two.** Concurrent presses join the one in flight and get its answer. The ownership record
is written the moment the insert returns, so a press right after finds it (step 4).

**Companion.**

- The `prepare_and_go` action sets `go_state` to `working` before anything else, so a stale `ready`
  never carries over.
- It then sets `go_state` and `go_message` from the answer. Anything short of an explicit `ready`
  in the reply, an unreachable app included, reads `failed`.
- New: the `go_state` feedback and the *Prepare and go* preset (it does not start OBS).
- HELP.md has the recipe for starting OBS from the same key.

## Acceptance criteria

- [x] Reuses an existing bound app broadcast; inserts when there is none.
- [x] A double press makes one broadcast.
- [x] Refuses on a public leftover, and on an insert that would be public unasked; goes ahead when
      the press asked for public.
- [x] Bind failure: `failed`, and the broadcast is recorded so the next press refuses rather than
      making a second.
- [x] Insert limit and eligibility refusals: `failed` with the channel's reason.
- [x] Companion: `go_state` is `ready` only on an explicit `ready` (transform helpers test-first).
- [ ] Operator-run unlisted live check: one press with Studio closed, then OBS started.

## Blocked by

Nothing for the build. Starting OBS from the press is issue 083.

## User stories addressed

- 1: one key, the show goes live, without opening Studio (with 083).
- 2: if preparing fails, OBS does not start.
- 4: a broadcast prepared days ahead is reused, not duplicated.
