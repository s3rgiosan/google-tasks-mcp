/**
 * Google Tasks stores a due date only: the API takes an RFC 3339 timestamp and keeps its date.
 */

/** "YYYY-MM-DD", alone or as the start of an RFC 3339 date-time. */
const DATE_INPUT = /^(\d{4})-(\d{2})-(\d{2})(T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

/** A date input Claude can fix. Its message is safe to show. */
export class DateInputError extends Error {
  override name = "DateInputError";
}

/** A server setting that is wrong. Its message is safe to show. */
export class ConfigError extends Error {
  override name = "ConfigError";
}

/** Throws a ConfigError unless `timeZone` is an IANA time zone this runtime knows. */
export function assertTimeZone(timeZone: string): void {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone });
  } catch {
    throw new ConfigError(`The server's TIME_ZONE "${timeZone}" is not a valid IANA time zone. Tell the server owner.`);
  }
}

/**
 * "YYYY-MM-DD" (or an RFC 3339 string) as Google's midnight-UTC due value. The calendar date is
 * taken as written, never converted through UTC, so "2026-10-21T21:00:00-04:00" stays the 21st.
 */
export function toGoogleDue(value: string): string {
  const input = value.trim();
  const match = DATE_INPUT.exec(input);
  const timeIsValid = match?.[4] === undefined || !Number.isNaN(Date.parse(input));
  if (!match || !timeIsValid) throw new DateInputError(`Can't read "${value}" as a date. Use YYYY-MM-DD.`);
  const [, y, m, d] = match;
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  const isRealDate = date.getUTCFullYear() === Number(y) && date.getUTCMonth() === Number(m) - 1 && date.getUTCDate() === Number(d);
  if (!isRealDate) throw new DateInputError(`"${value}" is not a real calendar date.`);
  return date.toISOString();
}

/**
 * Google's dueMin/dueMax for inclusive YYYY-MM-DD bounds. Due values are always midnight UTC, so
 * bounds at midday select the same days whether Google treats them as inclusive or exclusive.
 */
export function dueBounds(after: string | undefined, before: string | undefined): { dueMin?: string; dueMax?: string } {
  if (after !== undefined && before !== undefined && toGoogleDue(after) > toGoogleDue(before)) {
    throw new DateInputError(`due_after (${after}) is later than due_before (${before}).`);
  }
  return {
    dueMin: after === undefined ? undefined : middayOf(toGoogleDue(after), -1),
    dueMax: before === undefined ? undefined : middayOf(toGoogleDue(before), 0),
  };
}

/** Midday UTC, `offsetDays` from a midnight-UTC due value. */
function middayOf(due: string, offsetDays: number): string {
  const date = new Date(due);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  date.setUTCHours(12);
  return date.toISOString();
}

/** The calendar date (YYYY-MM-DD) at `now` in an IANA time zone. */
export function todayIn(timeZone: string, now: Date): string {
  // en-CA formats dates as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
