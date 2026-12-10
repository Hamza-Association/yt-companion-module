import { describe, expect, it } from "vitest";
import { maskTopic, maskWebhookUrl } from "./mask.js";

/**
 * What a non-admin sees of the two settings that work as secrets: the ntfy topic (anyone who has
 * it receives every fill link) and the webhook URL (whose path often carries a token). Enough to
 * tell that one is set, and which, without handing it over.
 */
describe("maskTopic", () => {
  it("keeps the first two characters and hides the rest", () => {
    expect(maskTopic("masjid-fill-8k2j")).toBe("ma•••");
  });

  it("hides a topic too short to keep any of", () => {
    expect(maskTopic("ab")).toBe("•••");
    expect(maskTopic("x")).toBe("•••");
  });

  it("leaves an empty topic empty, so 'phone push is off' still reads as off", () => {
    expect(maskTopic("")).toBe("");
    expect(maskTopic("   ")).toBe("");
  });
});

describe("maskWebhookUrl", () => {
  it("keeps the origin and hides the path, query and any credentials", () => {
    expect(maskWebhookUrl("https://hooks.example.test/services/T00/B00/secret?x=1")).toBe(
      "https://hooks.example.test/•••",
    );
    expect(maskWebhookUrl("http://user:pass@192.168.1.20:9000/hook")).toBe("http://192.168.1.20:9000/•••");
  });

  it("leaves none as none", () => {
    expect(maskWebhookUrl(null)).toBeNull();
  });

  it("hides a value it cannot read as a URL entirely", () => {
    expect(maskWebhookUrl("not a url")).toBe("•••");
  });
});
