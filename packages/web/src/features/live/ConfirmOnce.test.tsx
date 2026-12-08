// @vitest-environment jsdom
import { useState } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmGoingPublic } from "../schedule/ConfirmGoingPublic.js";
import { ConfirmPublic } from "./ConfirmPublic.js";

/**
 * Recheck of #85, item 4: the question's latch was reset when its action settled, before the
 * dialog had gone, so during the ~100 ms exit animation "Make public" was clickable again and a
 * press there sent the write a second time. The latch now holds until the question next opens.
 *
 * jsdom runs no CSS, so Radix's Presence unmounts at once. The exit animation is simulated the way
 * Presence detects one: the computed `animationName` differs between open and close, and the
 * content stays mounted until that animation ends.
 */

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Makes every element report `animation()` as its running animation, as a stylesheet would. */
function simulateAnimations(animation: () => string) {
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((el: Element, pseudo?: string | null) => {
    const styles = real(el, pseudo);
    return new Proxy(styles, {
      get(target, key) {
        if (key === "animationName") return animation();
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  });
}

type Props = { open: boolean; onOpenChange: (open: boolean) => void; onConfirm: () => unknown };

const QUESTIONS: [string, (p: Props) => React.ReactNode, string][] = [
  ["ConfirmPublic", (p) => <ConfirmPublic {...p} title="Jumuah" />, "Make public"],
  [
    "ConfirmGoingPublic",
    (p) => <ConfirmGoingPublic {...p} heading="Create it public?" consequence="Anyone can watch." keepLabel="Keep it private" confirmLabel="Create it public" />,
    "Create it public",
  ],
];

describe.each(QUESTIONS)("%s", (_name, question, confirmLabel) => {
  function Host({ onConfirm, onOpen }: { onConfirm: () => unknown; onOpen?: (open: (v: boolean) => void) => void }) {
    const [open, setOpen] = useState(true);
    onOpen?.(setOpen);
    return <>{question({ open, onOpenChange: setOpen, onConfirm })}</>;
  }

  it("sends nothing from a press during the exit animation", async () => {
    let animation = "enter";
    simulateAnimations(() => animation);
    let close!: () => void;
    const onConfirm = vi.fn(() => {
      // The write settles; the question closes and starts its exit animation.
      animation = "exit";
      return Promise.resolve().then(() => close?.());
    });
    render(<Host onConfirm={onConfirm} onOpen={(set) => (close = () => set(false))} />);

    await act(async () => {
      screen.getByRole("button", { name: confirmLabel }).click();
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    // Still on screen, fading out: the last clickable frames.
    const fading = screen.queryByRole("button", { name: confirmLabel }) as HTMLButtonElement | null;
    expect(fading).not.toBeNull();
    await act(async () => {
      fading!.click();
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("answers again when it is asked again", async () => {
    let reopen!: (v: boolean) => void;
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    render(<Host onConfirm={onConfirm} onOpen={(set) => (reopen = set)} />);
    await act(async () => {
      screen.getByRole("button", { name: confirmLabel }).click();
    });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    act(() => reopen(true));
    const button = (await screen.findByRole("button", { name: confirmLabel })) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    await act(async () => {
      button.click();
    });
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });
});
