/**
 * One-off helper to obtain a YouTube OAuth refresh token.
 *
 * Prereqs (Google Cloud Console):
 *   1. OAuth client (Web application) with this Authorized redirect URI:
 *        http://localhost:53682/oauth2callback
 *   2. "YouTube Data API v3" enabled.
 *
 * Run:  node scripts/get-refresh-token.mjs
 * Reads YT_CLIENT_ID / YT_CLIENT_SECRET from .env, opens the consent URL, catches
 * the redirect on localhost, and prints YT_REFRESH_TOKEN for your .env.
 */
import { randomBytes } from "node:crypto";
import http from "node:http";
import { google } from "googleapis";
import { config as loadEnv } from "dotenv";

loadEnv();

const PORT = 53682;
const REDIRECT = `http://localhost:${PORT}/oauth2callback`;
const SCOPES = ["https://www.googleapis.com/auth/youtube"];

const clientId = process.env.YT_CLIENT_ID;
const clientSecret = process.env.YT_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  console.error("Missing YT_CLIENT_ID / YT_CLIENT_SECRET in .env");
  process.exit(1);
}

const oauth2 = new google.auth.OAuth2(clientId, clientSecret, REDIRECT);

// A nonce that must come back on the redirect, so a request from anywhere else cannot hand this
// script an authorization code for a different channel (same check as src/youtube/oauthFlow.ts).
const state = randomBytes(24).toString("hex");

const authUrl = oauth2.generateAuthUrl({
  access_type: "offline", // ask for a refresh token
  prompt: "consent", // force it even if previously granted
  scope: SCOPES,
  state,
});

/** Every listener the redirect may land on: 127.0.0.1, and ::1 where the host has it. */
const servers = [];
const closeAll = () => {
  for (const s of servers) s.close();
};

/** Set once a code is being redeemed: a reloaded tab must not redeem the same code twice. */
let exchanging = false;

const onRequest = async (req, res) => {
  if (!req.url?.startsWith("/oauth2callback")) {
    res.writeHead(404).end();
    return;
  }
  const params = new URL(req.url, REDIRECT).searchParams;
  if (params.get("state") !== state) {
    res.writeHead(400).end("This sign-in link was not issued by this script. Open the URL it printed.");
    return;
  }
  const code = params.get("code");
  if (!code) {
    res.writeHead(400).end("No code in callback.");
    return;
  }
  // Same guard as src/youtube/oauthFlow.ts: one exchange only.
  if (exchanging) {
    res.writeHead(409).end("This sign-in is already being completed. Check the terminal.");
    return;
  }
  exchanging = true;
  try {
    const { tokens } = await oauth2.getToken(code);
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("Done. You can close this tab and return to the terminal.");
    console.log("\n=== Add this to your .env ===");
    console.log(`YT_REFRESH_TOKEN=${tokens.refresh_token ?? "(none returned — see note)"}`);
    if (!tokens.refresh_token) {
      console.log(
        "\nNo refresh_token returned. Revoke the app's access at " +
          "https://myaccount.google.com/permissions and run this again.",
      );
    }
  } catch (err) {
    res.writeHead(500).end("Token exchange failed. Check the terminal.");
    console.error(err);
  } finally {
    closeAll();
  }
};

const printUrl = () => {
  console.log("Open this URL in your browser (must be the channel's Google account):\n");
  console.log(authUrl + "\n");
};

const portBusy = (err) => {
  console.error(
    err.code === "EADDRINUSE"
      ? `Port ${PORT} is in use (is the app's own Connect still waiting?). Close it and run this again.`
      : `Could not listen on port ${PORT}: ${err.message}`,
  );
  closeAll();
  process.exitCode = 1;
};

/**
 * A listener that was up and then failed: not a port it could not take. IPv4 is the one the
 * redirect must reach, so losing it ends the run; losing ::1 leaves IPv4 to carry on, as the app's
 * own catcher does.
 */
const stoppedWhileRunning = (family) => (err) => {
  if (family === "IPv6") {
    console.error(`The IPv6 sign-in listener stopped (${err.message}); carrying on with IPv4.`);
    return;
  }
  console.error(`The sign-in listener stopped: ${err.message}. Run this again.`);
  closeAll();
  process.exitCode = 1;
};

// Loopback only: the redirect comes from a browser on this machine, never from the network. Both
// families, as in src/youtube/oauthFlow.ts: the redirect URI says `localhost`, which a browser may
// resolve to ::1, and a code sent there with nothing listening is lost.
const v4 = http.createServer(onRequest);
v4.on("error", portBusy);
v4.listen(PORT, "127.0.0.1", () => {
  servers.push(v4);
  v4.removeListener("error", portBusy);
  v4.on("error", stoppedWhileRunning("IPv4"));
  const v6 = http.createServer(onRequest);
  v6.on("error", (err) => {
    // Only the port taken on ::1 is fatal: whatever holds it would swallow a redirect to
    // localhost that resolved there. Any other refusal (no IPv6, or EACCES / EPERM / EINVAL on a
    // sandboxed or Windows host) means nothing listens on ::1, and IPv4 alone will do.
    if (err.code === "EADDRINUSE") portBusy(err);
    else printUrl();
  });
  v6.listen(PORT, "::1", () => {
    servers.push(v6);
    // From here on an error on ::1 is not a listen refusal, and must not print the URL again.
    v6.removeAllListeners("error");
    v6.on("error", stoppedWhileRunning("IPv6"));
    printUrl();
  });
});
