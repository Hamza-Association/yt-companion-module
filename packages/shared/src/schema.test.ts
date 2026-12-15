import { describe, expect, it } from "vitest";
import { emptyStore, repairUnreadableSettings, storeSchema } from "./schema.js";

/**
 * The store's defaults under zod 4 (#73). In v4 `.default(value)` short-circuits: it returns the
 * value as given and never parses it, so `.default({})` on a section yields `{}` with none of the
 * section's own field defaults. Only `.prefault(value)` fills them. Nothing tested that, so a
 * v3-style `.default({})` slipped back in would load an old or empty store with fields missing.
 */

/** What a store with nothing in it loads as. Written out, so a lost field shows by name. */
const SEEDED = {
  credentials: { clientId: "", clientSecret: "", refreshToken: "" },
  liveEligibility: { mode: "unknown", reason: null, message: null, checkedAt: null },
  presets: [],
  defaults: { defaultCategory: null, defaultStreamBoundId: null, defaultPrivacy: "public", tieWindowMinutes: 30, sharedKeyPolicy: "soonest", latencyPreference: null, reuseWindowMinutes: 120 },
  accounts: [],
  sessions: [],
  invites: [],
  deviceTokens: [],
  grace: {
    enforcing: false,
    lastTokenlessAt: null,
    lastTokenlessClient: null,
    lastTokenlessFrom: null,
    lastTokenlessRoute: null,
    tokenlessCount: 0,
    goLivesSinceTokenless: 0,
    lastGoLiveId: null,
  },
  quota: { date: null, used: 0 },
  webhook: { url: null },
  notify: { ntfyServer: "https://ntfy.sh", ntfyTopic: "", publicBaseUrl: "" },
  service: { apiEnabled: true },
  crossSite: { enforcing: true },
  targetPin: null,
  companionAddress: null,
  preparedBroadcasts: [],
  cache: {
    status: { broadcastId: null, title: null, privacyStatus: null, isLive: false, noTarget: false },
    activePresetId: null,
    activePresetTitle: null,
    activePresetTargetId: null,
    undoSnapshot: null,
    health: "ok",
    healthMessage: null,
    lastRefreshedAt: null,
    targetConflict: null,
    pendingMetadata: null,
    lastTargetId: null,
    lastPressElsewhere: null,
    ingestion: null,
    air: null,
    autoStartOff: [],
  },
};

/** Every object and array inside `value`, itself included. */
function containers(value: unknown, found: object[] = []): object[] {
  if (value !== null && typeof value === "object") {
    found.push(value);
    for (const child of Object.values(value)) containers(child, found);
  }
  return found;
}

describe("the store's defaults", () => {
  it("seeds every section, nested fields included, from an empty object", () => {
    expect(storeSchema.parse({})).toEqual(SEEDED);
  });

  it("fills every other section's fields when the file carries only one", () => {
    // A store written by an older build carries some sections and not others.
    expect(storeSchema.parse({ presets: [] })).toEqual(SEEDED);
  });

  it("loads settings saved before the default privacy and the tie window with their defaults", () => {
    // store.json as builds before these settings wrote it: the two fields it knew, nothing else.
    const old = storeSchema.parse({ defaults: { defaultCategory: "22", defaultStreamBoundId: "s1" } });
    expect(old.defaults).toEqual({
      defaultCategory: "22",
      defaultStreamBoundId: "s1",
      defaultPrivacy: "public",
      tieWindowMinutes: 30,
      sharedKeyPolicy: "soonest",
      latencyPreference: null,
      reuseWindowMinutes: 120,
    });
  });

  it("keeps a saved default privacy and tie window", () => {
    const saved = storeSchema.parse({
      defaults: { defaultCategory: null, defaultStreamBoundId: null, defaultPrivacy: "private", tieWindowMinutes: 15 },
    });
    expect(saved.defaults).toMatchObject({ defaultPrivacy: "private", tieWindowMinutes: 15 });
  });

  // Strict when parsed: an unreadable value is repaired only on load, by the store, to the safer
  // value (repairUnreadableSettings, jsonStore.test.ts).
  it.each([
    ["a window Settings does not offer", { tieWindowMinutes: 20 }],
    ["a policy it does not know", { sharedKeyPolicy: "latest" }],
    ["no privacy", { defaultPrivacy: null }],
    ["a privacy it does not know", { defaultPrivacy: "members" }],
    ["a reuse window longer than a day", { reuseWindowMinutes: 1441 }],
    ["a reuse window in part minutes", { reuseWindowMinutes: 2.5 }],
  ])("refuses settings holding %s", (_label, bad) => {
    expect(storeSchema.safeParse({ defaults: { defaultCategory: "22", defaultStreamBoundId: "s1", ...bad } }).success).toBe(false);
  });

  it("repairs each unreadable newer setting to its safer value, and names it", () => {
    const { value, repaired } = repairUnreadableSettings({
      defaults: { defaultCategory: "22", defaultPrivacy: "members", tieWindowMinutes: 20, sharedKeyPolicy: "latest" },
    });
    expect(storeSchema.parse(value).defaults).toEqual({
      defaultCategory: "22",
      defaultStreamBoundId: null,
      defaultPrivacy: "private",
      tieWindowMinutes: 30,
      sharedKeyPolicy: "refuse",
      latencyPreference: null,
      reuseWindowMinutes: 120,
    });
    expect(repaired).toHaveLength(3);
    // Missing fields are not repairs: they take the owner's defaults.
    expect(repairUnreadableSettings({ defaults: { defaultCategory: "22" } }).repaired).toEqual([]);
    expect(repairUnreadableSettings(null).repaired).toEqual([]);
  });

  it("hands each empty store objects of its own", () => {
    // A default object shared between two stores would let a change to one appear in the other.
    const first = containers(emptyStore());
    const second = new Set(containers(emptyStore()));
    expect(first.filter((o) => second.has(o))).toEqual([]);
  });
});

describe("a preset's keepStream", () => {
  const saved = { id: "p1", title: "Friday", privacyStatus: "private" };

  it("is false on a preset saved before the field, so it keeps binding the default key", () => {
    // store.json and backups written before "Keep the broadcast's key" carry no keepStream.
    const old = storeSchema.parse({ presets: [{ ...saved, streamBoundId: null }] });
    expect(old.presets[0]).toMatchObject({ keepStream: false, streamBoundId: null });
  });

  it("keeps a saved keepStream", () => {
    const kept = storeSchema.parse({ presets: [{ ...saved, streamBoundId: null, keepStream: true }] });
    expect(kept.presets[0]?.keepStream).toBe(true);
  });

  it("refuses a keepStream that is not true or false", () => {
    expect(storeSchema.safeParse({ presets: [{ ...saved, keepStream: "yes" }] }).success).toBe(false);
  });
});
