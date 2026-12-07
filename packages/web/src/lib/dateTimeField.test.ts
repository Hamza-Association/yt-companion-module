import { describe, expect, it } from "vitest";
import {
  dateTimeHint,
  fieldStatus,
  formatChosenDay,
  isPastDay,
  isPastStart,
  joinLocalInput,
  labelPastDay,
  parseTimeOfDay,
  splitLocalInput,
  timeZoneHint,
} from "./dateTimeField.js";
import { localInputToIso } from "./prepareForm.js";

describe("splitLocalInput", () => {
  it("splits a datetime-local value into the day and the time the control edits separately", () => {
    // The calendar owns the day and the time field owns the clock, but the value crossing the
    // form's boundary stays the one string `localInputToIso` already reads.
    const { day, time } = splitLocalInput("2026-09-04T19:00");
    expect(day).toEqual(new Date(2026, 8, 4));
    expect(time).toBe("19:00");
  });
});

describe("joinLocalInput", () => {
  it("puts the two halves back into the value the form sends", () => {
    expect(joinLocalInput(new Date(2026, 8, 4), "19:00")).toBe("2026-09-04T19:00");
  });
});

describe("the value crossing the form boundary", () => {
  it("still round-trips through localInputToIso, so the request body is unchanged", () => {
    // The whole point of splitting the control and not the value: the ISO string the server
    // receives is the one the native input used to produce.
    const { day, time } = splitLocalInput("2026-09-04T19:00");
    const rejoined = joinLocalInput(day, time);
    expect(localInputToIso(rejoined)).toBe(localInputToIso("2026-09-04T19:00"));
    expect(localInputToIso(rejoined)).toBe(new Date(2026, 8, 4, 19, 0).toISOString());
  });

  it("is empty until both halves are answered, so the form keeps refusing", () => {
    // A day with no clock is not midnight — it is a start time the operator has not finished
    // giving. Defaulting it would schedule a service at 00:00 without anyone choosing that.
    expect(joinLocalInput(new Date(2026, 8, 4), "")).toBe("");
    expect(joinLocalInput(null, "19:00")).toBe("");
    expect(splitLocalInput("")).toEqual({ day: null, time: "" });
  });
});

describe("formatChosenDay", () => {
  it("leads with the weekday, because that is what scheduling a service decides", () => {
    // The native control's failing, named in the issue: it never says which day of the week a
    // date falls on. Here the weekday is the first thing read, in the collapsed field too.
    expect(formatChosenDay(new Date(2026, 8, 4))).toBe("Fri 4 Sept 2026");
  });

  it("invites the press when no day is chosen yet", () => {
    expect(formatChosenDay(null)).toBe("Pick a day");
  });
});

describe("isPastDay", () => {
  const now = new Date(2026, 8, 4, 19, 30);

  it("marks a day before today, so the grid can discourage it without refusing it", () => {
    // Retiming to the past is legal in the API and occasionally intended, so the past is dimmed
    // and lit amber, never disabled.
    expect(isPastDay(new Date(2026, 8, 3), now)).toBe(true);
  });

  it("does not mark today, even once the hour it is now has gone by", () => {
    // The grid decides by calendar day. A 19:00 start chosen at 19:30 is a past *start* — the
    // note below the field says so — but today is not a past day.
    expect(isPastDay(new Date(2026, 8, 4), now)).toBe(false);
    expect(isPastDay(new Date(2026, 8, 5), now)).toBe(false);
  });
});

describe("isPastStart", () => {
  const now = new Date(2026, 8, 4, 19, 30);

  it("catches a start earlier today, which the grid cannot show", () => {
    expect(isPastStart("2026-09-04T19:00", now)).toBe(true);
    expect(isPastStart("2026-09-04T20:00", now)).toBe(false);
  });

  it("says nothing about a start that is not finished being given", () => {
    // No day, or no clock: there is nothing to be late for yet, and an amber note over a field
    // the operator is still filling in is an alarm that means nothing.
    expect(isPastStart("", now)).toBe(false);
  });
});

describe("timeZoneHint", () => {
  it("names the clock the times are read against, as the old hint only promised", () => {
    // "Your own clock" told the operator whose clock but never which one. On a hosted install
    // the browser and the server are not in the same place, and the difference is a service
    // scheduled hours out.
    expect(timeZoneHint("Europe/London")).toBe("Your own clock — Europe/London.");
  });

  it("falls back to the promise alone where the browser will not name a zone", () => {
    expect(timeZoneHint(undefined)).toBe("Your own clock.");
  });
});

describe("parseTimeOfDay", () => {
  it("reads a 24-hour time, as a mosque timetable writes it", () => {
    expect(parseTimeOfDay("19:30")).toBe("19:30");
    expect(parseTimeOfDay("05:07")).toBe("05:07");
    expect(parseTimeOfDay("00:00")).toBe("00:00");
    expect(parseTimeOfDay("23:59")).toBe("23:59");
  });

  it("takes the digits a phone's number pad can type, which has no colon", () => {
    // inputmode=numeric raises a keypad without ":" on many phones, so "1930" has to be enough.
    expect(parseTimeOfDay("1930")).toBe("19:30");
    expect(parseTimeOfDay("930")).toBe("09:30");
    expect(parseTimeOfDay("19")).toBe("19:00");
    expect(parseTimeOfDay("7")).toBe("07:00");
  });

  it("accepts the other separators people type", () => {
    expect(parseTimeOfDay("19.30")).toBe("19:30");
    expect(parseTimeOfDay(" 9:05 ")).toBe("09:05");
    expect(parseTimeOfDay("19h30")).toBe("19:30");
  });

  it("reads a 12-hour time with am or pm, so it is never misread as morning", () => {
    expect(parseTimeOfDay("7:30 pm")).toBe("19:30");
    expect(parseTimeOfDay("7:30PM")).toBe("19:30");
    expect(parseTimeOfDay("12:15 am")).toBe("00:15");
    expect(parseTimeOfDay("12 pm")).toBe("12:00");
  });

  it("refuses what is not a time of day, rather than guessing one", () => {
    for (const text of ["", "  ", "24:00", "19:60", "193", "tonight", "1:2", "13 pm", "12345"]) {
      expect(parseTimeOfDay(text)).toBeNull();
    }
  });
});

describe("dateTimeHint", () => {
  const now = new Date(2026, 8, 4, 19, 30);
  const day = new Date(2026, 8, 4);
  const zone = "Europe/Istanbul";

  it("names the clock while nothing is wrong", () => {
    expect(dateTimeHint({ day: new Date(2026, 8, 5), timeText: "19:00", now, zone, subject: "start" })).toEqual({
      text: "Your own clock — Europe/Istanbul.",
      tone: "muted",
    });
    expect(dateTimeHint({ day: null, timeText: "", now, zone, subject: "start" }).text).toBe(
      "Your own clock — Europe/Istanbul.",
    );
  });

  it("asks for the time once a day is chosen without one", () => {
    expect(dateTimeHint({ day, timeText: "", now, zone, subject: "start" })).toEqual({
      text: "Add a start time.",
      tone: "warning",
    });
    expect(dateTimeHint({ day, timeText: "", now, zone, subject: "end" }).text).toBe("Add an end time.");
  });

  it("says a start has gone by, including one earlier today", () => {
    expect(dateTimeHint({ day, timeText: "19:00", now, zone, subject: "start" })).toEqual({
      text: "That start has already gone by.",
      tone: "warning",
    });
    expect(dateTimeHint({ day: new Date(2026, 8, 1), timeText: "20:00", now, zone, subject: "end" }).text).toBe(
      "That end has already gone by.",
    );
  });

  it("explains the format when the typed time cannot be read", () => {
    expect(dateTimeHint({ day, timeText: "half seven", now, zone, subject: "start" })).toEqual({
      text: "Type the time as hours and minutes on a 24-hour clock, for example 19:30.",
      tone: "invalid",
    });
  });

  it("asks for the day when only a time is given", () => {
    expect(dateTimeHint({ day: null, timeText: "19:30", now, zone, subject: "start" })).toEqual({
      text: "Pick a day for this time.",
      tone: "warning",
    });
  });
});

describe("fieldStatus", () => {
  it("is complete only when both halves read, empty when neither is given, partial otherwise", () => {
    const day = new Date(2026, 8, 4);
    expect(fieldStatus(day, "19:30")).toBe("complete");
    expect(fieldStatus(null, "")).toBe("empty");
    expect(fieldStatus(null, "  ")).toBe("empty");
    expect(fieldStatus(day, "")).toBe("partial");
    expect(fieldStatus(null, "19:30")).toBe("partial");
    expect(fieldStatus(day, "nonsense")).toBe("partial");
  });
});

describe("labelPastDay", () => {
  it("adds that a day is past to the name a screen reader reads, without refusing it", () => {
    expect(labelPastDay("Thursday, September 3rd, 2026", true)).toBe("Thursday, September 3rd, 2026, past");
    expect(labelPastDay("Friday, September 4th, 2026", false)).toBe("Friday, September 4th, 2026");
  });
});
