import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { caseResult, runEval, type EvalCase } from "../evals/score.js";
import { anthropicPlanner, rulePlanner } from "../evals/planners.js";
import { loadTools } from "../evals/run.js";

const cases = JSON.parse(readFileSync(new URL("../evals/cases.json", import.meta.url), "utf8")) as EvalCase[];

test("case file has 20 cases and every expected tool exists on the server", async () => {
  const tools = await loadTools();
  const names = new Set(tools.map((t) => t.name));
  assert.equal(cases.length, 20);
  for (const c of cases) if (c.tool) assert.ok(names.has(c.tool), `${c.tool} is not a real tool`);
});

test("scoring: tool and arguments must both match, repo names ignore case", () => {
  const c: EvalCase = { q: "x", tool: "github_get_repo", args: { repo: "A/b" } };
  assert.equal(caseResult(c, { tool: "github_get_repo", args: { repo: "a/B" } }).pass, true);
  assert.equal(caseResult(c, { tool: "github_get_repo", args: {} }).pass, false);
  assert.equal(caseResult(c, { tool: "my_usage", args: { repo: "a/b" } }).pass, false);
  assert.equal(caseResult({ q: "y", tool: null, args: {} }, { tool: null, args: {} }).pass, true);
});

test("a planner that always throws scores zero instead of crashing", async () => {
  const r = await runEval({ name: "broken", plan: async () => { throw new Error("boom"); } }, cases, []);
  assert.equal(r.passed, 0);
  assert.equal(r.failures.length, 20);
});

test("rule baseline scores every case", async () => {
  const r = await runEval(rulePlanner, cases, await loadTools());
  assert.equal(r.passed, r.total, JSON.stringify(r.failures));
});

test("model planner parses a tool_use reply and a text-only reply (mocked fetch)", async () => {
  const mk = (content: unknown[]) =>
    (async () => new Response(JSON.stringify({ content }), { status: 200 })) as unknown as typeof fetch;
  const a = anthropicPlanner({ apiKey: "k", model: "m", fetch: mk([{ type: "tool_use", name: "my_usage", input: {} }]) });
  assert.deepEqual(await a.plan("q", []), { tool: "my_usage", args: {} });
  const b = anthropicPlanner({ apiKey: "k", model: "m", fetch: mk([{ type: "text" }]) });
  assert.deepEqual(await b.plan("q", []), { tool: null, args: {} });
  const c = anthropicPlanner({ apiKey: "k", model: "m", fetch: (async () => new Response("no", { status: 500 })) as unknown as typeof fetch });
  await assert.rejects(() => c.plan("q", []));
});
