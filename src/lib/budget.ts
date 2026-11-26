/** A count of uses within one UTC day. */
export interface DailyCount {
  day: string;
  count: number;
}

/** Take one use from a daily budget of `limit`. The count starts again on a new day. */
export function takeFromDailyBudget(state: DailyCount | undefined, today: string, limit: number): { allowed: boolean; state: DailyCount } {
  const current = state?.day === today ? state : { day: today, count: 0 };
  const allowed = Number.isFinite(limit) && current.count < limit;
  return { allowed, state: allowed ? { day: today, count: current.count + 1 } : current };
}
