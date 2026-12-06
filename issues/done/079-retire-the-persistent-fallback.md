## Parent PRD

`issues/prd-18-go-live-without-studio.md` (PR #63)

## What to build

Remove the `broadcastType: "persistent"` fallback from `resolveTarget`
(`packages/server/src/youtube/broadcasts.ts`) and everything that existed only to describe it.

YouTube stopped creating "Stream now" default broadcasts on 2020-09-01. The `liveBroadcasts.list`
reference says a `persistent` query "returns empty results because the Stream Now workflow is
deprecated". The test channel returns zero. So the fallback cost a unit on every refresh that found nothing
active or upcoming, pinned or not, and could never match. Issue 076 then added a whole target
state for it: the `persistentTarget` flag on the cached status, a `legacy` `TargetState`, a
"Channel default" glossary entry, and help text. All of that described a branch that cannot be
reached.

An idle channel with nothing active or upcoming now resolves to `NO_TARGET_FOUND`. It already did
whenever the persistent list came back empty, which is always.

**What is removed:**

- the two `persistent` lists in `resolveTarget` (pinned and unpinned paths);
- `TargetResolution.persistent`;
- `persistentTarget` from the cache schema, the `FeedbackStatus` contract, `TargetStateStatus`, the
  state cache and the action runner;
- the `legacy` target state and its glossary entry.

**Why removing the contract field is safe:**

- Nothing outside the server reads `persistentTarget`. The Companion module passes `target.state`
  through as a string, and neither the module nor the dashboard reads the flag.
- The field was optional in the contract, so readers already had to cope without it.
- It shipped only in a beta tag (`v2.4.2-beta.20260907.64`), never in a stable release.
- A store saved before this change still loads: the cache schema is a plain `z.object`, which
  drops the unknown key.

The Companion module's own mention of `legacy`, in the `target_state` variable name and in
HELP.md, is text under `companion-module/`. It is fixed in the PRD-18 Companion PR, alongside that
PR's version bump.

## Acceptance criteria

- [x] `resolveTarget` never sends a `broadcastType: "persistent"` query, pinned or not.
- [x] An idle channel with nothing active or upcoming resolves to `NO_TARGET_FOUND`, and a pin that
      is gone with nothing upcoming does too.
- [x] `persistentTarget` and the `legacy` target state are gone from server, shared and web code.
      Typecheck proves no reader is left.
- [x] The glossary guard's note on where "persistent" may still appear is updated.

## Blocked by

Nothing.

## User stories addressed

- None directly. This is dead-code removal that PRD-18's implementation decisions call for, and it
  saves a unit on every refresh of a channel with nothing scheduled.
