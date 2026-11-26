import { test } from "node:test";
import assert from "node:assert/strict";
import { takeFromDailyBudget } from "../../src/lib/budget.ts";

test("takeFromDailyBudget allows up to the limit in one day", () => {
  let state = undefined;
  for (let i = 1; i <= 3; i++) {
    const result = takeFromDailyBudget(state, "2026-07-15", 3);
    assert.equal(result.allowed, true, `take ${i}`);
    state = result.state;
  }
  assert.deepEqual(takeFromDailyBudget(state, "2026-07-15", 3), { allowed: false, state: { day: "2026-07-15", count: 3 } });
});

test("takeFromDailyBudget starts again on a new day", () => {
  const result = takeFromDailyBudget({ day: "2026-07-15", count: 3 }, "2026-07-16", 3);
  assert.deepEqual(result, { allowed: true, state: { day: "2026-07-16", count: 1 } });
});

test("takeFromDailyBudget refuses everything when the limit is 0 or not a number", () => {
  assert.equal(takeFromDailyBudget(undefined, "2026-07-15", 0).allowed, false);
  assert.equal(takeFromDailyBudget(undefined, "2026-07-15", Number.NaN).allowed, false);
});
