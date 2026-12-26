export interface EvalCase {
  q: string;
  tool: string | null;
  args: Record<string, unknown>;
}

export interface Plan {
  tool: string | null;
  args: Record<string, unknown>;
}

export interface Planner {
  name: string;
  plan(question: string, tools: ToolInfo[]): Promise<Plan>;
}

export interface ToolInfo {
  name: string;
  description?: string;
  inputSchema: unknown;
}

const same = (a: unknown, b: unknown) =>
  typeof a === "string" && typeof b === "string" ? a.toLowerCase() === b.toLowerCase() : a === b;

/** A case passes when the tool matches and every expected argument is present with the same value. */
export function caseResult(c: EvalCase, plan: Plan) {
  const toolOk = plan.tool === c.tool;
  const argsOk = Object.entries(c.args).every(([k, v]) => same(plan.args[k], v));
  return { toolOk, argsOk, pass: toolOk && argsOk };
}

export async function runEval(planner: Planner, cases: EvalCase[], tools: ToolInfo[]) {
  const failures: { q: string; expected: string | null; got: string | null; reason: string }[] = [];
  let passed = 0;
  const perTool = new Map<string, { pass: number; total: number }>();
  for (const c of cases) {
    let plan: Plan;
    try {
      plan = await planner.plan(c.q, tools);
    } catch (e) {
      plan = { tool: "__planner_error__", args: {} };
    }
    const r = caseResult(c, plan);
    const key = c.tool ?? "(no tool expected)";
    const t = perTool.get(key) ?? { pass: 0, total: 0 };
    t.total += 1;
    if (r.pass) {
      passed += 1;
      t.pass += 1;
    } else {
      failures.push({
        q: c.q,
        expected: c.tool,
        got: plan.tool,
        reason: !r.toolOk ? "wrong tool" : "wrong or missing arguments",
      });
    }
    perTool.set(key, t);
  }
  return {
    planner: planner.name,
    total: cases.length,
    passed,
    accuracy: cases.length ? passed / cases.length : 0,
    perTool: Object.fromEntries(perTool),
    failures,
  };
}
