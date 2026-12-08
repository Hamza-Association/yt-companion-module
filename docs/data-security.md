# Protecting the data directory

The data directory (`./data` in Docker, `%APPDATA%/YT Companion/data` on Windows) holds
`store.json` and `audit.log`. **`store.json` contains your YouTube refresh token in plaintext.**

This page is the threat model that goes with that, and what to do when it is wrong.

## The threat model, stated plainly

**Whoever can read the data volume, or a backup of it, owns the channel.** The refresh token in
`store.json` is a long-lived credential: it can be exchanged for access to your YouTube channel
from anywhere, by anyone holding it, without your password and without your second factor. It is
not password-protected and it is not encrypted.

That is a deliberate choice, not an oversight. Encrypting the file needs a key, and on a single
host the key has to come from somewhere:

- **A key file on the same disk** protects nothing — an attacker who can read `store.json` can read
  the key beside it.
- **A key from a secret manager** needs a secret manager this deployment does not have.
- **A key typed by a human at boot** breaks unattended recovery: the server would sit waiting for
  someone at a keyboard, and it will restart on show night.

So the file stays plaintext and is protected by the filesystem instead. Everything below is what
makes that defensible.

## What the server does on its own

Nothing to configure — the server enforces this at every boot, and repairs a directory left loose
by an older version:

| Path | Mode | Why |
| --- | --- | --- |
| the data directory | `0700` | Only the service user may enter it. Not `0600`: a directory needs its execute bit to be traversed at all, and `0600` would lock the server out of its own store. |
| `store.json` | `0600` | Only the service user may read it. |
| `audit.log` | `0600` | It names people and what they did. |

**These modes are Linux and macOS only.** Windows has no POSIX modes, so on the Windows desktop app
the server sets nothing (`packages/server/src/storage/secretFiles.ts` skips `win32`). There the
files are protected only by the ACL `%APPDATA%` already carries — the signed-in Windows user, and
any administrator of that PC, can read the token. Treat the Windows account that runs the app the
way the next paragraph treats the service user.

Credential values are also scrubbed out of the activity feed, the audit log, the health message
served by `/api/feedback/health` and posted to webhooks, and any error message that reaches a
browser — so a screenshot or a pasted error cannot leak what the file protects. The audit log is
scrubbed as it is read as well as as it is written, so an entry left in the clear by an older
version is never served, and is rewritten out of the file at the next retention trim.

The phone-push **ntfy topic** is hidden in the audit log too: on a public ntfy server the topic
name is the only thing between a stranger and your fill links, so an entry records that it changed
(`[redacted]`), or that it was cleared, but never the name. Unlike the credentials above, older
entries are not scrubbed on read: an entry written before this was added can still hold the topic
in the clear until it ages out of the 90-day window. If yours was ever exposed, pick a new topic.

**Run the server as its own user.** The modes above are only worth something if the account that
owns them is not shared. Do not run it as a login account you also use for anything else.

**Docker.** `docker-compose.yml` bind-mounts `./data` into the container, so the `0700` lands on the
host directory too — expect `./data` to stop being readable by your ordinary login user after the
first boot. That is the point. If you run the container as a user that does not own that directory,
the server logs a `could not set permissions` warning **once** and starts anyway rather than
refusing to boot — the same for a read-only or mode-less mount. The file is then only as protected
as the mount you gave it, so fix the ownership.

## Other websites on the network

A desktop or LAN install has no accounts, so anything that can reach the port can run the show.
That is the design ("LAN trust"), but it has one consequence that is easy to miss: a **browser** on
that network will send requests to the app on behalf of any web page it has open. A page does not
need permission to send a POST with no body, and "toggle privacy" is one.

The server therefore refuses state-changing requests, and WebSocket connections, that a browser
marks as coming from another website (**cross-site protection**, on by default). It also refuses a
request body that is not sent as JSON, **from any caller**.

Reads are left alone, with one exception: the few that cost YouTube quota on every call (the
broadcast list and its edit form, the ingestion check, the stream-key and category lists). A page
can request those in a loop without asking and empty the day's quota in seconds, so another
website's GET on them is refused too. Key images, health and cached state can still be fetched
from anywhere.

What counts as "this server" for the check is the address in the request's `Host` header and
`PUBLIC_ORIGIN`. Nothing set in the dashboard widens it.

Requests that carry no browser markings at all — the Companion module, Companion's HTTP module,
`curl`, scripts — are exempt from the "which website sent this" check. They are not exempt from
the JSON rule: a script that sends a body must send it with `Content-Type: application/json`.
(The Companion module always has.)

| | |
| --- | --- |
| Where the switch is | Dashboard → Settings → **Cross-site protection** (admin only where accounts exist). It also shows what was refused since the app started. |
| What a refusal looks like | `403` "this request came from another website", or `415` asking for a JSON body. |
| When to turn it off | Only if it refused something that should have worked. It takes effect at once; the same control turns it back on. |
| If the dashboard itself is refused | The switch is a request too, so a dashboard the guard refuses cannot press it. Start the server with `CROSS_SITE_GUARD=off` (an environment variable, read at startup). That disables the guard whatever the switch says, and Settings shows that it was done on the server. Fix the cause (next row), then remove it. |
| Behind a reverse proxy | Set `PUBLIC_ORIGIN`, or keep the proxy from rewriting `Host`. An old browser that sends no `Sec-Fetch-Site` (Safari before 16.4) is otherwise judged by comparing `Origin` with `Host`, and behind a Host-rewriting proxy that comparison fails for every write the dashboard makes. `X-Forwarded-Host` is believed only from a proxy `TRUST_PROXY` trusts. |

What it does **not** stop: another *program* on the LAN (that is LAN trust, and accounts plus the
key requirement are the answer), and DNS rebinding, where a page's own hostname is re-pointed at
this server.

## Backups and snapshots are secret too

A backup of the data volume is a copy of the refresh token. A VPS snapshot is a copy of the whole
disk, including it.

Wherever this deployment is backed up, the destination must be **either encrypted or excluded**:

- **Encrypted** — the backup tool encrypts client-side before upload (restic, borg, or the
  provider's own at-rest encryption *plus* an access-controlled bucket).
- **Excluded** — the data directory is left out of the backup set entirely. Reasonable here: the
  only thing that cannot be recreated is the presets, and the token can be re-minted by
  reconnecting in a couple of minutes.

Provider snapshots deserve the same decision. If the hosting account can restore a snapshot, then
whoever can sign into the hosting account can read the token — so that account needs the second
factor even if the server itself is locked down.

## If the host is compromised

Suspected compromise of the host means **assume the refresh token is gone**. Three steps, in this
order:

1. **Revoke the token at Google.** Sign in as the channel's account, open
   [myaccount.google.com/permissions](https://myaccount.google.com/permissions), find this app, and
   remove its access. This is the step that actually stops the attacker — it invalidates the token
   wherever it has been copied to. Do it first, before touching the server.
2. **Rotate the OAuth client secret.** Google Cloud Console → *APIs & Services* → *Credentials* →
   the OAuth client → add a new secret and delete the old one. Step 1 kills the token; this kills
   the client that could mint another.
3. **Reconnect.** With the host rebuilt or cleaned, connect the channel again from the dashboard's
   setup screen (or re-run `node packages/server/scripts/get-refresh-token.mjs` for a headless
   deployment) using the new secret.

Then check `audit.log` for what was done while the host was open — it records sign-ins, role
changes, device tokens and credential changes, and it is the only record that survives a restart.
