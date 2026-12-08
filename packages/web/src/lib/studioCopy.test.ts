import { describe, expect, it } from "vitest";
import { STREAM_TAB_WARNING_RIDING, type LiveEligibility } from "@app/shared";
import { OPENING, RIDING_REASON } from "./prepareForm.js";
import * as copy from "./studioCopy.js";
import { STREAM_TAB_WARNING, changesRefused, leftoverExplanation } from "./studioCopy.js";

/**
 * The web's own copy under PR #83's rule, as `studioGuard.test.ts` guards the server and shared
 * copy: opening Studio's Stream tab creates a public broadcast on the key, so the dashboard never
 * sends an operator there casually. Copy that sends someone into Studio names Content, a page that
 * is not the Stream tab, or carries the warning.
 */
describe("the dashboard's copy about YouTube Studio", () => {
  /**
   * #83's phrase match, as main has it: "in Studio", "into YouTube Studio", "open Studio", … Not
   * "set in Studio" or "made in Studio", which say where something was done.
   */
  const SENDS =
    /(?<!\b(?:set|made|created|chosen|scheduled|edited)\s)\b(?:in|into|open|opening|from|via|using|through)\s+(?:YouTube\s+)?Studio\b/i;
  const all = [
    ...(Object.values(copy) as unknown[]).filter((v): v is string => typeof v === "string"),
    leftoverExplanation(false),
    leftoverExplanation(true),
    ...Object.values(OPENING),
    RIDING_REASON,
  ];

  // Every Studio sentence here is riding-mode copy, so its warning is #83's riding one, from the
  // shared glossary: a copy kept here drifts the day the shared wording changes.
  it("warns about the Stream tab in the shared riding wording", () => {
    expect(STREAM_TAB_WARNING).toBe(STREAM_TAB_WARNING_RIDING);
  });

  it("never points at the Stream tab as the way in", () => {
    expect(all.filter((s) => /Go live → Stream/.test(s))).toEqual([]);
  });

  it("names Content, or carries the warning, whenever it sends the operator into Studio", () => {
    const sends = all.filter((s) => SENDS.test(s));
    expect(sends.length).toBeGreaterThan(3);
    for (const s of sends) expect(s.includes(STREAM_TAB_WARNING) || /under Content/.test(s), s).toBe(true);
  });

  it("points a leftover at this app's own Delete and Edit while YouTube allows them", () => {
    expect(leftoverExplanation(false)).toMatch(/delete it on the Broadcasts page/);
    expect(leftoverExplanation(false)).not.toMatch(SENDS);
  });

  it("points a leftover at Studio's Content page while YouTube refuses this app's deletes", () => {
    expect(leftoverExplanation(true)).toMatch(/make it private or delete it in YouTube Studio under Content/);
    expect(leftoverExplanation(true)).not.toMatch(/Broadcasts page/);
  });

  it("names Manage, Schedule stream as the way to make a broadcast in Studio", () => {
    expect(copy.RIDING_EMPTY).toMatch(/Manage tab, Schedule stream/);
    expect(OPENING.riding).toMatch(/Manage tab, Schedule stream/);
  });
});

describe("changesRefused (YouTube's live errors page)", () => {
  const riding = (reason: string | null): LiveEligibility => ({ mode: "riding", reason, message: null, checkedAt: null });

  it("locks Edit and Delete for the two reasons YouTube lists on update and delete", () => {
    expect(changesRefused(riding("insufficientLivePermissions"))).toBe(true);
    expect(changesRefused(riding("liveStreamingNotEnabled"))).toBe(true);
  });

  it("leaves them for livePermissionBlocked, which YouTube lists on insert alone", () => {
    expect(changesRefused(riding("livePermissionBlocked"))).toBe(false);
  });

  it("locks them while riding for no recorded reason, or one it does not know", () => {
    expect(changesRefused(riding(null))).toBe(true);
    expect(changesRefused(riding("somethingNew"))).toBe(true);
  });

  it("locks nothing while driving or not yet known", () => {
    expect(changesRefused({ mode: "driving", reason: null, message: null, checkedAt: null })).toBe(false);
    expect(changesRefused({ mode: "unknown", reason: null, message: null, checkedAt: null })).toBe(false);
  });
});
