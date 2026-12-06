# Repo audit, 2026-12-06

A review of everything except the areas two other agents own today: the PRD-18 files
(`youtube/prepare.ts`, `core/quota.ts`, `youtube/willAir.ts`, the persistent fallback in
`youtube/broadcasts.ts`, category handling in `core/resolve.ts`, all of `companion-module/`) and
the dashboard's visual design and UI flows (`packages/web`). Problems seen in those areas are
listed at the end as notes, not fixed.

## How it was checked

- Installed from the lockfile, built (`build`, `build:all`), ran the full vitest suite and `smoke`.
- Booted the built server twice on scratch ports and data directories: once with no credentials
  (setup mode) and once with the dummy credentials `scripts/smoke.mjs` uses. Drove about 50
  requests at it with `curl`. No real credentials, no call to the channel.
- `npm audit`, `npm outdated`, the GitHub repo settings and workflow state through `gh`.
- Read the server (`config`, `server`, `app`, `auth/*`, `storage/*`, `routes/*`, the OAuth flows,
  `youtube/client`), the desktop shell, the workflows, `scripts/preflight` and `smoke`, and the
  operator docs. `routes/broadcasts.ts`, `core/stateCache.ts` and `core/actionRunner.ts` were
  searched for patterns, not read line by line.
- Searched the whole git history for Google credential shapes: only test fixtures.

Baseline: build green; 1552 of 1571 tests pass on Node 26 (the 19 failures are finding T1; CI on
Node 22 is green); smoke green.

## Status key

- **Fixed in #n**: done in that PR.
- **Decision**: sensitive, not changed. Options and a recommendation are given.
- **Note B / Note C**: in another agent's area.

## Fixed

| ID | Sev | Finding | Where | Status |
|---|---|---|---|---|
| F1 | High | Malformed JSON body returns express's HTML error page with stack trace and absolute install path. The desktop build does not set `NODE_ENV=production`. Verified with `curl -d '{bad'`. | `packages/server/src/server.ts:87` (no error handler anywhere in `app.ts`) | Fixed in #65 |
| F2 | High | `POST /api/setup/disconnect` awaits the store with no catch. A failed write is an unhandled rejection, which ends the process. | `packages/server/src/routes/setup.ts:157` | Fixed in #65 |
| F3 | Medium | `JsonStore.update` mutates the live cache before validating and writing. A failed update leaves memory changed and disk unchanged. | `packages/server/src/storage/jsonStore.ts:58` | Fixed in #65 |
| F4 | Medium | `REFRESH_INTERVAL_SECONDS=0` or negative makes the poll loop run with no delay (`setTimeout(…, 0)`), spending the daily quota in minutes. `HEALTH_FAILURE_THRESHOLD` and `YT_QUOTA_LIMIT` accept 0 and negatives too. | `packages/server/src/config.ts:74-77`, `core/stateCache.ts:716` | Fixed in #65 |
| F5 | Low | Webhook URL accepts `file:///etc/passwd`, `javascript:` and other schemes that can never be delivered to. Verified by PUT. | `packages/server/src/routes/webhook.ts:7` | Fixed in #65 |
| F6 | Low | `X-Powered-By: Express` on every response. | `packages/server/src/server.ts:86` | Fixed in #65 |
| D1 | High | 11 production advisories, 1 critical: ws, proxy-addr, body-parser, qs, express, react-router, js-yaml have in-range fixes. | `package-lock.json` | Fixed in #64 |
| T1 | Medium | 19 `PresetFillModal` tests fail on Node 25+ (`localStorage` is an undefined Node global that jsdom does not replace). CI on Node 22 does not see it. | `packages/web/src/components/PresetFillModal.test.tsx:10` | Fixed in #66 |
| C1 | Low | `ci.yml` has no `permissions:` block, so it inherits the repository default while running dependency code on PRs. | `.github/workflows/ci.yml` | Fixed in #66 |
| M1 | Low | RELEASING.md says the beta build has no Companion `.tgz`. It does (`nightly.yml` builds and attaches it). | `RELEASING.md:148` | Fixed in #66 |
| M2 | Low | README tells you to `cd yt-companion-middleware` after cloning `yt-companion-module`. | `README.md:43` | Fixed in #66 |
| M3 | Low | data-security.md says the server enforces `0700`/`0600` "at every boot". On Windows it sets nothing. | `docs/data-security.md:29`, `storage/secretFiles.ts:13` | Fixed in #66 (doc only) |

## Needs a decision

Ranked by impact.

### S1. Any web page can drive the app on a desktop or LAN install (High)

With no accounts, every guard is a pass-through (`auth/actor.ts`, `requireSession`), and the server
checks neither `Origin` nor `Host`. A browser sends a cross-site POST with no body, or with
`Content-Type: text/plain`, without a preflight. Verified against the running server with a foreign
`Origin` header:

- `POST /api/action/privacy` with no body toggles private ↔ public (`routes/action.ts:63`).
- `POST /api/setup/disconnect` wipes the stored credentials.
- `POST /api/action/undo`, `POST /api/dashboard/broadcasts/retire`, and
  `POST /api/dashboard/app/update/install` (see S2) all run.

So a page open in any browser on the operator's PC, or on any PC on the LAN, can flip a live
broadcast public. The WebSocket upgrade (`routes/socket.ts:52`) has no `Origin` check either, so the
same page can read live state. A hosted install with accounts is covered by the SameSite=Lax cookie.

Options:
- (a) Refuse state-changing requests whose `Origin` (or `Sec-Fetch-Site: cross-site`) is not the
  server's own host. Requests with no `Origin` (Companion, curl) pass. Same check on the WS upgrade.
- (b) Require `Content-Type: application/json` on every POST/PUT/PATCH/DELETE, which forces a
  preflight that the server never answers.
- (c) Leave it and document "LAN trust" as including the browsers on that LAN.

Recommendation: (a), plus (b) for the bodiless actions. It needs a check that the Companion module
and any hand-rolled HTTP buttons still pass, so it belongs in its own PR with a live test.

### S2. The app can be restarted mid-show over HTTP, with no confirmation (High)

`POST /api/dashboard/app/update/install` calls `quitAndInstall()` directly
(`routes/appInfo.ts:68`, mounted at `app.ts:215` behind `requireSession()` only). The tray path asks
"do not do this mid-stream" first; the HTTP path does not. It is open to every `user` account, every
device token, anyone on the LAN on a no-accounts install, and through S1 to any web page. RELEASING.md
promises the app "never restarts on its own".

Options: (a) add it to `ADMIN_ONLY`; (b) also require a confirmation field in the body, as
`CONFIRMATION_REQUIRED` already does for deletes; (c) leave it.
Recommendation: (a) and (b).

### S3. The update feed points at the old repo name (High)

`packages/desktop/electron-builder.yml:50-51` publishes to `H7ioo/yt-companion-middleware`. The repo
is now `Hamza-Association/yt-companion-module`; installed apps reach it only through GitHub's rename
redirect. The redirect ends the day anyone creates a repo with the old name, and the app is unsigned,
so whoever holds that name could then serve updates. `companion-module/companion/manifest.json:9-10`
has the same old URLs (agent B's file).

Options: (a) change owner/repo and ship it in the next release (already-installed apps keep the old
feed URL until they take that update, so the old name must stay unclaimed until then); (b) leave it.
Recommendation: (a), and keep the `H7ioo/yt-companion-middleware` name reserved.

### S4. The beta channel has been off since November (Medium)

GitHub disabled `nightly.yml` for inactivity (`state: disabled_inactivity`; last run 2026-11-08).
It will not resume by itself when today's PRs merge. Nothing in the repo can fix this.
Fix: `gh workflow enable nightly.yml --repo Hamza-Association/yt-companion-module` (or the Actions
tab). Also: stable is still v2.4.1 from 2026-08-10, with 77 commits on `main` since.

### S5. The desktop app runs on Electron 33 (Medium)

`packages/desktop/package.json:19` pins `electron ^33.2.1`; current is 45. Electron 33 stopped
receiving Chromium security fixes in 2025. The window only loads `localhost`, and the Google consent
screen opens in the system browser, which limits exposure. `electron-builder` is 25 against 26.
Options: (a) upgrade to a supported major with a Windows smoke test of tray, single instance,
auto-update and the canvas native module; (b) stay.
Recommendation: (a), as its own release, not bundled with PRD-18.

### S6. The loopback OAuth flow has no `state`, no PKCE, no timeout, and listens on every interface (Medium)

`packages/server/src/youtube/oauthFlow.ts:84` builds the consent URL without `state` (the hosted
flow in `hostedOAuth.ts` has one). `:144` listens on all interfaces, not `127.0.0.1`. While a connect
is in progress, anything that can reach port 53682 can hand the app an authorization code for a
different channel. There is also no timeout: if the operator closes the consent tab, the request
hangs and the port stays bound, so the next Connect fails with "Could not start the loopback catcher"
until the app restarts.
Options: (a) add `state`, bind `127.0.0.1`, and a 5-minute timeout; (b) also add PKCE, which Google
recommends for desktop clients; (c) leave it.
Recommendation: (a) now, (b) with the next googleapis upgrade. Binding needs a Windows check that
`localhost` still resolves to the listener.

### S7. Remaining vulnerable dependencies need majors (Medium)

After #64: `zod` 3.25 → 4 (high: memory exhaustion on oversized collections; every request body goes
through zod) and `googleapis` 144 → 191 (moderate, via `uuid`). Also `express` 4 → 5, `vitest` 2 → 5,
`react` 18 → 19, `typescript` 5 → 7 are behind but not flagged.
Recommendation: zod 4 first, on its own PR, because `packages/shared/src/schema.ts` is the store
format. Then googleapis.

### S8. Repo settings on a public repo (Medium)

`main` has no branch protection. Dependabot alerts, Dependabot updates and secret scanning (with push
protection) are all off; there is no `.github/dependabot.yml`. The 11 advisories in D1 had no way to
reach anyone.
Recommendation: turn on Dependabot alerts and secret scanning with push protection (both free on
public repos), and require the `CI` check on `main`.

### S9. Workflows: token scope and action versions (Low)

- `release.yml:12` and `nightly.yml:24` grant `contents: write` to every job, including the ones that
  only run `npm ci` and tests. Only the publish jobs need it.
- `softprops/action-gh-release@v2` is a third-party action holding that write token, pinned to a
  moving tag.
- CI warns that `actions/checkout@v4` and `actions/setup-node@v4` target the deprecated Node 20
  runtime.
Recommendation: per-job permissions, pin the third-party action to a commit SHA, move to the current
majors of the first-party actions. One PR, proven with a `workflow_dispatch` run before any tag.

### S10. Token at rest on Windows (Low)

`docs/data-security.md` argues that encrypting `store.json` is pointless because the key would sit
beside it. That holds for Docker. On the Windows desktop app Electron's `safeStorage` (DPAPI) gives a
key tied to the Windows account, with no key file and no prompt. Options: (a) encrypt the three
credential fields with `safeStorage` on desktop only (needs a store migration and a fallback for the
portable exe moved between PCs); (b) keep plaintext, as #66 now documents.
Recommendation: (b) for now; revisit if the app is ever installed on a shared PC.

### S11. Docker runs as root (Low)

`Dockerfile` has no `USER`. data-security.md says "run the server as its own user". Adding
`USER node` changes who must own the bind-mounted `./data`, which breaks existing deployments until
they `chown`. Recommendation: do it with a release note, not silently.

### S12. Unknown errors are reported as YouTube errors (Low)

`toErrorBody` labels every non-`AppError` as `YOUTUBE_ERROR` (`core/errors.ts:125`), and most routers
answer `res.status(400).json(toErrorBody(err))` for anything that is not a Zod error. A full disk
therefore reaches the operator as a 400 `YOUTUBE_ERROR` quoting the filesystem path. Similarly an
unrecognised 403 from YouTube becomes `YOUTUBE_AUTH_ERROR` (`youtube/client.ts:97`) and raises a
reconnect banner; issues 061, 064 and 070 each fixed one case of that by hand.
Options: (a) default to `SERVER_ERROR`/500 for non-`AppError`, and `YOUTUBE_ERROR` for an unknown
403; (b) leave. Both change what an operator sees, hence a decision. Recommendation: (a).

### S13. Smaller items (Low)

| ID | Finding | Where | Recommendation |
|---|---|---|---|
| a | Preset title and description have no length limit. YouTube allows 100 and 5000 characters, so an over-long preset fails at the press, not at save. | `packages/shared/src/schema.ts:13` | Enforce at save, warn on existing presets. |
| b | Error bodies come in three shapes: `{success:false,error:{code,message}}`, `{error:{code,message}}` (setup-mode 503, `server.ts`), `{error:"text"}` (`routes/appInfo.ts`). Unknown `/api/*` paths return express's HTML 404. | as listed | Converge on the first in the next minor. |
| c | Sign-in throttle checks, then hashes, then records. Parallel requests all pass the check, and each costs a 32 MiB scrypt. | `auth/actor.ts` `signIn`, `auth/throttle.ts` | Count the attempt before hashing; cap concurrent hashes. Hosted installs only. |
| d | `/api/dashboard/webhook` and `/api/dashboard/notify` (outbound URLs) are open to the `user` role; private and link-local targets are accepted. Webhook URLs, which often carry a secret, are written to the console on failure. | `routes/webhook.ts`, `core/webhook.ts:66-68` | Move both to `ADMIN_ONLY`; log the host only. |
| e | The store is written to a temp file and renamed without `fsync`. A power cut can leave an empty `store.json`, and a store that does not parse stops the boot with a raw parser message and no backup. | `storage/jsonStore.ts:72-76`, `:27` | `fsync` before rename; on a parse failure, move the file aside and say so. |
| f | `allowScripts` approves `esbuild@0.25.12` only; 0.28.1 and 0.21.5 are installed too, and `electron` is not listed. On npm 12 the Electron binary is never downloaded, so `npm run desktop:dev` cannot start. CI (npm 10) ignores the field. | `package.json:17` | Update the list. |
| g | `packages/desktop` depends on `@napi-rs/canvas ^0.1.65` while the server uses `^1.0.2`: two native builds installed. | `packages/desktop/package.json:17` | Align on 1.x after running `desktop:icons` on Windows. |
| h | No `will-navigate` handler: a plain link in the dashboard navigates the app window away from the app. No CSP on the dashboard. | `packages/desktop/main.mjs:74` | Deny off-origin navigation. |
| i | `.claude/skills/verify/SKILL.md` says the repo `.env` holds real credentials and a launched server polls the live API. True or not per checkout; a reader of this public repo learns where the credentials live. | `.claude/skills/verify/SKILL.md` | Reword to "if a `.env` exists". |
| j | PR #63 commits unlisted video IDs and the live stream ID of the production channel to a public repo. | `packages/server/scripts/test4-findings.json` on `docs/test4-go-live-findings` | Operator's call before merging; the recordings are watchable by ID. |

## Notes for agent B (PRD-18 areas, not touched)

- Stale "write = 50 units" outside `quota.ts`: `.env.example:24`; comments in
  `routes/broadcasts.ts:450`; and dashboard copy/comments in
  `web/src/components/EditBroadcastModal.tsx:58`, `web/src/lib/broadcastEditForm.ts:9`.
- `persistentTarget` outlives the fallback: `shared/src/schema.ts:150,158,509`,
  `shared/src/contract.ts:62`, `core/stateCache.ts:252,284`, `core/actionRunner.ts:318`. Removing the
  store field needs a migration-safe default; removing the contract field is a Companion-facing change.
- `companion-module/companion/manifest.json:9-10` still names `H7ioo/yt-companion-middleware` (S3).
- The health probe reports `quotaUsed` while the API switch is off and after an `invalid_client`
  failure (3 units counted for calls Google refused before any quota was spent).
- #65 makes `JsonStore.update` hand the mutator a copy. All 38 callers use the `(s) => …` parameter,
  so nothing changes for them; a new caller must not mutate an object captured outside the callback.
- #65 makes a non-positive `YT_QUOTA_LIMIT` fall back to 10000 with a warning.

## Notes for agent C (dashboard, not touched)

- `web/src/components/StatusRail.tsx:121` and the 50-unit copy above describe retired YouTube facts.
- `/fill?redirect=<any http(s) URL>` sends the browser anywhere after an apply
  (`web/src/lib/fillRoute.ts:11`, documented as LAN trust). An open redirect on a hosted install.
- `web/src/lib/prepareForm.ts:16` uses `as unknown as number[]`, the only type escape in the web code.
- #66 edits one block at the top of `PresetFillModal.test.tsx`; rebase if you touch that file.
- The dashboard assumes every error body is JSON. Before #65 a malformed request got HTML.

## Could not verify

- Anything on Windows: the NSIS and portable builds, auto-update, the tray, and whether a second
  launch quits cleanly (`main.mjs:36` calls `app.quit()` and keeps executing the module).
- The Docker image (not built here), including whether the runtime-stage `npm ci --omit=dev` is
  happy without `packages/desktop/package.json`.
- Every real YouTube path. The server was only run with no credentials or with dummy ones.
- S1 in a real browser. It was shown with `curl` sending the headers a browser would send.
- The Companion module end to end; its dependencies were not installed and its tests were not run.
