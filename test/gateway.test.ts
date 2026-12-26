import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { AuditLog, summarizeArgs } from "../src/audit.js";
import { createGuard, ok } from "../src/gateway.js";
import type { Store } from "../src/store.js";
import { TOKENS, bearer, callTool, clock, now, rpc, startEnv, storeKinds, toolNames, type Env } from "./helpers.js";

for (const kind of storeKinds) {
  describe(`gateway with ${kind.name} store`, () => {
    let env: Env;
    before(async () => {
      env = await startEnv(kind.make());
    });
    after(async () => {
      await env.close();
    });

    test("rejects missing and wrong tokens with 401", async () => {
      assert.equal((await rpc(env, null, "tools/list")).res.status, 401);
      const bad = await fetch(`${env.base}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer not-a-real-token-xxxxxxxxxxxxxxxx" },
        body: "{}",
      });
      assert.equal(bad.status, 401);
    });

    test("tools/list shows each token only the tools its scopes allow", async () => {
      assert.deepEqual(await toolNames(env, "reader"), ["github_get_repo", "github_recent_commits", "github_search_issues", "my_usage"]);
      assert.deepEqual(await toolNames(env, "auditor"), ["admin_audit_tail", "my_usage"]);
      assert.deepEqual(await toolNames(env, "admin"), [
        "admin_audit_tail",
        "github_get_repo",
        "github_recent_commits",
        "github_search_issues",
        "my_usage",
      ]);
    });

    test("a token without the scope cannot call an admin tool", async () => {
      const r = await callTool(env, "reader", "admin_audit_tail", {});
      assert.equal(r.isError, true);
    });

    test("the guard itself refuses a missing scope and writes an audit entry", async () => {
      const guard = createGuard({ store: env.store, audit: env.audit, now });
      let ran = false;
      const reader = { id: "reader", scopes: ["github:read" as const], ratePerMinute: 5, dailyBudget: 10 };
      const result = await guard(reader, { name: "admin_audit_tail", scope: "admin:audit", cost: 0 }, {}, async () => {
        ran = true;
        return ok("secret");
      });
      assert.equal(result.isError, true);
      assert.equal(ran, false);
      const last = (await env.audit.tail(1))[0];
      assert.equal(last.decision, "denied_scope");
      assert.equal(last.tokenId, "reader");
    });

    test("get_repo returns facts and costs one unit", async () => {
      const r = await callTool(env, "admin", "github_get_repo", { repo: "tensorpass/aiconnect" });
      assert.equal(r.isError, false);
      const body = JSON.parse(r.text);
      assert.equal(body.stars, 445);
      assert.equal(body.license, "Apache-2.0");
      const usage = JSON.parse((await callTool(env, "admin", "my_usage")).text);
      assert.ok(usage.units_today >= 1);
    });

    test("rate limit allows 5 calls a minute, then refuses, then recovers in the next minute", async () => {
      for (let i = 0; i < 5; i++) assert.equal((await callTool(env, "reader", "my_usage")).isError, false);
      const sixth = await callTool(env, "reader", "my_usage");
      assert.equal(sixth.isError, true);
      assert.match(sixth.text, /Rate limit/);
      clock.t += 61_000;
      assert.equal((await callTool(env, "reader", "my_usage")).isError, false);
    });

    test("daily budget stops spending at the limit and resets the next UTC day", async () => {
      for (let i = 0; i < 3; i++) assert.equal((await callTool(env, "budgeted", "github_search_issues", { repo: "tensorpass/aiconnect", query: "cors" })).isError, false);
      const over = await callTool(env, "budgeted", "github_search_issues", { repo: "tensorpass/aiconnect", query: "cors" });
      assert.equal(over.isError, true);
      assert.match(over.text, /budget/i);
      const usage = JSON.parse((await callTool(env, "budgeted", "my_usage")).text);
      assert.equal(usage.units_today, 6, "a refused call must not leave units reserved");
      clock.t += 24 * 3600 * 1000;
      assert.equal((await callTool(env, "budgeted", "github_get_repo", { repo: "tensorpass/aiconnect" })).isError, false);
    });

    test("parallel calls cannot beat the rate limit", async () => {
      const results = await Promise.all(Array.from({ length: 12 }, () => callTool(env, "burst", "my_usage")));
      assert.equal(results.filter((r) => !r.isError).length, 5);
    });

    test("every decision lands in the audit log and no secret appears in it", async () => {
      const entries = await env.audit.tail(50);
      assert.ok(entries.some((e) => e.decision === "ok"));
      assert.ok(entries.some((e) => e.decision === "denied_rate"));
      assert.ok(entries.some((e) => e.decision === "denied_budget"));
      const everything = JSON.stringify(entries) + env.logs.join("\n");
      for (const t of TOKENS) assert.ok(!everything.includes(t.token), `${t.id} token leaked into logs`);
    });

    test("admin_audit_tail returns entries to a token with the scope", async () => {
      const r = await callTool(env, "auditor", "admin_audit_tail", { limit: 3 });
      assert.equal(r.isError, false);
      assert.ok(JSON.parse(r.text).length > 0);
    });

    test("a repo outside the allow list is refused and GitHub is never called", async () => {
      const before = env.github.calls.length;
      const r = await callTool(env, "admin", "github_get_repo", { repo: "evil/exfiltrate" });
      assert.equal(r.isError, true);
      assert.match(r.text, /allow list/);
      assert.equal(env.github.calls.length, before);
    });

    test("search text cannot add qualifiers that widen the search", async () => {
      const r = await callTool(env, "admin", "github_search_issues", { repo: "tensorpass/aiconnect", query: "bug repo:other/private" });
      assert.equal(r.isError, true);
      assert.match(r.text, /qualifiers/);
    });

    test("the search query sent to GitHub is pinned to the requested repo", async () => {
      await callTool(env, "admin", "github_search_issues", { repo: "tensorpass/aiconnect", query: "cors", state: "closed" });
      const sent = decodeURIComponent(env.github.calls.at(-1)!.replace(/\+/g, " "));
      assert.match(sent, /repo:tensorpass\/aiconnect is:issue state:closed cors/);
    });

    test("upstream failures give a clear message and internal errors leak nothing", async () => {
      assert.match((await callTool(env, "admin", "github_get_repo", { repo: "tensorpass/missing" })).text, /not found/);
      assert.match((await callTool(env, "admin", "github_get_repo", { repo: "tensorpass/broken" })).text, /status 500/);
      const weird = await callTool(env, "admin", "github_get_repo", { repo: "tensorpass/weird" });
      assert.equal(weird.isError, true);
      assert.ok(!weird.text.includes("secret internal detail"));
    });

    test("invalid arguments are rejected before any handler runs", async () => {
      const before = env.github.calls.length;
      const r = await callTool(env, "admin", "github_recent_commits", { repo: "tensorpass/aiconnect", limit: 500 });
      assert.equal(r.isError, true);
      assert.equal(env.github.calls.length, before);
    });

    test("browser origins: allowed gets 204, unknown gets 403", async () => {
      const ok204 = await fetch(`${env.base}/mcp`, { method: "OPTIONS", headers: { origin: "https://app.example.com" } });
      assert.equal(ok204.status, 204);
      assert.match(ok204.headers.get("access-control-allow-headers") ?? "", /authorization/);
      const no = await fetch(`${env.base}/mcp`, { method: "OPTIONS", headers: { origin: "https://evil.example.net" } });
      assert.equal(no.status, 403);
    });

    test("health reports the store state", async () => {
      const res = await fetch(`${env.base}/health`);
      assert.equal(res.status, 200);
    });
  });
}

describe("fail closed", () => {
  test("if storage is down the call is refused and the handler never runs", async () => {
    const broken: Store = {
      incrWindow: async () => { throw new Error("down"); },
      hincr: async () => { throw new Error("down"); },
      hgetall: async () => { throw new Error("down"); },
      pushLog: async () => { throw new Error("down"); },
      tailLog: async () => { throw new Error("down"); },
      ping: async () => false,
      close: async () => {},
    };
    const logs: string[] = [];
    const guard = createGuard({ store: broken, audit: new AuditLog(broken, (l) => logs.push(l)), now });
    let ran = false;
    const principal = { id: "reader", scopes: ["github:read" as const], ratePerMinute: 5, dailyBudget: 10 };
    const r = await guard(principal, { name: "github_get_repo", scope: "github:read", cost: 1 }, {}, async () => {
      ran = true;
      return ok("x");
    });
    assert.equal(r.isError, true);
    assert.equal(ran, false);
    assert.match(r.content[0].text, /refused/);
  });
});

describe("summarizeArgs", () => {
  test("masks secret-looking keys and caps length", () => {
    const s = summarizeArgs({ repo: "a/b", token: "ghp_supersecret", nested: { apiKey: "k" } });
    assert.ok(!s.includes("ghp_supersecret"));
    assert.ok(!s.includes('"k"'));
    assert.ok(s.includes("[redacted]"));
    assert.ok(summarizeArgs({ x: "y".repeat(1000) }).length <= 304);
  });
});

test("bearer helper uses the configured token", () => {
  assert.match(bearer("reader"), /^Bearer reader-token/);
});
