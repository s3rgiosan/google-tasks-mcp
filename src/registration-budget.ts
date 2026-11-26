/**
 * One Durable Object that counts accepted client registrations per UTC day. Each registration is
 * a KV write, and the Workers Free plan allows 1,000 KV writes a day, so a flood of registrations
 * stops at this budget instead of using up the writes token refreshes need. Durable Object
 * storage is separate from KV.
 */
import { DurableObject } from "cloudflare:workers";
import { takeFromDailyBudget, type DailyCount } from "./lib/budget.js";

const KEY = "registrations";

export class RegistrationBudget extends DurableObject {
  /** Whether one more registration fits in today's budget of `limit`. */
  async take(limit: number): Promise<boolean> {
    const today = new Date().toISOString().slice(0, 10);
    const { allowed, state } = takeFromDailyBudget(await this.ctx.storage.get<DailyCount>(KEY), today, limit);
    if (allowed) await this.ctx.storage.put(KEY, state);
    return allowed;
  }
}
