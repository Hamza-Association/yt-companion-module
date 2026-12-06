## Parent PRD

`issues/prd-18-go-live-without-studio.md` (PR #63)

## What to build

Say, on a Companion key and on the dashboard, when starting OBS now would air nothing.

Test 4 round 0 (2026-12-06): with Studio closed and nothing bound to the key, OBS went active,
YouTube received the stream, and nothing aired. Nothing in the app said so. Only a broadcast
attached to the encoder's key with auto-start on airs when the encoder starts.

**How it is computed.** In the existing pure `listWhatWillAir`
(`packages/server/src/youtube/willAir.ts`), not a new path. It now returns `air`, an
`AirSnapshot` with one of five states:

- `on-air`
- `will-air`
- `contested`
- `nothing`
- `unknown` (the encoder's key is not known, or the upcoming list was not read)

The state cache builds the same snapshot on every refresh from the lists `resolveTarget` already
reads, so it costs no extra YouTube call. It trusts the default key as set, without the streams
list, which the refresh does not read.

**Where it shows.**

- `DashboardState.air`, worded from the shared `AIR_GLOSSARY`.
- The status rail's *If OBS starts* readout.
- Companion variables `air_state`, `air_label` and `air_title`.
- The `nothing_will_air` feedback, red.

**Unknown is not nothing.** The red key lights only on an explicit `nothing`. A key that turns red
whenever the app has not read the channel yet is a key the operator learns to ignore.

The old "Nothing will air on its own" verdict was also wrong: it claimed starting the encoder would
create a broadcast, and Test 4 showed it does not. It now says what happens.

## Acceptance criteria

- [x] Round 0's shape (nothing bound) reads `nothing`; the round 1 and round 2 shapes read
      `will-air` for the app's broadcast.
- [x] Not knowing the encoder's key, or not having read the upcoming list, reads `unknown`.
- [x] The state cache fills `air` from the lists it already reads, adding no YouTube call. The
      snapshot's change signature includes it, so a change pushes a frame.
- [x] Companion: the variables plus a red `nothing_will_air` feedback that ignores `unknown`
      (transform helpers test-first).
- [x] The dashboard shows it, red for `nothing`, with the glossary sentence on hover.

## Blocked by

Nothing.

## User stories addressed

- 3: a key turns red when starting OBS now would air nothing.
