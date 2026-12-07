/**
 * The date-and-time control's own arithmetic (issue 075), kept out of the component so the part
 * that can be wrong by a day is testable without a calendar on screen.
 *
 * The control edits a day and a clock separately, but the value it hands the form is still the
 * one `datetime-local` string `localInputToIso` has always read. Nothing downstream — not the
 * form, not the request body, not the server — knows the picker changed.
 */

const pad = (n: number) => String(n).padStart(2, "0");

/** The day and the clock, as the calendar and the time field each want them. */
export interface Parts {
  day: Date | null;
  time: string;
}

/** Reads a `YYYY-MM-DDTHH:mm` value into the two halves the control edits. */
export function splitLocalInput(value: string): Parts {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value.trim());
  if (!m) return { day: null, time: "" };
  const [, y, mo, d, h, min] = m;
  return { day: new Date(Number(y), Number(mo) - 1, Number(d)), time: `${h}:${min}` };
}

/** Puts them back together. Either half missing means there is no start time yet, not midnight. */
export function joinLocalInput(day: Date | null, time: string): string {
  if (!day || !/^\d{2}:\d{2}/.test(time)) return "";
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}T${time.slice(0, 5)}`;
}

/**
 * The chosen day, weekday first.
 *
 * The weekday leads because it is the thing being decided when a service or a show is scheduled —
 * and it is precisely what the native `datetime-local` control never says. Fixed to `en-GB` so
 * the collapsed field reads the same as the calendar's own weekday headers beneath it.
 */
export function formatChosenDay(day: Date | null): string {
  if (!day) return "Pick a day";
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  })
    .format(day)
    .replace(/,/g, "");
}

/**
 * A day earlier than the one it is now — the calendar's `past` modifier.
 *
 * Compared by calendar day, not by instant: the grid colours whole cells, and today is not a
 * past day at 19:30 merely because most of it has gone. Whether the *start* has already passed
 * is a finer question, answered by `isPastStart`.
 */
export function isPastDay(day: Date, now: Date): boolean {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return new Date(day.getFullYear(), day.getMonth(), day.getDate()) < midnight;
}

/**
 * Whether the start the operator has given has already gone by.
 *
 * The note this drives is a remark, not a refusal — YouTube accepts a start time in the past, and
 * an operator retiming a show that already began means it.
 */
export function isPastStart(value: string, now: Date): boolean {
  const { day, time } = splitLocalInput(value);
  if (!day || time === "") return false;
  const [h, min] = time.split(":").map(Number);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, min) < now;
}

/** The zone the control reads against. Takes the name so a test does not depend on the machine. */
export function timeZoneHint(zone: string | undefined): string {
  return zone ? `Your own clock — ${zone}.` : "Your own clock.";
}

/** What the browser says the operator's zone is, where it will say. */
export function browserTimeZone(): string | undefined {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
}

/**
 * A typed time of day, read as `HH:MM` on a 24-hour clock, or null when it is not one.
 *
 * The time half is typed rather than picked from the browser's own time control, because that
 * control shows AM and PM wherever the browser's locale does, and a mosque timetable is written in
 * 24-hour time. A phone's number pad often has no colon, so the bare digits are enough ("1930",
 * "930", "19"). A trailing am or pm is honoured rather than refused, so "7:30 pm" cannot be read
 * as the morning.
 */
export function parseTimeOfDay(text: string): string | null {
  const m = /^(\d{1,2})(?:[:.h ]?(\d{2}))?\s*(am|pm)?$/i.exec(text.trim());
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] === undefined ? 0 : Number(m[2]);
  const meridiem = m[3]?.toLowerCase();
  if (meridiem) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (meridiem === "pm" ? 12 : 0);
  }
  if (h > 23 || min > 59) return null;
  return `${pad(h)}:${pad(min)}`;
}

/** Whether a field holds a whole value, nothing, or half of one (a day without a time, or a time
 * that does not read). Half a value is not "no value": the form must not treat it as cleared. */
export type FieldStatus = "empty" | "complete" | "partial";

export function fieldStatus(day: Date | null, timeText: string): FieldStatus {
  if (!day && timeText.trim() === "") return "empty";
  return day && parseTimeOfDay(timeText) ? "complete" : "partial";
}

export interface DateTimeHint {
  text: string;
  /** muted: a plain note; warning: worth a second look; invalid: the field cannot be read. */
  tone: "muted" | "warning" | "invalid";
}

/**
 * The one line under the control (spec 4.22): what is missing or late, else whose clock it is.
 * `subject` keeps the words right for an end time as well as a start.
 */
export function dateTimeHint(input: {
  day: Date | null;
  timeText: string;
  now: Date;
  zone: string | undefined;
  subject: "start" | "end";
}): DateTimeHint {
  const { day, timeText, now, zone, subject } = input;
  const typed = timeText.trim();
  const time = typed === "" ? null : parseTimeOfDay(typed);
  if (typed !== "" && time === null)
    return { text: "Type the time as hours and minutes on a 24-hour clock, for example 19:30.", tone: "invalid" };
  if (day && time === null)
    return { text: subject === "start" ? "Add a start time." : "Add an end time.", tone: "warning" };
  if (!day && time !== null) return { text: "Pick a day for this time.", tone: "warning" };
  if (day && time !== null && isPastStart(joinLocalInput(day, time), now))
    return { text: `That ${subject} has already gone by.`, tone: "warning" };
  return { text: timeZoneHint(zone), tone: "muted" };
}

/** The calendar's name for a day, with "past" added for a day already gone (spec 4.22). */
export function labelPastDay(label: string, past: boolean): string {
  return past ? `${label}, past` : label;
}
