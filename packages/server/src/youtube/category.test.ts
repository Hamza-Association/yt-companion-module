import { describe, expect, it, vi } from "vitest";
import type { youtube_v3 } from "googleapis";
import type { QuotaMethod } from "../core/quota.js";
import type { BroadcastResource } from "../core/resolve.js";
import { isCategoryRefusal, writeBroadcastWithCategory } from "./category.js";

/** googleapis' error shape: the reason list rides on `response.data.error.errors`. */
function ytError(status: number, reason: string, message: string) {
  return Object.assign(new Error(message), {
    response: { status, data: { error: { errors: [{ reason, message }] } } },
  });
}

/** A broadcast as the GET returns it, category included (the field PRD-18 started trusting). */
const current = (): BroadcastResource =>
  ({
    id: "b1",
    snippet: { title: "Tonight", description: "d", scheduledStartTime: "2026-12-07T19:00:00Z", categoryId: "24" },
    status: { privacyStatus: "unlisted" },
    contentDetails: { enableAutoStart: true, monitorStream: { enableMonitorStream: false, broadcastStreamDelayMs: 0 } },
  }) as unknown as BroadcastResource;

function fakeYt(opts: { refuseCategoryField?: boolean; videoMissing?: boolean } = {}) {
  const updates: any[] = [];
  const videoUpdates: any[] = [];
  const yt = {
    liveBroadcasts: {
      update: vi.fn(async (params: any) => {
        updates.push(params.requestBody);
        if (opts.refuseCategoryField && params.requestBody.snippet?.categoryId !== undefined) {
          throw ytError(400, "invalidCategoryId", "The request specifies an invalid value for the snippet.categoryId property.");
        }
        return { data: params.requestBody };
      }),
    },
    videos: {
      list: vi.fn(async () => ({
        data: { items: opts.videoMissing ? [] : [{ snippet: { title: "Tonight", categoryId: "24" } }] },
      })),
      update: vi.fn(async (params: any) => {
        videoUpdates.push(params.requestBody);
        return { data: {} };
      }),
    },
  };
  return { yt: yt as unknown as youtube_v3.Youtube, updates, videoUpdates };
}

describe("writeBroadcastWithCategory", () => {
  it("retries without any category field when YouTube refuses it, so the title still lands", async () => {
    // The GET carried the broadcast's old category. Copied into the retry, the field YouTube just
    // refused goes out again, the retry fails the same way, and the title is lost with it.
    const { yt, updates, videoUpdates } = fakeYt({ refuseCategoryField: true });
    const next = { ...current(), snippet: { ...current().snippet, title: "Tonight — Sh. Saad" } } as BroadcastResource;

    const landing = await writeBroadcastWithCategory(yt, current(), next, "22");

    expect(landing).toBe("video");
    expect(updates).toHaveLength(2);
    expect(updates[1].snippet).not.toHaveProperty("categoryId");
    expect(updates[1].snippet.title).toBe("Tonight — Sh. Saad");
    expect(videoUpdates[0].snippet.categoryId).toBe("22");
  });

  it("counts nothing for a write its own guard refuses before any call", async () => {
    const { yt, updates } = fakeYt();
    const spent: QuotaMethod[] = [];
    // The description is gone from the body, which YouTube would delete: refused before sending.
    const next = { ...current(), snippet: { title: "Tonight", scheduledStartTime: "2026-12-07T19:00:00Z", categoryId: "24" } } as unknown as BroadcastResource;

    await expect(
      writeBroadcastWithCategory(yt, current(), next, "22", { spend: (m) => spent.push(m) }),
    ).rejects.toMatchObject({ code: "BROADCAST_WRITE_UNSAFE" });
    expect(updates).toHaveLength(0);
    expect(spent).toEqual([]);
  });

  it("counts the video read, and not the video write, when the video cannot be found", async () => {
    const { yt } = fakeYt({ videoMissing: true });
    const spent: QuotaMethod[] = [];
    // The fake echoes the body, so strip the category from the answer to force the fallback.
    (yt.liveBroadcasts.update as any).mockImplementationOnce(async (params: any) => ({
      data: { ...params.requestBody, snippet: { ...params.requestBody.snippet, categoryId: undefined } },
    }));

    await expect(
      writeBroadcastWithCategory(yt, current(), current(), "22", { spend: (m) => spent.push(m) }),
    ).rejects.toMatchObject({ code: "NO_TARGET_FOUND" });
    expect(spent).toEqual(["liveBroadcasts.update", "videos.list"]);
  });
});

describe("isCategoryRefusal", () => {
  it("reads YouTube's documented reason, invalidCategoryId", () => {
    expect(isCategoryRefusal(ytError(400, "invalidCategoryId", "Bad request"))).toBe(true);
  });

  it("takes the reason over the status, so such a refusal is never read as a sign-in failure", () => {
    expect(isCategoryRefusal(ytError(403, "invalidCategoryId", "Forbidden"))).toBe(true);
  });

  it("does not take an auth refusal for a category one because its text mentions a category", () => {
    expect(isCategoryRefusal(ytError(403, "forbidden", "Not allowed to change the category"))).toBe(false);
  });

  it("still recognises a field YouTube does not know yet, by its text, as the backup", () => {
    expect(
      isCategoryRefusal(ytError(400, "badRequest", 'Invalid JSON payload received. Unknown name "categoryId"')),
    ).toBe(true);
  });

  it("does not retry a refusal about something else", () => {
    expect(isCategoryRefusal(ytError(400, "invalidTitle", "Title too long"))).toBe(false);
  });
});
