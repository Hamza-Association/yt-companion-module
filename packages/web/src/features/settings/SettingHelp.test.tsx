// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Field } from "@/components/ui/field";
import { SETTING_HELP } from "../../lib/settings.js";
import { SettingHelp, SettingLabel } from "./SettingHelp.js";

/**
 * The (i) beside a setting (settings proposal 5.3): one way in for mouse, touch and keyboard,
 * named for its setting, titled and described for a screen reader, closed by Esc with focus back
 * on the button, and never inside the label it explains.
 */

afterEach(cleanup);

const help = SETTING_HELP.tieWindow;

function field() {
  return render(
    <Field>
      <SettingLabel htmlFor="window" help={help}>
        Same-slot window
      </SettingLabel>
      <select id="window" defaultValue="30">
        <option value="30">30 minutes</option>
      </select>
    </Field>,
  );
}

const trigger = () => screen.getByRole("button", { name: "About Same-slot window" });

describe("the (i) button", () => {
  it("is named for its setting, says it opens a dialog, and starts closed", () => {
    field();
    const button = trigger();
    expect(button.getAttribute("aria-haspopup")).toBe("dialog");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("is a native button, so Enter and Space open it from the keyboard and Tab reaches it", () => {
    field();
    const button = trigger();
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("type")).toBe("button");
    expect(button.tabIndex).toBe(0);
  });

  it("is a 32 px target (icon-sm), not the 24 px icon-xs", () => {
    field();
    expect(trigger().getAttribute("data-size")).toBe("icon-sm");
    expect(trigger().className).toMatch(/\bsize-8\b/);
  });

  it("sits beside the label, never inside it, and the label still names the control", () => {
    field();
    expect(trigger().closest("label")).toBeNull();
    expect(screen.getByLabelText("Same-slot window").id).toBe("window");
  });

  it("opens on a tap as on a click: no hover, no long press", async () => {
    field();
    const button = trigger();
    fireEvent.pointerEnter(button, { pointerType: "touch" });
    fireEvent.mouseEnter(button);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.pointerDown(button, { pointerType: "touch", button: 0 });
    fireEvent.pointerUp(button, { pointerType: "touch", button: 0 });
    fireEvent.click(button);
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(button.getAttribute("aria-expanded")).toBe("true");
  });

  it("is a dialog titled with the setting, described by its text, that ends with the default", async () => {
    field();
    fireEvent.click(trigger());
    const dialog = await screen.findByRole("dialog", { name: "Same-slot window" });
    const describedBy = dialog.getAttribute("aria-describedby");
    expect(describedBy && document.getElementById(describedBy)?.textContent).toBe(help.body);
    expect(dialog.textContent?.endsWith("Default: 30 minutes.")).toBe(true);
    expect(trigger().getAttribute("aria-controls")).toBe(dialog.id);
  });

  it("closes on Esc and gives focus back to the button", async () => {
    field();
    const button = trigger();
    button.focus();
    fireEvent.click(button);
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    act(() => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it("toggles closed on a second press", async () => {
    field();
    fireEvent.click(trigger());
    await screen.findByRole("dialog");
    fireEvent.click(trigger());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("gives each (i) its own ids, so two on a page never describe each other", async () => {
    render(
      <>
        <SettingHelp help={SETTING_HELP.tieWindow} />
        <SettingHelp help={SETTING_HELP.sharedKey} />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "About Two or more prepared broadcasts on one key" }));
    const dialog = await screen.findByRole("dialog", { name: "Two or more prepared broadcasts on one key" });
    expect(dialog.textContent).toContain("Default: Use the soonest.");
    expect(dialog.textContent).not.toContain("30 minutes");
  });
});
