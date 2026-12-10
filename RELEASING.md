# Releasing

This repo ships **two independently-versioned things**. A release touches one or both, and each
has its own version rule. Read this before cutting a release — skipping a step means shipping a
build nobody can tell is new.

| Module | Version lives in | Bumped by | Shipped as |
|---|---|---|---|
| **Desktop app** (Electron installer + portable exe) | the **git tag** (`v2.1.0`) | pushing the tag | `.exe` attached to the GitHub Release |
| **Companion module** | `companion-module/package.json`, `companion/manifest.json` and `package-lock.json` (must match) | `npm run companion:bump` | `.tgz` attached to the GitHub Release |

The `Release` workflow ([.github/workflows/release.yml](.github/workflows/release.yml)) builds both
and publishes the Release. It runs on any pushed `v*` tag.

## Before you tag: bump what changed

Whether or not a given release changes the Companion module, **decide deliberately** — don't tag on
autopilot.

- **Changed anything under `companion-module/`?** You **must** bump the module version in the same
  commit, per [companion-module/VERSIONING.md](companion-module/VERSIONING.md). Companion only
  treats a re-imported `.tgz` as a new build when its `manifest.json` version changes; ship a
  behaviour change at the old version and operators silently keep the old build. Renames/removals
  also need an upgrade script. The build guard fails if `package.json`, `manifest.json` or `package-lock.json` drift.

  ```bash
  npm run companion:bump patch|minor|major   # from repo root, same PR as the change
  npm run companion:test && npm run companion:check
  ```

- **Only changed the app/server/dashboard?** No file edit needed for the desktop version — the CI
  build stamps it from the tag you push. But pick the tag with semver intent, per the rule below,
  so the exe is named for a real version.

## Picking the desktop version: the semver rule

The Companion module has had a written bump rule since day one; the desktop app has not, and "the
tag is just whatever number felt right" is how a breaking release ships as a patch. The rule:

| Bump | When | Example |
|---|---|---|
| **patch** (`v2.1.0` → `v2.1.1`) | Bug fix, copy tweak, dependency bump, internal refactor. Nothing an operator can see except that a bug is gone. | A health lamp showed `degraded` when it should have shown `offline`. |
| **minor** (`v2.1.1` → `v2.2.0`) | A new, backward-compatible capability: a new dashboard feature, a new API endpoint, a new optional field. Everything that worked before still works, unchanged. | Added `GET /api/dashboard/logs`. |
| **major** (`v2.2.0` → `v3.0.0`) | A break in the contract someone else depends on: an endpoint **removed or renamed**, a request/response shape reshaped, or any change that makes an existing Companion button (or a hand-rolled HTTP integration) stop working. | Renamed `/api/action/preset`, or dropped a field from the feedback payload. |

**A major is a coordinated release, not a solo one.** A Companion-facing break means the module has
to change too — so it needs a **companion major bump plus an upgrade script** in the same PR, per
[companion-module/VERSIONING.md](companion-module/VERSIONING.md), or operators' existing buttons
break silently on re-import. Never ship a desktop major that breaks the API without doing the
companion side in the same release.

**The two versions are independent.** The desktop version lives in the git tag; the companion
version lives in `companion-module/package.json` + `companion/manifest.json`. They are not kept in
lockstep and are not expected to match — a desktop `v2.4.0` may happily ship alongside a companion
`1.2.0`. Bump each for its own reasons; the only coupling is the major-break coordination above.

Pre-release tags work as expected: anything with a hyphen (`v2.2.0-rc.1`) publishes as a GitHub
pre-release rather than claiming "Latest".

## Every PR: the CI gate

`.github/workflows/ci.yml` runs on every pull request and on every push to `main`. It runs the same
orchestrator you run locally — `npm run preflight -- --no-pack` — so the gate and your terminal
cannot disagree about what "green" means. `--no-pack` drops only the `electron-builder --dir` stage,
which `nightly.yml` and `release.yml` already prove.

That check is what keeps `main` tagable at any moment. It does **not** replace the pre-tag ritual
below: the pack and the real Windows build are still yours to run before a tag.

## Before you tag: preflight

```bash
npm run preflight          # add --no-pack to skip the slow electron pack
```

One command, mirroring everything CI does **except the OS-specific packaging** — typecheck (server,
companion, electron entry), the full test suite, `build:all`, the **release smoke test**,
`companion:package` (which re-runs the version-sync guard), and an `electron-builder --dir` pack. It
fails fast on the first broken step and needs no Wine: the `--dir` pack targets the host OS, but it
still exercises the electron-builder `files`/`asarUnpack` globs, which is the config that otherwise
only fails on a tag push.

The smoke test (`npm run smoke`, also runnable on its own after `build:all`) boots the **built**
server — once with no credentials (setup mode) and once with dummy ones (the full route table) — and
asserts `GET /api/feedback/health` answers 200 with the right shape. It is the only step that runs
the shipped `dist/`, so it is what catches a build that compiles but won't boot. The same three
checks — typecheck, tests, smoke — run as the `checks` job in `release.yml`, and the
desktop/companion builds are gated on them; `ci.yml` runs the whole preflight list on every PR.

What preflight **cannot** catch is the Windows build itself. Prove that remotely without publishing:
run the `Release` workflow via **workflow_dispatch** and confirm it's green (see the note below) —
then tag.

## Cut the release

1. Land all changes on `main` (including any `companion:bump`).
2. Pick the next version. Tags are `v<semver>`, e.g. `v2.1.0`.
3. Tag and push:

   ```bash
   git checkout main && git pull
   git tag v2.1.0
   git push origin v2.1.0
   ```

4. CI (`Release` workflow) then:
   - **checks** job (ubuntu-latest): typecheck, the full test suite, and the release smoke test.
     Both build jobs below are gated on it, so a red test never becomes a Release.
   - **desktop** job (windows-latest): stamps the app version from the tag, builds the installer
     + portable exe.
   - **companion** job (ubuntu-latest): packages the module `.tgz` (re-checks version sync).
   - **release** job: regenerates the changelog from the commit range, then publishes a GitHub
     Release with both artifacts and those notes as the body.

5. Watch it: `gh run watch` (or the Actions tab). Grab the exe and `.tgz` from the Release page.

## Changelog

[CHANGELOG.md](CHANGELOG.md) is **generated**, never hand-written: `npm run changelog` renders it
from the Conventional Commit history ([scripts/changelog.mjs](scripts/changelog.mjs)), one section
per tag, grouped Breaking changes → Added → Changed → Fixed → Documentation. Housekeeping types
(`chore`, `test`, `ci`, `build`) are left out — release notes are for operators, not for us.

The release job renders the *same* section into the GitHub Release body, so the file and the Release
page cannot drift. That means **the commit subjects are the release notes**: a sloppy subject ships
to users. Regenerate and commit the file whenever you like (it is refreshed at release time anyway).

## Auto-update

Installed (NSIS) desktop apps update themselves from the GitHub Release feed. On launch the app
checks for a newer version, downloads it in the background, and then **waits** — it installs only
when the operator picks **"Install update & restart"** from the tray. It never restarts on its own
and never installs on quit, because a restart mid-stream is exactly what this tool must not do.

What that needs from a release:

- **`latest.yml` + the installer `.blockmap` must be attached to the Release.** They are the feed;
  without them installed apps see no update at all. CI attaches them automatically.
- **The portable exe is not updatable** — it has no installer to hand off to, so it is excluded
  from the feed and the app stays quiet there. Portable users re-download.
- Update failures (offline, GitHub unreachable) are logged and ignored; the app keeps running.

## Beta channel

The `Nightly` workflow ([.github/workflows/nightly.yml](.github/workflows/nightly.yml)) publishes a
Windows build as a GitHub **pre-release** tagged `v<next-patch>-beta.<date>.<run>` — daily at
03:00 UTC when `main` has new commits, or on demand via workflow_dispatch. It runs the same
checks gate as a release, and attaches the Companion module `.tgz` at its own in-repo version too, so a tester gets the matching pair. The workflow's
name is its cadence; `beta` is the channel it publishes into.

Stable installs never see betas: electron-updater offers pre-releases only to apps whose own
version is a pre-release. Installing a beta exe opts that machine into the beta feed, where it
follows newer betas **and** the next stable release (`2.2.2-beta.x` < `2.2.2`), which is how a
tester is promoted back to stable. Old pre-releases are pruned to the newest 7. Pre-release tags
are created by the release API and never trigger the `Release` workflow.

**The `beta` identifier is load-bearing — do not rename it.** electron-updater's `GitHubProvider`
walks the releases Atom feed and only accepts a *stable* entry when the running build's channel is
`alpha` or `beta` (its `shouldFetchVersion` check). Any other identifier is a "custom channel"
that matches only entries of its own kind, so those installs can never be offered a stable release
— they freeze on that channel permanently, reporting "no update available" forever. This is not
hypothetical: the channel used to be `-nightly.`, and every nightly install sat on
`2.3.1-nightly.9` while stable shipped `2.4.0`. Those installs cannot recover on their own and
must reinstall from the latest stable exe. [packages/desktop/updater.mjs](packages/desktop/updater.mjs)
sets `allowPrerelease` explicitly and logs an error on startup if the running version's identifier
is one stable can't reach.

The nightly build passes `-c.publish.channel=beta`, so electron-builder emits `beta.yml` rather
than `latest.yml` — that is the channel file a beta install requests. Stable releases keep
`latest.yml`.

## Notes

- **The Windows build only runs in CI** — `preflight` packs for the host OS, so the NSIS/portable
  targets themselves are never exercised on Linux. Don't let the first tagged run be their smoke
  test: `workflow_dispatch` first.
- **The update feed can only be smoke-tested by a real release** — the first tagged release after
  auto-update landed proves it: cut it, install it, then cut the next one and confirm the installed
  app offers the update. Nothing before a published Release exercises the feed.
- **The exe is unsigned** — Windows SmartScreen shows a "run anyway" prompt on first launch until a
  signing cert is added.
- **`workflow_dispatch`** (manual run from the Actions tab) builds both artifacts but does **not**
  publish a Release — use it to test the build without cutting a release. With no tag to stamp
  from, it stamps the app `<next-patch>-beta.<date>.0.<run>` (for example `2.4.2-beta.20261210.0.17`),
  so the installer never calls itself the root `package.json`'s `2.0.0` and the updater does not
  offer an older release over it. `beta` for the reason in Beta channel above; the `.0.` ranks it
  below the same day's nightly, so an install of it moves on to the published beta or stable.
- **Re-releasing a version**: delete the tag and Release first (`git push origin :refs/tags/v2.1.0`
  and delete the GitHub Release), then re-tag. `npm version --allow-same-version` in CI tolerates a
  re-run of the same tag.

## Release checklist

Claude Code can fill this in for you: the **`release-warden`** agent
([.claude/agents/release-warden.md](.claude/agents/release-warden.md)) audits the diff since the
last tag — companion version sync, upgrade scripts, doc freshness, the implied semver bump,
preflight/`main` state — and reports this checklist with a verdict per item. It is **advisory**: it
never edits and never tags. Run it per shippable slice, not just before a release.

- [ ] Companion module changed? → `companion:bump` in the same PR, versions in sync, tests pass.
- [ ] Upgrade script appended for any Companion rename/removal.
- [ ] Docs (`README.md`, `companion-module/companion/HELP.md`, `packages/server/public/guide/`) reflect behaviour changes.
- [ ] Commit subjects since the last tag are Conventional and readable — they *are* the release notes.
- [ ] `main` is green and pulled locally (the `CI` check on the last merge, not just a hunch).
- [ ] `npm run preflight` is green.
- [ ] `workflow_dispatch` run of `Release` is green (the real Windows build, no publish).
- [ ] Desktop bump chosen per the semver rule above (a Companion-facing break = major, and a
      companion major + upgrade script in the same release).
- [ ] Tag is `v<semver>` and pushed.
- [ ] CI `Release` run is green; exe + `.tgz` are on the Release page.
- [ ] Release carries the update feed: `latest.yml` + the installer `.blockmap` are attached.
