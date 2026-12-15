import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { ApiError } from "../api.js";
import { NETWORK_SENTENCE, flash, messageOf } from "./flash.js";

describe("messageOf", () => {
  it("passes the server's own sentence through", () => {
    expect(messageOf(new ApiError("There is no broadcast to update.", "NO_TARGET"))).toBe("There is no broadcast to update.");
    expect(messageOf(new Error("Request failed (500)"))).toBe("Request failed (500)");
  });

  it("puts a network fault in words, never as the system's error code (spec checklist 338)", () => {
    const text = messageOf(new ApiError("getaddrinfo ENOTFOUND www.googleapis.com", "NETWORK_ERROR"));
    expect(text).toBe(NETWORK_SENTENCE);
    expect(text).not.toMatch(/ENOTFOUND|getaddrinfo/);
    expect(NETWORK_SENTENCE).toMatch(/Can't reach YouTube/);
  });
});

describe("flash", () => {
  it("shows a warning in the theme's amber, held longer (QA of #121, bug 3)", () => {
    const warn = vi.spyOn(toast, "warning");
    flash("Won't air yet", "warn");
    expect(warn).toHaveBeenCalledWith("Won't air yet", expect.objectContaining({ richColors: true, duration: 12_000 }));
  });
  afterEach(() => vi.restoreAllMocks());

  // A newer flash replaces the older one, and only that one: a toast with its own life, such as a
  // Companion fill request with Open (review of #114), stays on screen.
  it("dismisses only the flash before it, never every toast", () => {
    const dismiss = vi.spyOn(toast, "dismiss").mockImplementation((id) => id ?? "");
    vi.spyOn(toast, "success").mockReturnValueOnce("first").mockReturnValueOnce("second");
    flash("Defaults saved");
    flash("Webhook saved");
    expect(dismiss).not.toHaveBeenCalledWith();
    expect(dismiss).toHaveBeenCalledWith("first");
  });
});
