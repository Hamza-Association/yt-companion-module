/**
 * Test 4: does a go-live on the custom key need YouTube Studio to have been opened?
 *
 * The operator's report: OBS pushes to the channel's custom key, and nothing airs unless someone
 * has opened Studio first. The research says YouTube airs video only on a broadcast bound to the
 * key, and that opening Studio's Stream tab is what creates one. This script measures that, and
 * whether a broadcast this app prepares airs with nobody opening Studio. Throwaway diagnostic,
 * not product code: it touches no app code path.
 *
 *   node scripts/test4-studio-dependency.mjs check
 *       Connects to OBS, finds which YouTube key OBS pushes to (never prints the key), and lists
 *       what is bound to it. Read-only.
 *
 *   node scripts/test4-studio-dependency.mjs round0 [--minutes 3]
 *       The cause. With nothing bound to the key, starts OBS and watches whether anything airs
 *       or whether YouTube creates a broadcast by itself. Stops OBS at the end.
 *
 *   node scripts/test4-studio-dependency.mjs prepare --label r1
 *       Inserts an UNLISTED broadcast the way OBS's own YouTube integration does (auto-start,
 *       auto-stop, monitor stream off) and binds it to the key.
 *
 *   node scripts/test4-studio-dependency.mjs golive --label r1
 *       Starts OBS, records which broadcast airs and how fast, stays live 30 s, stops OBS, and
 *       records whether auto-stop completed ours.
 *
 *   node scripts/test4-studio-dependency.mjs snapshot
 *       Lists every upcoming/active broadcast and marks the ones bound to the key. Read-only.
 *
 *   node scripts/test4-studio-dependency.mjs delete --id <broadcastId>
 *       Deletes one broadcast by explicit id. Only run with the operator's say-so.
 *
 * Safety rules, enforced in code:
 *   - The stream key is compared, never printed or recorded.
 *   - OBS is only started if it is not already streaming, and only stopped by the command that
 *     started it (also on error and Ctrl-C).
 *   - If any broadcast other than this round's own goes liveStarting/live, OBS is stopped at once.
 *   - Never public (operator's hard rule). Ours are inserted unlisted and deleted on the spot if
 *     YouTube says otherwise. Any other broadcast on the key is forced off public before OBS
 *     starts, and OBS does not start if that cannot be confirmed. Anything that appears during a
 *     round is forced off public on sight. Round 0 cuts OBS the moment any new broadcast appears.
 *
 * Reads YT_* and OBS_WS_URL / OBS_WS_PASSWORD from the repo-root .env.
 * Findings append to scripts/test4-findings.json.
 */
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { google } from "googleapis";
import { config as loadEnv } from "dotenv";

loadEnv({ path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true });

const FINDINGS = fileURLToPath(new URL("./test4-findings.json", import.meta.url));
const POLL_MS = 5_000;
// Round 0 is the one round where YouTube, not us, would pick a broadcast's privacy, so it watches
// twice as hard and cuts on first sight of any new broadcast, long before one could air.
const POLL_FAST_MS = 2_000;
const WAIT_FOR_LIVE_S = 180;
const STAY_LIVE_S = 30;
const WAIT_FOR_COMPLETE_S = 180;

const { YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN, OBS_WS_URL, OBS_WS_PASSWORD } = process.env;
if (!YT_CLIENT_ID || !YT_CLIENT_SECRET || !YT_REFRESH_TOKEN) {
  console.error("Missing YT_CLIENT_ID / YT_CLIENT_SECRET / YT_REFRESH_TOKEN in the repo-root .env");
  process.exit(1);
}

const oauth2 = new google.auth.OAuth2(YT_CLIENT_ID, YT_CLIENT_SECRET);
oauth2.setCredentials({ refresh_token: YT_REFRESH_TOKEN });
const yt = google.youtube({ version: "v3", auth: oauth2 });

// ---------------------------------------------------------------------------------------------
// Findings

function readFindings() {
  return existsSync(FINDINGS) ? JSON.parse(readFileSync(FINDINGS, "utf8")) : {};
}

function record(key, value) {
  const all = readFindings();
  all[key] = value;
  writeFileSync(FINDINGS, JSON.stringify(all, null, 2) + "\n");
  console.log(`\n[recorded: ${key} -> ${FINDINGS}]`);
}

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const value = process.argv[i + 1];
  if (value === undefined || value.startsWith("--")) {
    console.error(`--${name} needs a value.`);
    process.exit(1);
  }
  return value;
}

function describeError(err) {
  const data = err?.response?.data?.error;
  return {
    status: err?.response?.status ?? err?.code ?? null,
    reason: data?.errors?.[0]?.reason ?? null,
    message: data?.message ?? err?.message ?? String(err),
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();
const secondsSince = (t0) => Math.round((Date.now() - t0) / 1000);

// ---------------------------------------------------------------------------------------------
// OBS (obs-websocket 5.x, JSON subprotocol: docs/generated/protocol.md in obsproject/obs-websocket)

function sha256b64(s) {
  return createHash("sha256").update(s).digest("base64");
}

async function obsConnect() {
  if (!OBS_WS_URL) {
    console.error("Missing OBS_WS_URL in the repo-root .env (e.g. ws://192.168.1.20:4455)");
    process.exit(1);
  }
  const ws = new WebSocket(OBS_WS_URL, "obswebsocket.json");
  const pending = new Map();
  let seq = 0;

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No answer from OBS at ${OBS_WS_URL} within 10 s`)), 10_000);
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error(`Cannot reach OBS at ${OBS_WS_URL}`));
    });
    ws.addEventListener("close", (e) => {
      clearTimeout(timer);
      // 4009 = authentication failed (wrong OBS_WS_PASSWORD).
      reject(new Error(`OBS closed the connection: ${e.code} ${e.reason || ""}`.trim()));
      for (const p of pending.values()) p.reject(new Error("OBS connection closed"));
      pending.clear();
    });
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.op === 0) {
        const d = { rpcVersion: 1, eventSubscriptions: 0 };
        const auth = msg.d.authentication;
        if (auth) d.authentication = sha256b64(sha256b64((OBS_WS_PASSWORD ?? "") + auth.salt) + auth.challenge);
        ws.send(JSON.stringify({ op: 1, d }));
      } else if (msg.op === 2) {
        clearTimeout(timer);
        resolve();
      } else if (msg.op === 7) {
        const p = pending.get(msg.d.requestId);
        if (!p) return;
        pending.delete(msg.d.requestId);
        const st = msg.d.requestStatus;
        if (st.result) p.resolve(msg.d.responseData ?? {});
        else p.reject(new Error(`OBS ${msg.d.requestType} failed: ${st.code} ${st.comment ?? ""}`.trim()));
      }
    });
  });

  return {
    call(requestType, requestData) {
      const requestId = `t4-${++seq}`;
      return new Promise((resolve, reject) => {
        pending.set(requestId, { resolve, reject });
        ws.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }));
      });
    },
    close() {
      ws.close();
    },
  };
}

/**
 * Starts OBS streaming and guarantees it is stopped again by this process — on success, on any
 * thrown error and on Ctrl-C. Refuses outright if OBS is already streaming: that stream is not
 * ours to start or stop.
 */
async function withObsStreaming(obs, body) {
  const before = await obs.call("GetStreamStatus");
  if (before.outputActive) {
    throw new Error("OBS is already streaming. Not touching it. Stop it yourself, then re-run.");
  }
  let started = false;
  let stopped = false;
  const stop = async (why) => {
    if (!started || stopped) return;
    stopped = true;
    console.log(`${now()}  OBS: StopStream (${why})`);
    try {
      await obs.call("StopStream");
    } catch (err) {
      console.error(`${now()}  OBS StopStream failed: ${err.message}. STOP OBS BY HAND.`);
    }
  };
  const onSigint = async () => {
    await stop("Ctrl-C");
    process.exit(130);
  };
  process.once("SIGINT", onSigint);
  try {
    console.log(`${now()}  OBS: StartStream`);
    await obs.call("StartStream");
    started = true;
    return await body({ stop, startedAt: Date.now() });
  } finally {
    await stop("end of round");
    process.off("SIGINT", onSigint);
  }
}

// ---------------------------------------------------------------------------------------------
// YouTube reads

const B_PART = ["id", "snippet", "status", "contentDetails"];

/** Every upcoming and active broadcast, paged. broadcastType "all" so Studio's own kinds show too. */
async function listOpenBroadcasts() {
  const byId = new Map();
  for (const broadcastStatus of ["upcoming", "active"]) {
    let pageToken;
    let pages = 0;
    do {
      const res = await yt.liveBroadcasts.list({
        part: B_PART,
        broadcastStatus,
        broadcastType: "all",
        maxResults: 50,
        pageToken,
      });
      for (const b of res.data.items ?? []) byId.set(b.id, b);
      pageToken = res.data.nextPageToken ?? undefined;
    } while (pageToken && ++pages < 4);
  }
  return byId;
}

async function getBroadcast(id) {
  const res = await yt.liveBroadcasts.list({ part: B_PART, id: [id] });
  return res.data.items?.[0] ?? null;
}

async function getStream(id) {
  const res = await yt.liveStreams.list({ part: ["id", "snippet", "status"], id: [id] });
  const s = res.data.items?.[0];
  return { streamStatus: s?.status?.streamStatus ?? null, health: s?.status?.healthStatus?.status ?? null };
}

function summarize(b, streamId) {
  return {
    id: b.id,
    title: b.snippet?.title ?? null,
    lifeCycleStatus: b.status?.lifeCycleStatus ?? null,
    privacy: b.status?.privacyStatus ?? null,
    boundToOurKey: b.contentDetails?.boundStreamId === streamId,
    boundStreamId: b.contentDetails?.boundStreamId ?? null,
    enableAutoStart: b.contentDetails?.enableAutoStart ?? null,
    isDefaultBroadcast: b.snippet?.isDefaultBroadcast ?? null,
    publishedAt: b.snippet?.publishedAt ?? null,
    actualStartTime: b.snippet?.actualStartTime ?? null,
  };
}

const ON_AIR = new Set(["liveStarting", "live"]);
const NOT_PUBLIC = new Set(["unlisted", "private"]);

/**
 * Never public (operator's hard rule). Any broadcast this script did not create — one Studio or
 * YouTube made — is switched to private if it is public. Only the `status` part is written, from
 * a fresh read: `liveBroadcasts.update` is a PUT, and naming only `status` leaves snippet and
 * contentDetails untouched.
 */
async function ensureNotPublic(id, why) {
  const b = await getBroadcast(id);
  if (!b) return { id, ok: false, error: "not found" };
  const was = b.status?.privacyStatus ?? null;
  if (NOT_PUBLIC.has(was)) return { id, ok: true, was, changed: false };
  try {
    await yt.liveBroadcasts.update({
      part: ["id", "status"],
      requestBody: { id, status: { ...b.status, privacyStatus: "private" } },
    });
  } catch (err) {
    console.error(`${now()}  FAILED to make ${id} private (${why}): ${JSON.stringify(describeError(err))}`);
    return { id, ok: false, was, error: describeError(err) };
  }
  const nowIs = (await getBroadcast(id))?.status?.privacyStatus ?? null;
  const ok = nowIs === "private";
  console.log(`${now()}  ${ok ? "MADE PRIVATE" : "STILL NOT PRIVATE"}: ${id} was ${was} (${why})`);
  return { id, ok, was, now: nowIs, changed: true };
}

function requireStreamId() {
  const id = readFindings().check?.streamId;
  if (!id) {
    console.error("Run `check` first: it works out which YouTube key OBS is pushing to.");
    process.exit(1);
  }
  return id;
}

/**
 * One poll of everything that matters, printing only what changed since the last poll.
 * Returns the summaries so the caller can apply its stop rules.
 */
function makePoller(streamId, oursId, timeline) {
  const lastSeen = new Map();
  let lastStream = "";
  return async function poll(t0) {
    const at = now();
    const t = secondsSince(t0);
    const stream = await getStream(streamId);
    const streamLine = `${stream.streamStatus}/${stream.health}`;
    if (streamLine !== lastStream) {
      lastStream = streamLine;
      timeline.push({ at, t, stream });
      console.log(`${at}  +${t}s  KEY  ${streamLine}`);
    }
    const open = await listOpenBroadcasts();
    if (oursId && !open.has(oursId)) {
      const b = await getBroadcast(oursId);
      if (b) open.set(b.id, b);
    }
    const all = [...open.values()].map((b) => summarize(b, streamId));
    for (const s of all) {
      const key = `${s.lifeCycleStatus}|${s.title}|${s.boundStreamId}`;
      if (lastSeen.get(s.id) === key) continue;
      lastSeen.set(s.id, key);
      const ours = s.id === oursId;
      timeline.push({ at, t, ours, ...s });
      console.log(
        `${at}  +${t}s  ${ours ? "OURS" : "    "} ${s.id}  ${s.lifeCycleStatus}` +
          `${s.boundToOurKey ? "  [on our key]" : ""}  ${JSON.stringify(s.title)}`,
      );
    }
    return { stream, all };
  };
}

// ---------------------------------------------------------------------------------------------
// Commands

async function cmdCheck() {
  const ch = (await yt.channels.list({ part: ["snippet"], mine: true })).data.items?.[0];
  console.log(`Channel: ${ch?.snippet?.title ?? "(none)"}`);

  const obs = await obsConnect();
  try {
    const version = await obs.call("GetVersion");
    console.log(`OBS ${version.obsVersion}, obs-websocket ${version.obsWebSocketVersion}`);
    const svc = await obs.call("GetStreamServiceSettings");
    const status = await obs.call("GetStreamStatus");
    const obsKey = svc.streamServiceSettings?.key ?? "";
    const server = svc.streamServiceSettings?.server ?? svc.streamServiceSettings?.service ?? "?";
    console.log(`OBS destination: ${svc.streamServiceType} ${server}  (key ${obsKey ? "set" : "EMPTY"})`);
    console.log(`OBS streaming right now: ${status.outputActive}`);

    const streams = (
      await yt.liveStreams.list({ part: ["id", "snippet", "cdn", "status"], mine: true, maxResults: 50 })
    ).data.items ?? [];
    const match = streams.find((s) => s.cdn?.ingestionInfo?.streamName === obsKey);
    console.log(`\nYouTube keys on the channel: ${streams.length}`);
    for (const s of streams) {
      console.log(
        `  ${s === match ? "OBS ->" : "      "} ${s.id}  ${JSON.stringify(s.snippet?.title)}` +
          `  reusable=${s.contentDetails?.isReusable ?? "?"}  status=${s.status?.streamStatus}`,
      );
    }
    if (!match) {
      console.error("\nOBS's key matches none of this channel's YouTube keys. Stop here: wrong key or wrong channel.");
      process.exit(2);
    }

    const open = await listOpenBroadcasts();
    const all = [...open.values()].map((b) => summarize(b, match.id));
    const bound = all.filter((s) => s.boundToOurKey);
    console.log(`\nOpen broadcasts on the channel: ${all.length}. Bound to OBS's key: ${bound.length}.`);
    for (const s of bound) {
      console.log(`  ${s.id}  ${s.lifeCycleStatus}  autoStart=${s.enableAutoStart}  ${JSON.stringify(s.title)}`);
    }
    record("check", {
      at: now(),
      obsVersion: version.obsVersion,
      obsServiceType: svc.streamServiceType,
      obsServer: server,
      obsAlreadyStreaming: status.outputActive,
      streamId: match.id,
      streamTitle: match.snippet?.title ?? null,
      streamIsDefault: match.snippet?.isDefaultStream ?? null,
      streamStatus: match.status?.streamStatus ?? null,
      openBroadcasts: all.length,
      boundToKey: bound,
    });
  } finally {
    obs.close();
  }
}

async function cmdRound0() {
  const streamId = requireStreamId();
  const minutes = Number(arg("minutes", "3"));
  const before = [...(await listOpenBroadcasts()).values()].map((b) => summarize(b, streamId));
  const bound = before.filter((s) => s.boundToOurKey);
  if (bound.length > 0 && !process.argv.includes("--force")) {
    console.error("Round 0 needs NOTHING bound to the key, and these are:");
    for (const s of bound) console.error(`  ${s.id}  ${s.lifeCycleStatus}  ${JSON.stringify(s.title)}`);
    console.error("That already answers part of the question: something (Studio?) created them. Stop and report.");
    process.exit(2);
  }
  const beforeIds = new Set(before.map((s) => s.id));
  console.log(`Nothing bound to the key. ${before.length} other open broadcast(s) on the channel.`);
  console.log(`Starting OBS for ${minutes} min. Expect: key goes active, nothing airs, no new broadcast.\n`);

  const timeline = [];
  const poll = makePoller(streamId, null, timeline);
  const obs = await obsConnect();
  const outcome = {
    keyWentActive: false,
    newBroadcasts: [],
    somethingAired: null,
    cutShort: false,
    madePrivate: [],
  };
  try {
    await withObsStreaming(obs, async ({ stop, startedAt }) => {
      while (Date.now() - startedAt < minutes * 60_000) {
        await sleep(POLL_FAST_MS);
        let snap;
        try {
          snap = await poll(startedAt);
        } catch (err) {
          console.error(`${now()}  POLL ERROR ${JSON.stringify(describeError(err))}`);
          continue;
        }
        if (snap.stream.streamStatus === "active") outcome.keyWentActive = true;
        // Anything new, or anything that turns up on our key, ends the round on first sight: a
        // broadcast YouTube makes carries Studio's saved privacy, which we cannot see. Cut OBS
        // (no video, nothing can air) and force it private, both at once.
        const fresh = snap.all.filter((s) => !beforeIds.has(s.id) || s.boundToOurKey);
        if (fresh.length > 0) {
          outcome.cutShort = true;
          for (const s of fresh) outcome.newBroadcasts.push({ ...s, appearedAfterS: secondsSince(startedAt) });
          const aired = fresh.find((s) => ON_AIR.has(s.lifeCycleStatus));
          if (aired) outcome.somethingAired = aired;
          console.log(`\n*** A broadcast appeared (${fresh.map((s) => s.id).join(", ")}): cutting OBS and forcing private.`);
          const [, ...privacy] = await Promise.all([
            stop("safety: a broadcast appeared in round 0"),
            ...fresh.map((s) => ensureNotPublic(s.id, "appeared in round 0")),
          ]);
          outcome.madePrivate = privacy;
          break;
        }
      }
    });
  } finally {
    obs.close();
  }
  console.log(`\nKey went active: ${outcome.keyWentActive}`);
  console.log(`New broadcasts YouTube created: ${outcome.newBroadcasts.length}`);
  console.log(`Something aired: ${outcome.somethingAired ? outcome.somethingAired.id : "no"}`);
  record("round0", { at: now(), streamId, minutes, ...outcome, timeline });
}

async function cmdPrepare() {
  const streamId = requireStreamId();
  const label = arg("label");
  if (!label) {
    console.error("Usage: prepare --label r1");
    process.exit(1);
  }
  const title = `TEST 4 ${label} — app-prepared ${now().slice(0, 16)}`;
  // Mirrors OBS's own InsertBroadcast: auto-start, auto-stop, monitor stream off.
  const res = await yt.liveBroadcasts.insert({
    part: ["snippet", "status", "contentDetails"],
    requestBody: {
      snippet: {
        title,
        description: "Test 4: does a go-live on the custom key need YouTube Studio? Unlisted test.",
        scheduledStartTime: new Date(Date.now() + 5 * 60_000).toISOString(),
      },
      status: { privacyStatus: "unlisted", selfDeclaredMadeForKids: false },
      contentDetails: {
        enableAutoStart: true,
        enableAutoStop: true,
        monitorStream: { enableMonitorStream: false },
      },
    },
  });
  const id = res.data.id;
  if (res.data.status?.privacyStatus !== "unlisted") {
    await yt.liveBroadcasts.delete({ id });
    console.error(`YouTube created ${id} as ${res.data.status?.privacyStatus}, not unlisted. Deleted it. Stopping.`);
    process.exit(2);
  }
  console.log(`Inserted ${id} (unlisted)  ${JSON.stringify(title)}`);
  await yt.liveBroadcasts.bind({ part: ["id", "contentDetails"], id, streamId });
  const raw = await getBroadcast(id);
  const after = summarize(raw, streamId);
  console.log(
    `Bound: ${after.boundToOurKey}  life=${after.lifeCycleStatus}  autoStart=${after.enableAutoStart}` +
      `  autoStop=${raw?.contentDetails?.enableAutoStop}  monitor=${raw?.contentDetails?.monitorStream?.enableMonitorStream}`,
  );
  const all = readFindings();
  all.prepared = { ...(all.prepared ?? {}), [label]: { at: now(), broadcastId: id, title, ...after } };
  writeFileSync(FINDINGS, JSON.stringify(all, null, 2) + "\n");
  console.log(`\n[recorded: prepared.${label}]  Watch URL: https://www.youtube.com/watch?v=${id}`);
}

async function cmdGolive() {
  const streamId = requireStreamId();
  const label = arg("label");
  const ours = readFindings().prepared?.[label]?.broadcastId;
  if (!ours) {
    console.error(`No prepared broadcast for --label ${label}. Run prepare --label ${label} first.`);
    process.exit(1);
  }
  // Privacy gate, before OBS is touched: ours must be unlisted/private, and every other broadcast
  // on the key (one Studio made, say) is forced off public. Any failure here means OBS never starts.
  const oursNow = await getBroadcast(ours);
  if (!NOT_PUBLIC.has(oursNow?.status?.privacyStatus)) {
    console.error(`Ours (${ours}) is ${oursNow?.status?.privacyStatus ?? "missing"}. Not going live.`);
    process.exit(2);
  }
  const before = [...(await listOpenBroadcasts()).values()].map((b) => summarize(b, streamId));
  const rivals = before.filter((s) => s.boundToOurKey && s.id !== ours);
  console.log(`Ours: ${ours} (${oursNow.status.privacyStatus}). Other broadcasts bound to the key: ${rivals.length}.`);
  const privacyGate = [];
  for (const s of rivals) {
    console.log(`  rival ${s.id}  ${s.lifeCycleStatus}  ${s.privacy}  autoStart=${s.enableAutoStart}  ${JSON.stringify(s.title)}`);
    privacyGate.push(await ensureNotPublic(s.id, "rival on our key, before go-live"));
  }
  if (privacyGate.some((p) => !p.ok)) {
    console.error("A rival on the key could not be confirmed unlisted/private. Not starting OBS.");
    record(`golive_${label}`, { at: now(), streamId, ours, aborted: "privacy gate", privacyGate });
    process.exit(2);
  }
  console.log("");

  const timeline = [];
  const poll = makePoller(streamId, ours, timeline);
  const obs = await obsConnect();
  const knownIds = new Set(before.map((b) => b.id));
  const outcome = {
    rivalsBefore: rivals,
    privacyGate,
    appearedDuringRound: [],
    oursLiveAfterS: null,
    oursTitleOnAir: null,
    otherAired: null,
    oursCompletedAfterStopS: null,
  };
  try {
    await withObsStreaming(obs, async ({ stop, startedAt }) => {
      let liveAt = null;
      while (secondsSince(startedAt) < WAIT_FOR_LIVE_S + STAY_LIVE_S) {
        await sleep(POLL_MS);
        let snap;
        try {
          snap = await poll(startedAt);
        } catch (err) {
          console.error(`${now()}  POLL ERROR ${JSON.stringify(describeError(err))}`);
          continue;
        }
        // A broadcast that turns up mid-round is forced off public straight away.
        for (const s of snap.all) {
          if (knownIds.has(s.id)) continue;
          knownIds.add(s.id);
          outcome.appearedDuringRound.push({
            ...s,
            appearedAfterS: secondsSince(startedAt),
            privacy: await ensureNotPublic(s.id, "appeared during go-live"),
          });
        }
        const other = snap.all.find((s) => s.id !== ours && ON_AIR.has(s.lifeCycleStatus) && (s.boundToOurKey || !before.some((b) => b.id === s.id)));
        if (other) {
          outcome.otherAired = other;
          console.log(`\n*** NOT ours: ${other.id} went ${other.lifeCycleStatus}. Cutting OBS now (safety).`);
          await Promise.all([stop("safety: another broadcast aired"), ensureNotPublic(other.id, "aired instead of ours")]);
          return;
        }
        const mine = snap.all.find((s) => s.id === ours);
        if (!liveAt && mine?.lifeCycleStatus === "live") {
          liveAt = Date.now();
          outcome.oursLiveAfterS = secondsSince(startedAt);
          outcome.oursTitleOnAir = mine.title;
          console.log(`\n*** OURS IS LIVE after ${outcome.oursLiveAfterS}s, title ${JSON.stringify(mine.title)}. Staying live ${STAY_LIVE_S}s.\n`);
        }
        if (liveAt && Date.now() - liveAt >= STAY_LIVE_S * 1000) break;
        if (!liveAt && secondsSince(startedAt) >= WAIT_FOR_LIVE_S) {
          console.log(`\n*** Ours did not go live within ${WAIT_FOR_LIVE_S}s.`);
          break;
        }
      }
    });

    if (outcome.oursLiveAfterS !== null) {
      const stoppedAt = Date.now();
      console.log("\nOBS stopped. Waiting for auto-stop to complete ours...");
      while (secondsSince(stoppedAt) < WAIT_FOR_COMPLETE_S) {
        await sleep(POLL_MS);
        try {
          const snap = await poll(stoppedAt);
          if (snap.all.find((s) => s.id === ours)?.lifeCycleStatus === "complete") {
            outcome.oursCompletedAfterStopS = secondsSince(stoppedAt);
            break;
          }
        } catch (err) {
          console.error(`${now()}  POLL ERROR ${JSON.stringify(describeError(err))}`);
        }
      }
    }
  } finally {
    obs.close();
  }
  console.log(`\nOurs live after: ${outcome.oursLiveAfterS ?? "never"} s`);
  console.log(`Another broadcast aired: ${outcome.otherAired ? outcome.otherAired.id : "no"}`);
  console.log(`Auto-stop completed ours after: ${outcome.oursCompletedAfterStopS ?? "not observed"} s`);
  record(`golive_${label}`, { at: now(), streamId, ours, ...outcome, timeline });
}

async function cmdSnapshot() {
  const streamId = requireStreamId();
  const all = [...(await listOpenBroadcasts()).values()].map((b) => summarize(b, streamId));
  const bound = all.filter((s) => s.boundToOurKey);
  console.log(`Open broadcasts: ${all.length}. Bound to OBS's key: ${bound.length}.`);
  for (const s of all) {
    console.log(
      `  ${s.boundToOurKey ? "KEY" : "   "} ${s.id}  ${s.lifeCycleStatus}  ${s.privacy}  autoStart=${s.enableAutoStart}` +
        `  default=${s.isDefaultBroadcast}  published=${s.publishedAt}  ${JSON.stringify(s.title)}`,
    );
  }
  const label = arg("label", `snapshot_${now()}`);
  record(label.startsWith("snapshot") ? label : `snapshot_${label}`, { at: now(), streamId, all });
}

async function cmdDelete() {
  const id = arg("id");
  if (!id) {
    console.error("Usage: delete --id <broadcastId>");
    process.exit(1);
  }
  const b = await getBroadcast(id);
  if (!b) {
    console.error(`No broadcast ${id} on this channel.`);
    process.exit(1);
  }
  if (ON_AIR.has(b.status?.lifeCycleStatus)) {
    console.error(`${id} is ${b.status.lifeCycleStatus}. Not deleting a broadcast that is on air.`);
    process.exit(2);
  }
  await yt.liveBroadcasts.delete({ id });
  console.log(`Deleted ${id}  (${b.status?.lifeCycleStatus})  ${JSON.stringify(b.snippet?.title)}`);
  const all = readFindings();
  all.deleted = [...(all.deleted ?? []), { at: now(), id, title: b.snippet?.title, lifeCycleStatus: b.status?.lifeCycleStatus }];
  writeFileSync(FINDINGS, JSON.stringify(all, null, 2) + "\n");
}

async function cmdPrivate() {
  const id = arg("id");
  if (!id) {
    console.error("Usage: private --id <broadcastId>");
    process.exit(1);
  }
  const result = await ensureNotPublic(id, "operator rule: never public");
  console.log(JSON.stringify(result));
  const all = readFindings();
  all.madePrivate = [...(all.madePrivate ?? []), { at: now(), ...result }];
  writeFileSync(FINDINGS, JSON.stringify(all, null, 2) + "\n");
  if (!result.ok) process.exit(2);
}

const commands = {
  private: cmdPrivate,
  check: cmdCheck,
  round0: cmdRound0,
  prepare: cmdPrepare,
  golive: cmdGolive,
  snapshot: cmdSnapshot,
  delete: cmdDelete,
};
const cmd = commands[process.argv[2]];
if (!cmd) {
  console.error(`Usage: node scripts/test4-studio-dependency.mjs <${Object.keys(commands).join("|")}>`);
  process.exit(1);
}
try {
  await cmd();
  process.exit(0);
} catch (err) {
  console.error("FAILED:", JSON.stringify(describeError(err), null, 2));
  process.exit(1);
}
