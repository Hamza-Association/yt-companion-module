import { describe, expect, it } from "vitest";
import { localInputToIso, isoToLocalInput, describePrepareCost } from "./prepareForm.js";

describe("localInputToIso", () => {
  it("reads a datetime-local value as the operator's own clock", () => {
    // The operator types the time the show starts *here*. A value parsed as UTC would schedule a
    // 19:00 service at 19:00Z — hours off, and wrong in a way nothing on the page shows.
    const iso = localInputToIso("2026-09-04T19:00");
    expect(iso).toBe(new Date(2026, 8, 4, 19, 0).toISOString());
  });

  it("returns null for an empty or unparseable value, so the form can refuse it", () => {
    expect(localInputToIso("")).toBeNull();
    expect(localInputToIso("tonight")).toBeNull();
  });
});

describe("isoToLocalInput", () => {
  it("round-trips through the input's own format", () => {
    const iso = localInputToIso("2026-09-04T19:00")!;
    expect(isoToLocalInput(iso)).toBe("2026-09-04T19:00");
  });
});

// The figures are YouTube's quota table (read 2026-12-06): insert 1, bind 1, videos.update 50.
describe("describePrepareCost", () => {
  it("names the two calls a preparation always costs, at 1 unit each", () => {
    expect(describePrepareCost(false)).toBe(
      "Costs 2 of the day's 10,000 quota units — create and bind.",
    );
  });

  it("sets the category at create, and names the 51 the video fallback would add", () => {
    const text = describePrepareCost(true);
    expect(text).toContain("Costs 2 of the day's 10,000 quota units");
    expect(text).toContain("51 more");
  });
});
