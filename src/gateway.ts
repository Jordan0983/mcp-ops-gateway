import type { Principal } from "./auth.js";
import { type AuditLog, summarizeArgs, type Decision } from "./audit.js";
import type { Scope } from "./config.js";
import type { Store } from "./store.js";

export type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

export const ok = (value: unknown): ToolResult => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
});

export const fail = (message: string): ToolResult => ({
  content: [{ type: "text", text: message }],
  isError: true,
});

/** Errors whose message is safe to show the caller. Anything else becomes a generic message. */
export class SafeError extends Error {}

export interface ToolPolicy {
  name: string;
  scope?: Scope;
  /** Cost in abstract units, counted against the token's daily budget. These are estimates, not money. */
  cost: number;
}

export interface GuardDeps {
  store: Store;
  audit: AuditLog;
  now?: () => number;
  isSafeError?: (e: unknown) => boolean;
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const usageKey = (id: string, ms: number) => `usage:${id}:${day(ms)}`;

/**
 * Wraps every tool call with the same checks, in this order:
 * scope, rate limit, daily budget, then the handler. Every outcome is written to the audit log.
 * If storage fails, the call is refused (fail closed).
 */
export function createGuard(deps: GuardDeps) {
  const now = deps.now ?? Date.now;
  const safe = deps.isSafeError ?? ((e: unknown) => e instanceof SafeError);

  return async function guard(
    principal: Principal,
    policy: ToolPolicy,
    args: unknown,
    handler: () => Promise<ToolResult>,
  ): Promise<ToolResult> {
    const started = now();
    const record = (decision: Decision, units: number, error?: string) =>
      deps.audit.record({
        ts: new Date(started).toISOString(),
        tokenId: principal.id,
        tool: policy.name,
        args: summarizeArgs(args),
        decision,
        ms: now() - started,
        units,
        ...(error ? { error } : {}),
      });

    if (policy.scope && !principal.scopes.includes(policy.scope)) {
      await record("denied_scope", 0, `missing scope ${policy.scope}`);
      return fail(`Not permitted: this token lacks the ${policy.scope} scope.`);
    }

    const key = usageKey(principal.id, started);
    try {
      const windowKey = `rl:${principal.id}:${Math.floor(started / 60_000)}`;
      const count = await deps.store.incrWindow(windowKey, 61);
      if (count > principal.ratePerMinute) {
        const retry = Math.max(1, 60 - Math.floor((started % 60_000) / 1000));
        await record("denied_rate", 0, "rate limit");
        return fail(`Rate limit reached (${principal.ratePerMinute} calls a minute). Try again in about ${retry} seconds.`);
      }

      if (policy.cost > 0) {
        const units = await deps.store.hincr(key, "units", policy.cost, 172_800);
        if (units > principal.dailyBudget) {
          await deps.store.hincr(key, "units", -policy.cost);
          await record("denied_budget", 0, "daily budget");
          return fail(`Daily budget of ${principal.dailyBudget} units is used up. It resets at 00:00 UTC.`);
        }
      }
      await deps.store.hincr(key, "calls", 1, 172_800);
    } catch {
      deps.audit.log({ level: "error", msg: "gateway storage unavailable", tokenId: principal.id, tool: policy.name });
      return fail("The gateway could not check limits right now, so the call was refused. Try again shortly.");
    }

    try {
      const result = await handler();
      await record(result.isError ? "error" : "ok", policy.cost, result.isError ? "tool returned an error" : undefined);
      return result;
    } catch (err) {
      const message = safe(err) ? (err as Error).message : "Internal error";
      await record("error", policy.cost, message);
      return fail(message);
    }
  };
}

export type Guard = ReturnType<typeof createGuard>;
