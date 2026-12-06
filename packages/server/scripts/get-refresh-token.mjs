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

const server = http.createServer(async (req, res) => {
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
    server.close();
  }
});

// Loopback only: the redirect comes from a browser on this machine, never from the network.
server.listen(PORT, "127.0.0.1", () => {
  console.log("Open this URL in your browser (must be the channel's Google account):\n");
  console.log(authUrl + "\n");
});
