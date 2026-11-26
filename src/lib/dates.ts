/**
 * Google Tasks stores a due date only: the API takes an RFC 3339 timestamp and keeps its date.
 */

const DATE_PREFIX = /^(\d{4})-(\d{2})-(\d{2})/;

/** A date input Claude can fix. Its message is safe to show. */
export class DateInputError extends Error {
  override name = "DateInputError";
}

/**
 * "YYYY-MM-DD" (or an RFC 3339 string) as Google's midnight-UTC due value. The calendar date is
 * taken as written, never converted through UTC, so "2026-10-21T21:00:00-04:00" stays the 21st.
 */
export function toGoogleDue(value: string): string {
  const match = DATE_PREFIX.exec(value.trim());
  if (!match) throw new DateInputError(`Can't read "${value}" as a date. Use YYYY-MM-DD.`);
  const [, y, m, d] = match;
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  const isRealDate = date.getUTCFullYear() === Number(y) && date.getUTCMonth() === Number(m) - 1 && date.getUTCDate() === Number(d);
  if (!isRealDate) throw new DateInputError(`"${value}" is not a real calendar date.`);
  return date.toISOString();
}

/** The day after a date, as Google's midnight-UTC due value. */
export function dayAfter(value: string): string {
  const date = new Date(toGoogleDue(value));
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString();
}

/** The calendar date (YYYY-MM-DD) at `now` in an IANA time zone. */
export function todayIn(timeZone: string, now: Date): string {
  // en-CA formats dates as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
