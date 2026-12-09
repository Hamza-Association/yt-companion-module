import { describe, expect, it } from "vitest";
import { ApiError } from "../api.js";
import { refusalMessage } from "./refusal.js";

describe("refusalMessage", () => {
  it("passes the server's refusal through word for word", () => {
    const text =
      "Refused: this request came from another website, not from this app's own pages. If this request should have worked: on a hosted install set PUBLIC_ORIGIN …";
    expect(refusalMessage(new ApiError(text, "FORBIDDEN"))).toBe(text);
  });

  it("ignores every other failure, so offline and sign-in problems stay with their own notices", () => {
    expect(refusalMessage(new ApiError("YouTube could not be reached", "YOUTUBE_UNAVAILABLE"))).toBeNull();
    expect(refusalMessage(new Error("Request failed (502)"))).toBeNull();
    expect(refusalMessage("nope")).toBeNull();
  });
});
