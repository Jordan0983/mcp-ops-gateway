import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AuditLog } from "../src/audit.js";
import { createGuard } from "../src/gateway.js";
import { createGithubClient } from "../src/github.js";
import { MemoryStore } from "../src/store.js";
import { buildServer } from "../src/tools.js";
import { anthropicPlanner, rulePlanner } from "./planners.js";
import { runEval, type EvalCase, type Planner, type ToolInfo } from "./score.js";

/** Reads the real tool definitions from the real server, so the eval cannot drift from the code. */
export async function loadTools(): Promise<ToolInfo[]> {
  const store = new MemoryStore();
  const audit = new AuditLog(store, () => {});
  const server = buildServer({
    principal: { id: "eval", scopes: ["github:read", "admin:audit"], ratePerMinute: 1000, dailyBudget: 1000 },
    guard: createGuard({ store, audit }),
    github: createGithubClient({ allowedOwners: [] }),
    store,
    audit,
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "eval", version: "0.0.0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const { tools } = await client.listTools();
  await client.close();
  return tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
}

async function main() {
  const cases = JSON.parse(readFileSync(new URL("./cases.json", import.meta.url), "utf8")) as EvalCase[];
  const tools = await loadTools();
  const planners: Planner[] = [rulePlanner];
  if (process.env.ANTHROPIC_API_KEY && process.env.EVAL_MODEL) {
    planners.push(anthropicPlanner({ apiKey: process.env.ANTHROPIC_API_KEY, model: process.env.EVAL_MODEL }));
  } else {
    console.log("Model planner skipped: set ANTHROPIC_API_KEY and EVAL_MODEL to include it.\n");
  }

  const min = Number(process.env.EVAL_MIN ?? 0);
  let worst = 1;
  for (const p of planners) {
    const r = await runEval(p, cases, tools);
    worst = Math.min(worst, r.accuracy);
    console.log(`${r.planner}: ${r.passed}/${r.total} correct (${(r.accuracy * 100).toFixed(0)}%)`);
    for (const [tool, t] of Object.entries(r.perTool)) console.log(`  ${tool}: ${t.pass}/${t.total}`);
    for (const f of r.failures) console.log(`  FAIL "${f.q}" expected ${f.expected} got ${f.got} (${f.reason})`);
    console.log("");
  }
  if (worst < min) {
    console.error(`Accuracy ${(worst * 100).toFixed(0)}% is below EVAL_MIN ${(min * 100).toFixed(0)}%`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main();
}
