// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText } from "./clipboard.js";

/**
 * Copying over plain HTTP (the LAN case this app is normally reached by).
 *
 * The Clipboard API exists only in a secure context, so on `http://<host>:8080` it is absent —
 * not failing, absent — and every copy button that called it straight threw a TypeError and did
 * nothing. The helper is the one place that knows that.
 */

const setClipboard = (value: unknown) =>
  Object.defineProperty(navigator, "clipboard", { value, configurable: true });
const setExecCommand = (value: unknown) =>
  Object.defineProperty(document, "execCommand", { value, configurable: true, writable: true });

afterEach(() => {
  setClipboard(undefined);
  // jsdom ships no execCommand; put it back the way it was.
  delete (document as unknown as Record<string, unknown>).execCommand;
});

describe("copyText", () => {
  it("uses the Clipboard API when the page has one", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    expect(await copyText("https://example.test/a")).toBe(true);
    expect(writeText).toHaveBeenCalledWith("https://example.test/a");
  });

  it("falls back to the legacy copy command when the API is absent (plain HTTP)", async () => {
    setClipboard(undefined);
    let copied: string | null = null;
    setExecCommand(
      vi.fn((command: string) => {
        // What the command copies is whatever is selected at the moment it runs.
        copied = command === "copy" ? (document.activeElement as HTMLTextAreaElement).value : null;
        return true;
      }),
    );
    expect(await copyText("abc-123")).toBe(true);
    expect(copied).toBe("abc-123");
    // The scratch field is gone again: nothing is left in the page for Tab or a screen reader.
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("falls back too when the API refuses", async () => {
    setClipboard({ writeText: vi.fn().mockRejectedValue(new Error("denied")) });
    setExecCommand(vi.fn(() => true));
    expect(await copyText("x")).toBe(true);
  });

  it("puts focus back where it was", async () => {
    const button = document.createElement("button");
    document.body.appendChild(button);
    button.focus();
    setExecCommand(vi.fn(() => true));
    await copyText("x");
    expect(document.activeElement).toBe(button);
    button.remove();
  });

  it("says false when nothing could reach the clipboard, so the caller can show the text", async () => {
    setClipboard(undefined);
    expect(await copyText("x")).toBe(false);
    setExecCommand(vi.fn(() => false));
    expect(await copyText("x")).toBe(false);
    setExecCommand(
      vi.fn(() => {
        throw new Error("not allowed");
      }),
    );
    expect(await copyText("x")).toBe(false);
  });
});
