## Parent PRD

`issues/prd-18-go-live-without-studio.md` (PR #63)

## Status

**Operator decision.** Not built beyond what both options need: the `prepare_and_go` action,
`$(ytmeta:go_state)`, and a HELP.md recipe for option (a).

## What to decide

How OBS starts after a prepare-and-go press answers `ready`.

**(a) Companion sequencing.** No middleware change. On one key, the operator builds:

- an internal **Action Group** set to **Sequential**, containing:
  1. `ytmeta: Prepare and go`;
  2. an internal **Logic: If** checking `$(ytmeta:go_state)` = `ready`, whose action is
     **OBS: Start Streaming**.

What Companion documents:

- A sequential group waits for each action to finish. The module awaits the server's answer inside
  its action callback.
- Companion has no "skip the next step on failure". The *If* on `go_state` is what skips it, and
  the module sets `go_state` to `working` first and to `ready` only on an explicit `ready`.
- A module preset cannot include another connection's action, so this cannot ship as one drop-in
  button. It is a recipe the operator builds once.
- Needs Companion 4.0+ for *Logic: If*.

Not yet run on a real Companion: whether the *If* sees the new `go_state` the moment the action
returns.

**(b) The middleware drives OBS.** It would call obs-websocket 5 `StartStream` after `ready`.
Ordering is guaranteed in code. But it adds OBS connection settings (URL and password) to the
middleware: a new credential to store, and a new way for the app to start a stream. Not built:
the brief does not allow adding OBS credentials without the operator.

## Recommendation

(a). It needs no new credential, keeps OBS under Companion where it already is, and the safety
property (OBS starts only on an explicit `ready`) holds in the module. Confirm it in the unlisted
live check below before relying on it.

## Acceptance criteria

- [ ] Operator picks (a) or (b).
- [ ] If (a): one unlisted live run of the recipe with Studio closed. A refusal (a public leftover
      on the key) leaves OBS idle.
- [ ] If (b): a separate issue for the OBS connection settings and their storage.

## Blocked by

The operator's decision.

## User stories addressed

- 1 and 2, together with 082.
