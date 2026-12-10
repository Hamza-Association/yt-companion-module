import { useEffect, useId, useRef, useState } from "react";
import { CalendarDays, X } from "lucide-react";
import { enGB } from "date-fns/locale/en-GB";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Field, FieldDescription, FieldTitle } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { useNow } from "../hooks/use-now.js";
import {
  browserTimeZone,
  dateTimeHint,
  fieldStatus,
  formatChosenDay,
  isPastDay,
  joinLocalInput,
  labelPastDay,
  parseTimeOfDay,
  splitLocalInput,
  timeZoneHint,
  type FieldStatus,
} from "../lib/dateTimeField.js";

/**
 * The date and time input shared by Prepare and Edit (spec 4.22): a day, picked from a calendar,
 * and a time of day, typed on a 24-hour clock, in the operator's own zone.
 *
 * The value crossing the boundary is still one `YYYY-MM-DDTHH:mm` string, and it exists only when
 * both halves are given. Each half is kept while the other changes, so choosing a day keeps the
 * time and retyping the time keeps the day. `onChange` also says whether the field is empty, whole
 * or half-given, because half a start time is not "no start time".
 *
 * Keyboard: the day button opens the calendar with focus on the chosen day (or today); the arrow
 * keys, Page Up and Page Down move through it, Enter chooses, and Escape closes the calendar only,
 * returning focus to the day button — Radix closes the innermost layer, so a surrounding dialog
 * stays open.
 */
export function DateTimeField({
  label,
  value,
  onChange,
  disabled = false,
  subject = "start",
  clearable = false,
  required = false,
  describedBy,
  zone = browserTimeZone(),
  showZone = true,
}: {
  label: string;
  value: string;
  onChange: (value: string, status: FieldStatus) => void;
  /** Locks both halves, as while the form is busy. */
  disabled?: boolean;
  /** Keeps the hints' words right for an end time. */
  subject?: "start" | "end";
  /** Offers to empty both halves (an end time can be removed; a start cannot). */
  clearable?: boolean;
  required?: boolean;
  /** Ids of further text read with both halves, such as a reason the field is locked. */
  describedBy?: string;
  zone?: string;
  /**
   * Says which clock the time is on. A second field beside one that already says it (an end next
   * to its start) passes false; its warnings still show.
   */
  showZone?: boolean;
}) {
  const id = useId();
  const labelId = `${id}-label`;
  const dayTextId = `${id}-day`;
  const hintId = `${id}-hint`;
  const now = useNow(30_000);

  const initial = splitLocalInput(value);
  const [day, setDay] = useState<Date | null>(initial.day);
  const [timeText, setTimeText] = useState(initial.time);
  const [month, setMonth] = useState<Date>(initial.day ?? new Date());
  const [open, setOpen] = useState(false);
  const [typing, setTyping] = useState(false);
  const timeRef = useRef<HTMLInputElement>(null);
  const focusTimeOnClose = useRef(false);
  // The last value this field handed up. A different value arriving from outside is the form
  // speaking (a reset, a re-read), so both halves follow it; our own value coming back does not
  // wipe a half the operator has given but not yet finished.
  const emitted = useRef(value);

  useEffect(() => {
    if (value === emitted.current) return;
    emitted.current = value;
    const parts = splitLocalInput(value);
    setDay(parts.day);
    setTimeText(parts.time);
    if (parts.day) setMonth(parts.day);
  }, [value]);

  const emit = (nextDay: Date | null, nextText: string) => {
    const next = joinLocalInput(nextDay, parseTimeOfDay(nextText) ?? "");
    emitted.current = next;
    onChange(next, fieldStatus(nextDay, nextText));
  };

  const chooseDay = (chosen: Date | undefined) => {
    if (!chosen) return;
    setDay(chosen);
    emit(chosen, timeText);
    // Choosing the day already chosen closes the calendar too; there is no "unchoose".
    focusTimeOnClose.current = timeText.trim() === "";
    setOpen(false);
  };

  const read = dateTimeHint({ day, timeText, now: new Date(now), zone, subject });
  // While the time is being typed, a half-typed "1" is not yet an error worth saying out loud.
  const hint = typing && read.tone === "invalid" ? { text: timeZoneHint(zone), tone: "muted" as const } : read;
  const invalid = hint.tone === "invalid";
  const showHint = showZone || hint.tone !== "muted";
  const described = [showHint ? hintId : null, describedBy].filter(Boolean).join(" ") || undefined;
  const hasValue = day !== null || timeText.trim() !== "";

  return (
    <Field aria-labelledby={labelId} aria-describedby={described} data-disabled={disabled || undefined}>
      <FieldTitle id={labelId}>{label}</FieldTitle>
      <div className="flex flex-wrap items-center gap-2">
        <Popover
          open={open}
          onOpenChange={(next) => {
            if (next) {
              focusTimeOnClose.current = false;
              if (day) setMonth(day);
            }
            setOpen(next);
          }}
        >
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              aria-labelledby={`${labelId} ${dayTextId}`}
              aria-describedby={described}
              // No aria-required here: it is not allowed on a button (axe aria-allowed-attr), and a
              // screen reader may drop the whole control's ARIA over it. The time box carries it.
              className={cn("min-w-44 justify-start font-normal tabular-nums", !day && "text-muted-foreground")}
            >
              <CalendarDays data-icon="inline-start" aria-hidden />
              <span id={dayTextId}>{formatChosenDay(day)}</span>
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className="w-auto p-0"
            aria-label={`${label}: choose a day`}
            // Focus goes to the day DayPicker keeps in the tab order (the chosen day, else today),
            // not to the month buttons Radix would pick. Done here rather than with DayPicker's own
            // autoFocus, which runs before a surrounding dialog has let go of focus.
            onOpenAutoFocus={(e) => {
              e.preventDefault();
              const root = e.currentTarget as HTMLElement | null;
              root?.querySelector<HTMLButtonElement>('[role="grid"] button[tabindex="0"]')?.focus();
            }}
            onCloseAutoFocus={(e) => {
              if (focusTimeOnClose.current) {
                e.preventDefault();
                timeRef.current?.focus();
              }
            }}
          >
            <Calendar
              mode="single"
              required
              selected={day ?? undefined}
              onSelect={chooseDay}
              month={month}
              onMonthChange={setMonth}
              weekStartsOn={1}
              showOutsideDays
              locale={enGB}
              modifiers={{ past: (d: Date) => isPastDay(d, new Date(now)) }}
              // Past days are dimmed and named "past", never refused: retiming to the past is legal.
              modifiersClassNames={{ past: "text-muted-foreground" }}
              labels={{
                labelDayButton: (date, modifiers, _options, dateLib) => {
                  let name = dateLib ? dateLib.format(date, "PPPP") : date.toDateString();
                  if (modifiers.today) name = `Today, ${name}`;
                  if (modifiers.selected) name = `${name}, chosen`;
                  return labelPastDay(name, Boolean(modifiers.past));
                },
              }}
              // Bigger days on a phone; the desktop size elsewhere.
              className="[--cell-size:--spacing(10)] sm:[--cell-size:--spacing(8)]"
            />
          </PopoverContent>
        </Popover>
        <Input
          ref={timeRef}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          enterKeyHint="done"
          placeholder="HH:MM"
          aria-label={`${label} — time of day`}
          aria-describedby={described}
          aria-invalid={invalid || undefined}
          aria-required={required || undefined}
          disabled={disabled}
          value={timeText}
          onFocus={() => setTyping(true)}
          onChange={(e) => {
            setTimeText(e.target.value);
            emit(day, e.target.value);
          }}
          onBlur={() => {
            setTyping(false);
            // Shown back the way it was read, so "1930" settles as "19:30".
            const read = parseTimeOfDay(timeText);
            if (read && read !== timeText) setTimeText(read);
          }}
          className="w-24 tabular-nums"
        />
        {clearable && hasValue && !disabled && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setDay(null);
              setTimeText("");
              emit(null, "");
            }}
            aria-label={`Clear ${label.toLowerCase()}`}
          >
            <X data-icon="inline-start" aria-hidden />
            Clear
          </Button>
        )}
      </div>
      {showHint && (
        <FieldDescription
          id={hintId}
          className={cn(hint.tone === "warning" && "text-warning", hint.tone === "invalid" && "text-destructive")}
        >
          {hint.text}
        </FieldDescription>
      )}
    </Field>
  );
}
