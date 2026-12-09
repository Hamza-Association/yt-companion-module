// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Announcer, announce, useAnnouncement } from "./announcer.js";

/**
 * Review of #85, item 12: a second sentence for the same region within a moment replaced the
 * first before a screen reader could read it. Each region now queues, about 1.5 s apart, and
 * urgent sentences go first.
 */

beforeEach(() => {
  vi.useFakeTimers();
  render(<Announcer />);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const polite = () => screen.getByTestId("announce-polite").textContent;
const assertive = () => screen.getByTestId("announce-assertive").textContent;
const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

describe("announce", () => {
  it("reads two sentences given at once one after the other, not just the last", () => {
    act(() => {
      announce("Preset saved");
      announce("Applied to YouTube");
    });
    advance(60);
    expect(polite()).toBe("Preset saved");
    advance(1_000);
    expect(polite()).toBe("Preset saved");
    advance(600);
    expect(polite()).toBe("Applied to YouTube");
  });

  it("reads an urgent sentence before polite ones still waiting", () => {
    act(() => {
      announce("Reading the presets…");
      announce("Read 4 presets");
      announce("Connection lost", "assertive");
    });
    advance(60);
    expect(polite()).toBe("Reading the presets…");
    advance(1_600);
    expect(assertive()).toBe("Connection lost");
    expect(polite()).toBe("Reading the presets…");
    advance(1_600);
    expect(polite()).toBe("Read 4 presets");
  });

  it("reads a sentence already waiting once, and again when it comes back after being read", () => {
    act(() => {
      announce("Saving…");
      announce("Saved");
      announce("Saved");
    });
    advance(60 + 1_500 + 60);
    expect(polite()).toBe("Saved");
    advance(1_500);
    act(() => announce("Saved"));
    // Cleared first, so the same words are read again.
    expect(polite()).toBe("");
    advance(60);
    expect(polite()).toBe("Saved");
  });

  it("reads a status that changed again before it was read as it now stands, not each step", () => {
    function Phase({ text }: { text: string }) {
      useAnnouncement(text);
      return null;
    }
    act(() => announce("Preset saved"));
    const { rerender } = render(<Phase text="Opening fill…" />);
    rerender(<Phase text="Applying “Jumuah”…" />);
    rerender(<Phase text="Applied “Jumuah”" />);
    advance(60);
    expect(polite()).toBe("Preset saved");
    advance(1_600);
    expect(polite()).toBe("Applied “Jumuah”");
    advance(1_600);
    expect(polite()).toBe("Applied “Jumuah”");
  });

  it("drops a status's unread wording from the other region when it changes politeness", () => {
    function Phase({ text, urgent }: { text: string; urgent: boolean }) {
      useAnnouncement(text, urgent ? "assertive" : "polite");
      return null;
    }
    act(() => announce("Preset saved"));
    const { rerender } = render(<Phase text="Applying “Jumuah”…" urgent={false} />);
    rerender(<Phase text="The preset was not applied" urgent />);
    advance(60);
    expect(polite()).toBe("Preset saved");
    advance(1_600);
    expect(assertive()).toBe("The preset was not applied");
    // "Applying…" was never read and is stale: it is not read after the refusal.
    advance(1_600);
    expect(polite()).toBe("Preset saved");
    advance(10_000);
    expect(polite()).toBe("");
  });

  it("clears a sentence a while after it was read, so old news is not found there later", () => {
    act(() => announce("Preset saved"));
    advance(60);
    expect(polite()).toBe("Preset saved");
    advance(10_000);
    expect(polite()).toBe("");
  });
});
