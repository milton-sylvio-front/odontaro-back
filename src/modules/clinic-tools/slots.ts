import { fromZonedTime, toZonedTime } from "date-fns-tz";

export interface TimeRange {
  startAt: Date;
  endAt: Date;
}

export function buildDaySlots(input: {
  date: string;
  timeZone: string;
  startTime: string;
  endTime: string;
  stepMinutes: number;
  durationMinutes: number;
  busy: TimeRange[];
  now?: Date;
}): Date[] {
  const open = fromZonedTime(`${input.date}T${input.startTime}:00`, input.timeZone);
  const close = fromZonedTime(`${input.date}T${input.endTime}:00`, input.timeZone);
  const now = input.now ?? new Date();
  const slots: Date[] = [];

  for (
    let cursor = open.getTime();
    cursor + input.durationMinutes * 60_000 <= close.getTime();
    cursor += input.stepMinutes * 60_000
  ) {
    const startAt = new Date(cursor);
    const endAt = new Date(cursor + input.durationMinutes * 60_000);
    if (startAt <= now) continue;
    const overlaps = input.busy.some(
      (range) => startAt < range.endAt && endAt > range.startAt,
    );
    if (!overlaps) slots.push(startAt);
  }

  return slots;
}

export function weekdayInTimeZone(date: string, timeZone: string): number {
  return toZonedTime(fromZonedTime(`${date}T12:00:00`, timeZone), timeZone).getDay();
}
