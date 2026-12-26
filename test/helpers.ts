import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createApp } from "../src/app.js";
import { AuditLog } from "../src/audit.js";
import { TokenRegistry } from "../src/auth.js";
import type { TokenConfig } from "../src/config.js";
import { createGithubClient } from "../src/github.js";
import { MemoryStore, RedisStore, type Store } from "../src/store.js";

export const TOKENS: TokenConfig[] = [
  { id: "reader", token: "reader-token-aaaaaaaaaaaaaaaaaaaaaaaa", scopes: ["github:read"], ratePerMinute: 5, dailyBudget: 10 },
  { id: "admin", token: "admin-token-bbbbbbbbbbbbbbbbbbbbbbbbb", scopes: ["github:read", "admin:audit"], ratePerMinute: 100, dailyBudget: 100 },
  { id: "auditor", token: "auditor-token-cccccccccccccccccccccc", scopes: ["admin:audit"], ratePerMinute: 100, dailyBudget: 100 },
  { id: "budgeted", token: "budgeted-token-dddddddddddddddddddd", scopes: ["github:read"], ratePerMinute: 100, dailyBudget: 6 },
  { id: "burst", token: "burst-token-eeeeeeeeeeeeeeeeeeeeeeeee", scopes: ["github:read"], ratePerMinute: 5, dailyBudget: 1000 },
];

export const bearer = (id: string) => `Bearer ${TOKENS.find((t) => t.id === id)!.token}`;

export const clock = { t: Date.UTC(2026, 11, 26, 12, 0, 0) };
export const now = () => clock.t;

export function fakeGithub() {
  const calls: string[] = [];
  const impl = (async (input: URL | string) => {
    const url = new URL(String(input));
    calls.push(url.pathname + url.search);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url.pathname === "/repos/tensorpass/aiconnect") {
      return json({
        full_name: "tensorpass/aiconnect",
        description: "SDK",
        stargazers_count: 445,
        open_issues_count: 3,
        default_branch: "main",
        pushed_at: "2026-12-20T10:00:00Z",
        license: { spdx_id: "Apache-2.0" },
        archived: false,
      });
    }
    if (url.pathname === "/search/issues") {
      return json({ total_count: 1, items: [{ number: 7, title: "CORS preflight", state: "open", comments: 2, updated_at: "2026-12-01T00:00:00Z", html_url: "https://github.com/x/y/issues/7" }] });
    }
    if (url.pathname === "/repos/tensorpass/aiconnect/commits") {
      return json([{ sha: "abcdef123456", commit: { message: "Fix thing\n\nlong body", author: { name: "A", date: "2026-12-20T00:00:00Z" } } }]);
    }
    if (url.pathname === "/repos/tensorpass/missing") return json({ message: "Not Found" }, 404);
    if (url.pathname === "/repos/tensorpass/broken") return new Response("boom", { status: 500 });
    if (url.pathname === "/repos/tensorpass/weird") throw new TypeError("secret internal detail");
    return json({}, 404);
  }) as unknown as typeof fetch;
  return { impl, calls };
}

export const storeKinds: { name: string; make: () => Store }[] = [
  { name: "memory", make: () => new MemoryStore(now) },
  ...(process.env.REDIS_URL
    ? [{ name: "redis", make: () => new RedisStore(process.env.REDIS_URL!, `test:${Math.random().toString(36).slice(2)}:`) }]
    : []),
];

export interface Env {
  base: string;
  store: Store;
  audit: AuditLog;
  logs: string[];
  github: ReturnType<typeof fakeGithub>;
  close: () => Promise<void>;
}

export async function startEnv(store: Store, origins: string[] = ["https://app.example.com"]): Promise<Env> {
  const logs: string[] = [];
  const audit = new AuditLog(store, (l) => logs.push(l));
  const gh = fakeGithub();
  const github = createGithubClient({ fetch: gh.impl, allowedOwners: ["tensorpass", "Jordan0983"] });
  const app = createApp({ tokens: new TokenRegistry(TOKENS), store, audit, github, allowedOrigins: origins, now });
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    store,
    audit,
    logs,
    github: gh,
    close: async () => {
      await new Promise((r) => server.close(r));
      await store.close();
    },
  };
}

let id = 0;
export async function rpc(env: Env, tokenId: string | null, method: string, params: unknown = {}) {
  const res = await fetch(`${env.base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(tokenId ? { authorization: bearer(tokenId) } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
  });
  return { res, json: (await res.json()) as any };
}

export const callTool = (env: Env, tokenId: string, name: string, args: unknown = {}) =>
  rpc(env, tokenId, "tools/call", { name, arguments: args }).then((r) => ({
    isError: r.json.result?.isError === true || r.json.error !== undefined,
    text: r.json.result?.content?.[0]?.text ?? r.json.error?.message ?? "",
  }));

export const toolNames = async (env: Env, tokenId: string) =>
  ((await rpc(env, tokenId, "tools/list")).json.result.tools as { name: string }[]).map((t) => t.name).sort();
