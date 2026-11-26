import { test } from "node:test";
import assert from "node:assert/strict";
import { DateInputError, dayAfter, toGoogleDue, todayIn } from "../../src/lib/dates.ts";

test("toGoogleDue keeps the calendar date as written", () => {
  assert.equal(toGoogleDue("2026-10-21"), "2026-10-21T00:00:00.000Z");
  // A late-evening time with a negative offset stays on the 21st.
  assert.equal(toGoogleDue("2026-10-21T21:00:00-04:00"), "2026-10-21T00:00:00.000Z");
});

test("toGoogleDue rejects impossible and unreadable dates", () => {
  for (const value of ["2026-02-30", "2026-13-01", "tomorrow", ""]) {
    assert.throws(() => toGoogleDue(value), DateInputError, value);
  }
});

test("dayAfter rolls over months and years", () => {
  assert.equal(dayAfter("2026-01-31"), "2026-02-01T00:00:00.000Z");
  assert.equal(dayAfter("2026-12-31"), "2027-01-01T00:00:00.000Z");
});

test("todayIn uses the time zone's calendar date", () => {
  // Summer: Lisbon is UTC+1, so 23:30 UTC is already the next day.
  assert.equal(todayIn("Europe/Lisbon", new Date("2026-07-15T23:30:00Z")), "2026-07-16");
  // Winter: Lisbon is UTC+0.
  assert.equal(todayIn("Europe/Lisbon", new Date("2026-01-15T23:30:00Z")), "2026-01-15");
});
