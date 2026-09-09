import { Temporal } from "@js-temporal/polyfill";

export type PuzzleDay = {
  dateKey: string;
  nextRolloverAt: string;
};

export function assertTimeZone(timeZone: string): string {
  try {
    Temporal.Now.instant().toZonedDateTimeISO(timeZone);
    return timeZone;
  } catch {
    throw new Error(`Invalid IANA time zone: ${timeZone}`);
  }
}

export function puzzleDayAt(
  instant: Temporal.Instant,
  timeZone: string,
): PuzzleDay {
  const zone = assertTimeZone(timeZone);
  const local = instant.toZonedDateTimeISO(zone);
  const dateKey = local.toPlainDate().toString();
  const nextRolloverAt = local
    .toPlainDate()
    .add({ days: 1 })
    .toZonedDateTime({ timeZone: zone, plainTime: Temporal.PlainTime.from("00:00") })
    .toInstant()
    .toString();

  return { dateKey, nextRolloverAt };
}

export function currentPuzzleDay(timeZone: string, now = new Date()): PuzzleDay {
  return puzzleDayAt(Temporal.Instant.fromEpochMilliseconds(now.getTime()), timeZone);
}
