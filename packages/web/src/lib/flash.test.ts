import { describe, expect, it } from "vitest";
import { ApiError } from "../api.js";
import { NETWORK_SENTENCE, messageOf } from "./flash.js";

describe("messageOf", () => {
  it("passes the server's own sentence through", () => {
    expect(messageOf(new ApiError("There is no broadcast to update.", "NO_TARGET"))).toBe("There is no broadcast to update.");
    expect(messageOf(new Error("Request failed (500)"))).toBe("Request failed (500)");
  });

  it("puts a network fault in words, never as the system's error code (spec checklist 338)", () => {
    const text = messageOf(new ApiError("getaddrinfo ENOTFOUND www.googleapis.com", "NETWORK_ERROR"));
    expect(text).toBe(NETWORK_SENTENCE);
    expect(text).not.toMatch(/ENOTFOUND|getaddrinfo/);
    expect(NETWORK_SENTENCE).toMatch(/could not be reached/);
  });
});
