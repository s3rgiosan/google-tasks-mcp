import { test } from "node:test";
import assert from "node:assert/strict";
import { ConfigError, DateInputError, assertTimeZone, dueBounds, toGoogleDue, todayIn } from "../../src/lib/dates.ts";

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

test("todayIn uses the time zone's calendar date", () => {
  // Summer: Lisbon is UTC+1, so 23:30 UTC is already the next day.
  assert.equal(todayIn("Europe/Lisbon", new Date("2026-07-15T23:30:00Z")), "2026-07-16");
  // Winter: Lisbon is UTC+0.
  assert.equal(todayIn("Europe/Lisbon", new Date("2026-01-15T23:30:00Z")), "2026-01-15");
});

test("toGoogleDue rejects trailing junk and impossible times", () => {
  for (const value of ["2026-10-215", "2026-10-21junk", "2026-10-21T25:99", "2026-10-21 10:00"]) {
    assert.throws(() => toGoogleDue(value), DateInputError, value);
  }
  assert.equal(toGoogleDue("2026-10-21T10:00:00Z"), "2026-10-21T00:00:00.000Z");
  assert.equal(toGoogleDue(" 2026-10-21 "), "2026-10-21T00:00:00.000Z");
});

test("dueBounds sends midday bounds, so Google's inclusive or exclusive handling doesn't matter", () => {
  assert.deepEqual(dueBounds("2026-07-01", "2026-07-16"), {
    dueMin: "2026-06-30T12:00:00.000Z",
    dueMax: "2026-07-16T12:00:00.000Z",
  });
  assert.deepEqual(dueBounds(undefined, undefined), { dueMin: undefined, dueMax: undefined });
});

test("dueBounds refuses due_after later than due_before", () => {
  assert.throws(() => dueBounds("2026-03-30", "2026-03-28"), DateInputError);
  assert.doesNotThrow(() => dueBounds("2026-03-28", "2026-03-28"));
});

test("assertTimeZone accepts IANA zones and refuses anything else", () => {
  assert.doesNotThrow(() => assertTimeZone("Europe/Lisbon"));
  assert.throws(() => assertTimeZone("Bad/Zone"), ConfigError);
});

test("todayIn gives the calendar date of the time zone it is asked for", () => {
  // 20:00 UTC on 15 July is already the 16th in Auckland (UTC+12).
  assert.equal(todayIn("Pacific/Auckland", new Date("2026-07-15T20:00:00Z")), "2026-07-16");
  // 05:00 UTC on 15 July is still the 14th in Los Angeles (UTC-7).
  assert.equal(todayIn("America/Los_Angeles", new Date("2026-07-15T05:00:00Z")), "2026-07-14");
});

test("toGoogleDue rejects a time that is out of range", () => {
  for (const value of ["2026-10-21T25:00:00Z", "2026-10-21T10:99:00+00:00"]) {
    assert.throws(() => toGoogleDue(value), DateInputError, value);
  }
  assert.equal(toGoogleDue("2026-10-21T10:59:00+00:00"), "2026-10-21T00:00:00.000Z");
});
