import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Principal } from "./auth.js";
import type { AuditLog } from "./audit.js";
import type { GithubClient } from "./github.js";
import { type Guard, ok, type ToolPolicy, usageKey } from "./gateway.js";
import type { Store } from "./store.js";

export interface ToolContext {
  principal: Principal;
  guard: Guard;
  github: GithubClient;
  store: Store;
  audit: AuditLog;
  now?: () => number;
}

const repoArg = z.string().min(3).max(201).describe("Repository as owner/name, for example tensorpass/aiconnect");

export const POLICIES = {
  github_get_repo: { name: "github_get_repo", scope: "github:read", cost: 1 },
  github_search_issues: { name: "github_search_issues", scope: "github:read", cost: 2 },
  github_recent_commits: { name: "github_recent_commits", scope: "github:read", cost: 2 },
  my_usage: { name: "my_usage", cost: 0 },
  admin_audit_tail: { name: "admin_audit_tail", scope: "admin:audit", cost: 0 },
} as const satisfies Record<string, ToolPolicy>;

/**
 * Builds a server for one authenticated request. Only tools the token's scopes allow are registered,
 * so tools/list never shows a caller a tool they cannot use. The guard still checks scope on every call.
 */
export function buildServer(ctx: ToolContext): McpServer {
  const server = new McpServer({ name: "mcp-ops-gateway", version: "0.1.0" });
  const has = (p: ToolPolicy) => !p.scope || ctx.principal.scopes.includes(p.scope);
  const run = (p: ToolPolicy, args: unknown, fn: () => Promise<any>) =>
    ctx.guard(ctx.principal, p, args, async () => ok(await fn()));

  if (has(POLICIES.github_get_repo)) {
    server.registerTool(
      "github_get_repo",
      {
        description: "Basic facts about a public GitHub repository: description, stars, open issues, licence, last push.",
        inputSchema: { repo: repoArg },
      },
      async (args) => run(POLICIES.github_get_repo, args, () => ctx.github.getRepo(args.repo)),
    );
  }

  if (has(POLICIES.github_search_issues)) {
    server.registerTool(
      "github_search_issues",
      {
        description: "Search issues in one public repository by words in the title or body.",
        inputSchema: {
          repo: repoArg,
          query: z.string().min(1).max(100).describe("Plain words to search for. Search qualifiers such as repo: are rejected."),
          state: z.enum(["open", "closed", "all"]).default("open"),
          limit: z.number().int().min(1).max(10).default(5),
        },
      },
      async (args) =>
        run(POLICIES.github_search_issues, args, () =>
          ctx.github.searchIssues(args.repo, args.query, args.state, args.limit),
        ),
    );
  }

  if (has(POLICIES.github_recent_commits)) {
    server.registerTool(
      "github_recent_commits",
      {
        description: "The most recent commits on a public repository's default branch.",
        inputSchema: { repo: repoArg, limit: z.number().int().min(1).max(10).default(5) },
      },
      async (args) => run(POLICIES.github_recent_commits, args, () => ctx.github.recentCommits(args.repo, args.limit)),
    );
  }

  server.registerTool(
    "my_usage",
    { description: "How many calls and budget units this token has used today (UTC), and its limits." },
    async () =>
      run(POLICIES.my_usage, {}, async () => {
        const used = await ctx.store.hgetall(usageKey(ctx.principal.id, (ctx.now ?? Date.now)()));
        return {
          token: ctx.principal.id,
          calls_today: used.calls ?? 0,
          units_today: used.units ?? 0,
          daily_budget: ctx.principal.dailyBudget,
          rate_per_minute: ctx.principal.ratePerMinute,
        };
      }),
  );

  if (has(POLICIES.admin_audit_tail)) {
    server.registerTool(
      "admin_audit_tail",
      {
        description: "The most recent audit log entries: who called which tool, when, and what the gateway decided.",
        inputSchema: { limit: z.number().int().min(1).max(50).default(10) },
      },
      async (args) => run(POLICIES.admin_audit_tail, args, () => ctx.audit.tail(args.limit)),
    );
  }

  return server;
}
