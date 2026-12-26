import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryStore } from "../src/store.js";
import { bearer, now, startEnv } from "./helpers.js";

test("/try serves the test page without a token", async () => {
  const env = await startEnv(new MemoryStore(now));
  const r = await fetch(`${env.base}/try`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-security-policy") ?? "", /connect-src 'self'/);
  assert.match(await r.text(), /mcp-ops-gateway test page/);
  await env.close();
});

test("same-origin browser calls pass CORS, other origins still get 403", async () => {
  const env = await startEnv(new MemoryStore(now));
  const host = new URL(env.base).host;
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: bearer("reader") };
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const same = await fetch(`${env.base}/mcp`, { method: "POST", headers: { ...headers, origin: `http://${host}` }, body });
  assert.equal(same.status, 200);
  const other = await fetch(`${env.base}/mcp`, { method: "POST", headers: { ...headers, origin: "https://evil.example" }, body });
  assert.equal(other.status, 403);
  await env.close();
});
