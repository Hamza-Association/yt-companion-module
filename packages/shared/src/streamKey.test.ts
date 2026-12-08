import { describe, expect, it } from "vitest";
import { keyHint } from "./streamKey.js";

/**
 * A stream key is a credential: whoever has it can push video onto the channel. The app shows
 * only enough of it to tell two similarly named keys apart, and nothing at all when even that
 * would give away a real share of it.
 */
describe("keyHint", () => {
  it("keeps only the last four characters of a full-length key", () => {
    expect(keyHint("abcd-efgh-ijkl-mnop-qrst")).toBe("…qrst");
    expect(keyHint("abcd-efgh-ijkl-mnop")).toBe("…mnop");
  });

  it.each([null, undefined, "", "   "])("gives no hint when there is no key (%j)", (key) => {
    expect(keyHint(key)).toBeNull();
  });

  it.each(["key-1", "abcd", "abcd-efgh", "abcdefghijk"])(
    "gives no hint for a key short enough that four characters would be a real share of it (%j)",
    (key) => {
      expect(keyHint(key)).toBeNull();
    },
  );

  it("reads the key without the spaces a paste can carry", () => {
    expect(keyHint("  abcd-efgh-ijkl-mnop \n")).toBe("…mnop");
  });

  it("never returns the key itself, or any more of it than four characters", () => {
    const key = "abcd-efgh-ijkl-mnop-qrst";
    const hint = keyHint(key) ?? "";
    expect(hint).not.toContain(key);
    expect(hint.replace("…", "")).toHaveLength(4);
  });
});
