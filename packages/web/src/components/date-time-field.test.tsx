// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import type { FieldStatus } from "../lib/dateTimeField.js";
import { DateTimeField } from "./date-time-field.js";

/**
 * The date and time input (spec 4.22, parity 325–333): two halves, a value only when both are
 * given, a calendar that needs no mouse, and Escape that closes only the calendar.
 */

beforeAll(() => {
  // Radix positions the calendar with a ResizeObserver, which jsdom does not have.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 8, 4, 12, 0));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Harness({
  initial = "",
  disabled = false,
  onChange,
}: {
  initial?: string;
  disabled?: boolean;
  onChange?: (value: string, status: FieldStatus) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <DateTimeField
        label="Starts"
        value={value}
        zone="Europe/Istanbul"
        disabled={disabled}
        onChange={(v, s) => {
          setValue(v);
          onChange?.(v, s);
        }}
      />
      <output data-testid="value">{value}</output>
      <button type="button" onClick={() => setValue("")}>
        Clear from outside
      </button>
    </>
  );
}

const dayButton = () => screen.getByRole("button", { name: /^Starts / });
const timeInput = () => screen.getByRole("textbox", { name: "Starts — time of day" }) as HTMLInputElement;
const valueShown = () => screen.getByTestId("value").textContent;
const grid = () => screen.getByRole("grid");
const dayCell = (name: RegExp) => within(grid()).getByRole("button", { name });

describe("the two halves", () => {
  it("reads weekday first, names the time half, and has a value only when both are given", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    expect(dayButton().textContent).toContain("Pick a day");
    fireEvent.change(timeInput(), { target: { value: "19:30" } });
    expect(onChange).toHaveBeenLastCalledWith("", "partial");
    expect(valueShown()).toBe("");
    fireEvent.click(dayButton());
    fireEvent.click(dayCell(/Saturday, 5 September 2026/));
    expect(onChange).toHaveBeenLastCalledWith("2026-09-05T19:30", "complete");
    expect(dayButton().textContent).toContain("Sat 5 Sept 2026");
  });

  it("puts the label on the day, so the chosen date is read with it", () => {
    render(<Harness initial="2026-09-04T19:00" />);
    expect(screen.getByRole("button", { name: "Starts Fri 4 Sept 2026" })).toBeTruthy();
  });

  it("keeps the time when a day is chosen, and the day when the time is retyped", () => {
    render(<Harness initial="2026-09-04T19:00" />);
    fireEvent.click(dayButton());
    fireEvent.click(dayCell(/Monday, 7 September 2026/));
    expect(valueShown()).toBe("2026-09-07T19:00");
    fireEvent.change(timeInput(), { target: { value: "2045" } });
    expect(valueShown()).toBe("2026-09-07T20:45");
    fireEvent.blur(timeInput());
    expect(timeInput().value).toBe("20:45");
  });

  it("does not lose a half when the other is still missing", () => {
    render(<Harness />);
    fireEvent.click(dayButton());
    fireEvent.click(dayCell(/Saturday, 5 September 2026/));
    expect(valueShown()).toBe("");
    expect(dayButton().textContent).toContain("Sat 5 Sept 2026");
    fireEvent.change(timeInput(), { target: { value: "19:30" } });
    expect(valueShown()).toBe("2026-09-05T19:30");
  });
});

describe("the hints", () => {
  it("asks for a time, says a start has gone by, else names the clock", () => {
    render(<Harness />);
    expect(screen.getByText("Your time zone: Europe/Istanbul.")).toBeTruthy();
    fireEvent.click(dayButton());
    fireEvent.click(dayCell(/Friday, 4 September 2026/));
    expect(screen.getByText("Add a start time.")).toBeTruthy();
    fireEvent.change(timeInput(), { target: { value: "09:00" } });
    fireEvent.blur(timeInput());
    expect(screen.getByText("That start has already gone by.")).toBeTruthy();
  });

  it("marks a time that cannot be read as invalid once the operator leaves it", () => {
    render(<Harness initial="2026-09-05T19:00" />);
    fireEvent.focus(timeInput());
    fireEvent.change(timeInput(), { target: { value: "7.75" } });
    expect(timeInput().getAttribute("aria-invalid")).toBeNull();
    fireEvent.blur(timeInput());
    expect(timeInput().getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText(/24-hour time/)).toBeTruthy();
  });
});

describe("the calendar", () => {
  it("lets a past day be chosen, and names it past", () => {
    render(<Harness initial="2026-09-04T19:00" />);
    fireEvent.click(dayButton());
    const past = dayCell(/Wednesday, 2 September 2026, past/);
    expect((past as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(past);
    expect(valueShown()).toBe("2026-09-02T19:00");
  });

  it("starts weeks on Monday and shows the neighbouring months' days", () => {
    render(<Harness initial="2026-09-04T19:00" />);
    fireEvent.click(dayButton());
    const headers = [...grid().querySelectorAll("th")].map((h) => h.getAttribute("aria-label"));
    expect(headers[0]).toBe("Monday");
    // September 2026 starts on a Tuesday, so Monday 31 August leads the first week.
    expect(dayCell(/Monday, 31 August 2026/)).toBeTruthy();
  });

  it("moves through the grid with the arrow keys and chooses with the keyboard", async () => {
    render(<Harness initial="2026-09-04T19:00" />);
    fireEvent.click(dayButton());
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toMatch(/Friday, 4 September 2026/));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toMatch(/Saturday, 5 September 2026/));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toMatch(/Saturday, 12 September 2026/));
    // Enter on a focused button is a click.
    fireEvent.click(document.activeElement!);
    expect(valueShown()).toBe("2026-09-12T19:00");
    await waitFor(() => expect(screen.queryByRole("grid")).toBeNull());
  });

  it("closes when the chosen day is pressed again, keeping it chosen", async () => {
    render(<Harness initial="2026-09-04T19:00" />);
    fireEvent.click(dayButton());
    fireEvent.click(dayCell(/Friday, 4 September 2026/));
    await waitFor(() => expect(screen.queryByRole("grid")).toBeNull());
    expect(valueShown()).toBe("2026-09-04T19:00");
  });

  it("keeps the browsed month while the time is edited", () => {
    render(<Harness initial="2026-09-04T19:00" />);
    fireEvent.click(dayButton());
    fireEvent.click(screen.getByRole("button", { name: /next month/i }));
    expect(grid().getAttribute("aria-label")).toMatch(/October 2026/);
    fireEvent.change(timeInput(), { target: { value: "20:00" } });
    expect(grid().getAttribute("aria-label")).toMatch(/October 2026/);
  });

  it("closes on Escape without closing the dialog around it, and gives focus back to the day", async () => {
    const onOpenChange = vi.fn();
    render(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogTitle>Edit</DialogTitle>
          <DialogDescription>Form</DialogDescription>
          <Harness initial="2026-09-04T19:00" />
        </DialogContent>
      </Dialog>,
    );
    fireEvent.click(dayButton());
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toMatch(/4 September 2026/));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("grid")).toBeNull());
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(dayButton()));
  });
});

describe("from outside", () => {
  it("locks both halves while the form is busy", () => {
    render(<Harness initial="2026-09-04T19:00" disabled />);
    expect((dayButton() as HTMLButtonElement).disabled).toBe(true);
    expect(timeInput().disabled).toBe(true);
  });

  it("empties both halves when the form clears it", () => {
    render(<Harness initial="2026-09-04T19:00" />);
    fireEvent.click(screen.getByRole("button", { name: "Clear from outside" }));
    expect(dayButton().textContent).toContain("Pick a day");
    expect(timeInput().value).toBe("");
  });

  it("can leave the clock line to a field beside it, and still warns", () => {
    render(<DateTimeField label="Ends" subject="end" value="" zone="Europe/Istanbul" showZone={false} onChange={() => {}} />);
    expect(screen.queryByText(/Your time zone/)).toBeNull();
    const time = screen.getByRole("textbox", { name: "Ends — time of day" });
    fireEvent.change(time, { target: { value: "25:99" } });
    fireEvent.blur(time);
    expect(screen.getByText(/24-hour time/)).toBeTruthy();
  });
});

describe("accessible markup (tester's audit, round 2)", () => {
  it("puts required on the time box only: aria-required is not allowed on a button", () => {
    render(<DateTimeField label="Starts" value="" required zone="Europe/Istanbul" onChange={() => {}} />);
    expect(dayButton().hasAttribute("aria-required")).toBe(false);
    expect(timeInput().getAttribute("aria-required")).toBe("true");
  });
});
