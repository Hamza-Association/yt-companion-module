# YouTube Live Metadata Control Middleware

A LAN gateway between Bitfocus Companion (Stream Deck) and the YouTube Live Streaming API. YouTube
needs several API calls to change a broadcast's metadata; this app turns each change into one button
(apply a preset, toggle privacy, undo). It also caches the broadcast's state and serves it to
Companion, so the keys can show live state without spending YouTube quota.

The same app runs in two ways:

| | Windows | Linux / macOS |
|---|---|---|
| Desktop app (double-click, tray icon, no `.env`) | Installer and portable `.exe` | No build; use Docker |
| Docker (`docker compose up`) | Yes | Yes |

To install it, connect YouTube and put it on a Stream Deck, read [Running it](#for-operators-running-it). To build,
test or release it, read [Working on the code](#for-developers-working-on-the-code).

## For operators: running it

### 1. Get the app

Every build is published on the repo's [Releases](../../releases) page. A release has three files:

| File | What it is |
|---|---|
| `YT Companion Setup <version>.exe` | The installer. It installs for the current user (no admin), lets you pick the folder and adds a Start menu entry. Use it on a machine that stays put. |
| `YT-Companion-<version>-portable.exe` | The portable app: one file, no install, runs from a USB stick. Use it where you can't install software. |
| `yt-companion-middleware-<version>.tgz` | The Companion module, which you import into Companion itself (step 3). |

The Windows app is unsigned, so the first launch of each version shows the blue SmartScreen dialog
*"Windows protected your PC"*. It appears because the app has no code-signing certificate; it does
not mean Windows found a virus. Click **More info → Run anyway**.

There is no desktop build for Linux or macOS: both `.exe` files are Windows-only. Run the same
server in Docker:

```bash
git clone <this repo> && cd yt-companion-module
cp .env.example .env      # fill in the YT_* values — see step 2
docker compose up -d      # dashboard + API on http://<host>:8080, data in ./data
```

### 2. Connect YouTube

The app needs a Google OAuth client (Google Cloud Console → *APIs & Services* → enable **YouTube
Data API v3** → create an **OAuth client**) and a refresh token for your channel. The server keeps
the refresh token to itself; Companion and the browser never see it. How you get the two depends on
how you run the app.

On the Windows desktop app there is nothing to edit. The app opens on a **Connect your YouTube
channel** screen: press **Connect YouTube**, give consent in the browser window that opens, and the
app stores the token. If the build has no OAuth client bundled, or you want to use your own, the
same screen takes your client ID and secret (register `http://localhost:53682/oauth2callback` as its
redirect URI) or a refresh token pasted by hand. The credentials are saved under
`%APPDATA%/YT Companion/data`.

In Docker the in-app OAuth flow isn't offered, because it needs a desktop browser and a system tray.
Put the credentials in `.env` instead. Get the refresh token once, on a machine with a browser:

```bash
node packages/server/scripts/get-refresh-token.mjs   # prints YT_REFRESH_TOKEN for your .env
```

Then open the dashboard at `http://<host>:8080` to create presets and set the default category and
stream binding. An install without accounts (the desktop app, or a plain LAN server) needs no key
from Companion, so leave the module's **Device token** blank. On a hosted install with accounts, an
admin creates a key for each Companion machine under **Settings → Machines**, and that key goes in
the module's **Device token**.

Keep the data directory secret. The refresh token is stored there in plain text, so anyone who can
read the directory, or a backup of it, can control the channel. The server locks down the directory
and its files every time it starts. Backups, snapshots and the account the app runs under are up to
you: see [`docs/data-security.md`](docs/data-security.md), which also says what to do first if you
think the token has leaked.

### 3. Put it on the Stream Deck

Companion talks to the app through the Companion module in this repo. The module keeps a WebSocket
open to the app, so updates arrive at once and cost no quota, and it puts the presets, actions and
state feedbacks on your keys.

1. Get the `.tgz` from the Releases page, or build it from a checkout:
   ```bash
   npm run companion:package   # → companion-module/yt-companion-middleware-<version>.tgz
   ```
2. In Companion: **Modules → Import module package**, and pick the `.tgz`.
3. **Connections → Add connection**, search for *YouTube Live Metadata*, and enter the app's host
   and port. Fill in **Device token** only on a hosted install with accounts (see above).
4. Drag buttons from the **Presets** tab onto a page. They come already wired up.

Every action, feedback and variable, and the title and slug images that render Arabic correctly, are
described in [`companion-module/README.md`](companion-module/README.md).

### Learning the app

The running app serves an operator manual at `http://<host>:8080/guide`. It covers how targeting
works, the dashboard, the Companion keys and some Stream Deck layouts. Its
[How YouTube live works](packages/server/public/guide/how-youtube-live-works.html) page explains
stream keys and broadcasts, what goes on air when OBS starts, and why the app picks and guards
broadcasts the way it does, with a source for each claim.

The API console at `http://<host>:8080/docs` documents every route and can send real requests to
your own server.

## For developers: working on the code

### Prerequisites

- Node.js 22.12 or newer. The Google API client needs it, and so does the Companion module.
- Docker, if you want to run the container locally.
- Windows or CI to build the desktop app. `electron-builder --win` needs Wine on Linux and macOS, so
  it is easier to build on Windows or let the release workflow do it. Everything else builds and
  tests on Linux, Windows and macOS.

### Install

One install at the repo root covers every workspace (`packages/shared`, `server`, `web`,
`desktop`). The Companion module is a separate package with its own lockfile.

```bash
npm install                 # all four workspaces
npm run companion:install   # the Companion module's own deps (only if you touch it)
```

### Commands

| Command | What it does |
|---|---|
| `npm run dev` | Runs the backend on `:8080` and restarts it on changes. |
| `npm --prefix packages/web run dev` | Runs the dashboard on `:5173`, passing `/api` through to `:8080`. |
| `npm run build:all` | Compiles shared, then web, then server into `dist/`. |
| `npm start` | Runs the built server. |
| `npm test` | Runs the full test suite (vitest). |
| `npm run typecheck` | Type-checks the server, the Companion module (checkJs) and the shared package. |
| `npm run smoke` | Starts the built server with and without credentials and calls `/api/feedback/health`. |
| `npm run preflight` | Runs everything CI runs except the Windows packaging. Run it before tagging. |
| `npm run desktop:dev` | Builds and opens the Electron app locally. |
| `npm run desktop:build` | Builds the Windows installer and portable `.exe` into `./release`. |
| `npm run companion:package` | Builds the module `.tgz` for Companion to import. |

### Layout

| Path | |
|---|---|
| [packages/server/](packages/server/) | The Express and TypeScript API, the state cache and the YouTube client. It also serves the dashboard, `/guide` and `/docs` as static files. |
| [packages/web/](packages/web/) | The React and Vite dashboard. |
| [packages/shared/](packages/shared/) | The API contract, the JSON schema, and the [glossary](packages/shared/GLOSSARY.md) that the dashboard, guide and module take their wording from. |
| [packages/desktop/](packages/desktop/) | The Electron shell: it runs the server in the same process and adds the tray icon and first-run setup. |
| [companion-module/](companion-module/) | The Bitfocus Companion module, a package of its own. |
| [issues/](issues/) | The PRDs and the issue files the work is planned from. |

### Releasing

Pushing a `v*` git tag builds and publishes the desktop app and the Companion module. Check the
versions before you tag: the two are versioned separately, and if a change under
`companion-module/` isn't bumped in the same PR, operators keep the old module without any warning.

- How to tag, the semver rule and the checklist before a release: [`RELEASING.md`](RELEASING.md).
- When to bump the Companion module and how to write upgrade scripts:
  [`companion-module/VERSIONING.md`](companion-module/VERSIONING.md).
- The rules every contributor follows, people and AI agents alike: [`AGENTS.md`](AGENTS.md).
