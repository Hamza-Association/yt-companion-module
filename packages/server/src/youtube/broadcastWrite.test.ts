import { describe, expect, it } from "vitest";
import type { youtube_v3 } from "googleapis";
import { writeBroadcast } from "./broadcastWrite.js";
import type { BroadcastResource } from "../core/resolve.js";

/**
 * A broadcast with every field the app does *not* own populated. The point of the whole
 * module is that all of this survives an edit to one field it does own.
 */
function fullyPopulated(): BroadcastResource {
  return {
    id: "bcast-1",
    etag: "etag-1",
    kind: "youtube#liveBroadcast",
    snippet: {
      title: "Tonight's show",
      description: "The long description nobody wants to retype.",
      scheduledStartTime: "2026-09-01T19:00:00Z",
      thumbnails: { default: { url: "https://x/y.jpg" } },
      channelId: "chan-1",
    },
    status: {
      privacyStatus: "unlisted",
      lifeCycleStatus: "ready",
      recordingStatus: "notRecording",
      selfDeclaredMadeForKids: false,
    },
    contentDetails: {
      boundStreamId: "stream-1",
      monitorStream: { enableMonitorStream: false, broadcastStreamDelayMs: 0 },
      enableDvr: true,
      recordFromStart: true,
      enableAutoStart: true,
      enableAutoStop: false,
      enableClosedCaptions: false,
      latencyPreference: "low",
    },
  };
}

/** Captures what the production code sends to liveBroadcasts.update. */
function recordingYt() {
  const calls: youtube_v3.Params$Resource$Livebroadcasts$Update[] = [];
  const yt = {
    liveBroadcasts: {
      update: async (
        params: youtube_v3.Params$Resource$Livebroadcasts$Update,
      ) => {
        calls.push(params);
        return { data: params.requestBody ?? {} };
      },
    },
  } as unknown as youtube_v3.Youtube;
  return { yt, calls };
}

describe("writeBroadcast", () => {
  it("sends the whole resource back, changing only the edited field", async () => {
    const current = fullyPopulated();
    const next = structuredClone(current);
    next.snippet!.title = "A new title";

    const { yt, calls } = recordingYt();
    await writeBroadcast(yt, current, next);

    expect(calls).toHaveLength(1);
    const body = calls[0].requestBody as BroadcastResource;
    expect(body.snippet?.title).toBe("A new title");
    // Everything else, field for field, exactly as it came off the GET.
    expect({ ...body, snippet: { ...body.snippet, title: undefined } }).toEqual({
      ...current,
      snippet: { ...current.snippet, title: undefined },
    });
  });
});

describe("writeBroadcast — dropped fields", () => {
  it("refuses a body that has lost a field the fetched resource had", async () => {
    const current = fullyPopulated();
    const next = structuredClone(current);
    delete (next.contentDetails as Record<string, unknown>).enableAutoStart;

    const { yt, calls } = recordingYt();
    await expect(writeBroadcast(yt, current, next)).rejects.toThrow(
      /contentDetails\.enableAutoStart/,
    );
    expect(calls).toHaveLength(0);
  });
});

describe("writeBroadcast — monitorStream", () => {
  it("re-sends the fetched monitorStream untouched", async () => {
    const current = fullyPopulated();
    const { yt, calls } = recordingYt();
    await writeBroadcast(yt, current, structuredClone(current));

    const body = calls[0].requestBody as BroadcastResource;
    expect(body.contentDetails?.monitorStream).toEqual({
      enableMonitorStream: false,
      broadcastStreamDelayMs: 0,
    });
  });

  it("supplies YouTube's defaults when the fetched resource carried none", async () => {
    const current = fullyPopulated();
    delete (current.contentDetails as Record<string, unknown>).monitorStream;
    const { yt, calls } = recordingYt();
    await writeBroadcast(yt, current, structuredClone(current));

    const body = calls[0].requestBody as BroadcastResource;
    expect(body.contentDetails?.monitorStream).toEqual({
      enableMonitorStream: true,
      broadcastStreamDelayMs: 0,
    });
  });

  it("refuses a body that dropped a monitorStream the fetched resource had", async () => {
    const current = fullyPopulated();
    const next = structuredClone(current);
    delete (next.contentDetails as Record<string, unknown>).monitorStream;

    const { yt, calls } = recordingYt();
    // Without the guard running first, the defaults would backfill enableMonitorStream: true
    // over a broadcast whose monitoring was deliberately off.
    await expect(writeBroadcast(yt, current, next)).rejects.toThrow(
      /contentDetails\.monitorStream/,
    );
    expect(calls).toHaveLength(0);
  });

  it("supplies the defaults over an explicit null, which YouTube reads as a reset", async () => {
    const current = fullyPopulated();
    delete (current.contentDetails as Record<string, unknown>).monitorStream;
    const next = structuredClone(current);
    (next.contentDetails as Record<string, unknown>).monitorStream = null;

    const { yt, calls } = recordingYt();
    await writeBroadcast(yt, current, next);

    const body = calls[0].requestBody as BroadcastResource;
    expect(body.contentDetails?.monitorStream).toEqual({
      enableMonitorStream: true,
      broadcastStreamDelayMs: 0,
    });
  });
});

describe("writeBroadcast — undefined is a deletion", () => {
  it("refuses a field set to undefined, which JSON drops on the way out", async () => {
    const current = fullyPopulated();
    const next = structuredClone(current);
    (next.contentDetails as Record<string, unknown>).enableAutoStart = undefined;

    const { yt, calls } = recordingYt();
    await expect(writeBroadcast(yt, current, next)).rejects.toThrow(
      /contentDetails\.enableAutoStart/,
    );
    expect(calls).toHaveLength(0);
  });
});

/**
 * `enableLowLatency` is deprecated and superseded by `latencyPreference`. YouTube's reference: if
 * both are set they must match (false = normal, true = low), and ultraLow requires omitting
 * `enableLowLatency`. A GET may carry both, and the read-modify-write resends the GET's whole
 * contentDetails, so an ultraLow broadcast would have every later update (a preset, a privacy
 * toggle, going public once live) refused. Omitted properties on update keep their existing
 * values (liveBroadcasts.update), so leaving the deprecated one out changes nothing it carried that
 * `latencyPreference` does not already say.
 */
describe("writeBroadcast — the deprecated low-latency flag", () => {
  // The shape a GET answers with on a broadcast made with ultraLow, both properties present.
  const ultraLowGet = (): BroadcastResource => {
    const r = fullyPopulated();
    r.contentDetails = { ...r.contentDetails, latencyPreference: "ultraLow", enableLowLatency: true } as BroadcastResource["contentDetails"];
    return r;
  };

  it("leaves enableLowLatency out when latencyPreference is there, and keeps the latency", async () => {
    const current = ultraLowGet();
    const next = structuredClone(current);
    next.status!.privacyStatus = "public";
    const { yt, calls } = recordingYt();
    await writeBroadcast(yt, current, next);
    const details = (calls[0].requestBody as BroadcastResource).contentDetails as Record<string, unknown>;
    expect(details).not.toHaveProperty("enableLowLatency");
    expect(details.latencyPreference).toBe("ultraLow");
    // Everything else in contentDetails still goes back as it came.
    expect(details.boundStreamId).toBe("stream-1");
    expect(details.enableDvr).toBe(true);
  });

  it.each([
    ["low", true],
    ["normal", false],
  ] as const)("leaves it out beside %s too: latencyPreference alone carries the same setting", async (latency, flag) => {
    const current = fullyPopulated();
    current.contentDetails = { ...current.contentDetails, latencyPreference: latency, enableLowLatency: flag } as BroadcastResource["contentDetails"];
    const { yt, calls } = recordingYt();
    await writeBroadcast(yt, current, structuredClone(current));
    const details = (calls[0].requestBody as BroadcastResource).contentDetails as Record<string, unknown>;
    expect(details).not.toHaveProperty("enableLowLatency");
    expect(details.latencyPreference).toBe(latency);
  });

  it("keeps enableLowLatency on a broadcast that has no latencyPreference: it is the only record of the setting", async () => {
    const current = fullyPopulated();
    const details = { ...current.contentDetails } as Record<string, unknown>;
    delete details.latencyPreference;
    details.enableLowLatency = true;
    current.contentDetails = details as BroadcastResource["contentDetails"];
    const { yt, calls } = recordingYt();
    await writeBroadcast(yt, current, structuredClone(current));
    expect(((calls[0].requestBody as BroadcastResource).contentDetails as Record<string, unknown>).enableLowLatency).toBe(true);
  });

  it("still refuses a body that lost any other field", async () => {
    const current = ultraLowGet();
    const next = structuredClone(current);
    delete (next.contentDetails as Record<string, unknown>).enableDvr;
    const { yt, calls } = recordingYt();
    await expect(writeBroadcast(yt, current, next)).rejects.toThrow(/enableDvr/);
    expect(calls).toHaveLength(0);
  });
});
