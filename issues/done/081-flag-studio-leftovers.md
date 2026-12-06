## Parent PRD

`issues/prd-18-go-live-without-studio.md` (PR #63)

## What to build

Flag broadcasts on the encoder's key that this app did not make.

In Test 4, opening Studio's Stream tab created `aEFaAs2qXvM`: public, auto-start on, attached to
the key, and carrying the previous show's title. With two auto-start broadcasts on one key, YouTube
picks which one airs, not this app.

**Definition.** A leftover is an upcoming broadcast:

- attached to the encoder's key;
- with no ownership record (`preparedBroadcasts`).

A live broadcast is never a leftover; it is already airing. Auto-start ones are listed first,
because those compete.

**Where it shows.**

- Each `BroadcastListEntry` gains `leftover`. The broadcast list marks the row *Not made here*, and
  its title says why it matters.
- `AirSnapshot.leftovers` lists them for the Companion variables `studio_leftovers` and
  `studio_leftover_title`, the amber `studio_leftover` feedback, and the status rail ("1 not made
  here").

**Never auto-deleted.** The existing delete (issue 071) is the way to remove one, by a person on
the Broadcasts page. The unattended sweep still touches only what the app created.

## Acceptance criteria

- [x] A non-app broadcast on the key is flagged, and the app's own broadcast is not.
- [x] A live broadcast is never flagged.
- [x] With the upcoming list unread, `leftovers` is `null` (not known), not empty.
- [x] Companion variables and an amber feedback; the broadcast list badge.
- [x] Nothing deletes a leftover on its own.

## Blocked by

Nothing.

## User stories addressed

- 5: when Studio has left a broadcast on the key, the dashboard says so and says where to delete it.
