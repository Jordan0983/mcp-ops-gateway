import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.js";
import { TokenRegistry } from "../src/auth.js";
import { checkSearchText, GithubError, parseRepo } from "../src/github.js";

const valid = JSON.stringify([{ id: "reader", token: "x".repeat(32), scopes: ["github:read"] }]);

test("loads a valid config and applies defaults", () => {
  const c = loadConfig({ GATEWAY_TOKENS: valid } as NodeJS.ProcessEnv);
  assert.equal(c.tokens[0].ratePerMinute, 30);
  assert.equal(c.tokens[0].dailyBudget, 200);
});

test("boot fails on bad config", () => {
  assert.throws(() => loadConfig({} as NodeJS.ProcessEnv), /at least one token/);
  assert.throws(() => loadConfig({ GATEWAY_TOKENS: "{" } as NodeJS.ProcessEnv), /valid JSON/);
  assert.throws(() => loadConfig({ GATEWAY_TOKENS: JSON.stringify([{ id: "a1", token: "short", scopes: ["github:read"] }]) } as NodeJS.ProcessEnv));
  assert.throws(() => loadConfig({ GATEWAY_TOKENS: JSON.stringify([{ id: "a1", token: "x".repeat(30), scopes: ["root"] }]) } as NodeJS.ProcessEnv));
  const dup = [
    { id: "a1", token: "x".repeat(30), scopes: ["github:read"] },
    { id: "a1", token: "y".repeat(30), scopes: ["github:read"] },
  ];
  assert.throws(() => loadConfig({ GATEWAY_TOKENS: JSON.stringify(dup) } as NodeJS.ProcessEnv), /duplicate/);
});

test("token registry accepts the right token and nothing else", () => {
  const c = loadConfig({ GATEWAY_TOKENS: valid } as NodeJS.ProcessEnv);
  const reg = new TokenRegistry(c.tokens);
  assert.equal(reg.authenticate(`Bearer ${"x".repeat(32)}`)?.id, "reader");
  assert.equal(reg.authenticate(`bearer ${"x".repeat(32)}`)?.id, "reader");
  assert.equal(reg.authenticate(`Bearer ${"x".repeat(31)}`), null);
  assert.equal(reg.authenticate(`Basic ${"x".repeat(32)}`), null);
  assert.equal(reg.authenticate(undefined), null);
});

test("repo names must be exactly owner/name on the allow list", () => {
  const allow = ["tensorpass"];
  assert.deepEqual(parseRepo("TensorPass/aiconnect", allow), { owner: "tensorpass", name: "aiconnect" });
  for (const bad of ["../etc/passwd", "tensorpass/../x", "a/b/c", "https://evil.com/x", "tensorpass", "tensorpass/a b", ""]) {
    assert.throws(() => parseRepo(bad, allow), GithubError, bad);
  }
  assert.throws(() => parseRepo("other/repo", allow), /allow list/);
});

test("search text rejects qualifiers", () => {
  assert.equal(checkSearchText("  cors error "), "cors error");
  for (const bad of ["repo:x/y", "org:foo bug", "is:pr", "author:me", "in:comments"]) {
    assert.throws(() => checkSearchText(bad), GithubError, bad);
  }
  assert.throws(() => checkSearchText("   "), /empty/);
});
