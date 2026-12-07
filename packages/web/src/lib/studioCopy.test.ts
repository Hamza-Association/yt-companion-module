import { describe, expect, it } from "vitest";
import { OPENING, RIDING_REASON } from "./prepareForm.js";
import * as copy from "./studioCopy.js";
import { STREAM_TAB_WARNING } from "./studioCopy.js";

/**
 * The web's own copy under PR #83's rule, as `glossary.test.ts` guards the shared copy: opening
 * Studio's Stream tab creates a public broadcast on the key, so the dashboard never sends an
 * operator there casually.
 */
describe("the dashboard's copy about YouTube Studio", () => {
  const all = [...Object.values(copy), ...Object.values(OPENING), RIDING_REASON];

  it("never points at the Stream tab as the way in", () => {
    expect(all.filter((s) => /Go live → Stream/.test(s))).toEqual([]);
  });

  it("carries the warning whenever it sends the operator into Studio", () => {
    const sends = all.filter((s) => s !== STREAM_TAB_WARNING && /\b(?:in|open) (?:YouTube )?Studio\b/i.test(s));
    expect(sends.length).toBeGreaterThan(0);
    for (const s of sends) expect(s.includes(STREAM_TAB_WARNING), s).toBe(true);
  });

  it("points a leftover at this app's own Delete and Edit, not at Studio", () => {
    expect(copy.LEFTOVER_EXPLANATION).toMatch(/delete it on the Broadcasts page/);
    expect(copy.LEFTOVER_EXPLANATION).not.toMatch(/\b(?:in|open) (?:YouTube )?Studio\b/i);
  });

  it("names Manage, Schedule stream as the way to make a broadcast in Studio", () => {
    expect(copy.RIDING_EMPTY).toMatch(/Manage tab, Schedule stream/);
    expect(OPENING.riding).toMatch(/Manage tab, Schedule stream/);
  });
});
