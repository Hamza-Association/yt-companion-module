import { describe, expect, it, vi } from "vitest";
import type { youtube_v3 } from "googleapis";
import { AppError } from "../core/errors.js";
import { STREAM_TAB_WARNING, STREAM_TAB_WARNING_RIDING } from "@app/shared";
import { buildInsertBody, isLatencyRefusal, prepareBroadcast, watchUrlFor, type PrepareInput } from "./prepare.js";

const INPUT: PrepareInput = {
  title: "Friday night",
  description: "Doors at 7",
  privacyStatus: "unlisted",
  scheduledStartTime: "2026-09-04T18:00:00.000Z",
  streamId: "stream-9",
  categoryId: null,
  presetId: null,
};

/**
 * A fake client that records what each call was asked to do. `liveStreams.insert` is present and
 * always throws: creating a key would mean re-pasting it into OBS, so a test that never notices
 * the call is worse than no test.
 */
function fakeYt(over: {
  insert?: (params: unknown) => unknown;
  bind?: (params: unknown) => unknown;
} = {}) {
  const calls: Array<{ method: string; params: any }> = [];
  const yt = {
    liveBroadcasts: {
      insert: vi.fn(async (params: any) => {
        calls.push({ method: "liveBroadcasts.insert", params });
        if (over.insert) return over.insert(params);
        return { data: { id: "new-1", ...(params.requestBody ?? {}) } };
      }),
      bind: vi.fn(async (params: any) => {
        calls.push({ method: "liveBroadcasts.bind", params });
        if (over.bind) return over.bind(params);
        return { data: { id: params.id, contentDetails: { boundStreamId: params.streamId } } };
      }),
    },
    liveStreams: {
      insert: vi.fn(async () => {
        throw new Error("liveStreams.insert must never be called — OBS already holds a key");
      }),
    },
    videos: {
      list: vi.fn(async () => ({ data: { items: [{ snippet: { title: "Friday night" } }] } })),
      update: vi.fn(async (params: any) => {
        calls.push({ method: "videos.update", params });
        return { data: {} };
      }),
    },
  };
  return { yt: yt as unknown as youtube_v3.Youtube, spy: yt, calls };
}

/** googleapis' shape for the refusal an ineligible channel gets from insert. */
function refusal(reason: string) {
  return Object.assign(new Error(`Forbidden: ${reason}`), {
    response: { status: 403, data: { error: { errors: [{ reason }] } } },
  });
}

describe("buildInsertBody", () => {
  it("carries the operator's metadata into the insert itself, not a later patch", () => {
    const body = buildInsertBody(INPUT);
    expect(body.snippet).toMatchObject({
      title: "Friday night",
      description: "Doors at 7",
      scheduledStartTime: "2026-09-04T18:00:00.000Z",
    });
    expect(body.status?.privacyStatus).toBe("unlisted");
  });

  it("sets auto-start and auto-stop, so the encoder alone puts the show on air", () => {
    const body = buildInsertBody(INPUT);
    expect(body.contentDetails?.enableAutoStart).toBe(true);
    expect(body.contentDetails?.enableAutoStop).toBe(true);
  });

  it("declares the broadcast not made for kids, which YouTube requires at insert", () => {
    expect(buildInsertBody(INPUT).status?.selfDeclaredMadeForKids).toBe(false);
  });

  it("turns the monitor stream off, as OBS's own integration and Test 4's airing broadcasts did", () => {
    expect(buildInsertBody(INPUT).contentDetails?.monitorStream).toEqual({
      enableMonitorStream: false,
    });
  });

  it("carries the category in the insert, so it is right from the first frame", () => {
    const body = buildInsertBody({ ...INPUT, categoryId: "27" });
    expect((body.snippet as { categoryId?: string }).categoryId).toBe("27");
  });

  it("leaves the category out when none was resolved, so YouTube's own default applies", () => {
    expect(buildInsertBody(INPUT).snippet).not.toHaveProperty("categoryId");
  });
});

describe("the latency for new broadcasts", () => {
  it("sends no latency when Settings names none, so YouTube's own default applies", () => {
    expect(buildInsertBody(INPUT).contentDetails).not.toHaveProperty("latencyPreference");
    expect(buildInsertBody({ ...INPUT, latencyPreference: null }).contentDetails).not.toHaveProperty("latencyPreference");
  });

  it.each(["normal", "low", "ultraLow"] as const)("asks for %s at insert, beside the fixed auto-start pair", (latency) => {
    const details = buildInsertBody({ ...INPUT, latencyPreference: latency }).contentDetails;
    expect(details?.latencyPreference).toBe(latency);
    expect(details).toMatchObject({ enableAutoStart: true, enableAutoStop: true, monitorStream: { enableMonitorStream: false } });
  });

  it("reads YouTube's documented refusal as a latency refusal, and nothing else as one", () => {
    const refused = (reason: string) =>
      Object.assign(new Error("Bad request"), { response: { status: 400, data: { error: { errors: [{ reason }] } } } });
    expect(isLatencyRefusal(refused("invalidLatencyPreferenceOptions"))).toBe(true);
    expect(isLatencyRefusal(refused("invalidScheduledStartTime"))).toBe(false);
    expect(isLatencyRefusal(refused("invalidCategoryId"))).toBe(false);
  });

  // A server fault is not YouTube refusing the setting: retrying without the latency would drop
  // the operator's choice for nothing (review of #114). Only a 4xx is a refusal of the request.
  it("never reads a server fault as a latency refusal, whatever it says", () => {
    const fault = (status: number, reason = "invalidLatencyPreferenceOptions") =>
      Object.assign(new Error("Backend latency too high"), { response: { status, data: { error: { errors: [{ reason }] } } } });
    expect(isLatencyRefusal(fault(500))).toBe(false);
    expect(isLatencyRefusal(fault(503, "backendError"))).toBe(false);
    expect(isLatencyRefusal(fault(400, "badRequest"))).toBe(true);
    expect(isLatencyRefusal(Object.assign(new Error("latency"), { code: "ECONNRESET" }))).toBe(false);
  });

  it("does not retry the insert on a server fault, so nothing is dropped and the fault is said", async () => {
    let inserts = 0;
    const { yt } = fakeYt({
      insert: () => {
        inserts += 1;
        throw Object.assign(new Error("Backend Error"), { response: { status: 503, data: { error: { errors: [{ reason: "backendError" }] } } } });
      },
    });
    await expect(prepareBroadcast(yt, { ...INPUT, latencyPreference: "low" }, { now: "2026-09-03T10:00:00.000Z" })).rejects.toBeTruthy();
    expect(inserts).toBe(1);
  });

  it("makes the broadcast without the latency when YouTube refuses it, and says so", async () => {
    const inserts: Array<Record<string, unknown>> = [];
    const { yt } = fakeYt({
      insert: (params: any) => {
        inserts.push(params.requestBody.contentDetails);
        if (params.requestBody.contentDetails.latencyPreference) {
          throw Object.assign(new Error("Not all settings are supported with the chosen latency preference."), {
            response: { status: 400, data: { error: { errors: [{ reason: "invalidLatencyPreferenceOptions" }] } } },
          });
        }
        return { data: { id: "new-1", ...params.requestBody } };
      },
    });
    const result = await prepareBroadcast(yt, { ...INPUT, latencyPreference: "ultraLow" }, { now: "2026-09-03T10:00:00.000Z" });
    // A refused insert created nothing, so one retry cannot make a duplicate.
    expect(inserts).toHaveLength(2);
    expect(inserts[1]).not.toHaveProperty("latencyPreference");
    expect(result.broadcast.streamId).toBe("stream-9");
    // Information, not a half-made preparation: the broadcast is whole, so `warning` stays empty
    // and the module does not report PREPARE_INCOMPLETE (review of #114).
    expect(result.notice).toMatch(/would not take the latency set in Settings \(Ultra-low\)/);
    expect(result.warning).toBeNull();
    expect(result.quotaUnits).toBe(3);
  });

  it("keeps the latency when only the category is refused", async () => {
    const inserts: any[] = [];
    const { yt } = fakeYt({
      insert: (params: any) => {
        inserts.push(params.requestBody);
        if (params.requestBody.snippet.categoryId !== undefined) {
          throw Object.assign(new Error("Bad request"), { response: { status: 400, data: { error: { errors: [{ reason: "invalidCategoryId" }] } } } });
        }
        return { data: { id: "new-1", ...params.requestBody } };
      },
    });
    const result = await prepareBroadcast(yt, { ...INPUT, categoryId: "24", latencyPreference: "low" }, { now: "2026-09-03T10:00:00.000Z" });
    expect(inserts).toHaveLength(2);
    expect(inserts[1].contentDetails.latencyPreference).toBe("low");
    expect(result.warning ?? "").not.toMatch(/latency/);
    expect(result.notice).toBeNull();
  });

  it("keeps the notice apart from a warning when the bind fails as well", async () => {
    const { yt } = fakeYt({
      insert: (params: any) => {
        if (params.requestBody.contentDetails.latencyPreference) {
          throw Object.assign(new Error("Bad request"), { response: { status: 400, data: { error: { errors: [{ reason: "invalidLatencyPreferenceOptions" }] } } } });
        }
        return { data: { id: "new-1", ...params.requestBody } };
      },
      bind: () => {
        throw Object.assign(new Error("Stream not found"), { response: { status: 404, data: { error: { errors: [{ reason: "liveStreamNotFound" }] } } } });
      },
    });
    const result = await prepareBroadcast(yt, { ...INPUT, latencyPreference: "low" }, { now: "2026-09-03T10:00:00.000Z" });
    expect(result.warning).toMatch(/could not be bound/);
    expect(result.warning).not.toMatch(/latency/);
    expect(result.notice).toMatch(/\(Low\)/);
  });
});

describe("watchUrlFor", () => {
  it("is the link the audience gets, ready to copy", () => {
    expect(watchUrlFor("abc123")).toBe("https://www.youtube.com/watch?v=abc123");
  });
});

describe("prepareBroadcast", () => {
  it("inserts, then binds the existing key — and never creates a stream", async () => {
    const { yt, spy, calls } = fakeYt();
    const { broadcast: record, warning } = await prepareBroadcast(yt, INPUT, {
      now: "2026-09-03T10:00:00.000Z",
    });
    expect(warning).toBeNull();

    expect(calls.map((c) => c.method)).toEqual(["liveBroadcasts.insert", "liveBroadcasts.bind"]);
    expect(calls[1].params).toMatchObject({ id: "new-1", streamId: "stream-9" });
    expect(spy.liveStreams.insert).not.toHaveBeenCalled();
    expect(record).toMatchObject({
      id: "new-1",
      title: "Friday night",
      privacyStatus: "unlisted",
      scheduledStartTime: "2026-09-04T18:00:00.000Z",
      streamId: "stream-9",
      watchUrl: "https://www.youtube.com/watch?v=new-1",
      createdAt: "2026-09-03T10:00:00.000Z",
      presetId: null,
    });
  });

  it("sets the category at insert, and spends no video write when YouTube's answer carries it", async () => {
    // The fake echoes the insert body back, which is what YouTube does once it takes the field.
    const { yt, spy, calls } = fakeYt();
    const result = await prepareBroadcast(yt, { ...INPUT, categoryId: "24" }, {
      now: "2026-09-03T10:00:00.000Z",
    });
    expect(calls[0].params.requestBody.snippet.categoryId).toBe("24");
    expect(spy.videos.update).not.toHaveBeenCalled();
    expect(result.warning).toBeNull();
  });

  it("falls back to the video write when YouTube's answer does not carry the category", async () => {
    // Documented since 2026-08-17 but not yet exercised on the channel (PRD-18): until it is,
    // an answer without the category means the category did not land, and the old path sets it.
    const { yt, calls } = fakeYt({ insert: () => ({ data: { id: "new-1" } }) });
    await prepareBroadcast(yt, { ...INPUT, categoryId: "24" }, { now: "2026-09-03T10:00:00.000Z" });
    const video = calls.find((c) => c.method === "videos.update");
    expect(video?.params.requestBody.snippet.categoryId).toBe("24");
    expect(video?.params.requestBody.id).toBe("new-1");
  });

  it("retries the insert without the category when YouTube refuses that field, then sets it on the video", async () => {
    let attempts = 0;
    const { yt, calls } = fakeYt({
      insert: (params: any) => {
        attempts += 1;
        if (params.requestBody.snippet.categoryId !== undefined) {
          throw Object.assign(
            new Error('Invalid JSON payload received. Unknown name "categoryId" at \'resource.snippet\''),
            { response: { status: 400, data: { error: { errors: [{ reason: "badRequest" }] } } } },
          );
        }
        return { data: { id: "new-1", ...params.requestBody } };
      },
    });
    const result = await prepareBroadcast(yt, { ...INPUT, categoryId: "24" }, {
      now: "2026-09-03T10:00:00.000Z",
    });
    // A refused insert created nothing, so the retry cannot make a duplicate.
    expect(attempts).toBe(2);
    expect(calls.filter((c) => c.method === "liveBroadcasts.insert")).toHaveLength(2);
    expect(calls.find((c) => c.method === "videos.update")?.params.requestBody.snippet.categoryId).toBe("24");
    expect(result.broadcast.streamId).toBe("stream-9");
    expect(result.warning).toBeNull();
  });

  it("does not retry an insert refused for some other reason", async () => {
    let attempts = 0;
    const { yt } = fakeYt({
      insert: () => {
        attempts += 1;
        throw Object.assign(new Error("Scheduled start time is in the past"), {
          response: { status: 400, data: { error: { errors: [{ reason: "invalidScheduledStartTime" }] } } },
        });
      },
    });
    await expect(
      prepareBroadcast(yt, { ...INPUT, categoryId: "24" }, { now: "2026-09-03T10:00:00.000Z" }),
    ).rejects.toBeInstanceOf(AppError);
    expect(attempts).toBe(1);
  });

  it("leaves the category alone when none was resolved", async () => {
    const { yt, spy } = fakeYt();
    await prepareBroadcast(yt, INPUT, { now: "2026-09-03T10:00:00.000Z" });
    expect(spy.videos.update).not.toHaveBeenCalled();
  });

  it("records ownership before the bind, so a failed bind still leaves a cleanable broadcast", async () => {
    const seen: Array<string | null> = [];
    const { yt } = fakeYt({
      bind: () => {
        throw new Error("bind exploded");
      },
    });
    const result = await prepareBroadcast(yt, INPUT, {
      now: "2026-09-03T10:00:00.000Z",
      onRecord: async (rec) => {
        seen.push(rec.streamId);
      },
    });
    // The record is written before the bind, and with no key on it — the bind never landed.
    expect(seen).toEqual([null]);
    expect(result.broadcast.streamId).toBeNull();
  });

  it("hands back the link when the bind fails, rather than an error that hides the broadcast", async () => {
    const { yt } = fakeYt({
      bind: () => {
        throw new Error("bind exploded");
      },
    });
    const result = await prepareBroadcast(yt, INPUT, { now: "2026-09-03T10:00:00.000Z" });
    // The broadcast is on the channel; telling the operator only "it failed" gets a duplicate.
    expect(result.broadcast.id).toBe("new-1");
    expect(result.broadcast.watchUrl).toBe("https://www.youtube.com/watch?v=new-1");
    expect(result.warning).toContain("could not be bound");
  });

  // Edit on the Broadcasts page makes the same YouTube call. Sending the operator there is right
  // for a failure that may pass, and wrong for a refusal YouTube will repeat. One rule decides for
  // both steps: the bind's error arrives raw, the category's already mapped by setVideoCategory.
  const ytFailure = (status: number, reason: string) =>
    Object.assign(new Error(reason), { response: { status, data: { error: { errors: [{ reason }] } } } });
  const NOW = { now: "2026-09-03T10:00:00.000Z" };
  const bindWarning = async (err: unknown) => {
    const { yt } = fakeYt({ bind: () => { throw err; } });
    return (await prepareBroadcast(yt, INPUT, NOW)).warning ?? "";
  };
  const categoryWarning = async (err: unknown) => {
    const { yt, spy } = fakeYt({ insert: () => ({ data: { id: "new-1" } }) });
    (spy.videos.update as any).mockImplementation(async () => { throw err; });
    return (await prepareBroadcast(yt, { ...INPUT, categoryId: "24" }, NOW)).warning ?? "";
  };
  const PASSING: Array<[number, string]> = [
    [401, "authError"], // a lapsed sign-in: reconnect, then Edit goes through
    [408, "requestTimeout"],
    [429, "rateLimitExceeded"],
    [403, "userRateLimitExceeded"], // a rate limit YouTube does not report as quota
    [503, "backendError"],
  ];
  const LASTING: Array<[number, string]> = [
    [400, "invalidValue"],
    [404, "notFound"],
    [403, "forbidden"],
  ];

  describe.each([
    ["bind", bindWarning, "Attach its key with Edit on the Broadcasts page"],
    ["category", categoryWarning, "Set it with Edit on the Broadcasts page"],
  ] as const)("the %s step", (_step, warningFor, retryWithEdit) => {
    it.each(PASSING)("points a %i %s at Edit, which can simply try again", async (status, reason) => {
      const warning = await warningFor(ytFailure(status, reason));
      expect(warning).toContain(retryWithEdit);
      expect(warning).not.toContain("refused the same way");
    });

    it.each(LASTING)("says Edit would be refused the same way on a %i %s", async (status, reason) => {
      const warning = await warningFor(ytFailure(status, reason));
      expect(warning).toMatch(/Edit .*refused the same way/);
      expect(warning).toContain("YouTube Studio");
    });

    it("points a dropped connection at Edit", async () => {
      const warning = await warningFor(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }));
      expect(warning).toContain(retryWithEdit);
    });
  });

  it("gives the Studio route and its warning for a lasting bind refusal, and says a fresh press would fail too", async () => {
    const warning = await bindWarning(ytFailure(403, "forbidden"));
    expect(warning).toContain("attach the key in YouTube Studio instead");
    expect(warning).toContain(STREAM_TAB_WARNING);
    expect(warning).toContain("a fresh press is likely refused the same way");
    expect(warning).toContain("do not press create a second time");
  });

  it("sends a riding refusal at the bind to Studio's Content page, not the Broadcasts page", async () => {
    // YouTube lists two of the three riding reasons on liveBroadcasts.delete too.
    const warning = await bindWarning(ytFailure(403, "liveStreamingNotEnabled"));
    expect(warning).toContain(STREAM_TAB_WARNING_RIDING);
    expect(warning).toContain("delete it in YouTube Studio under Content");
    expect(warning).not.toContain("Broadcasts page");
  });

  it("sends a missing key to Settings before any second press, since that press would be refused the same way", async () => {
    // liveBroadcasts.bind, notFound (404) liveStreamNotFound: "The stream specified by the
    // streamId parameter does not exist."
    const warning = await bindWarning(ytFailure(404, "liveStreamNotFound"));
    expect(warning).toContain("YouTube has no key with that id on this channel");
    expect(warning).toContain("attach one it has with Edit on the Broadcasts page");
    expect(warning).toContain("once Settings (or the preset) names a valid key");
    expect(warning).not.toContain("Studio");
  });

  it("sends a lasting category refusal to Studio's Content page, which is not the Stream tab", async () => {
    const warning = await categoryWarning(ytFailure(400, "invalidCategoryId"));
    // Content is not the Stream tab, so no warning is owed (YouTube Help, "Edit video settings").
    expect(warning).toContain("set it in YouTube Studio under Content");
  });

  it("says the category is missing too when the bind fails after an insert that left it unset", async () => {
    const { yt } = fakeYt({
      insert: () => ({ data: { id: "new-1" } }),
      bind: () => {
        throw new Error("bind exploded");
      },
    });
    const result = await prepareBroadcast(yt, { ...INPUT, categoryId: "24" }, { now: "2026-09-03T10:00:00.000Z" });
    expect(result.warning).toContain("could not be bound");
    expect(result.warning).toMatch(/category/i);
  });

  it("counts each video call as it is made, not the pair up front", async () => {
    // The answer carries no category, so the video fallback runs, and the video is not found:
    // the read happened, the write never did.
    const { yt, spy } = fakeYt({ insert: () => ({ data: { id: "new-1" } }) });
    spy.videos.list.mockResolvedValue({ data: { items: [] } } as never);
    const result = await prepareBroadcast(yt, { ...INPUT, categoryId: "24" }, { now: "2026-09-03T10:00:00.000Z" });
    expect(result.warning).toMatch(/category/i);
    expect(result.quotaUnits).toBe(3); // insert 1 + bind 1 + videos.list 1
  });

  it("records the bound key once the bind has actually landed", async () => {
    const seen: Array<string | null> = [];
    const { yt } = fakeYt();
    const result = await prepareBroadcast(yt, INPUT, {
      now: "2026-09-03T10:00:00.000Z",
      onRecord: async (rec) => {
        seen.push(rec.streamId);
      },
    });
    expect(seen).toEqual([null, "stream-9"]);
    expect(result.broadcast.streamId).toBe("stream-9");
  });

  it("keeps the broadcast when only the category write fails, and says what is left to do", async () => {
    const { yt, spy } = fakeYt({ insert: () => ({ data: { id: "new-1" } }) });
    (spy.videos.update as any).mockImplementation(async () => {
      throw new Error("category exploded");
    });
    const result = await prepareBroadcast(yt, { ...INPUT, categoryId: "24" }, {
      now: "2026-09-03T10:00:00.000Z",
    });
    expect(result.broadcast.id).toBe("new-1");
    expect(result.broadcast.streamId).toBe("stream-9");
    expect(result.warning).toContain("category");
  });

  it("surfaces a refused insert as riding mode rather than a raw YouTube error", async () => {
    const { yt } = fakeYt({
      insert: () => {
        throw refusal("livePermissionBlocked");
      },
    });
    const err = await prepareBroadcast(yt, INPUT, { now: "2026-09-03T10:00:00.000Z" }).catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(AppError);
    expect(err.code).toBe("LIVE_NOT_ELIGIBLE");
    expect(err.reason).toBe("livePermissionBlocked");
  });

  it("refuses an insert that YouTube answered without an id — there is nothing to bind", async () => {
    const { yt } = fakeYt({ insert: () => ({ data: {} }) });
    await expect(
      prepareBroadcast(yt, INPUT, { now: "2026-09-03T10:00:00.000Z" }),
    ).rejects.toBeInstanceOf(AppError);
  });
});
