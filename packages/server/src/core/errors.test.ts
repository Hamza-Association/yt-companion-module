import { describe, expect, it } from "vitest";
import { TARGET_GLOSSARY } from "@app/shared";
import { AppError, toErrorBody } from "./errors.js";

const BUSY_MESSAGE = new AppError("BUSY_TRY_AGAIN").message;

describe("AppError", () => {
  it("falls back to the default message for a code when none is given", () => {
    const err = new AppError("NO_TARGET_FOUND");
    expect(err.code).toBe("NO_TARGET_FOUND");
    // The message is the glossary's word for "nothing to edit", not a restatement of it: the
    // old copy named a "persistent container" YouTube deleted in 2020 (issue 066).
    expect(err.message).toBe(TARGET_GLOSSARY.none.meaning);
  });

  it("keeps an explicit message over the default", () => {
    const err = new AppError("INVALID_PRESET", "Preset 'x' not found");
    expect(err.message).toBe("Preset 'x' not found");
  });

  it("has a default message for MISSING_TEMPLATE_VARS", () => {
    expect(new AppError("MISSING_TEMPLATE_VARS").message).toMatch(/unresolved/i);
  });

  // Companion has its own kill-switch keys, so "switched off from the dashboard" was wrong as often
  // as not (tester report 4, item 17). The message names neither as the one who did it, and both
  // as the way back.
  it("words SERVICE_DISABLED without saying who switched it off", () => {
    const message = new AppError("SERVICE_DISABLED").message;
    expect(message).not.toMatch(/off from the dashboard/i);
    expect(message).toMatch(/switched off/i);
    expect(message).toMatch(/dashboard/i);
    expect(message).toMatch(/companion/i);
  });

  // Read on a key or a toast mid-show: says when it comes back and what still works (caveats audit
  // 2026-12-15), not only that a budget ran out.
  it("words YOUTUBE_QUOTA_EXCEEDED with when it resets and what to do meanwhile", () => {
    const message = new AppError("YOUTUBE_QUOTA_EXCEEDED").message;
    expect(message).toMatch(/midnight Pacific/i);
    expect(message).toMatch(/YouTube Studio/);
  });

  // "The queue slot is full" is the app's plumbing; the operator needs "press again in a moment".
  it("words BUSY_TRY_AGAIN as what happened and what to do", () => {
    const message = new AppError("BUSY_TRY_AGAIN").message;
    expect(message).not.toMatch(/queue slot/i);
    expect(message).toMatch(/nothing was sent/i);
    expect(message).toMatch(/press again/i);
  });

  it("words TARGET_CHANGED as the dashboard shows it", () => {
    expect(new AppError("TARGET_CHANGED").message).toBe(
      "The target changed \u2014 check and press again.",
    );
  });
});

describe("toErrorBody", () => {
  it("serializes an AppError with its code and message", () => {
    const body = toErrorBody(new AppError("BUSY_TRY_AGAIN"));
    expect(body).toEqual({
      success: false,
      error: {
        code: "BUSY_TRY_AGAIN",
        message: BUSY_MESSAGE,
      },
    });
  });

  it("maps an unknown Error to YOUTUBE_ERROR, preserving its message", () => {
    const body = toErrorBody(new Error("socket hang up"));
    expect(body.error.code).toBe("YOUTUBE_ERROR");
    expect(body.error.message).toBe("socket hang up");
  });

  it("stringifies a non-Error thrown value", () => {
    const body = toErrorBody("boom");
    expect(body.error.code).toBe("YOUTUBE_ERROR");
    expect(body.error.message).toBe("boom");
  });
});
