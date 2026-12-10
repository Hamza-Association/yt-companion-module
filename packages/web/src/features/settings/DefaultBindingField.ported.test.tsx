// @vitest-environment jsdom
// Ported from the old StreamBindingField.test.tsx (spec checklist 268–273, issue 051): the same
// assertions, against the redesigned default binding field and its question.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StreamInfo } from "../../api.js";
import { SETTING_HELP } from "../../lib/settings.js";
import { DefaultBindingField, STALE_BINDING } from "./DefaultBindingField.js";

const streams: StreamInfo[] = [
  { id: "a", title: "Main", keyHint: "…mnop" },
  { id: "b", title: "Backup", keyHint: null },
] as StreamInfo[];

const onSave = vi.fn<(next: string | null) => Promise<boolean>>();

afterEach(() => {
  cleanup();
  onSave.mockReset();
});

const show = (saved: string | null) => render(<DefaultBindingField saved={saved} streams={streams} help={SETTING_HELP.defaultStreamKey} onSave={onSave} />);
const field = () => screen.getByLabelText("Default stream key") as HTMLInputElement;
const typeAndLeave = (next: string) => {
  fireEvent.change(field(), { target: { value: next } });
  fireEvent.blur(field());
};
const question = () => screen.queryByRole("alertdialog", { name: "Change the default stream key?" });

describe("the default binding (ported)", () => {
  it("saves nothing and asks nothing when the value is left alone", () => {
    show("a");
    fireEvent.blur(field());
    expect(question()).toBeNull();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("does not save on leaving: it asks first, naming what changes From and To", () => {
    show("a");
    typeAndLeave("b");
    expect(onSave).not.toHaveBeenCalled();
    const q = question()!;
    expect(q.textContent).toMatch(/From\s*Main — …mnop/);
    expect(q.textContent).not.toMatch(/abcd-efgh/);
    expect(q.textContent).toMatch(/To\s*Backup/);
  });

  it("saves the new binding once it is confirmed", async () => {
    onSave.mockResolvedValue(true);
    show("a");
    typeAndLeave("b");
    fireEvent.click(screen.getByRole("button", { name: "Change the binding" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith("b"));
    await waitFor(() => expect(field().value).toBe("b"));
  });

  it("leaves the setting untouched when the question is cancelled, or Escape is pressed", async () => {
    show("a");
    typeAndLeave("b");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(question()).toBeNull());
    expect(field().value).toBe("a");
    typeAndLeave("b");
    fireEvent.keyDown(question()!, { key: "Escape" });
    await waitFor(() => expect(question()).toBeNull());
    expect(field().value).toBe("a");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("confirms clearing the binding too, and setting one that was never set", () => {
    show("a");
    typeAndLeave("");
    expect(question()!.textContent).toMatch(/To\s*not set/);
    expect(screen.getByText(/Clearing it leaves presets and ad-hoc updates with no key/)).toBeTruthy();
    cleanup();
    show(null);
    typeAndLeave("a");
    expect(question()!.textContent).toMatch(/From\s*not set/);
  });

  it("warns about an id no live stream on the channel carries", () => {
    show("gone");
    expect(screen.getByText(STALE_BINDING)).toBeTruthy();
    const described = field().getAttribute("aria-describedby")!.split(" ");
    expect(described.some((id) => document.getElementById(id)?.textContent === STALE_BINDING)).toBe(true);
  });

  it("follows the saved value when it changes underneath (another tab, another operator)", () => {
    const { rerender } = show("a");
    rerender(<DefaultBindingField saved="b" streams={streams} help={SETTING_HELP.defaultStreamKey} onSave={onSave} />);
    expect(field().value).toBe("b");
  });

  it("shows the saved binding again when the save does not take", async () => {
    onSave.mockResolvedValue(false);
    show("a");
    typeAndLeave("b");
    fireEvent.click(screen.getByRole("button", { name: "Change the binding" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith("b"));
    await waitFor(() => expect(field().value).toBe("a"));
  });

  it("takes focus into the question, on Cancel", async () => {
    show("a");
    typeAndLeave("b");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" })));
  });
});
