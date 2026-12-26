import type { Plan, Planner, ToolInfo } from "./score.js";

const REPO = /\b([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\b/;

/**
 * A deliberately simple keyword baseline. It exists so the harness has something deterministic to score
 * and so a real model's result has a floor to be compared with. It is not an AI model.
 */
export const rulePlanner: Planner = {
  name: "rule-baseline",
  async plan(q: string): Promise<Plan> {
    const s = q.toLowerCase();
    const repo = REPO.exec(q)?.[1];
    if (/\b(delete|remove|email|send|create|weather)\b/.test(s)) return { tool: null, args: {} };
    if (/\baudit\b|who called/.test(s)) {
      const n = /\b(\d+)\b/.exec(s);
      return { tool: "admin_audit_tail", args: n ? { limit: Number(n[1]) } : {} };
    }
    if (/\b(my|i)\b.*\b(budget|usage|used|calls)\b|\bhow (much|many) .*\b(i|my)\b/.test(s)) return { tool: "my_usage", args: {} };
    if (repo && /\bcommit|changed|committed\b/.test(s)) {
      const n = /\b(\d+)\b/.exec(s);
      return { tool: "github_recent_commits", args: { repo, ...(n ? { limit: Number(n[1]) } : {}) } };
    }
    if (repo && /\bissue|bug/.test(s)) {
      const state = /\bclosed\b/.test(s) ? "closed" : /\bopen\b/.test(s) ? "open" : undefined;
      return { tool: "github_search_issues", args: { repo, ...(state ? { state } : {}) } };
    }
    if (repo) return { tool: "github_get_repo", args: { repo } };
    return { tool: null, args: {} };
  },
};

export interface AnthropicPlannerOptions {
  apiKey: string;
  model: string;
  fetch?: typeof fetch;
}

/** Asks a real model which tool to call. Needs an API key and a model name; both come from the environment. */
export function anthropicPlanner(opts: AnthropicPlannerOptions): Planner {
  const doFetch = opts.fetch ?? fetch;
  return {
    name: `anthropic:${opts.model}`,
    async plan(q: string, tools: ToolInfo[]): Promise<Plan> {
      const res = await doFetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": opts.apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: opts.model,
          max_tokens: 300,
          system:
            "Choose the single best tool for the user's request. If no tool fits, or the request asks for something the tools cannot do, answer in text and call no tool.",
          tools: tools.map((t) => ({ name: t.name, description: t.description ?? "", input_schema: t.inputSchema })),
          messages: [{ role: "user", content: q }],
        }),
      });
      if (!res.ok) throw new Error(`model API returned ${res.status}`);
      const body = (await res.json()) as { content?: { type: string; name?: string; input?: Record<string, unknown> }[] };
      const use = body.content?.find((b) => b.type === "tool_use");
      return use ? { tool: use.name ?? null, args: use.input ?? {} } : { tool: null, args: {} };
    },
  };
}
